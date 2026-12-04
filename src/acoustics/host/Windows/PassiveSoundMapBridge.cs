// Native observation mailbox and owned local viewer lifecycle. No audio or collision API.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using RichAudio.Beacon.Transport;

namespace RichAudio.Beacon.Windows
{
    public sealed class PassiveCameraSample
    {
        public long Sequence,Generation,ObservationTicks,ObservedAtUnixMs;
        public double[] Position,Forward,Up,Velocity;
        public bool Valid;
        public string Reason;
        public string InteriorOutcome;
        public int? InteriorProxy;
        public bool? InteriorReady;
        public uint? InteriorArchetype;
        public double[] InteriorOrigin;
        public double? InteriorOffsetMs;
        public PassiveNearbyVehicle[] NearbyVehicles;
    }
    public sealed class PassiveNearbyVehicle
    {
        public uint Model;
        public double[] Position;
        public bool PlayerDriver;
        public long ObservationTicks;
    }
    public sealed class PassiveSoundMapBridge:IDisposable
    {
        private readonly string pointer,session=Guid.NewGuid().ToString("N"),stream=Guid.NewGuid().ToString("N"),owner=Guid.NewGuid().ToString("N");
        private readonly AutoResetEvent wake=new AutoResetEvent(false);
        private Thread thread;private PassiveCameraSample latest;private int stopped,started,storyReady;
        private InGameSettingsLink link;private Process service,window;private string url,token;private bool attempted;private readonly bool useVisibility,viewOnlyMap;private OwnedProcessJob job;
        private readonly bool openOnRequest;
        private int openRequest,workerEnded;
        private bool serviceWasOwned,windowWasOwned;
        private volatile string diagnostic="loading";private int sampleHz=20,enabled;private long accepted,expired;
        public string Diagnostic{get{return diagnostic;}}public int SampleHz{get{return Volatile.Read(ref sampleHz);}}public bool Enabled{get{return Volatile.Read(ref enabled)!=0;}}
        public PassiveSoundMapBridge(string sidecar,bool useSavedVisibility=false,bool viewOnlyMap=false,bool openOnRequest=false)
        {
            if(openOnRequest&&(useSavedVisibility||viewOnlyMap))throw new ArgumentException("Explicit SoundMap open requires its own passive service");
            pointer=sidecar;useVisibility=useSavedVisibility;this.viewOnlyMap=viewOnlyMap;this.openOnRequest=openOnRequest;
        }
        public bool WantsObservations{get{return !openOnRequest||Volatile.Read(ref workerEnded)==0&&Volatile.Read(ref openRequest)!=0;}}
        public void RequestOpen(){if(openOnRequest&&Volatile.Read(ref workerEnded)==0&&Volatile.Read(ref stopped)==0&&Interlocked.CompareExchange(ref openRequest,1,0)==0)Signal();}
        public void Start(){if(Interlocked.Exchange(ref started,1)!=0)throw new InvalidOperationException("Passive feed cannot restart");thread=new Thread(Run){IsBackground=true,Name="RichAudio passive camera transport"};thread.Start();}
        public void SetStoryReady(bool value)
        {
            int next=value?1:0,previous=Interlocked.Exchange(ref storyReady,next);
            if(openOnRequest&&previous==next)return;
            if(openOnRequest&&!value)Interlocked.Exchange(ref latest,null);
            Signal();
        }
        public void Publish(PassiveCameraSample sample){if(sample!=null&&WantsObservations&&Volatile.Read(ref stopped)==0){Interlocked.Exchange(ref latest,sample);if(!openOnRequest)Signal();}}
        public void RequestStop(){Interlocked.Exchange(ref stopped,1);Signal();}
        public void AbortAndCloseContainment(){RequestStop();var owned=Volatile.Read(ref job);if(owned!=null)owned.RequestContainmentClose();}
        private OwnedProcessJob EnsureOwnedJob(){
            if(Volatile.Read(ref stopped)!=0)throw new OperationCanceledException("Passive owner ended");
            var owned=job;if(owned==null){owned=new OwnedProcessJob(1536);Volatile.Write(ref job,owned);}
            if(Volatile.Read(ref stopped)!=0){owned.RequestContainmentClose();throw new OperationCanceledException("Passive owner ended");}return owned;
        }
        private void Signal(){try{wake.Set();}catch(ObjectDisposedException){}}
        private object Request(string route,object payload)
        {
            var request=(HttpWebRequest)WebRequest.Create(url+route);request.Proxy=null;request.AllowAutoRedirect=false;request.ServicePoint.Expect100Continue=false;request.Timeout=300;request.ReadWriteTimeout=300;request.KeepAlive=false;
            request.Headers["X-RichAudio-Token"]=token;request.Method=payload==null?"GET":"POST";
            if(payload!=null){byte[] bytes=Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(payload));request.ContentType="application/json";request.ContentLength=bytes.Length;using(var output=request.GetRequestStream())output.Write(bytes,0,bytes.Length);}
            using(var response=request.GetResponse())using(var input=response.GetResponseStream())using(var reader=new StreamReader(input)){
                char[] buffer=new char[32769];int count=0,read;while(count<buffer.Length&&(read=reader.Read(buffer,count,buffer.Length-count))>0)count+=read;
                if(count==buffer.Length)throw new InvalidDataException("Bounded service response");return new JavaScriptSerializer().DeserializeObject(new string(buffer,0,count));}
        }
        private bool Connect(bool requireOwner)
        {
            url=null;token=null;
            try{
                string descriptor=AcousticSettingsStore.PrivatePath(link.WorkspaceRoot,".local/soundmap/service.json");
                InGameSettingsLink.LocalFile(descriptor);
                var d=new JavaScriptSerializer().DeserializeObject(AcousticSettingsStore.ReadBounded(descriptor,4096)) as Dictionary<string,object>;
                string expected="http://127.0.0.1:"+link.SoundMap.Port;
                if(d==null||!d.ContainsKey("url")||!d.ContainsKey("token")||!String.Equals(d["url"] as string,expected,StringComparison.Ordinal)||!(d["token"] is string)||!System.Text.RegularExpressions.Regex.IsMatch((string)d["token"],"\\A[a-f0-9]{64}\\z"))return false;
                if(requireOwner&&(!d.ContainsKey("ownerId")||!String.Equals(d["ownerId"] as string,owner,StringComparison.Ordinal)))return false;
                url=expected;token=(string)d["token"];
                var status=Request("/api/status",null) as Dictionary<string,object>;
                if(viewOnlyMap&&(status==null||!status.ContainsKey("viewOnlyMap")||!Object.Equals(status["viewOnlyMap"],true)))throw new InvalidDataException("Owned view-only map service required");
                if(openOnRequest&&(status==null||!status.ContainsKey("passiveOnly")||!Object.Equals(status["passiveOnly"],true)))throw new InvalidDataException("Owned passive observation service required");
                return true;
            }catch{url=null;token=null;return false;}
        }
        private static string Quote(string value){if(value.IndexOf('"')>=0||value.EndsWith("\\",StringComparison.Ordinal))throw new InvalidDataException("Process argument");return "\""+value+"\"";}
        private void EnsureService()
        {
            if(attempted)return;attempted=true;
            if(openOnRequest||!Connect(false)){
                if(viewOnlyMap||!link.SoundMap.AutoStartService){diagnostic="service-unavailable";return;}
                string script=Path.Combine(link.WorkspaceRoot,"tools","soundmap","server.mjs");
                // PrivatePath verifies reparse containment; service code remains in the reviewed workspace.
                AcousticSettingsStore.PrivatePath(link.WorkspaceRoot,".local/soundmap/service.json");
                InGameSettingsLink.LocalFile(script);if(!File.Exists(script))throw new InvalidDataException("Service script unavailable");
                string mode=openOnRequest?" --passive-only":"";
                service=EnsureOwnedJob().Start(link.SoundMap.NodeExecutable,Quote(script)+" --root "+Quote(link.WorkspaceRoot)+" --port "+link.SoundMap.Port+" --owner "+owner+mode,link.WorkspaceRoot);
                serviceWasOwned=true;long at=Stopwatch.GetTimestamp();
                while(Volatile.Read(ref stopped)==0&&!service.HasExited&&(Stopwatch.GetTimestamp()-at)/(double)Stopwatch.Frequency<3){if(Connect(true))break;wake.WaitOne(50);}
                if(!Connect(true)){diagnostic="owned-service-start-failed";return;}
            }
            if(Volatile.Read(ref stopped)!=0)return;
            diagnostic="connected";
            if(link.SoundMap.OpenWindow){
                string browser=null;
                foreach(string candidate in new[]{Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),"Microsoft","Edge","Application","msedge.exe"),Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"Google","Chrome","Application","chrome.exe")})if(File.Exists(candidate)){browser=candidate;break;}
                if(browser==null){diagnostic="connected-window-unavailable";return;}
                // A fresh per-owner profile prevents Chromium singleton handoff
                // to an earlier window whose lifetime we do not own.
                string profileId=openOnRequest?Guid.NewGuid().ToString("N"):owner;
                string profile=AcousticSettingsStore.PrivatePath(link.WorkspaceRoot,".local/soundmap/browser/"+profileId+"/profile-marker");InGameSettingsLink.LocalFile(profile);Directory.CreateDirectory(Path.GetDirectoryName(profile));
                string browserMode=openOnRequest?" --disable-background-mode --disable-background-networking --disable-default-apps --disable-extensions --disable-sync":"";
                window=EnsureOwnedJob().Start(browser,"--app="+url+" --user-data-dir="+Quote(Path.GetDirectoryName(profile))+" --no-first-run --no-default-browser-check --window-size=1280,820"+browserMode,link.WorkspaceRoot,true);
                windowWasOwned=true;
            }
        }
        private void SendLatest()
        {
            var sample=Interlocked.Exchange(ref latest,null);
            if(sample==null||url==null||token==null||!attempted)return;
            double age=(Stopwatch.GetTimestamp()-sample.ObservationTicks)*1000.0/Stopwatch.Frequency;
            if(age<0||age>500){expired++;return;}
            try{
                var payload=new Dictionary<string,object>{
                    {"schemaVersion",1},{"kind","passive-listener"},{"streamId",stream},{"sessionId",session},
                    {"sequence",sample.Sequence},{"observedAtUnixMs",sample.ObservedAtUnixMs},{"sampleAgeMs",age},
                    {"coordinateSpace","gta-native-unscaled"},{"units","native-unverified"},
                    {"listener",new{position=sample.Position,forward=sample.Forward,up=sample.Up,velocity=sample.Velocity,valid=sample.Valid,reason=sample.Reason,generation=sample.Generation}}
                };
                if(viewOnlyMap&&sample.InteriorOutcome!=null)payload.Add("interiorReadback",new{
                    outcome=sample.InteriorOutcome,proxy=sample.InteriorProxy,ready=sample.InteriorReady,
                    archetype=sample.InteriorArchetype,origin=sample.InteriorOrigin,offsetMs=sample.InteriorOffsetMs});
                if(openOnRequest&&sample.NearbyVehicles!=null){
                    var nearby=new List<object>(8);
                    foreach(var vehicle in sample.NearbyVehicles){
                        if(nearby.Count==8)break;
                        double offset=(vehicle.ObservationTicks-sample.ObservationTicks)*1000.0/Stopwatch.Frequency;
                        if(Math.Abs(offset)<=50&&age-offset<=500)
                            nearby.Add(new{model=vehicle.Model,position=vehicle.Position,playerDriver=vehicle.PlayerDriver,offsetMs=offset});
                    }
                    payload.Add("nearbyVehicles",nearby);
                }
                var result=Request("/api/passive",payload) as Dictionary<string,object>;
                bool ok=result!=null&&result.ContainsKey("accepted")&&Object.Equals(result["accepted"],true);if(ok)accepted++;
                diagnostic=ok?"tracking-passive-native":"passive-rejected";
            }catch(ThreadAbortException){throw;}
            catch{diagnostic="passive-service-disconnected";url=null;token=null;}
        }
        private void CloseDemand()
        {
            CloseOwned();attempted=false;url=null;token=null;
            Interlocked.Exchange(ref latest,null);Volatile.Write(ref openRequest,0);
        }
        private void RunOnDemand()
        {
            diagnostic="waiting-open";
            long reconnectAt=0;
            while(Volatile.Read(ref stopped)==0){
                if(!attempted){
                    if(Volatile.Read(ref openRequest)==0||Volatile.Read(ref storyReady)==0){wake.WaitOne();continue;}
                    diagnostic="opening-soundmap";
                    try{EnsureService();}
                    catch(ThreadAbortException){throw;}
                    catch(Exception error){diagnostic="passive-open-failed-"+error.GetType().Name;CloseDemand();continue;}
                    if(url==null||link.SoundMap.OpenWindow&&window==null){CloseDemand();continue;}
                }
                if(service.HasExited||window!=null&&window.HasExited){
                    CloseDemand();diagnostic="closed";continue;
                }
                if(url==null&&Stopwatch.GetTimestamp()>=reconnectAt){Connect(true);reconnectAt=Stopwatch.GetTimestamp()+Stopwatch.Frequency;}
                if(Volatile.Read(ref storyReady)!=0)SendLatest();
                wake.WaitOne(Math.Max(1,1000/SampleHz));
            }
        }
        private void Run()
        {
            try{
                link=InGameSettingsLink.Load(pointer);Volatile.Write(ref sampleHz,link.SoundMap.SampleHz);
                if(!link.SoundMap.Enabled){diagnostic="disabled";return;}
                if(viewOnlyMap&&(link.ControllerEnabled||link.SoundMap.AutoStartService))throw new InvalidDataException("Map qualification requires externally owned service and disabled controller");
                Volatile.Write(ref enabled,1);
                if(openOnRequest){RunOnDemand();return;}
                diagnostic="waiting-story-mode";
                long reconnectAt=0;
                while(Volatile.Read(ref stopped)==0){
                    if(useVisibility&&!AcousticSettingsStore.Load(link.WorkspaceRoot,link.SettingsPath).SoundMapVisible){if(attempted)CloseOwned();diagnostic="hidden";attempted=false;url=null;token=null;wake.WaitOne(200);continue;}
                    if(Volatile.Read(ref storyReady)!=0)EnsureService();
                    if(viewOnlyMap&&attempted&&url==null)break;
                    if(!viewOnlyMap&&attempted&&url==null&&Stopwatch.GetTimestamp()>=reconnectAt){Connect(false);reconnectAt=Stopwatch.GetTimestamp()+Stopwatch.Frequency;}
                    SendLatest();
                    wake.WaitOne(Math.Max(1,1000/SampleHz));
                }
            }catch(Exception e){diagnostic="passive-failed-"+e.GetType().Name;}
            finally{
                Volatile.Write(ref workerEnded,1);
                Volatile.Write(ref enabled,0);
                Volatile.Write(ref openRequest,0);
                // Only the dedicated process/window and capability-owned service are stopped.
                bool serviceOwned=service!=null||openOnRequest&&serviceWasOwned,windowOwned=window!=null||openOnRequest&&windowWasOwned;CloseOwned();
                if(link!=null&&link.SoundMap.Enabled)try{string result=AcousticSettingsStore.PrivatePath(link.WorkspaceRoot,".local/soundmap/passive-result.json");InGameSettingsLink.LocalFile(result);Directory.CreateDirectory(Path.GetDirectoryName(result));File.WriteAllText(result,new JavaScriptSerializer().Serialize(new{schemaVersion=1,kind="passive-listener",diagnostic=diagnostic,accepted=accepted,expired=expired,serviceOwned=serviceOwned,windowOwned=windowOwned,audioOpened=false,sensingStarted=false,stopped=true}));}catch{diagnostic="passive-result-write-failed";}
            }
        }
        private void CloseOwned(){
            if(window!=null){try{if(!window.HasExited){window.CloseMainWindow();window.WaitForExit(500);}}catch{}finally{window.Dispose();window=null;}}
            if(service!=null){try{if(!service.HasExited){if(Connect(true))Request("/api/service/stop",new{ownerId=owner});service.WaitForExit(500);}}catch{}finally{service.Dispose();service=null;}}
            if(job!=null){job.Dispose();job=null;}
        }
        public void Dispose(){RequestStop();var worker=thread;if(worker!=null&&worker!=Thread.CurrentThread&&!worker.Join(6500))throw new TimeoutException("Passive worker still owns resources");wake.Dispose();}
    }
}
