// Converts only fresh, measured producer status into presentation data. No IO,
// game API or inference from the requested selector is performed here.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Web.Script.Serialization;

namespace RichAudio.Settings.InGame
{
    public static class HostMenuStatus
    {
        private static string Text(Dictionary<string,object> d,string key,string fallback="")
        {object raw;string text=d.TryGetValue(key,out raw)?raw as string:null;return text??fallback;}
        private static long Count(Dictionary<string,object> d,string key)
        {
            object raw;if(!d.TryGetValue(key,out raw))return 0;
            if(!(raw is int||raw is long||raw is decimal||raw is double))throw new FormatException();
            double n=Convert.ToDouble(raw,CultureInfo.InvariantCulture);
            if(Double.IsNaN(n)||Double.IsInfinity(n)||n<0||n>9007199254740991d||n!=Math.Floor(n))throw new FormatException();
            return (long)n;
        }
        private static Dictionary<string,object> ObjectRow(Dictionary<string,object> d,string key)
        {object raw;if(d==null||!d.TryGetValue(key,out raw)||!(raw is Dictionary<string,object>))throw new FormatException();return (Dictionary<string,object>)raw;}
        private static long DeclaredCount(Dictionary<string,object> d,string key)
        {if(d==null||!d.ContainsKey(key))throw new FormatException();return Count(d,key);}
        private static long AppliedRevision(Dictionary<string,object> wrapper,Dictionary<string,object> state,long loadedRevision)
        {
            string session=Text(wrapper,"session");
            if(String.IsNullOrEmpty(session)||!state.ContainsKey("appliedSettings"))return 0;
            try{
                var receipt=ObjectRow(state,"appliedSettings");
                if(!String.Equals(Text(receipt,"session"),session,StringComparison.Ordinal)||DeclaredCount(receipt,"blockSequence")>UInt32.MaxValue)return 0;
                long revision=DeclaredCount(receipt,"revision");
                return revision<=loadedRevision?revision:0;
            }catch(FormatException){return 0;}
        }
        private static string World(Dictionary<string,object> state)
        {
            object raw;var world=state.TryGetValue("acousticWorld",out raw)?raw as Dictionary<string,object>:null;
            if(world==null)return "World: no qualified installed coverage";
            string stage=Text(world,"stage");
            var p=world.TryGetValue("preparation",out raw)?raw as Dictionary<string,object>:world;
            long completed=Count(p,"completedEligibleTiles"),eligible=Count(p,"eligibleTiles"),declared=Count(p,"totalTiles");
            if(completed>eligible||eligible>declared)return "World: invalid coverage report";
            bool verified=world.TryGetValue("installedWorldVerified",out raw)&&Equals(raw,true);
            if(stage=="ready-within-declared-coverage"&&!verified)stage="partial / installed coverage unverified";
            if(world.TryGetValue("coverageStates",out raw)&&raw!=null){
                try{
                    var coverage=raw as Dictionary<string,object>;var geometry=ObjectRow(coverage,"geometry");var placement=ObjectRow(coverage,"placement");var activation=ObjectRow(coverage,"activation");
                    long total=DeclaredCount(coverage,"denominator"),prepared=DeclaredCount(geometry,"prepared"),available=DeclaredCount(geometry,"eligible"),placed=DeclaredCount(placement,"cacheIdentityQualified"),observed=DeclaredCount(activation,"observedActive"),unknown=DeclaredCount(activation,"unobserved");
                    if(total>262144||available>total||prepared>available||placed>total||observed>total||unknown>total||observed+unknown>total)return "World: invalid coverage report";
                    return "World: "+(String.IsNullOrEmpty(stage)?"partial":stage)+"; models "+prepared+"/"+total+"; placed(model) "+placed+"; runtime "+(unknown>0?"unobserved":observed+" observed");
                }catch{return "World: invalid coverage report";}
            }
            return "World: "+(String.IsNullOrEmpty(stage)?"partial / unsupported":stage)+
                (declared>0?" "+completed+"/"+eligible+" cached; "+declared+" declared":"");
        }
        public static MenuStatus Read(string json,DateTime utcNow,long savedRevision=0)
        {return Read(json,utcNow,savedRevision,null,0);}
        internal static MenuStatus Read(string json,DateTime utcNow,long savedRevision,string hostSession,int hostPid,
            bool requireAcknowledgement=false,string runtimeState=null)
        {
            if(String.IsNullOrEmpty(json))return Unconfirmed("No current renderer status.",runtimeState);
            try
            {
                if(json.Length>16384)throw new FormatException();
                var wrapper=new JavaScriptSerializer{MaxJsonLength=16384,RecursionLimit=20}.DeserializeObject(json) as Dictionary<string,object>;
                object raw;if(wrapper==null||!wrapper.TryGetValue("schemaVersion",out raw)||!Equals(raw,1))throw new FormatException();
                DateTime recorded;if(!DateTime.TryParse(Text(wrapper,"recordedAtUtc"),CultureInfo.InvariantCulture,DateTimeStyles.RoundtripKind,out recorded))throw new FormatException();
                double age=(utcNow.ToUniversalTime()-recorded.ToUniversalTime()).TotalSeconds;
                if(age>3||age< -1)return Unconfirmed("Host status expired.",runtimeState);
                var state=wrapper.TryGetValue("status",out raw)?raw as Dictionary<string,object>:null;
                if(state==null)return Unconfirmed("Waiting for measured renderer status.",runtimeState);
                if(Text(wrapper,"hostState")!="running"){
                    string reason=Text(state,"reason");
                    if(Text(wrapper,"hostState")=="stopped"&&Text(state,"integrationMode")=="stock-fallback"&&
                        state.TryGetValue("nativeReplacement",out raw)&&Equals(raw,false))
                        return (runtimeState==null?MenuStatus.StockFallback(reason=="GTA stock fallback"||String.IsNullOrEmpty(reason)?null:reason):
                            Unconfirmed("RichAudio output stopped.",runtimeState)).WithWorldDetail(World(state));
                    return Unconfirmed(String.IsNullOrEmpty(reason)?"RichAudio output stopped.":reason,runtimeState).WithWorldDetail(World(state));
                }
                if(hostSession!=null&&(hostPid<=0||!String.Equals(Text(wrapper,"session"),hostSession,StringComparison.Ordinal)||Count(wrapper,"hostPid")!=hostPid))
                    return Unconfirmed("Waiting for the current RichAudio host.",runtimeState);
                var playback=state.TryGetValue("playback",out raw)?raw as Dictionary<string,object>:null;
                long revision=Count(state,"settingsRevision");
                long rendererRevision=AppliedRevision(wrapper,state,revision);
                if(requireAcknowledgement){
                    if(savedRevision<=0||revision<savedRevision)return WithMeasuredPlayback(MenuStatus.Unavailable("Preferences saved. Waiting for the host."),playback);
                    if(rendererRevision==0)return WithMeasuredPlayback(MenuStatus.Unavailable("Host read settings. Renderer block unconfirmed."),playback);
                    if(rendererRevision!=revision)return WithMeasuredPlayback(MenuStatus.Unavailable("Waiting for a block with current settings."),playback);
                }
                string acceleration=Text(state,"activeAcceleration"),device=Text(state,"gpuDevice");
                long applied=Count(state,"gpuResultsApplied"),budget=Count(state,"pathBudget");
                string normalized=System.Text.RegularExpressions.Regex.Replace(device.Trim(),"\\s+"," ");
                bool software=normalized.Equals("Microsoft Basic Render Driver",StringComparison.OrdinalIgnoreCase)||
                    normalized.Equals("Microsoft Basic Display Adapter",StringComparison.OrdinalIgnoreCase)||
                    normalized.Equals("Microsoft WARP",StringComparison.OrdinalIgnoreCase)||normalized.Equals("WARP",StringComparison.OrdinalIgnoreCase);
                if(acceleration=="gpu"&&(Text(state,"gpuCapability")!="hardware-directcompute"||applied==0||String.IsNullOrWhiteSpace(device)||software))
                    return WithMeasuredPlayback(MenuStatus.Unavailable("GPU selected but completed hardware processing has not been established."),playback);
                string settingsDetail=savedRevision>0?"Preferences saved. Waiting for the host.":null;
                if(savedRevision>0&&revision>=savedRevision){
                    settingsDetail=rendererRevision==0?"Host read settings. Renderer block unconfirmed.":
                        rendererRevision<savedRevision?"Waiting for a block with saved settings.":
                        rendererRevision==savedRevision?"Renderer completed a block with saved settings.":"Renderer completed a block with newer settings.";
                }
                string detail=Text(state,"integrationMode")=="experimental-additive"?"ADDITIVE: GTA engine audio remains. ":Text(state,"integrationMode")=="stock-fallback"?"GTA stock fallback. ":"";
                detail+="Deadline misses: "+Count(state,"qualityDeadlineMisses")+"; dropped GPU results: "+Count(state,"droppedResults")+". ";
                if(state.ContainsKey("activeVehicles"))detail+="Vehicles: "+Count(state,"activeVehicles")+"; emitters: "+Count(state,"activeEmitters")+"; underrun frames: "+Count(state,"nativeUnderflowFrames")+". ";
                if(state.TryGetValue("richAudioEnabled",out raw)&&raw is bool)detail+=(bool)raw?"Output enabled. ":"Owned output muted. ";
                if(state.TryGetValue("earlyReflections",out raw)&&raw is bool)detail+=(bool)raw?"Early reflections on.":"Direct propagation only.";
                bool? enabled=state.TryGetValue("richAudioEnabled",out raw)&&raw is bool?(bool?)raw:null;
                bool? early=state.TryGetValue("earlyReflections",out raw)&&raw is bool?(bool?)raw:null;
                double? level=null;if(state.TryGetValue("outputLevel",out raw)&&(raw is int||raw is long||raw is double||raw is decimal))level=Convert.ToDouble(raw,CultureInfo.InvariantCulture);
                return WithMeasuredPlayback(MenuStatus.Measured(Text(state,"requestedQuality"),Text(state,"activeQuality"),Text(state,"requestedAcceleration"),
                    acceleration,device,Text(state,"fallbackReason"),(int)Math.Min(budget,Int32.MaxValue),applied,detail,enabled,level,early,settingsDetail),playback).WithWorldDetail(World(state));
            }
            catch{return Unconfirmed("Invalid host status.",runtimeState);}
        }
        private static MenuStatus Unconfirmed(string reason,string runtimeState)
        {
            switch(runtimeState){
                case "not-started":
                case "validating":
                case "automatic host starting":
                    return MenuStatus.Unavailable(reason).WithPlayback(MenuPlaybackState.Preparing,"Preparing the RichAudio host. GTA audio remains active.");
                case "waiting for offline Story Mode":
                    return MenuStatus.StockFallback("Waiting for offline Story Mode.");
                case "GTA stock fallback":
                    return MenuStatus.StockFallback();
                case "RichAudio playback blocked: the mounted world and renderer have not been verified.":
                    return MenuStatus.StockFallback("Live map and native takeover are unverified.");
                case "environment observation: no RichAudio endpoint":
                    return MenuStatus.StockFallback("Device-free renderer. GTA audio remains active.");
            }
            if(runtimeState!=null&&runtimeState.StartsWith("GTA stock fallback:",StringComparison.Ordinal))
                return MenuStatus.StockFallback(runtimeState);
            return MenuStatus.Unavailable(reason).WithPlayback(MenuPlaybackState.NativeFallback,reason);
        }
        private static MenuStatus WithMeasuredPlayback(MenuStatus status,Dictionary<string,object> playback)
        {
            // This package has no supported mounted-world plus native recovery
            // operation. Status cannot promote counters or a claimed state.
            if(playback!=null){
                string phase=Text(playback,"state"),reason=Text(playback,"reason");
                if(phase=="preparing")return status.WithPlayback(MenuPlaybackState.Preparing,reason);
                if(phase=="native-fallback")return status.WithPlayback(MenuPlaybackState.NativeFallback,reason);
            }
            return status.WithPlayback(MenuPlaybackState.NativeFallback,"Live map and native takeover are unverified.");
        }
    }
}
