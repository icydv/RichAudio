// Actual SDK-independent menu model, input and draw-command preview fixtures.
// No RPH assembly, game, endpoint or visible window is used.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.Web.Script.Serialization;
using RichAudio.Settings.InGame;

public static class TestInGameMenu
{
    private static int assertions;
    private static void Check(bool condition,string message){assertions++;if(!condition)throw new Exception("In-game menu fixture: "+message);}
    private static void Select(AcousticMenuModel menu,int row){for(int i=0;menu.SelectedIndex!=row&&i<AcousticMenuModel.RowCount;i++)menu.Handle(MenuInput.Down);Check(menu.SelectedIndex==row,"bounded row navigation");}
    private static bool HasText(MenuFrame frame,string text){foreach(var c in frame.Commands)if(c.Kind==DrawCommandKind.Text&&c.Text.Contains(text))return true;return false;}
    private static HitRegion Region(MenuFrame frame,HitRegionKind kind,int row,int value)
    {foreach(var hit in frame.Regions)if(hit.Kind==kind&&hit.RowIndex==row&&hit.ValueIndex==value)return hit;throw new Exception("Expected menu hit region");}
    private static MenuAction Click(AcousticMenuModel model,HitRegion hit,float fraction=.5f)
    {return model.Pointer(hit.X+hit.Width*fraction,hit.Y+hit.Height*.5f,true,0);}
    private static void MonolithTests()
    {
        var menu=new AcousticMenuModel(true);
        menu.Open(MenuPreferences.Defaults);
        Func<int,int,MenuStatus,MenuFrame> frame=menu.BuildMonolithFrame;
        var original=frame(1600,1000,MenuStatus.NativeOnly());
        bool panel=false,logo=false;
        foreach(var command in original.Commands){
            if(command.Kind==DrawCommandKind.Surface)panel=command.X==205&&command.Y==187&&command.Width==1190&&command.Height==650;
            if(command.Kind==DrawCommandKind.Logo)logo=command.X==250&&command.Y==224&&command.Width==265;
        }
        Check(original.Monolith&&original.Width==1600&&original.Height==1000&&panel&&logo,
            "approved Monolith panel and logo use original logical geometry");
        Check(HasText(original,"GTA native audio only")&&HasText(original,"0 paths/source"),"native profile reports the zero active path budget");
        Check(HasText(original,"OPEN SOUNDMAP"),"native profile offers the explicit SoundMap action in the original footer");
        var opening=new MonolithOpening();
        opening.SetOpen(true,100);var first=opening.Sample(100);
        Check(first.Elapsed==0&&first.Visible&&!first.FullyOpen&&first.CapturesInput,"opening starts with the accepted input");
        Check(!opening.Sample(1499).FullyOpen,"shutters gate edits before 1.4 seconds");
        var settled=opening.Sample(1500);
        var view=MonolithOpening.Present(original,settled,500,500,true);
        Check(settled.FullyOpen&&view.Motion.CursorVisible&&Object.ReferenceEquals(original.Commands,view.Commands),
            "settled Monolith presents unchanged layout commands with pointer position");
        float x,y;
        MonolithGeometry.Vertex(1.4,0,0,out x,out y);
        Check(x==205&&y==187,"original shutters consolidate at the approved panel corner");
        opening.SetOpen(false,1501);var closing=opening.Sample(1501,true);
        Check(!closing.Visible&&closing.CapturesInput&&!opening.Sample(1502,false).CapturesInput,
            "original instant close retains input capture until release");
        var wide=frame(3440,1440,MenuStatus.NativeOnly());
        var playback=Region(wide,HitRegionKind.Category,2,1);
        Check(playback!=null&&Math.Abs(playback.X-(568+232*1.44f))<.01,"ultrawide category hit region follows the original centred canvas");
        Click(menu,playback);
        var playbackFrame=frame(3440,1440,MenuStatus.NativeOnly());
        Check(menu.SelectedIndex==2&&HasText(playbackFrame,"RichAudio output"),"pointer switches to the playback controls");
        var level=Region(playbackFrame,HitRegionKind.Level,3,-1);
        Click(menu,level,.4f);
        Check(menu.Pending.OutputLevel==.4&&menu.Dirty,"scaled pointer edits the same pending output setting");
        Select(menu,AcousticMenuModel.MenuKeyRow);
        var scrolled=frame(3440,1440,MenuStatus.NativeOnly());
        Click(menu,Region(scrolled,HitRegionKind.MenuKeyChoice,AcousticMenuModel.MenuKeyRow,1));
        Check(menu.Pending.MenuToggleKey=="F7","scrolled playback leaves the saved shortcut editable");
        var measured=MenuStatus.Measured("performance","performance","cpu","cpu","Example device", "Conditional direct sound",12,0,"",
            settingsDetail:"Renderer completed a block with saved settings.");
        var running=frame(1920,1080,measured);
        Check(HasText(running,measured.SettingsDetail)&&HasText(running,"Conditional direct sound"),
            "current renderer acknowledgement remains visible alongside the fallback");
        var refreshed=frame(1920,1080,MenuStatus.Measured("performance","performance","cpu","cpu","Example device", "Conditional direct sound",12,0,"",
            settingsDetail:"Waiting for a block with saved settings."));
        Check(!Object.ReferenceEquals(running,refreshed)&&HasText(refreshed,"Waiting for a block with saved settings."),
            "renderer acknowledgement invalidates the original settled draw-command cache");
        var action=Region(refreshed,HitRegionKind.Row,AcousticMenuModel.RecordingRow,-1);
        Check(action.AccessibleName=="OPEN SOUNDMAP"&&Click(menu,action)==MenuAction.OpenSoundMap&&!menu.Visible,
            "original footer region triggers explicit SoundMap and closes");
        Check(menu.BuildFrame(1920,1080,null).Commands.Count==0,"legacy non-live fixture entry still handles the closed model");
    }
    private static void MapSetupTests()
    {
        var menu=new AcousticMenuModel(true);
        menu.Open(MenuPreferences.Defaults);
        var audio=MenuStatus.NativeOnly();
        menu.SetMapSetupStatus(new MapSetupStatus(MapSetupStage.Checking));
        var checking=menu.BuildMonolithFrame(1600,1000,audio);
        Check(checking.Monolith&&HasText(checking,"Checking acoustic map")&&HasText(checking,"Checking map files")&&
            HasText(checking,"Open SoundMap")&&!HasText(checking,"Acoustic Quality"),
            "verification shows the Monolith setup panel and withholds audio controls");
        var original=menu.Pending;
        Check(menu.Handle(MenuInput.Right)==MenuAction.None&&Object.ReferenceEquals(original,menu.Pending),
            "blocked setup input cannot edit preferences");
        menu.SetMapSetupStatus(new MapSetupStatus(MapSetupStage.Working,"42 archives catalogued · 173 paths planned.",null,"Indexing installed archives"));
        var indexing=menu.BuildMonolithFrame(1600,1000,audio);
        Check(HasText(indexing,"Indexing installed archives")&&HasText(indexing,"42 archives catalogued · 173 paths planned")&&
            !HasText(indexing,"Checking map files")&&!HasText(indexing,"%")&&!HasText(indexing,"APPLY CHANGES"),
            "active archive progress replaces the placeholder without claiming total map progress");
        menu.SetMapSetupStatus(new MapSetupStatus(MapSetupStage.Working,"275 of 900 YMAPs checked. 3 failed.",null,"Projecting map placements"));
        var projecting=menu.BuildMonolithFrame(1600,1000,audio);
        Check(HasText(projecting,"Projecting map placements")&&HasText(projecting,"275 of 900 YMAPs checked")&&
            !HasText(projecting,"Checking map files")&&!HasText(projecting,"%")&&HasText(projecting,"Open SoundMap"),
            "active placement progress keeps its measured local amount and allowed viewer");

        var stages=new[]{MapSetupStage.Missing,MapSetupStage.Stale,MapSetupStage.Corrupt,MapSetupStage.Uncertain,
            MapSetupStage.Failed,MapSetupStage.Interrupted};
        var actions=new[]{MapSetupAction.Build,MapSetupAction.Rebuild,MapSetupAction.Rebuild,MapSetupAction.Retry,
            MapSetupAction.Retry,MapSetupAction.Resume};
        var requests=new[]{MenuAction.BuildMap,MenuAction.RebuildMap,MenuAction.RebuildMap,MenuAction.RetryMap,
            MenuAction.RetryMap,MenuAction.ResumeMap};
        for(int i=0;i<stages.Length;i++){
            var status=new MapSetupStatus(stages[i],"Worker detail");
            menu.SetMapSetupStatus(status);
            var frame=menu.BuildMonolithFrame(3440,1440,audio);
            Check(status.Action==actions[i]&&!status.IsReady&&HasText(frame,"Worker detail")&&HasText(frame,"Open SoundMap")&&
                !HasText(frame,"Acoustic Quality")&&!HasText(frame,"APPLY CHANGES")&&!HasText(frame,"START RECORDING"),
                "non-ready map report offers passive SoundMap alongside its own action and withholds settings and recording");
            var button=Region(frame,HitRegionKind.MapSetupAction,AcousticMenuModel.ApplyRow,(int)actions[i]);
            if(i==0)Check(HasText(frame,"Acoustic map required")&&button.AccessibleName=="Build acoustic map"&&
                HasText(frame,"Build acoustic map"),"missing map uses the required heading and labeled build action");
            if(i==1||i==2)Check(HasText(frame,"Acoustic map needs rebuilding")&&button.AccessibleName=="Rebuild acoustic map"&&
                HasText(frame,"Rebuild acoustic map"),"stale and corrupt maps name the rebuild action");
            Check(Click(menu,button)==requests[i]&&menu.Visible,"setup pointer emits the correct request without inferring success");
            Check(menu.Handle(MenuInput.Accept)==requests[i]&&Object.ReferenceEquals(menu.Pending,original),
                "setup keyboard emits the same request without editing preferences");
        }

        menu.SetMapSetupStatus(new MapSetupStatus(MapSetupStage.SavedVerified,"10663 of 10663 eligible resources prepared, 0 pending."));
        var saved=menu.BuildMonolithFrame(1600,1000,audio);
        Check(HasText(saved,"Saved acoustic map verified")&&HasText(saved,"Apply is waiting for live world and renderer verification")&&
            !HasText(saved,"could not be verified")&&!HasText(saved,"APPLY CHANGES")&&menu.Handle(MenuInput.Accept)==MenuAction.RetryMap,
            "saved-map success identifies the separate Apply gate and offers proof-only Retry");
        menu.Close();menu.Open(original);
        Check(HasText(menu.BuildMonolithFrame(1600,1000,audio),"Saved acoustic map verified"),
            "reopening Monolith retains saved-map verification");
        menu.SetMapSetupStatus(new MapSetupStatus(MapSetupStage.Working,"Preparing collision bounds",45));
        var measured=menu.BuildMonolithFrame(1600,1000,audio,.99);
        Check(HasText(measured,"45%")&&HasText(measured,"Building acoustic geometry")&&HasText(measured,"Preparing collision bounds"),
            "the measured percentage, current stage and supplied detail are visible");
        menu.SetMapSetupStatus(new MapSetupStatus(MapSetupStage.Working,"Checking this pass's saved geometry.",100,"Checking saved geometry"));
        var revalidating=menu.BuildMonolithFrame(1600,1000,audio,1);
        Check(HasText(revalidating,"Checking saved geometry")&&HasText(revalidating,"99%")&&
            !HasText(revalidating,"Building acoustic geometry")&&!HasText(revalidating,"100%")&&!HasText(revalidating,"APPLY CHANGES"),
            "saved geometry checking shows a bounded percentage without presenting it as new conversion or readiness");
        var completedCount=new MapSetupStatus(MapSetupStage.Working,progressPercent:100);
        menu.SetMapSetupStatus(completedCount);
        var working=menu.BuildMonolithFrame(1600,1000,audio,1.01);
        DrawCommand progress=null;
        foreach(var command in working.Commands)if(command.Kind==DrawCommandKind.LogoProgress)progress=command;
        Check(!completedCount.IsReady&&progress!=null&&progress.Progress==.99&&HasText(working,"99%")&&
            !HasText(working,"100%")&&!HasText(working,"Acoustic Quality")&&HasText(working,"Open SoundMap"),
            "an inherited 100 percent count is capped at 99 and never opens settings");
        Check(Object.ReferenceEquals(working,menu.BuildMonolithFrame(1600,1000,audio,1.04))&&
            !Object.ReferenceEquals(working,menu.BuildMonolithFrame(1600,1000,audio,1.06)),
            "animated crest uses bounded frame updates");
        menu.SetMapSetupStatus(new MapSetupStatus(MapSetupStage.Working));
        var reduced=menu.BuildMonolithFrame(1600,1000,audio,2,reducedMotion:true);
        foreach(var command in reduced.Commands)if(command.Kind==DrawCommandKind.LogoProgress)progress=command;
        Check(progress!=null&&!progress.Progress.HasValue&&progress.ReducedMotion&&
            HasText(reduced,"Checking map files")&&!HasText(reduced,"%")&&
            Object.ReferenceEquals(reduced,menu.BuildMonolithFrame(1600,1000,audio,3,reducedMotion:true)),
            "unknown progress remains unknown and reduced motion keeps it static");

        var soundMap=Region(reduced,HitRegionKind.Row,AcousticMenuModel.RecordingRow,-1);
        Check(soundMap.AccessibleName=="Open SoundMap"&&Click(menu,soundMap)==MenuAction.OpenSoundMap&&!menu.Visible,
            "pointer opens passive SoundMap and dismisses setup during map work");
        menu.Open(MenuPreferences.Defaults);
        Check(HasText(menu.BuildMonolithFrame(1600,1000,audio),"Preparing acoustic map"),
            "reopening after the SoundMap action keeps the in-progress setup");
        menu.Handle(MenuInput.Right);
        Check(menu.SelectedIndex==AcousticMenuModel.RecordingRow&&menu.Handle(MenuInput.Accept)==MenuAction.OpenSoundMap&&!menu.Visible,
            "setup keyboard and controller actions can reach SoundMap while work continues");
        menu.Open(MenuPreferences.Defaults);

        menu.SetMapSetupStatus(new MapSetupStatus(MapSetupStage.Ready));
        var ready=menu.BuildMonolithFrame(1600,1000,audio);
        Check(HasText(ready,"Acoustic Quality")&&HasText(ready,"OPEN SOUNDMAP")&&
            HasText(ready,"100% — Acoustic map ready")&&menu.SelectedIndex==0,
            "worker acceptance returns to the original Monolith controls");
        menu.Close();
        menu.Open(MenuPreferences.Defaults);
        ready=menu.BuildMonolithFrame(1600,1000,audio);
        Check(HasText(ready,"Acoustic Quality")&&!HasText(ready,"100%"),
            "a cached ready map opens ordinary settings without a new completion notice");
        original=menu.Pending;
        menu.SetMapSetupStatus(new MapSetupStatus(MapSetupStage.Stale));
        Check(Click(menu,Region(ready,HitRegionKind.QualityChoice,0,1))==MenuAction.None&&Object.ReferenceEquals(original,menu.Pending),
            "withdrawn readiness invalidates the previous settings hit map immediately");
        Check(menu.Handle(MenuInput.Back)==MenuAction.Close&&!menu.Visible,"Back closes map setup");
        menu.Open(MenuPreferences.Defaults);
        Check(HasText(menu.BuildMonolithFrame(1600,1000,audio),"Rebuild acoustic map"),"reopening retains the supplied non-ready map state");
        var withoutSoundMap=new AcousticMenuModel();
        withoutSoundMap.Open(MenuPreferences.Defaults);
        withoutSoundMap.SetMapSetupStatus(new MapSetupStatus(MapSetupStage.Missing));
        var withoutViewer=withoutSoundMap.BuildMonolithFrame(1600,1000,audio);
        Check(!HasText(withoutViewer,"Open SoundMap")&&withoutSoundMap.Handle(MenuInput.Accept)==MenuAction.BuildMap,
            "setup without an injected viewer keeps its original action");
        withoutSoundMap.Handle(MenuInput.Right);
        Check(withoutSoundMap.SelectedIndex==AcousticMenuModel.BackRow&&withoutSoundMap.Handle(MenuInput.Accept)==MenuAction.Close,
            "setup without an injected viewer moves directly from the primary action to Close");
    }
    private static void ModelTests()
    {
        var menu=new AcousticMenuModel();Check(!menu.Visible,"initially hidden");
        Check(menu.Handle(MenuInput.Accept)==MenuAction.None&&menu.Pointer(0,0,true,0)==MenuAction.None,"hidden input ignored");
        Check(menu.BuildFrame(1920,1080,null).Commands.Count==0,"hidden menu emits no drawing");
        var defaults=MenuPreferences.Defaults;Check(defaults.Quality=="auto"&&defaults.Acceleration=="auto"&&defaults.Enabled&&defaults.OutputLevel==1&&defaults.EarlyReflections&&!defaults.DiagnosticsOverlay,"reviewed defaults");
        foreach(double bad in new[]{Double.NaN,Double.PositiveInfinity,-.01,1.01}){bool rejected=false;try{new MenuPreferences("auto","cpu",outputLevel:bad);}catch(ArgumentException){rejected=true;}Check(rejected,"invalid level rejected");}
        menu.Open(defaults);Check(menu.Visible&&!menu.Dirty,"open copies baseline");
        menu.Handle(MenuInput.Left);Check(menu.Pending.Quality=="auto","quality slider clamps lower end");
        for(int i=0;i<4;i++)menu.Handle(MenuInput.Right);Check(menu.Pending.Quality=="max","all five real quality positions accessible");
        menu.Handle(MenuInput.Right);Check(menu.Pending.Quality=="max","quality slider clamps upper end");
        menu.Handle(MenuInput.Accept);Check(menu.Pending.Quality=="auto","Enter cycles quality");
        menu.Handle(MenuInput.Right);menu.Handle(MenuInput.Right);menu.Handle(MenuInput.Right);
        Select(menu,1);menu.Handle(MenuInput.Right);menu.Handle(MenuInput.Right);
        Check(menu.Pending.Quality=="quality"&&menu.Pending.Acceleration=="gpu","quality and GPU independent");
        Select(menu,2);menu.Handle(MenuInput.Accept);Check(!menu.Pending.Enabled,"owned output toggle");
        Select(menu,3);for(int i=0;i<5;i++)menu.Handle(MenuInput.Left);Check(Math.Abs(menu.Pending.OutputLevel-.75)<1e-12,"level steps by five percent");
        for(int i=0;i<40;i++)menu.Handle(MenuInput.Right);Check(menu.Pending.OutputLevel==1,"level never boosts beyond profile");
        Select(menu,4);menu.Handle(MenuInput.Accept);Check(!menu.Pending.EarlyReflections,"early processing toggle");
        Select(menu,5);menu.Handle(MenuInput.Accept);Check(menu.Pending.AirflowEnabled,"airflow comparison toggles on");
        menu.Handle(MenuInput.Left);Check(menu.Pending.AirflowLevel==.3,"airflow level adjusts without changing engine output");
        menu.Handle(MenuInput.Accept);Check(!menu.Pending.AirflowEnabled&&menu.Pending.AirflowLevel==.3,"airflow off retains selected restrained level");
        Select(menu,7);menu.Handle(MenuInput.Accept);Check(menu.Pending.SoundMapVisible,"SoundMap visibility is a real preference");
        Select(menu,8);menu.Handle(MenuInput.Accept);Check(menu.Pending.IntegrationMode=="experimental-additive","integration mode accurately selects additive playback");
        Select(menu,AcousticMenuModel.MenuKeyRow);Check(menu.Pending.MenuToggleKey=="F10","default menu key remains F10");
        menu.Handle(MenuInput.Left);Check(menu.Pending.MenuToggleKey=="F9","menu key can be changed without saving immediately");
        Select(menu,6);menu.Handle(MenuInput.Accept);Check(menu.Pending.DiagnosticsOverlay,"diagnostics preference changes");
        Select(menu,AcousticMenuModel.ApplyRow);Check(menu.Handle(MenuInput.Accept)==MenuAction.Apply,"Apply requests persistence, not an engine launch");
        var submitted=menu.Pending;menu.Acknowledge(submitted,"Saved; awaiting engine report");Check(!menu.Dirty,"save acknowledgment updates baseline");
        Select(menu,3);menu.Handle(MenuInput.Left);var newer=menu.Pending;menu.Acknowledge(submitted,"Earlier save finished");Check(menu.Pending.Same(newer)&&menu.Dirty,"old save acknowledgement cannot erase newer edits");
        Check(menu.Notice=="Previous preferences saved; current edits remain pending.","save notice cannot claim newer edits were saved");
        Select(menu,AcousticMenuModel.ResetRow);menu.Handle(MenuInput.Accept);Check(menu.Pending.Same(MenuPreferences.Defaults),"Reset Defaults prepares genuine defaults");
        Check(menu.Handle(MenuInput.Back)==MenuAction.Close&&!menu.Visible,"Back closes and releases model focus");
        Check(menu.Pending.Same(submitted),"unapplied defaults are discarded on Back");
        menu.Open(defaults,false);Select(menu,AcousticMenuModel.ApplyRow);Check(menu.Handle(MenuInput.Accept)==MenuAction.None&&menu.NoticeIsError,"unavailable storage cannot claim Apply");
        menu.SetWritable(true);Check(menu.Handle(MenuInput.Accept)==MenuAction.Apply,"service readiness restores Apply");
        menu.Open(defaults.With(quality:"max"),false);Select(menu,AcousticMenuModel.ResetRow);
        Check(menu.Handle(MenuInput.Accept)==MenuAction.None&&menu.Pending.Quality=="max"&&menu.NoticeIsError,"unavailable reset cannot change or save preferences");
        Check(HasText(menu.BuildFrame(1920,1080,null),"RESET UNAVAILABLE"),"unavailable recovery action is visibly disabled");
        menu.SetResetAvailable(true);Check(menu.Handle(MenuInput.Accept)==MenuAction.Reset&&menu.Pending.Same(defaults)&&!menu.CanApply,"bounded malformed-file recovery requests separate service action");
        menu.Close();Check(menu.Handle(MenuInput.Down)==MenuAction.None,"closed keyboard stays inactive");
        menu.Open(defaults);Select(menu,AcousticMenuModel.RecordingRow);
        Check(menu.Handle(MenuInput.Accept)==MenuAction.None&&menu.NoticeIsError,"missing recorder cannot request capture");
        menu.SetRecording(true,false,false,"Ready");
        Check(menu.Handle(MenuInput.Accept)==MenuAction.StartRecording&&!menu.Dirty,"recording is explicit and separate from preferences");
        Check(HasText(menu.BuildFrame(1920,1080,null),"START RECORDING"),"record start action is visible");
        menu.SetRecording(true,true,true,"Pending");
        Check(menu.Handle(MenuInput.Accept)==MenuAction.None,"pending recorder command cannot be repeated");
        menu.SetRecording(true,true,false,"Recording");
        Check(menu.Handle(MenuInput.Accept)==MenuAction.StopRecording,"recording stop is a distinct explicit action");
        Check(HasText(menu.BuildFrame(1920,1080,null),"STOP RECORDING"),"record stop action is visible");
        var saved=menu.Pending.With();
        menu.SetAudioTestRecording(false,false,false,"Telemetry and playback acceptance required");
        Check(menu.AudioTestRecordingMode&&HasText(menu.BuildFrame(1920,1080,null),"RECORD AUDIO TEST"),"locked production audio test keeps an identifiable action label");
        Check(menu.Handle(MenuInput.Accept)==MenuAction.None&&menu.NoticeIsError,"locked production audio test cannot dispatch a recording");
        menu.SetAudioTestRecording(true,false,false,"Ready after qualified host session and explicit approval");
        Check(menu.Handle(MenuInput.Accept)==MenuAction.StartAudioTest,"explicit audio test intent is distinct from SoundMap recording");
        menu.SetAudioTestRecording(true,true,true,"Pending");
        Check(menu.Handle(MenuInput.Accept)==MenuAction.None,"pending audio test action cannot repeat");
        menu.SetAudioTestRecording(true,true,false,"Recording");
        Check(HasText(menu.BuildFrame(1920,1080,null),"STOP AUDIO TEST")&&menu.Handle(MenuInput.Accept)==MenuAction.StopAudioTest,"production stop is explicit and mode specific");
        Check(menu.Pending.Same(saved),"recording intent never changes stored acoustic preferences");
        menu.SetRecording(true,false,false,"Legacy SoundMap ready");
        Check(!menu.AudioTestRecordingMode&&menu.Handle(MenuInput.Accept)==MenuAction.StartRecording,"SoundMap retains its separate existing action contract");
        menu.Handle(MenuInput.Right);Check(menu.SelectedIndex==AcousticMenuModel.ApplyRow,"four footer buttons wrap correctly");
        menu.Close();
    }
    private static void PointerTests()
    {
        var menu=new AcousticMenuModel();menu.Open(MenuPreferences.Defaults);var frame=menu.BuildFrame(1920,1080,MenuStatus.Unavailable("Host offline"));
        Click(menu,Region(frame,HitRegionKind.QualityChoice,0,4));Check(menu.Pending.Quality=="max","mouse selects Max target");
        Click(menu,Region(frame,HitRegionKind.AccelerationChoice,1,1));Check(menu.Pending.Acceleration=="cpu"&&menu.Pending.Quality=="max","mouse acceleration independent");
        Click(menu,Region(frame,HitRegionKind.Level,3,-1),.25f);Check(menu.Pending.OutputLevel==.25,"mouse output slider reaches actual preference");
        var before=menu.Pending;Click(menu,Region(frame,HitRegionKind.Row,7,-1));Check(menu.Pending.SoundMapVisible!=before.SoundMapVisible,"SoundMap visibility is a real preference");
        before=menu.Pending;Click(menu,Region(frame,HitRegionKind.Row,8,-1));Check(menu.Pending.IntegrationMode!=before.IntegrationMode,"integration selector distinguishes additive from GTA fallback");
        Click(menu,Region(frame,HitRegionKind.MenuKeyChoice,AcousticMenuModel.MenuKeyRow,1));Check(menu.Pending.MenuToggleKey=="F7","mouse key choice selects F7 without stealing gameplay/reserved keys");
        Check(Click(menu,Region(frame,HitRegionKind.Row,AcousticMenuModel.ApplyRow,-1))==MenuAction.Apply,"mouse Apply dispatches action");
        int selected=menu.SelectedIndex;menu.Pointer(1,1,false,1);Check(menu.SelectedIndex!=selected,"wheel navigates bounded selection");
        menu.BuildFrame(800,600,null);frame=menu.BuildFrame(3440,1440,null);
        Click(menu,Region(frame,HitRegionKind.QualityChoice,0,2));Check(menu.Pending.Quality=="balanced","hit regions rebuild after resize");
        var fixedPointer=Region(frame,HitRegionKind.Row,4,-1);float px=fixedPointer.X+5,py=fixedPointer.Y+5;
        menu.Pointer(px,py,false,0);Select(menu,0);menu.Pointer(px,py,false,0);Check(menu.SelectedIndex==0,"stationary mouse does not override keyboard focus");
    }
    private static MenuStatus CpuFallback()
    {return MenuStatus.Measured("quality","quality","gpu","cpu","Illustrative supported GPU","GPU deadline exceeded",32,0,"Controlled fixture status; no live session",true,.6,false);}
    private static void StatusAndLayoutTests()
    {
        var menu=new AcousticMenuModel();menu.Open(MenuPreferences.Defaults.With(quality:"max",acceleration:"gpu"));
        var unavailable=menu.BuildFrame(1920,1080,MenuStatus.Unavailable("Host offline"));
        Check(HasText(unavailable,"backend unavailable"),"selection does not invent active GPU");
        Check(!MenuStatus.Measured("max","max","gpu","gpu","GPU","",64,0,"").Available,"zero dispatch proof cannot establish GPU");
        Check(!MenuStatus.Measured("max","max","gpu","gpu","GPU","",32,4,"").Available,"inconsistent active quality budget rejected");
        Check(!MenuStatus.Measured("performance","performance","cpu","cpu","CPU","",12,0,"",true,Double.NaN,true).Available,"invalid measured audio level rejected");
        Check(HasText(unavailable,"Active audio state unavailable"),"missing measurements cannot invent active audio preferences");
        menu.Handle(MenuInput.Right);var fallback=menu.BuildFrame(1920,1080,CpuFallback());
        Check(HasText(fallback,"CPU")&&HasText(fallback,"GPU deadline exceeded"),"actual fallback remains visible while edits are pending");
        Check(HasText(fallback,"Active: On / 60% / early Off")&&menu.Pending.OutputLevel==1&&menu.Pending.EarlyReflections,"active audio is distinct from pending preferences");
        Check(HasText(fallback,"experimental")&&HasText(fallback,"higher processing cost"),"high tiers disclose processing cost without implying a gameplay time cap");
        var stock=menu.BuildFrame(1920,1080,MenuStatus.StockFallback());Check(HasText(stock,"Stock audio active")&&!HasText(stock,"backend unavailable"),"intentional stock mode has a truthful, non-error heading");
        bool goldTitle=false;foreach(var c in fallback.Commands)if(c.Text=="RichAudio"&&c.Argb==unchecked((int)0xFFD4AF37))goldTitle=true;
        Check(goldTitle,"actual heading command uses metallic gold accent");
        foreach(int[] size in new[]{new[]{800,600},new[]{1280,720},new[]{1920,1080},new[]{3440,1440},new[]{3840,2160}}){
            var frame=menu.BuildFrame(size[0],size[1],CpuFallback());
            Check(frame.Commands.Count<=256&&frame.Regions.Count<=64,"bounded drawing/input frame");
            bool anchored=false;float sidebarPixels=AcousticMenuModel.SidebarWidth*AcousticMenuModel.SidebarScale(size[0],size[1]);
            foreach(var shape in frame.Commands)if(shape.Kind==DrawCommandKind.Rectangle&&
                shape.X==0&&shape.Y==0&&Math.Abs(shape.Width-sidebarPixels)<.01f&&
                Math.Abs(shape.Height-size[1])<.01f)anchored=true;
            Check(anchored,"settings sidebar starts at the left edge and fills the viewport vertically");
            foreach(var c in frame.Commands){Check(c.X>=0&&c.Y>=0&&c.X<size[0]&&c.Y<size[1],"command origin inside viewport");
                if(c.Kind==DrawCommandKind.Rectangle)Check(c.X+c.Width<=size[0]+1&&c.Y+c.Height<=size[1]+1,"rectangle inside viewport");}
            foreach(var hit in frame.Regions)Check(hit.X>=0&&hit.Y>=0&&hit.X+hit.Width<=size[0]&&hit.Y+hit.Height<=size[1],"pointer bounds inside viewport");
        }
        menu.Close();var diagnostic=menu.BuildDiagnosticFrame(1920,1080,MenuStatus.Unavailable("No host"));
        Check(diagnostic.Regions.Count==0&&HasText(diagnostic,"unavailable"),"optional diagnostics never captures hidden gameplay input");
    }
    private static void Draw(MenuFrame frame,int width,int height,string output)
    {
        using(var image=new Bitmap(width,height,PixelFormat.Format32bppArgb))using(var g=Graphics.FromImage(image)){
            g.Clear(Color.FromArgb(15,23,30));g.TextRenderingHint=TextRenderingHint.AntiAliasGridFit;g.SmoothingMode=SmoothingMode.AntiAlias;
            foreach(var c in frame.Commands){using(var brush=new SolidBrush(Color.FromArgb(c.Argb))){
                if(c.Kind==DrawCommandKind.Rectangle)g.FillRectangle(brush,c.X,c.Y,c.Width,c.Height);
                else using(var font=new Font("Arial",c.FontSize,FontStyle.Regular,GraphicsUnit.Pixel)){
                    g.DrawString(c.Text,font,brush,c.X,c.Y,StringFormat.GenericTypographic);
                    if(c.Bold)g.DrawString(c.Text,font,brush,c.X+c.FontSize*.018f,c.Y,StringFormat.GenericTypographic);
                }
            }}
            using(var font=new Font("Arial",Math.Max(12,height/90f),FontStyle.Regular,GraphicsUnit.Pixel))using(var brush=new SolidBrush(Color.FromArgb(150,170,185)))
                g.DrawString("CONTROLLED DRAW-COMMAND PREVIEW\nIllustrative status. No GTA execution or compatibility claim.",font,brush,width*.58f,height*.08f);
            image.Save(output,ImageFormat.Png);
        }
    }
    private static void Previews(string root,string destination)
    {
        string prefix=Path.GetFullPath(Path.Combine(root,".local"))+Path.DirectorySeparatorChar,dest=Path.GetFullPath(destination);
        Check(dest.StartsWith(prefix,StringComparison.OrdinalIgnoreCase),"private preview destination");
        for(var d=new DirectoryInfo(dest);d!=null;d=d.Parent)if(d.Exists&&(d.Attributes&FileAttributes.ReparsePoint)!=0)throw new IOException("Linked preview output rejected");
        if(File.Exists(dest)||Directory.Exists(dest))throw new IOException("Fresh preview output required");Directory.CreateDirectory(dest);
        var menu=new AcousticMenuModel();menu.Open(MenuPreferences.Defaults);
        for(int i=0;i<3;i++)menu.Handle(MenuInput.Right);menu.Handle(MenuInput.Down);menu.Handle(MenuInput.Right);menu.Handle(MenuInput.Right);
        Select(menu,3);for(int i=0;i<5;i++)menu.Handle(MenuInput.Left);Select(menu,0);
        foreach(int[] size in new[]{new[]{800,600},new[]{1280,720},new[]{1920,1080},new[]{3440,1440}}){
            var frame=menu.BuildFrame(size[0],size[1],CpuFallback());Draw(frame,size[0],size[1],Path.Combine(dest,"richaudio-menu-"+size[0]+"x"+size[1]+".png"));}
        var unavailable=menu.BuildFrame(1920,1080,MenuStatus.Unavailable("Host offline. Saved settings apply at configured startup."));
        Draw(unavailable,1920,1080,Path.Combine(dest,"richaudio-menu-unavailable.png"));
        var original=menu.BuildFrame(1920,1080,CpuFallback());
        var transition=new MenuTransition();transition.SetOpen(true,0);
        foreach(int time in new[]{55,110,165,220})Draw(MenuTransition.Present(original,transition.Sample(time),1920,1080),1920,1080,Path.Combine(dest,"richaudio-opening-"+time+"ms.png"));
        Draw(MenuTransition.Present(original,transition.Sample(220),1920,1080,180,410,true),
            1920,1080,Path.Combine(dest,"richaudio-sidebar-cursor.png"));
        transition.SetOpen(false,220);foreach(int time in new[]{275,330,385,440})Draw(MenuTransition.Present(original,transition.Sample(time),1920,1080),1920,1080,Path.Combine(dest,"richaudio-closing-"+(time-220)+"ms.png"));
        // Keep the pinned PR94 previews above, and also render the adapter's
        // actual 260 ms timing without changing its imported presentation.
        var runtime=new MenuTransition(260);runtime.SetOpen(true,0);
        Draw(MenuTransition.Present(original,runtime.Sample(130),1920,1080),1920,1080,Path.Combine(dest,"richaudio-runtime260-half.png"));
        var level=Region(original,HitRegionKind.Level,3,-1);
        Draw(MenuTransition.Present(original,runtime.Sample(260),1920,1080,
            level.X+level.Width*(float)menu.Pending.OutputLevel,level.Y+level.Height*.5f,true),
            1920,1080,Path.Combine(dest,"richaudio-runtime260-cursor.png"));
        var wide=menu.BuildFrame(3440,1440,CpuFallback());
        Draw(MenuTransition.Present(wide,runtime.Sample(260),3440,1440),3440,1440,Path.Combine(dest,"richaudio-runtime260-ultrawide.png"));
        runtime.SetOpen(false,260);Check(MenuTransition.Present(original,runtime.Sample(520),1920,1080,180,410,true).Commands.Count==0,
            "actual adapter duration removes all cursor and drawing commands after close");
        var stock=menu.BuildFrame(1920,1080,MenuStatus.StockFallback());Draw(stock,1920,1080,Path.Combine(dest,"richaudio-stock-fallback.png"));
        Select(menu,AcousticMenuModel.RecordingRow);
        menu.SetAudioTestRecording(false,false,false,"Locked until an approved vehicle playback test passes.");
        Draw(menu.BuildFrame(1920,1080,MenuStatus.StockFallback()),1920,1080,Path.Combine(dest,"richaudio-audio-test-locked.png"));
        var json=new JavaScriptSerializer{MaxJsonLength=262144};File.WriteAllText(Path.Combine(dest,"draw-commands.json"),json.Serialize(original.Commands));
        File.WriteAllText(Path.Combine(dest,"result.json"),json.Serialize(new Dictionary<string,object>{{"schemaVersion",1},{"checks",assertions},
            {"provenance","Software preview of actual menu drawing commands and illustrative status. Not an in-game screenshot."},
            {"gameLaunched",false},{"audioEndpointOpened",false},{"visibleWindowOpened",false},{"drawCommands",original.Commands.Count},
            {"hitRegions",original.Regions.Count},{"goldArgb","D4AF37"},{"resolutions",new[]{"800x600","1280x720","1920x1080","3440x1440"}}}));
        Console.WriteLine("PRIVATE controlled menu previews: "+dest);
    }
    public static int Main(string[] args)
    {
        try{
            if(args.Length!=2)throw new ArgumentException("Repository root and fresh private preview output required");
            ModelTests();PointerTests();StatusAndLayoutTests();MonolithTests();MapSetupTests();
            assertions+=TestMenuTransition.Run();
#if MENU_INPUT_TESTS
            assertions+=TestMenuInputRouter.Run();
#endif
#if MENU_STATUS_TESTS
            assertions+=TestHostMenuStatus.Run();
#endif
            Previews(args[0],args[1]);Console.WriteLine("PASS: "+assertions+" menu model, input, status and drawing checks; no game, endpoint or visible window.");return 0;
        }catch(Exception e){Console.Error.WriteLine(e);return 1;}
    }
}
