using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using System.Windows.Forms;
using GTA;
using GTA.Native;
using RichAudio.Beacon.Windows;
using RichAudio.Settings.InGame;

namespace RichAudio.Integration.Shvdne
{
    // The existing preference model, transitions, hit regions and background
    // storage workers are shared unchanged. Only input and drawing belong here.
    internal sealed class ShvdneMenu
    {
        readonly InGameSettingsBridge preferences;
        readonly InGameRecordingBridge recording;
        readonly AcousticMenuModel model;
        readonly MenuStatus nativeStatus;
        readonly IMonolithPresenter presenter;
        readonly Func<MapSetupStatus> mapStatus;
        readonly Func<bool> checkMap;
        readonly Func<MapSetupAction,bool> requestMap;
        readonly Func<GameSetupView> gameSetupStatus;
        readonly Func<bool> checkGameSetup;
        readonly Func<MenuAction,bool> requestGameSetup;
        readonly bool reducedMotion;
        bool mapChecked,gameSetupChecked;
        readonly Action openSoundMap;
        readonly string hostSession;
        readonly Func<int> currentHostPid;
        readonly Func<MenuStatus> ownershipStatus;
        readonly Func<string> x80QualificationState;
        readonly Func<bool,bool> x80QualificationRequest;
        readonly Func<string> currentHostState;
        readonly MenuInputRouter input = new MenuInputRouter();
        readonly MenuShortcutLatch shortcut = new MenuShortcutLatch();
        readonly MonolithOpening transition = new MonolithOpening();
        readonly HashSet<Keys> pressed = new HashSet<Keys>();
        int stopped;
        long revision, awaiting = -1;
        MenuPreferences desired;
        MenuFrame openFrame;
        bool mouseDown, mouseVisible, awaitingRecording, editingLoadedPreferences, capturesInput;
        float mouseX = -1, mouseY = -1;
        double nextIdleReset;
        internal bool CapturesInput { get { return Volatile.Read(ref stopped)==0&&capturesInput; } }
        internal ShvdneMenu(string sidecar, IMonolithPresenter presenter, bool nativeAudioOnly=false, Action openSoundMap=null, string hostSession=null, Func<int> currentHostPid=null,
            Func<MapSetupStatus> mapStatus=null, Func<bool> checkMap=null, Func<MapSetupAction,bool> requestMap=null,
            Func<MenuStatus> ownershipStatus=null,Func<string> x80QualificationState=null,
            Func<bool,bool> x80QualificationRequest=null,Func<string> currentHostState=null,
            Func<GameSetupView> gameSetupStatus=null,Func<MenuAction,bool> requestGameSetup=null,Func<bool> checkGameSetup=null)
        {
            if(presenter==null)throw new ArgumentNullException("presenter");
            this.presenter=presenter;
            this.mapStatus=mapStatus;this.checkMap=checkMap;this.requestMap=requestMap;
            this.gameSetupStatus=gameSetupStatus;this.requestGameSetup=requestGameSetup;
            this.checkGameSetup=checkGameSetup;
            reducedMotion=!SystemInformation.IsMenuAnimationEnabled;
            this.openSoundMap=openSoundMap;
            this.hostSession=hostSession;
            this.currentHostPid=currentHostPid;
            this.ownershipStatus=ownershipStatus;
            this.x80QualificationState=x80QualificationState;
            this.x80QualificationRequest=x80QualificationRequest;
            this.currentHostState=currentHostState;
            model=new AcousticMenuModel(openSoundMap!=null);
            nativeStatus=nativeAudioOnly?MenuStatus.NativeOnly():null;
            preferences = new InGameSettingsBridge(sidecar);
            recording = new InGameRecordingBridge(sidecar);
            preferences.Start(); recording.Start();
        }
        static MenuPreferences Preferences(AcousticSettings s)
        { return new MenuPreferences(s.Quality,s.Acceleration,s.RichAudioEnabled,s.OutputLevel,s.EarlyReflections,s.DiagnosticsOverlay,s.IntegrationMode,s.SoundMapVisible,s.MenuToggleKey,s.AirflowEnabled,s.AirflowLevel); }
        internal void KeyDown(Keys key) { if(Volatile.Read(ref stopped)==0)pressed.Add(key); }
        internal void KeyUp(Keys key) { pressed.Remove(key); }
        // SHVDNE suppresses script key events while its console owns input.
        // Physical state also prevents a suppressed key-up from staying latched.
        bool Key(Keys key, bool physicallyHeld)
        {
            if(!physicallyHeld){pressed.Remove(key);return false;}
            return pressed.Contains(key);
        }
        bool Key(Keys key) { return Key(key,Game.IsKeyPressed(key)); }
        static bool Control(int id) { return Function.Call<bool>(Hash.IS_DISABLED_CONTROL_PRESSED,0,id); }
        static float Axis(int id) { return Function.Call<float>(Hash.GET_DISABLED_CONTROL_NORMAL,0,id); }
        internal void Tick(bool story)
        {
            if(Volatile.Read(ref stopped)!=0)return;
            if(!story){mapChecked=false;gameSetupChecked=false;}
            if(mapStatus!=null)model.SetMapSetupStatus(mapStatus());
            if(gameSetupStatus!=null)model.SetGameSetup(gameSetupStatus());
            if(x80QualificationState!=null)
                model.SetX80QualificationState(story&&x80QualificationRequest!=null?x80QualificationState():null);
            var state = preferences.Snapshot;
            double now = Stopwatch.GetTimestamp()*1000d/Stopwatch.Frequency;
            bool paused = Game.IsPaused;
            int width=0,height=0;
            bool invalidViewport=!presenter.Ready||!presenter.TryGetViewport(out width,out height)||
                !AcousticMenuModel.SupportsViewport(width,height);
            // IS_CONTROL_ENABLED is the public focus signal available to this
            // adapter. It is sampled before our own frame-scoped suppression.
            // SHVDNE does not expose console-open state in API3; coexistence
            // with console/other overlays remains a live UI admission item.
            bool consoleOrOtherFocus = !CapturesInput && !model.Visible && !Function.Call<bool>(Hash.IS_CONTROL_ENABLED,0,1);
            shortcut.Configure(state.Settings.MenuToggleKey);
            Keys selected, previous;
            Enum.TryParse<Keys>(shortcut.Key,out selected); Enum.TryParse<Keys>(shortcut.PreviousKey,out previous);
            bool controller = state.ControllerEnabled && !Function.Call<bool>(Hash.IS_USING_KEYBOARD_AND_MOUSE,0);
            // Input creation follows the active device. A captured controller
            // gesture still has to release if a keyboard/mouse becomes active.
            bool checkController=controller||state.ControllerEnabled&&CapturesInput;
            bool right=checkController&&Control(190),chord=right&&Control(205);
            bool accept=checkController&&Control(201),back=checkController&&Control(202);
            bool selectedHeld=Game.IsKeyPressed(selected),previousHeld=selected==previous?selectedHeld:Game.IsKeyPressed(previous);
            bool toggleKey=Key(selected,selectedHeld);
            if(selected!=previous)Key(previous,previousHeld);
            bool toggle = shortcut.Held(selectedHeld,previousHeld,chord)&&(toggleKey||controller&&chord);
            var held = new[]{Key(Keys.Up)||controller&&Control(188),Key(Keys.Down)||controller&&Control(187),
                Key(Keys.Left)||controller&&Control(189),Key(Keys.Right)||controller&&right,
                Key(Keys.Enter)||controller&&accept,Key(Keys.Escape)||controller&&back};
            var routed = input.Update(now,story,paused,invalidViewport,consoleOrOtherFocus,model.Visible,toggle,false,held);
            if(routed.Close){model.Close();mouseVisible=false;}
            if(routed.Open){
                if(!mapChecked&&checkMap!=null)mapChecked=checkMap();
                if(!gameSetupChecked&&checkGameSetup!=null)gameSetupChecked=checkGameSetup();
                if(mapStatus!=null)model.SetMapSetupStatus(mapStatus());
                model.Open(Preferences(state.Settings),state.Available);revision=state.SavedRevision;
                editingLoadedPreferences=state.Available;
                awaiting=-1;desired=null;mouseVisible=false;mouseX=mouseY=-1;mouseDown=Control(237);}
            bool eligible=story&&!paused&&!invalidViewport&&!consoleOrOtherFocus;
            if(!eligible){model.Close();transition.ResetClosed(now);openFrame=null;capturesInput=false;presenter.Hide();return;}
            bool closingHeld=selectedHeld||previousHeld||chord||accept||back||Control(237)||Control(238)||
                Game.IsKeyPressed(Keys.Escape)||Game.IsKeyPressed(Keys.Enter);
            foreach(bool down in held)closingHeld|=down;
            transition.SetOpen(model.Visible,now);
            var motion=transition.Sample(now,closingHeld);
            capturesInput=routed.SuppressGameplay||motion.CapturesInput;
            var status=(ownershipStatus==null?null:ownershipStatus())??nativeStatus??HostMenuStatus.Read(state.StatusJson,DateTime.UtcNow,state.SavedRevision,
                hostSession,currentHostPid==null?0:currentHostPid(),requireAcknowledgement:true,
                runtimeState:currentHostState==null?null:currentHostState());
            if(model.Visible){
                if(!editingLoadedPreferences&&state.Available&&!state.Pending&&!model.Dirty&&awaiting<0){
                    // F10 can open while the initial background read is in
                    // progress. Adopt the loaded baseline before enabling Apply.
                    model.AdoptLoadedPreferences(Preferences(state.Settings));
                    editingLoadedPreferences=true;
                    revision=state.SavedRevision;
                }
                var rs=recording.Snapshot;
                model.SetRecording(rs.Available,rs.Active,rs.Pending,rs.Detail);
                model.SetAudioTestRecording(false,false,false,"Audio testing requires separate admission.");
                if(awaitingRecording&&!rs.Pending){awaitingRecording=false;model.SetNotice(rs.Detail,!rs.Available);}
                model.SetWritable(editingLoadedPreferences&&state.Available&&!state.Pending);
                model.SetResetAvailable((editingLoadedPreferences||!state.Available)&&state.ResetAvailable&&!state.Pending);
                if(awaiting>=0&&!state.Pending){
                    if(state.Error==null&&state.SavedRevision>awaiting&&desired!=null&&desired.Same(Preferences(state.Settings))){
                        revision=state.SavedRevision;editingLoadedPreferences=true;
                        model.Acknowledge(Preferences(state.Settings),"Preferences saved for this profile.");awaiting=-1;desired=null;
                    }else if(state.Error!=null||!state.Available||state.SavedRevision>awaiting){model.SetNotice(state.Error??"Preferences changed; reopen settings.",true);awaiting=-1;desired=null;}
                }
                model.BuildMonolithFrame(width,height,status,now/1000,reducedMotion);
                MenuAction action=MenuAction.None;
                if(motion.FullyOpen&&routed.Action.HasValue){mouseVisible=false;action=model.Handle(routed.Action.Value);}
                float nx=Axis(239),ny=Axis(240);bool down=Control(237),click=down&&!mouseDown;mouseDown=down;
                int wheel=Function.Call<bool>(Hash.IS_DISABLED_CONTROL_JUST_PRESSED,0,241)?1:Function.Call<bool>(Hash.IS_DISABLED_CONTROL_JUST_PRESSED,0,242)?-1:0;
                if(!Single.IsNaN(nx)&&!Single.IsNaN(ny)&&nx>=0&&nx<=1&&ny>=0&&ny<=1){
                    float x=nx*(width-1),y=ny*(height-1);
                    if(mouseX>=0&&(Math.Abs(x-mouseX)>.75f||Math.Abs(y-mouseY)>.75f)||click||wheel!=0)mouseVisible=true;
                    mouseX=x;mouseY=y;
                    if(motion.FullyOpen&&mouseVisible){var pointer=model.Pointer(x,y,click,wheel);if(pointer!=MenuAction.None)action=pointer;}
                }
                if(action==MenuAction.SetupGame||action==MenuAction.RefreshGame||action==MenuAction.RebuildGameSetup||
                    action==MenuAction.CancelGameSetup||action==MenuAction.ResumeGameSetup||
                    action==MenuAction.FollowGameSounds||action==MenuAction.StockSoundsOnly){
                    if(requestGameSetup==null||!requestGameSetup(action))model.SetNotice("Setup request unavailable. Check the current preparation state.",true);
                    if(gameSetupStatus!=null)model.SetGameSetup(gameSetupStatus());
                }else if(action==MenuAction.PrepareX80||action==MenuAction.WithdrawX80){
                    if(x80QualificationRequest!=null&&x80QualificationState!=null&&x80QualificationState()!=null){
                        bool accepted=x80QualificationRequest(action==MenuAction.PrepareX80);
                        model.SetX80QualificationState(x80QualificationState());
                        if(!accepted)model.SetNotice("X80 output request was not accepted. Check the output state.",true);
                    }
                }else if(action==MenuAction.BuildMap||action==MenuAction.RebuildMap||action==MenuAction.RetryMap||action==MenuAction.ResumeMap){
                    if(requestMap!=null)requestMap(action==MenuAction.BuildMap?MapSetupAction.Build:
                        action==MenuAction.RebuildMap?MapSetupAction.Rebuild:
                        action==MenuAction.ResumeMap?MapSetupAction.Resume:MapSetupAction.Retry);
                }else if(action==MenuAction.Apply){var p=model.Pending;
                    var value=new AcousticSettings(p.Quality,p.Acceleration,Math.Max(1,revision),p.Enabled,p.OutputLevel,p.EarlyReflections,p.DiagnosticsOverlay,p.IntegrationMode,p.SoundMapVisible,p.MenuToggleKey,p.AirflowEnabled,p.AirflowLevel);
                    if(preferences.TryApply(value,revision)){awaiting=revision;desired=p.With();model.SetNotice("Saving preferences in the background...");}
                    else model.SetNotice("Save unavailable or already pending.",true);
                }else if(action==MenuAction.Reset){
                    if(preferences.TryResetDefaults(state.SavedRevision)){awaiting=state.SavedRevision;desired=MenuPreferences.Defaults;model.SetNotice("Restoring defaults in the background...");}
                    else model.SetNotice("Defaults were not restored.",true);
                }else if(action==MenuAction.StartRecording||action==MenuAction.StopRecording){
                    awaitingRecording=recording.TrySetRecording(action==MenuAction.StartRecording);
                    if(!awaitingRecording)model.SetNotice("SoundMap recorder unavailable or request pending.",true);
                }else if(action==MenuAction.OpenSoundMap)openSoundMap();
                else if(action==MenuAction.StartAudioTest||action==MenuAction.StopAudioTest)model.SetNotice("Audio testing requires separate admission.",true);
                if(model.Visible)openFrame=model.BuildMonolithFrame(width,height,status,now/1000,reducedMotion);
            }
            // Pointer actions can close after the transition was first sampled.
            transition.SetOpen(model.Visible,now);
            motion=transition.Sample(now,closingHeld);
            if(openFrame!=null&&motion.Visible){
                double dim=Math.Min(1,motion.Elapsed/.26);
                dim=dim*dim*(3-2*dim);
                var frame=MonolithOpening.Present(openFrame,motion,mouseX,mouseY,mouseVisible);
                if(!presenter.Submit(frame,width,height,(byte)Math.Round(46*dim))){
                    model.Close();transition.ResetClosed(now);openFrame=null;capturesInput=false;presenter.Hide();
                    return;
                }
            }else presenter.Hide();
            // Suppress only after the presenter accepts the frame. If it
            // rejects the frame, leave this tick's gameplay controls alone.
            if(capturesInput){
                for(int group=0;group<3;group++)Function.Call(Hash.DISABLE_ALL_CONTROL_ACTIONS,group);
                if(now>=nextIdleReset){Function.Call((Hash)0xF4F2C0D4EE209E20UL);Function.Call((Hash)0x9E4CFFF989258472UL);nextIdleReset=now+1000;}
            }
        }
        internal void Stop()
        {
            // Aborted may run on the domain thread. Do not touch the callback-
            // owned model, input sets or draw frame from here.
            if(Interlocked.Exchange(ref stopped,1)!=0)return;
            presenter.Abort();
            preferences.RequestStop();recording.RequestStop();
            ThreadPool.QueueUserWorkItem(delegate{preferences.Dispose();recording.Dispose();});
        }
    }
}
