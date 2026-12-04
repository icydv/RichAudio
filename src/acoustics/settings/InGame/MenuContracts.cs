// SDK-independent immutable menu data. No file, game, audio or graphics device IO.
using System;
using System.Collections.ObjectModel;

namespace RichAudio.Settings.InGame
{
    public enum MenuInput { Up, Down, Left, Right, Accept, Back }
    public enum MenuAction { None, Apply, Close, Reset, StartRecording, StopRecording, StartAudioTest, StopAudioTest, OpenSoundMap,
        BuildMap, RebuildMap, RetryMap, ResumeMap, PrepareX80, WithdrawX80,
        SetupGame, RefreshGame, RebuildGameSetup, CancelGameSetup, ResumeGameSetup, FollowGameSounds, StockSoundsOnly }
    public enum DrawCommandKind { Rectangle, Text, RoundedRectangle, Outline, Line, Circle, Logo, Icon, Surface, Clip, Restore, Slider, LogoProgress }
    public enum HitRegionKind { Row, QualityChoice, AccelerationChoice, Level, MenuKeyChoice, Category, MapSetupAction, X80Qualification }

    public enum MapSetupStage { Checking, Missing, Stale, Corrupt, Uncertain, Working, Failed, Interrupted, Ready, SavedVerified }
    public enum MapSetupAction { None, Build, Rebuild, Retry, Resume }
    public enum MenuPlaybackState { NativeFallback, Preparing }
    public sealed class GameSetupView
    {
        public readonly string State,Profile,Policy,Phase,Reason,Selected,Prepared,Active,Progress,GenerationId,ReceiptSha256,Storage;
        public readonly bool FileSelectionObserved;
        public readonly ReadOnlyCollection<string> Sources;
        public readonly bool CanSetup,CanRefresh,CanCancel,CanResume,CanChoose,CanRebuild;
        public GameSetupView(string state,string profile,string policy,string phase,string reason,
            string selected,string prepared,string active,string progress="",bool canSetup=false,
            bool canRefresh=false,bool canCancel=false,bool canResume=false,bool canChoose=true,
            string[] sources=null,bool canRebuild=false,string generationId=null,string receiptSha256=null,bool fileSelectionObserved=false,string storage=null)
        {
            State=state;Profile=profile;Policy=policy;Phase=phase;Reason=reason;
            Selected=selected;Prepared=prepared;Active=active;Progress=progress;
            CanSetup=canSetup;CanRefresh=canRefresh;CanCancel=canCancel;CanResume=canResume;
            CanChoose=canChoose;CanRebuild=canRebuild;
            GenerationId=generationId;ReceiptSha256=receiptSha256;FileSelectionObserved=fileSelectionObserved;
            Storage=storage;
            Sources=Array.AsReadOnly(sources==null?new string[0]:(string[])sources.Clone());
        }
    }
    public sealed class MapSetupStatus
    {
        public readonly MapSetupStage Stage;
        public readonly MapSetupAction Action;
        public readonly string Detail,PhaseLabel;
        public readonly double? ProgressPercent;
        public bool IsReady { get { return Stage==MapSetupStage.Ready; } }

        public MapSetupStatus(MapSetupStage stage,string detail=null,double? progressPercent=null)
            : this(stage,detail,progressPercent,null) {}

        public MapSetupStatus(MapSetupStage stage,string detail,double? progressPercent,string phaseLabel)
        {
            if(!Enum.IsDefined(typeof(MapSetupStage),stage))throw new ArgumentOutOfRangeException("stage");
            if(progressPercent.HasValue&&(stage!=MapSetupStage.Working||Double.IsNaN(progressPercent.Value)||
                Double.IsInfinity(progressPercent.Value)||progressPercent.Value<0||progressPercent.Value>100))
                throw new ArgumentOutOfRangeException("progressPercent");
            Stage=stage;ProgressPercent=progressPercent;
            detail=(detail??"").Replace('\r',' ').Replace('\n',' ');
            Detail=detail.Length>220?detail.Substring(0,220):detail;
            phaseLabel=(phaseLabel??"").Replace('\r',' ').Replace('\n',' ');
            PhaseLabel=phaseLabel.Length>64?phaseLabel.Substring(0,64):phaseLabel;
            switch(stage){
                case MapSetupStage.Missing:Action=MapSetupAction.Build;break;
                case MapSetupStage.Stale:
                case MapSetupStage.Corrupt:Action=MapSetupAction.Rebuild;break;
                case MapSetupStage.SavedVerified:
                case MapSetupStage.Uncertain:
                case MapSetupStage.Failed:Action=MapSetupAction.Retry;break;
                case MapSetupStage.Interrupted:Action=MapSetupAction.Resume;break;
                default:Action=MapSetupAction.None;break;
            }
        }

        internal bool Same(MapSetupStatus other)
        {return other!=null&&Stage==other.Stage&&ProgressPercent==other.ProgressPercent&&Detail==other.Detail&&PhaseLabel==other.PhaseLabel;}
    }

    public sealed class MenuPreferences
    {
        public readonly string Quality, Acceleration;
        public readonly bool Enabled, EarlyReflections, DiagnosticsOverlay;
        public readonly double OutputLevel,AirflowLevel;
        public readonly bool AirflowEnabled;
        public readonly string IntegrationMode,MenuToggleKey;public readonly bool SoundMapVisible;
        public static readonly string[] MenuToggleKeys={"F6","F7","F9","F10","F11"};
        public static readonly string[] Qualities={"auto","performance","balanced","quality","max"};
        public static readonly string[] Accelerations={"auto","cpu","gpu"};
        public static MenuPreferences Defaults {get{return new MenuPreferences("auto","auto");}}
        public MenuPreferences(string quality,string acceleration,bool enabled=true,double outputLevel=1,
            bool earlyReflections=true,bool diagnosticsOverlay=false,string integrationMode="stock-fallback",bool soundMapVisible=false,string menuToggleKey="F10",bool airflowEnabled=false,double airflowLevel=.35)
        {
            if(Array.IndexOf(Qualities,quality)<0||Array.IndexOf(Accelerations,acceleration)<0||
                Double.IsNaN(outputLevel)||Double.IsInfinity(outputLevel)||outputLevel<0||outputLevel>1)
                throw new ArgumentException("Validated menu preferences required");
            if(Double.IsNaN(airflowLevel)||Double.IsInfinity(airflowLevel)||airflowLevel<0||airflowLevel>1)throw new ArgumentException("Validated airflow level required");
            AirflowEnabled=airflowEnabled;AirflowLevel=airflowLevel;
            Quality=quality;Acceleration=acceleration;Enabled=enabled;OutputLevel=outputLevel;
            EarlyReflections=earlyReflections;DiagnosticsOverlay=diagnosticsOverlay;
            if(integrationMode!="stock-fallback"&&integrationMode!="experimental-additive")throw new ArgumentException("Unverified integration mode");IntegrationMode=integrationMode;SoundMapVisible=soundMapVisible;
            MenuToggleKey=Array.IndexOf(MenuToggleKeys,menuToggleKey)>=0?menuToggleKey:"F10";
        }
        public MenuPreferences With(string quality=null,string acceleration=null,bool? enabled=null,double? outputLevel=null,
            bool? earlyReflections=null,bool? diagnosticsOverlay=null,string integrationMode=null,bool? soundMapVisible=null,string menuToggleKey=null,bool? airflowEnabled=null,double? airflowLevel=null)
        {return new MenuPreferences(quality??Quality,acceleration??Acceleration,enabled??Enabled,outputLevel??OutputLevel,
            earlyReflections??EarlyReflections,diagnosticsOverlay??DiagnosticsOverlay,integrationMode??IntegrationMode,soundMapVisible??SoundMapVisible,menuToggleKey??MenuToggleKey,airflowEnabled??AirflowEnabled,airflowLevel??AirflowLevel);}
        public bool Same(MenuPreferences other)
        {return other!=null&&Quality==other.Quality&&Acceleration==other.Acceleration&&Enabled==other.Enabled&&
                OutputLevel==other.OutputLevel&&EarlyReflections==other.EarlyReflections&&DiagnosticsOverlay==other.DiagnosticsOverlay&&IntegrationMode==other.IntegrationMode&&SoundMapVisible==other.SoundMapVisible&&MenuToggleKey==other.MenuToggleKey&&AirflowEnabled==other.AirflowEnabled&&AirflowLevel==other.AirflowLevel;}
    }

    public sealed class MenuStatus
    {
        public readonly bool Available,StockAudioActive,NativeAudioOnly;
        public readonly string RequestedQuality,ActiveQuality,RequestedAcceleration,ActiveAcceleration,Device,FallbackReason,Detail;
        public readonly int PathBudget;
        public readonly long GpuResultsApplied;
        public readonly bool? ActiveOutputEnabled,ActiveEarlyReflections;
        public readonly double? ActiveOutputLevel;
        public readonly string WorldDetail;
        public readonly string SettingsDetail;
        public readonly MenuPlaybackState PlaybackState;
        public readonly string PlaybackDetail;
        private static string Bounded(string value,int length)
        {if(String.IsNullOrEmpty(value))return "";value=value.Replace('\r',' ').Replace('\n',' ');return value.Length>length?value.Substring(0,length):value;}
        private MenuStatus(bool available,string requestedQuality,string activeQuality,string requestedAcceleration,
            string activeAcceleration,string device,string fallbackReason,int pathBudget,long gpuResultsApplied,string detail,
            bool? outputEnabled=null,double? outputLevel=null,bool? earlyReflections=null,bool stockAudioActive=false,string worldDetail=null,bool nativeAudioOnly=false,string settingsDetail=null,
            MenuPlaybackState playbackState=MenuPlaybackState.NativeFallback,string playbackDetail=null)
        {
            Available=available;StockAudioActive=stockAudioActive;NativeAudioOnly=nativeAudioOnly;RequestedQuality=Bounded(requestedQuality,24);ActiveQuality=Bounded(activeQuality,24);
            RequestedAcceleration=Bounded(requestedAcceleration,12);ActiveAcceleration=Bounded(activeAcceleration,12);
            Device=Bounded(device,128);FallbackReason=Bounded(fallbackReason,180);PathBudget=pathBudget;
            GpuResultsApplied=gpuResultsApplied;Detail=Bounded(detail,260);
            ActiveOutputEnabled=outputEnabled;ActiveOutputLevel=outputLevel;ActiveEarlyReflections=earlyReflections;
            WorldDetail=Bounded(worldDetail,150);
            SettingsDetail=Bounded(settingsDetail,80);
            PlaybackState=playbackState;PlaybackDetail=Bounded(playbackDetail,180);
        }
        public static MenuStatus Unavailable(string reason)
        {return new MenuStatus(false,"","","","","","",0,0,String.IsNullOrEmpty(reason)?"Host status unavailable":reason);}
        public static MenuStatus StockFallback(string reason=null)
        {return new MenuStatus(false,"","","","","","",0,0,reason??"RichAudio processing is stopped. GTA keeps its original vehicle sounds.",
            stockAudioActive:true,playbackDetail:reason??"GTA keeps its original vehicle sounds.");}
        public static MenuStatus NativeOnly()
        {return new MenuStatus(false,"","","","","","",0,0,"RichAudio active vehicle cap: 0 / cap 0 paths/source",stockAudioActive:true,nativeAudioOnly:true,
            playbackDetail:"GTA keeps its original vehicle sounds.");}
        public static MenuStatus X80RecoveryBlocked(bool localAssetsVerified)
        {
            string reason=localAssetsVerified?"X80 stock recovery is unverified.":"X80 quiet assets are unavailable.";
            return new MenuStatus(false,"","","","","",reason,0,0,"GTA keeps its original vehicle sounds.",
                stockAudioActive:true,nativeAudioOnly:true,playbackDetail:reason);
        }
        public MenuStatus WithWorldDetail(string detail)
        {return new MenuStatus(Available,RequestedQuality,ActiveQuality,RequestedAcceleration,ActiveAcceleration,Device,FallbackReason,PathBudget,GpuResultsApplied,Detail,ActiveOutputEnabled,ActiveOutputLevel,ActiveEarlyReflections,StockAudioActive,detail,NativeAudioOnly,SettingsDetail,PlaybackState,PlaybackDetail);}
        internal MenuStatus WithPlayback(MenuPlaybackState state,string reason)
        {return new MenuStatus(Available,RequestedQuality,ActiveQuality,RequestedAcceleration,ActiveAcceleration,Device,FallbackReason,PathBudget,GpuResultsApplied,Detail,ActiveOutputEnabled,ActiveOutputLevel,ActiveEarlyReflections,StockAudioActive,WorldDetail,NativeAudioOnly,SettingsDetail,state,reason);}
        public static MenuStatus Measured(string requestedQuality,string activeQuality,string requestedAcceleration,string activeAcceleration,
            string device,string fallbackReason,int pathBudget,long gpuResultsApplied,string detail,
            bool? outputEnabled=null,double? outputLevel=null,bool? earlyReflections=null,string settingsDetail=null)
        {
            int activeIndex=Array.IndexOf(MenuPreferences.Qualities,activeQuality);
            if(Array.IndexOf(MenuPreferences.Qualities,requestedQuality)<0||Array.IndexOf(MenuPreferences.Qualities,activeQuality)<1||
                Array.IndexOf(MenuPreferences.Accelerations,requestedAcceleration)<0||
                (activeAcceleration!="cpu"&&activeAcceleration!="gpu")||pathBudget<1||pathBudget>64||gpuResultsApplied<0||
                (activeAcceleration=="gpu"&&gpuResultsApplied==0))return Unavailable("Active backend not established by measured host status");
            int[] budgets={0,12,16,32,64};if(pathBudget!=budgets[activeIndex])return Unavailable("Active quality and path budget disagree");
            if(outputLevel.HasValue&&(Double.IsNaN(outputLevel.Value)||Double.IsInfinity(outputLevel.Value)||outputLevel.Value<0||outputLevel.Value>1))
                return Unavailable("Active output level is invalid");
            return new MenuStatus(true,requestedQuality,activeQuality,requestedAcceleration,activeAcceleration,device,
                fallbackReason,pathBudget,gpuResultsApplied,detail,outputEnabled,outputLevel,earlyReflections,settingsDetail:settingsDetail);
        }
    }

    public sealed class DrawCommand
    {
        public readonly DrawCommandKind Kind;
        public readonly float X,Y,Width,Height,FontSize;
        public readonly int Argb;
        public readonly string Text;
        public readonly bool Bold;
        public readonly string FontFace,Align;
        public readonly float Tracking,Radius,Value;
        public readonly double? Progress;
        public readonly bool ReducedMotion;
        public readonly double AnimationSeconds;
        public DrawCommand(DrawCommandKind kind,float x,float y,float width,float height,int argb,string text=null,float fontSize=0,bool bold=false,
            string fontFace="UI",float tracking=0,string align="left",float radius=0,float value=0,
            double? progress=null,bool reducedMotion=false,double animationSeconds=0)
        {Kind=kind;X=x;Y=y;Width=width;Height=height;Argb=argb;Text=text??"";FontSize=fontSize;Bold=bold;
            FontFace=fontFace;Tracking=tracking;Align=align;Radius=radius;Value=value;
            Progress=progress;ReducedMotion=reducedMotion;AnimationSeconds=animationSeconds;}
    }
    public sealed class HitRegion
    {
        public readonly HitRegionKind Kind;
        public readonly int RowIndex,ValueIndex;
        public readonly float X,Y,Width,Height;
        public readonly string AccessibleName;
        public HitRegion(HitRegionKind kind,int rowIndex,int valueIndex,float x,float y,float width,float height,string accessibleName="")
        {Kind=kind;RowIndex=rowIndex;ValueIndex=valueIndex;X=x;Y=y;Width=width;Height=height;AccessibleName=accessibleName;}
        public bool Contains(float x,float y){return x>=X&&y>=Y&&x<X+Width&&y<Y+Height;}
    }
    public sealed class MenuFrame
    {
        public readonly ReadOnlyCollection<DrawCommand> Commands;
        public readonly ReadOnlyCollection<HitRegion> Regions;
        public readonly bool Monolith;
        public readonly int Width,Height;
        public readonly MonolithState Motion;
        public MenuFrame(DrawCommand[] commands,HitRegion[] regions,bool monolith=false,int width=0,int height=0)
        {
            if(commands.Length>256||regions.Length>64)throw new InvalidOperationException("Bounded menu frame required");
            Commands=Array.AsReadOnly((DrawCommand[])commands.Clone());Regions=Array.AsReadOnly((HitRegion[])regions.Clone());
            Monolith=monolith;Width=width;Height=height;
        }
        internal MenuFrame(MenuFrame frame,MonolithState motion)
        {Commands=frame.Commands;Regions=frame.Regions;Monolith=frame.Monolith;Width=frame.Width;Height=frame.Height;Motion=motion;}
    }
}
