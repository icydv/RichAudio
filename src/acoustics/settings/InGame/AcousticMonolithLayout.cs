using System;
using System.Collections.Generic;
using System.Globalization;

namespace RichAudio.Settings.InGame
{
    public sealed partial class AcousticMenuModel
    {
        private const int Face=unchecked((int)0xFF141B20),Ink=unchecked((int)0xFFF0EEE6),Secondary=unchecked((int)0xFFA0AAA9),
            Faint=unchecked((int)0xFF6E7C7D),Rule=unchecked((int)0xFF323D41),Accent=unchecked((int)0xFFD9DFD1);
        private int page;private float scroll;
        private static readonly float[] PlaybackY={448,571,704,837,1003,1099,1195,1318};
        private static readonly float[] PlaybackHeight={96,101,76,137,76,76,94,102};
        private static readonly string[] ControlNames={"Acoustic Quality","Acoustic Acceleration","RichAudio output","Output Level","Early Reflections","Airflow","Diagnostics Overlay","SoundMap viewer","Audio integration","Open menu key","APPLY CHANGES","RESET DEFAULTS","BACK","Recording"};
        private sealed class MonolithPainter
        {
            internal readonly List<DrawCommand> Commands=new List<DrawCommand>(160);
            internal readonly List<HitRegion> Hits=new List<HitRegion>(36);
            private readonly MonolithViewport view;
            internal MonolithPainter(int width,int height){view=new MonolithViewport(width,height);}
            internal void Shape(DrawCommandKind kind,float x,float y,float w,float h,int color,float radius=0,float value=0,string name=null)
            {Commands.Add(new DrawCommand(kind,x,y,w,h,color,name,radius:radius,value:value));}
            internal void ProgressLogo(float x,float y,float w,float h,double? progress,bool reducedMotion,double animationSeconds)
            {Commands.Add(new DrawCommand(DrawCommandKind.LogoProgress,x,y,w,h,Ink,progress:progress,
                reducedMotion:reducedMotion,animationSeconds:animationSeconds));}
            internal void Text(string value,float x,float y,float size,int color,bool bold=false,string font="UI",float tracking=0,string align="left",float width=0,float height=0)
            {Commands.Add(new DrawCommand(DrawCommandKind.Text,x,y,width,height,color,value,size,bold,font,tracking,align));}
            internal void Hit(HitRegionKind kind,int row,int value,float x,float y,float w,float h,bool content=false,string actionName=null)
            {
                if(content){float bottom=Math.Min(774,y+h);y=Math.Max(432,y);h=bottom-y;if(h<=0)return;}
                string name=actionName??(kind==HitRegionKind.Category?(value==0?"Acoustics":"Playback"):ControlNames[row]);
                if(kind==HitRegionKind.QualityChoice)name+=": "+MenuPreferences.Qualities[value];
                else if(kind==HitRegionKind.AccelerationChoice)name+=": "+MenuPreferences.Accelerations[value];
                else if(kind==HitRegionKind.MenuKeyChoice)name+=": "+MenuPreferences.MenuToggleKeys[value];
                Hits.Add(new HitRegion(kind,row,value,view.PixelX(x),view.PixelY(y),w*view.Scale,h*view.Scale,name));
            }
            internal void Rule(float x,float y,float w){Shape(DrawCommandKind.Line,x,y,w,0,AcousticMenuModel.Rule);}
            internal void Focus(float x,float y,float w,float h,bool selected)
            {if(selected)Shape(DrawCommandKind.Outline,x-.5f,y-.5f,w+1,h+1,Faint,3);}
            internal void Choice(int row,int index,float x,float y,float w,string label,bool selected,HitRegionKind kind,bool focus)
            {
                Shape(selected?DrawCommandKind.RoundedRectangle:DrawCommandKind.Outline,x,y,w,52,selected?Ink:AcousticMenuModel.Rule,3);
                Text(label,x+22,y+15,21,selected?Face:Secondary,selected);
                if(selected)Shape(DrawCommandKind.Icon,x+w-45,y+15,21,21,Face,name:"check");
                Focus(x,y,w,52,focus);Hit(kind,row,index,x,y,w,52,row>=2);
            }
            internal void Toggle(int row,float y,string name,string detail,bool enabled,bool focused)
            {
                Text(name,537,y,23,Ink);Text(detail,537,y+34,18,Secondary);
                Shape(DrawCommandKind.RoundedRectangle,1294,y+9,55,29,enabled?Accent:unchecked((int)0xFF425054),14.5f);
                Shape(DrawCommandKind.RoundedRectangle,1294+(enabled?29:5),y+14,19,19,enabled?unchecked((int)0xFF202A2C):unchecked((int)0xFFBAC3BF),9.5f);
                Focus(1291,y+6,61,35,focused);Hit(HitRegionKind.Row,row,-1,537,y-5,812,76,true);
            }
        }
        private MenuPreferences cachedPending;private MenuStatus cachedStatus;
        private int cachedSelection=-1,cachedPage=-1,cachedWidth,cachedHeight;
        private bool cachedWritable,cachedReset,cachedRecord,cachedActive,cachedRecordPending,cachedAudioTest;
        private string cachedNotice,cachedRecordingDetail;private bool cachedError;
        private static bool SameStatus(MenuStatus a,MenuStatus b)
        {return a!=null&&b!=null&&a.Available==b.Available&&a.StockAudioActive==b.StockAudioActive&&a.NativeAudioOnly==b.NativeAudioOnly&&
            a.ActiveQuality==b.ActiveQuality&&a.ActiveAcceleration==b.ActiveAcceleration&&a.Device==b.Device&&a.Detail==b.Detail&&
            a.FallbackReason==b.FallbackReason&&a.PathBudget==b.PathBudget&&a.ActiveOutputEnabled==b.ActiveOutputEnabled&&
            a.ActiveOutputLevel==b.ActiveOutputLevel&&a.ActiveEarlyReflections==b.ActiveEarlyReflections&&
            a.WorldDetail==b.WorldDetail&&a.SettingsDetail==b.SettingsDetail&&
            a.PlaybackState==b.PlaybackState&&a.PlaybackDetail==b.PlaybackDetail;}
        private static string PlaybackLabel(MenuStatus status)
        {return status.PlaybackState==MenuPlaybackState.Preparing?"PREPARING":"NATIVE FALLBACK";}
        private void SelectPageForRow()
        {
            if(SelectedIndex<2){if(page!=0){page=0;scroll=0;}}
            else if(SelectedIndex<MenuKeyRow+1)
            {
                if(page!=1){page=1;scroll=0;}
                int n=SelectedIndex-2;float top=PlaybackY[n],bottom=top+PlaybackHeight[n];
                if(top-scroll<440)scroll=top-440;
                if(bottom-scroll>770)scroll=bottom-770;
                scroll=Math.Max(0,Math.Min(650,scroll));
            }
        }
        public MenuFrame BuildMonolithFrame(int width,int height,MenuStatus status)
        {return BuildMonolithFrame(width,height,status,0);}

        public MenuFrame BuildMonolithFrame(int width,int height,MenuStatus status,double animationSeconds,bool reducedMotion=false)
        {
            if(!Visible)return new MenuFrame(new DrawCommand[0],new HitRegion[0]);
            status=status??MenuStatus.Unavailable("No host status received");
            if (viewingSoundSources) return BuildSoundSourcesFrame(width, height, status);
            if(MapSetupBlocksControls)return BuildMapSetupFrame(width,height,status,animationSeconds,reducedMotion);
            SelectPageForRow();
            if(lastFrame!=null&&lastFrame.Monolith&&width==cachedWidth&&height==cachedHeight&&SelectedIndex==cachedSelection&&page==cachedPage&&
                Object.ReferenceEquals(Pending,cachedPending)&&SameStatus(status,cachedStatus)&&CanApply==cachedWritable&&ResetAvailable==cachedReset&&
                RecordingAvailable==cachedRecord&&RecordingActive==cachedActive&&RecordingPending==cachedRecordPending&&AudioTestRecordingMode==cachedAudioTest&&
                Notice==cachedNotice&&NoticeIsError==cachedError&&RecordingDetail==cachedRecordingDetail)return lastFrame;
            var p=new MonolithPainter(width,height);
            p.Shape(DrawCommandKind.Surface,205,187,1190,650,Face,6);
            p.Shape(DrawCommandKind.Logo,250,224,265,265*184f/1320,Ink);
            p.Text("SOUND SETTINGS",550,238,16,Faint,font:"Mono",tracking:2.3f);
            DrawGameSetupShortcut(p, 780, 228);
            p.Text(PlaybackLabel(status),1350,238,16,Faint,font:"Mono",tracking:1.2f,align:"right");
            if(!status.NativeAudioOnly&&!String.IsNullOrEmpty(status.PlaybackDetail))
                p.Text(status.PlaybackDetail,800,263,14,Secondary,width:550,height:20);
            p.Rule(205,291,1190);p.Shape(DrawCommandKind.Line,489,291,0,490,Rule);
            p.Text("CONTROL",251,329,15,Faint,font:"Mono",tracking:2.4f);
            string[] categories={"Acoustics","Playback"};
            for(int i=0;i<categories.Length;i++)
            {
                float y=375+i*64;
                if(page==i){p.Shape(DrawCommandKind.RoundedRectangle,232,y-13,235,51,unchecked((int)0xFF263036),3);p.Shape(DrawCommandKind.Line,232,y-13,0,51,Ink,value:3);}
                p.Text(categories[i],253,y,22,page==i?Ink:Secondary,page==i);
                if(page==i)p.Shape(DrawCommandKind.Icon,429,y,19,19,Ink,name:"chevron");
                p.Hit(HitRegionKind.Category,i==0?0:2,i,232,y-13,235,51);
            }
            if (gameSetup != null)
                DrawSoundSourcesControl(p, SoundSourcesRow, "Sound sources", 232, 476, 235);
            p.Text("ENGINE STATUS",253,663,14,Faint,font:"Mono",tracking:1.1f);
            string active=status.NativeAudioOnly?"GTA native audio only":status.StockAudioActive?"Stock audio active":status.Available?Title(status.ActiveQuality):"Unavailable";
            p.Text(active,253,691,status.NativeAudioOnly?20:26,Ink);
            p.Text(status.NativeAudioOnly?"0 vehicles / 0 paths/source":status.Available?status.ActiveAcceleration.ToUpperInvariant()+" / cap "+status.PathBudget+" paths/source":status.StockAudioActive?"RichAudio stopped":"Quality / backend unavailable",253,726,17,Secondary,width:214,height:40);
            string detail=status.NativeAudioOnly?(String.IsNullOrEmpty(status.FallbackReason)?"GTA keeps its original vehicle sounds.":status.FallbackReason):
                !String.IsNullOrEmpty(status.FallbackReason)?"Fallback: "+status.FallbackReason:!String.IsNullOrEmpty(status.WorldDetail)?status.WorldDetail:status.Detail;
            if(HasX80Commands){
                p.Text(x80QualificationState,253,500,15,Secondary,width:210,height:65);
                DrawX80Command(p,PrepareX80Row,"Prepare X80 output",245,567,218);
                DrawX80Command(p,WithdrawX80Row,"Withdraw X80 output",245,606,218);
            }
            else if(String.IsNullOrEmpty(status.SettingsDetail))p.Text(detail,253,515,16,Secondary,width:210,height:120);
            else{
                p.Text(status.SettingsDetail,253,515,15,Ink,width:210,height:54);
                p.Text(detail,253,573,15,Secondary,width:210,height:65);
            }
            if(status.Available&&!String.IsNullOrEmpty(status.Device))p.Text(status.Device,253,643,13,Faint,width:210,height:16);
            string context=SelectedIndex==RecordingRow&&!openSoundMapAvailable&&!String.IsNullOrEmpty(RecordingDetail)?RecordingDetail:Notice;
            if(page==0)
            {
                p.Text("Acoustics",535,330,48,Ink);p.Text(String.IsNullOrEmpty(context)?"Quality and acoustic computation.":context,537,390,String.IsNullOrEmpty(context)?21:18,NoticeIsError?Accent:Secondary,width:812,height:44);
                p.Text("Acoustic Quality",537,448,20,Secondary);
                p.Hit(HitRegionKind.Row,0,-1,537,442,812,91);
                string[] names={"Auto","Performance","Balanced","Quality","Max"};float[] widths={126,204,174,144,124};
                string[] caps={"ADAPTIVE CAP","cap 12","cap 16","cap 32*","cap 64*"};
                float x=537;for(int i=0;i<5;i++){p.Choice(0,i,x,481,widths[i],names[i],Pending.Quality==MenuPreferences.Qualities[i],HitRegionKind.QualityChoice,SelectedIndex==0&&Pending.Quality==MenuPreferences.Qualities[i]);p.Text(caps[i],x+22,548,14,Faint,font:"Mono");x+=widths[i]+10;}
                p.Text("Acoustic Acceleration",537,585,23,Ink);
                p.Hit(HitRegionKind.Row,1,-1,537,580,812,95);
                string[] backends={"Auto","CPU","GPU"};for(int i=0;i<3;i++)p.Choice(1,i,537+i*254,623,i==2?304:244,backends[i],Pending.Acceleration==MenuPreferences.Accelerations[i],HitRegionKind.AccelerationChoice,SelectedIndex==1&&Pending.Acceleration==MenuPreferences.Accelerations[i]);
                p.Rule(537,705,812);p.Text("Caps per source, including direct. * 32 / 64 experimental.",537,727,18,Secondary);
                p.Text("GPU falls back to CPU when unavailable or late.",537,754,16,Faint);
            }
            else
            {
                p.Text("Playback",535,330,48,Ink);p.Text(String.IsNullOrEmpty(context)?"Owned output and existing playback preferences.":context,537,390,String.IsNullOrEmpty(context)?21:18,NoticeIsError?Accent:Secondary,width:812,height:44);
                p.Shape(DrawCommandKind.Clip,531,432,825,342,0);
                p.Toggle(2,448-scroll,"RichAudio output","On / Muted",Pending.Enabled,SelectedIndex==2);
                float levelY=571-scroll;
                p.Text("Output Level",537,levelY,23,Ink);p.Text(((int)Math.Round(Pending.OutputLevel*100)).ToString(CultureInfo.InvariantCulture),1290,levelY-4,30,Ink,align:"right");p.Text("%",1300,levelY+7,18,Faint);
                p.Shape(DrawCommandKind.Slider,537,levelY+47,812,3,Ink,value:(float)Pending.OutputLevel);
                p.Text("0%",537,levelY+66,15,Faint,font:"Mono");p.Text("100%",1349,levelY+66,15,Faint,font:"Mono",align:"right");
                p.Focus(532,levelY+35,822,28,SelectedIndex==3);p.Hit(HitRegionKind.Level,3,-1,537,levelY+31,812,34,true);
                p.Rule(537,679-scroll,812);
                p.Toggle(4,704-scroll,"Early Reflections","Valid first- and second-order reflection paths.",Pending.EarlyReflections,SelectedIndex==4);
                float airflowY=837-scroll;
                p.Toggle(5,airflowY,"Airflow","Enter toggles. Left / Right adjusts level.",Pending.AirflowEnabled,SelectedIndex==5);
                p.Text(((int)Math.Round(Pending.AirflowLevel*100)).ToString(CultureInfo.InvariantCulture)+"%",1349,airflowY+70,18,Secondary,align:"right");
                // This remains the existing combined toggle/keyboard-level row.
                p.Text("Level retained while off",537,airflowY+92,15,Faint,font:"Mono");
                p.Toggle(6,1003-scroll,"Diagnostics Overlay","On / Off",Pending.DiagnosticsOverlay,SelectedIndex==6);
                p.Toggle(7,1099-scroll,openSoundMapAvailable?"SoundMap preference":"SoundMap viewer",
                    openSoundMapAvailable?"Saved visibility for compatible profiles.":"Visible / Hidden",Pending.SoundMapVisible,SelectedIndex==7);
                float integrationY=1195-scroll;
                p.Text("Audio integration",537,integrationY,23,Ink);p.Text(Pending.IntegrationMode=="stock-fallback"?"GTA stock fallback":"Additive (experimental)",537,integrationY+34,21,Secondary);
                p.Text("Native replacement is unavailable.",537,integrationY+67,17,Faint);p.Focus(532,integrationY-6,822,94,SelectedIndex==8);p.Hit(HitRegionKind.Row,8,-1,537,integrationY-5,812,94,true);
                float keyY=1318-scroll;p.Text("Open menu key",537,keyY,23,Ink);
                for(int i=0;i<MenuPreferences.MenuToggleKeys.Length;i++)p.Choice(MenuKeyRow,i,537+i*164.4f,keyY+40,154.4f,MenuPreferences.MenuToggleKeys[i],Pending.MenuToggleKey==MenuPreferences.MenuToggleKeys[i],HitRegionKind.MenuKeyChoice,SelectedIndex==MenuKeyRow&&Pending.MenuToggleKey==MenuPreferences.MenuToggleKeys[i]);
                p.Shape(DrawCommandKind.Restore,0,0,0,0,0);
                p.Shape(DrawCommandKind.RoundedRectangle,1373,445,2,322,Rule,1);
                p.Shape(DrawCommandKind.RoundedRectangle,1373,445+213*scroll/650,2,109,Faint,1);
            }
            p.Rule(205,781,1190);
            string recording=AudioTestRecordingMode?(RecordingPending?"TEST PENDING":RecordingActive?"STOP AUDIO TEST":"RECORD AUDIO TEST"):(RecordingPending?"REC PENDING":RecordingActive?"STOP RECORDING":"START RECORDING");
            string[] actions={CanApply?"APPLY CHANGES":"APPLY UNAVAILABLE",CanApply||ResetAvailable?"RESET DEFAULTS":"RESET UNAVAILABLE",
                openSoundMapAvailable?"OPEN SOUNDMAP":!AudioTestRecordingMode&&!RecordingAvailable?"REC UNAVAILABLE":recording};
            float[] ax={537,724,947};float[] aw={165,201,275};int[] rows={ApplyRow,ResetRow,RecordingRow};
            for(int i=0;i<3;i++)
            {
                bool locked=i==0&&!CanApply||i==1&&!CanApply&&!ResetAvailable||i==2&&!openSoundMapAvailable&&(!RecordingAvailable||RecordingPending);
                p.Text(actions[i],ax[i],801,18,locked?Faint:Secondary);p.Focus(ax[i]-7,792,aw[i],35,SelectedIndex==rows[i]);p.Hit(HitRegionKind.Row,rows[i],-1,ax[i]-7,789,aw[i],41,actionName:actions[i]);
            }
            p.Shape(DrawCommandKind.Outline,1245,796,39,26,unchecked((int)0xFF536061),3);
            p.Text("ESC",1264.5f,802,13,Secondary,font:"Mono",align:"center");p.Text("Close",1299,801,18,Secondary);
            p.Focus(1240,791,116,36,SelectedIndex==BackRow);p.Hit(HitRegionKind.Row,BackRow,-1,1240,789,116,41);
            if(status.Available&&status.ActiveOutputEnabled.HasValue&&status.ActiveOutputLevel.HasValue&&status.ActiveEarlyReflections.HasValue){
                string rendererSettings="Renderer settings: "+(status.ActiveOutputEnabled.Value?"On":"Muted")+" / "+
                    ((int)Math.Round(status.ActiveOutputLevel.Value*100)).ToString(CultureInfo.InvariantCulture)+"% / early "+(status.ActiveEarlyReflections.Value?"On":"Off");
                if(String.IsNullOrEmpty(context))p.Text(rendererSettings,537,421,14,Faint);
                else p.Text(rendererSettings,253,754,11,Faint,width:214,height:15);
            }
            p.Text(Dirty?"Pending changes":"Preferences saved",253,801,18,Secondary);
            cachedPending=Pending;cachedStatus=status;cachedSelection=SelectedIndex;cachedPage=page;cachedWidth=width;cachedHeight=height;
            cachedWritable=CanApply;cachedReset=ResetAvailable;cachedRecord=RecordingAvailable;cachedActive=RecordingActive;cachedRecordPending=RecordingPending;
            cachedAudioTest=AudioTestRecordingMode;cachedNotice=Notice;cachedError=NoticeIsError;cachedRecordingDetail=RecordingDetail;
            lastFrame=new MenuFrame(p.Commands.ToArray(),p.Hits.ToArray(),true,width,height);return lastFrame;
        }

        private MapSetupStatus cachedMapSetup;
        private MenuStatus cachedMapPlayback;
        private int cachedMapSelection;
        private double cachedMapAnimation;
        private bool cachedMapReducedMotion;

        private MenuFrame BuildMapSetupFrame(int width,int height,MenuStatus status,double animationSeconds,bool reducedMotion)
        {
            bool progressLogo=mapSetup.Stage==MapSetupStage.Checking||mapSetup.Stage==MapSetupStage.Working;
            if(Double.IsNaN(animationSeconds)||Double.IsInfinity(animationSeconds)||animationSeconds<0)
                throw new ArgumentOutOfRangeException("animationSeconds");
            // A steady setup page shares its recorded drawing. Only the
            // progress crest needs new commands between worker snapshots.
            double animation=progressLogo&&!reducedMotion?Math.Floor((animationSeconds%3600)*20)/20:0;
            if(lastFrame!=null&&lastFrame.Monolith&&lastFrame.Width==width&&lastFrame.Height==height&&
                Object.ReferenceEquals(cachedMapSetup,mapSetup)&&cachedMapAnimation==animation&&
                cachedMapPlayback!=null&&cachedMapPlayback.PlaybackState==status.PlaybackState&&cachedMapPlayback.PlaybackDetail==status.PlaybackDetail&&
                cachedMapSelection==SelectedIndex&&cachedMapReducedMotion==reducedMotion)return lastFrame;

            var p=new MonolithPainter(width,height);
            p.Shape(DrawCommandKind.Surface,205,187,1190,650,Face,6);
            bool setupFirst=gameSetup!=null&&gameSetup.CanSetup&&mapSetup.Stage!=MapSetupStage.Working;
            p.Text(setupFirst?"GAME SETUP":"ACOUSTIC MAP",250,238,16,Faint,font:"Mono",tracking:2.3f);
            if (gameSetup != null)
                DrawSoundSourcesControl(p, SoundSourcesRow, "Sound sources", 431, 228, 210);
            p.Text(PlaybackLabel(status),1350,238,16,Faint,font:"Mono",tracking:1.2f,align:"right");
            p.Rule(205,291,1190);
            double? percent=mapSetup.ProgressPercent.HasValue?(double?)Math.Min(99,mapSetup.ProgressPercent.Value):null;
            if(progressLogo)p.ProgressLogo(540,347,520,520*184f/1320,percent/100,reducedMotion,animation);
            else p.Shape(DrawCommandKind.Logo,540,347,520,520*184f/1320,Ink);

            string heading,context;
            switch(mapSetup.Stage){
                case MapSetupStage.Checking:heading="Checking acoustic map";context="Checking map files";break;
                case MapSetupStage.Missing:heading="Acoustic map required";context="Build the local acoustic map to open Sound Settings.";break;
                case MapSetupStage.Stale:heading="Acoustic map needs rebuilding";context="The map belongs to a different version of this installation.";break;
                case MapSetupStage.Corrupt:heading="Acoustic map needs rebuilding";context="The map did not pass its integrity check.";break;
                case MapSetupStage.Uncertain:heading="Acoustic map could not be verified";context="Retry verification to establish which map is available.";break;
                case MapSetupStage.SavedVerified:heading="Saved acoustic map verified";context="Apply is waiting for live world and renderer verification.";break;
                case MapSetupStage.Working:
                    bool hasPhase=!String.IsNullOrEmpty(mapSetup.PhaseLabel);
                    heading=hasPhase?mapSetup.PhaseLabel:"Preparing acoustic map";
                    context=percent.HasValue?Math.Floor(percent.Value).ToString(CultureInfo.InvariantCulture)+(hasPhase?"%":"% — Building acoustic geometry"):
                        hasPhase?null:"Checking map files";
                    break;
                case MapSetupStage.Interrupted:heading="Acoustic map preparation paused";context="Resume from the verified saved progress.";break;
                default:heading="Acoustic map preparation needs attention";context="Retry when you are ready.";break;
            }
            if(setupFirst){
                heading="Set up RichAudio";
                context="Prepare vehicle sounds and the acoustic map from your installation.";
            }
            p.Text(heading,800,467,38,Ink,align:"center");
            if(!String.IsNullOrEmpty(context))p.Text(context,800,523,21,Secondary,align:"center");
            if(!String.IsNullOrEmpty(status.PlaybackDetail)&&!HasX80Commands)
                p.Text(status.PlaybackDetail,420,557,16,Secondary,width:760,height:38);
            if(!setupFirst&&!String.IsNullOrEmpty(mapSetup.Detail))p.Text(mapSetup.Detail,420,601,17,Secondary,width:760,height:80);
            if(HasX80Commands){
                p.Text(x80QualificationState,800,688,17,Secondary,align:"center");
                DrawX80Command(p,PrepareX80Row,"Prepare X80 output",540,720,243);
                DrawX80Command(p,WithdrawX80Row,"Withdraw X80 output",815,720,243);
            }
            p.Rule(205,781,1190);
            DrawGameSetupShortcut(p, 242, 791);
            if(mapSetup.Action!=MapSetupAction.None){
                string action=mapSetup.Action==MapSetupAction.Build?"Build acoustic map":
                    mapSetup.Action==MapSetupAction.Rebuild?"Rebuild acoustic map":
                    mapSetup.Action==MapSetupAction.Retry?"Retry":"Resume";
                p.Text(action,537,801,18,Ink);
                p.Focus(530,792,230,35,SelectedIndex==ApplyRow);
                p.Hit(HitRegionKind.MapSetupAction,ApplyRow,(int)mapSetup.Action,530,789,230,41,actionName:action);
            }
            if(openSoundMapAvailable){
                const string viewer="Open SoundMap";
                p.Text(viewer,947,801,18,Secondary);
                p.Focus(940,792,275,35,SelectedIndex==RecordingRow);
                p.Hit(HitRegionKind.Row,RecordingRow,-1,940,789,275,41,actionName:viewer);
            }
            p.Shape(DrawCommandKind.Outline,1245,796,39,26,unchecked((int)0xFF536061),3);
            p.Text("ESC",1264.5f,802,13,Secondary,font:"Mono",align:"center");
            p.Text("Close",1299,801,18,Secondary);
            p.Focus(1240,791,116,36,SelectedIndex==BackRow);
            p.Hit(HitRegionKind.Row,BackRow,-1,1240,789,116,41);
            cachedMapSetup=mapSetup;cachedMapPlayback=status;cachedMapSelection=SelectedIndex;cachedMapAnimation=animation;cachedMapReducedMotion=reducedMotion;
            lastFrame=new MenuFrame(p.Commands.ToArray(),p.Hits.ToArray(),true,width,height);
            return lastFrame;
        }
        private MenuFrame cachedSoundSourcesFrame;
        private MenuStatus cachedSoundSourcesPlayback;
        private int cachedSourcePage, cachedSoundSourcesSelection;
        private string cachedSoundSourcesNotice;

        private MenuFrame BuildSoundSourcesFrame(int width, int height, MenuStatus status)
        {
            if (lastFrame != null && Object.ReferenceEquals(lastFrame, cachedSoundSourcesFrame) &&
                lastFrame.Width == width && lastFrame.Height == height && sourcePage == cachedSourcePage &&
                SelectedIndex == cachedSoundSourcesSelection && Notice == cachedSoundSourcesNotice &&
                status.PlaybackState == cachedSoundSourcesPlayback.PlaybackState &&
                status.PlaybackDetail == cachedSoundSourcesPlayback.PlaybackDetail)
                return lastFrame;

            var painter = new MonolithPainter(width, height);
            painter.Shape(DrawCommandKind.Surface, 205, 187, 1190, 650, Face, 6);
            painter.Shape(DrawCommandKind.Logo, 250, 224, 265, 265 * 184f / 1320, Ink);
            painter.Text("SOUND SETTINGS", 550, 238, 16, Faint, font: "Mono", tracking: 2.3f);
            painter.Text(PlaybackLabel(status), 1350, 238, 16, Faint, font: "Mono", tracking: 1.2f, align: "right");
            painter.Rule(205, 291, 1190);
            painter.Text("Sound sources", 253, 320, 42, Ink);
            string heading=gameSetup.State=="NeedsBuild"?(gameSetup.CanSetup?"Setup required":"Refresh required"):gameSetup.State=="Building"?"Preparing game files":gameSetup.State;
            painter.Text(heading, 253, 376, 21, Ink, width: 527, height: 27);
            string progress = gameSetup.Phase==gameSetup.State?"":gameSetup.Phase;
            if (!String.IsNullOrEmpty(gameSetup.Progress))
                progress = String.IsNullOrEmpty(progress) ? gameSetup.Progress : progress + "  /  " + gameSetup.Progress;
            if (!String.IsNullOrEmpty(progress))
                painter.Text(progress, 253, 410, 17, Secondary, width: 527, height: 37);

            DrawSourceStatus(painter, "Installation profile", gameSetup.Profile, 456);
            DrawSourceStatus(painter, "Selected", gameSetup.Selected, 493);
            DrawSourceStatus(painter, "Prepared", gameSetup.Prepared, 530);
            DrawSourceStatus(painter, "Live playback",
                String.IsNullOrEmpty(status.PlaybackDetail) ? gameSetup.Active : status.PlaybackDetail, 567);
            bool storageVisible=!String.IsNullOrEmpty(gameSetup.Storage);
            if(storageVisible){
                painter.Text("Payload size",253,604,16,Secondary);
                painter.Text(gameSetup.Storage,394,604,16,Ink,width:386,height:42);
            }

            string reason = String.IsNullOrEmpty(gameSetup.Reason) ? Notice : gameSetup.Reason;
            if (!String.IsNullOrEmpty(reason))
                painter.Text(reason, 253, storageVisible?648:610, 16, Secondary, width: 527, height: storageVisible?37:64);

            painter.Text("Source preference for the next playback session", 253, 687, 16, Secondary);
            DrawSoundSourcesControl(painter, FollowGameRow, "Follow GTA's sounds", 250, 715, 248,
                available: gameSetup.CanChoose, selected: gameSetup.Policy == "follow-game", showDisabled: true);
            DrawSoundSourcesControl(painter, StockOnlyRow, "Process stock sounds only", 511, 715, 267,
                available: gameSetup.CanChoose, selected: gameSetup.Policy == "stock-only", showDisabled: true);

            painter.Shape(DrawCommandKind.Line, 806, 312, 0, 449, Rule);
            DrawSourceInventory(painter);
            painter.Rule(205, 781, 1190);
            DrawSoundSourcesControl(painter, SetupGameRow, "Set up RichAudio", 241, 792, 175, gameSetup.CanSetup);
            DrawSoundSourcesControl(painter, RefreshGameRow, "Refresh game setup", 430, 792, 184, gameSetup.CanRefresh);
            DrawSoundSourcesControl(painter, RebuildGameRow, "Full rebuild", 629, 792, 172, gameSetup.CanRebuild);
            DrawSoundSourcesControl(painter, CancelGameSetupRow, "Cancel setup", 816, 792, 170, gameSetup.CanCancel);
            DrawSoundSourcesControl(painter, ResumeGameSetupRow, "Resume setup", 1001, 792, 170, gameSetup.CanResume);
            DrawSoundSourcesControl(painter, CloseSoundSourcesRow, "Back to settings", 1202, 792, 155);

            cachedSoundSourcesPlayback = status;
            cachedSourcePage = sourcePage;
            cachedSoundSourcesSelection = SelectedIndex;
            cachedSoundSourcesNotice = Notice;
            cachedSoundSourcesFrame = lastFrame = new MenuFrame(painter.Commands.ToArray(), painter.Hits.ToArray(), true, width, height);
            return lastFrame;
        }

        private static void DrawSourceStatus(MonolithPainter painter, string label, string value, float y)
        {
            if (String.IsNullOrEmpty(value)) value = "Unavailable";
            painter.Text(label, 253, y, 16, Secondary, width: 139, height: 27);
            painter.Text(value, 394, y, 17, Ink, width: 386, height: 35);
        }

        private void DrawSourceInventory(MonolithPainter painter)
        {
            painter.Text("Vehicle sources", 831, 320, 24, Ink);
            painter.Text("Vehicle / Role / Component / Type / Origin / Eligibility / Preparation / File",
                831, 365, 15, Secondary, width: 518, height: 32);
            var sources = gameSetup.Sources;
            if (sources == null || sources.Count == 0)
            {
                painter.Text("Source inventory unavailable", 831, 421, 20, Secondary);
                return;
            }

            int first = sourcePage * SourceRowsPerPage;
            int end = Math.Min(first + SourceRowsPerPage, sources.Count);
            for (int item = first; item < end; item++)
            {
                float y = 410 + (item - first) * 58;
                painter.Rule(831, y, 520);
                painter.Text(sources[item], 831, y + 10, 17, Ink, width: 520, height: 45);
            }
            string range = String.Format(CultureInfo.InvariantCulture, "{0}–{1} of {2}", first + 1, end, sources.Count);
            painter.Text(range, 831, 731, 16, Secondary, font: "Mono");
            DrawSoundSourcesControl(painter, PreviousSourcesRow, "Previous page", 1037, 715, 148, sourcePage > 0);
            DrawSoundSourcesControl(painter, NextSourcesRow, "Next page", 1202, 715, 148, sourcePage < LastSourcePage());
        }

        private void DrawGameSetupShortcut(MonolithPainter painter, float x, float y)
        {
            string label;
            switch (GameSetupShortcutAction())
            {
                case MenuAction.SetupGame: label = "Set up RichAudio"; break;
                case MenuAction.RefreshGame: label = "Refresh game setup"; break;
                case MenuAction.CancelGameSetup: label = "Cancel setup"; break;
                case MenuAction.ResumeGameSetup: label = "Resume setup"; break;
                default: return;
            }
            DrawSoundSourcesControl(painter, GameSetupShortcutRow, label, x, y, 237);
        }

        private void DrawSoundSourcesControl(MonolithPainter painter, int row, string label, float x, float y, float width,
            bool available = true, bool selected = false, bool showDisabled = false)
        {
            if (!available && !showDisabled) return;
            if (selected)
                painter.Shape(DrawCommandKind.RoundedRectangle, x, y, width, 35, Ink, 3);
            painter.Text(label, x + 11, y + 8, 17, selected ? Face : available ? Ink : Faint, bold: selected);
            painter.Focus(x, y, width, 35, available && SelectedIndex == row);
            if (available)
                painter.Hit(HitRegionKind.Row, row, -1, x, y, width, 36, actionName: label);
        }

        private void DrawX80Command(MonolithPainter painter,int row,string label,float x,float y,float width)
        {
            painter.Text(label,x+9,y+7,17,Secondary);
            painter.Focus(x,y,width,34,SelectedIndex==row);
            painter.Hit(HitRegionKind.X80Qualification,row,-1,x,y,width,34,actionName:label);
        }
    }
}
