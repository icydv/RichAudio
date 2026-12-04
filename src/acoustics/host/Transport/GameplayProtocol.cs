// Owned current-user snapshot transport. No game or endpoint dependency.
using System;using System.Collections.Generic;using System.Diagnostics;using System.IO;using System.IO.Pipes;using System.Runtime.InteropServices;using System.Runtime.Serialization;using System.Runtime.Serialization.Json;using System.Security.AccessControl;using System.Security.Principal;using System.Text;using System.Threading;
namespace RichAudio.Beacon.Transport {
 [DataContract] public sealed class GameplayVehicle {
  [DataMember(Name="id",IsRequired=true)]public string Id;
  [DataMember(Name="generation",IsRequired=true)]public int Generation;
  [DataMember(Name="observationTicks",IsRequired=true)]public long ObservationTicks;
  [DataMember(Name="model",IsRequired=true)]public uint Model;
  [DataMember(Name="context",IsRequired=true)]public string Context;
  [DataMember(Name="position",IsRequired=true)]public double[] Position;
  [DataMember(Name="velocity",IsRequired=true)]public double[] Velocity;
  [DataMember(Name="forward",IsRequired=true)]public double[] Forward;
  [DataMember(Name="up",IsRequired=true)]public double[] Up;
  [DataMember(Name="operatingPoint",IsRequired=true)]public double OperatingPoint;
  // Producer-side provenance for a dedicated request. This does not expand
  // the ordinary gameplay observation sent on the wire.
  [IgnoreDataMember]public string SourceOperatingEvidence;
  [DataMember(Name="running",IsRequired=true)]public bool Running;
  [DataMember(Name="valid",IsRequired=true)]public bool Valid;
  // Attachment is independent of the selected acoustic bank context. Missing
  // legacy evidence never grants the listener-local airflow layer.
  [DataMember(Name="riderAttached",EmitDefaultValue=false)]public bool? RiderAttached;
  [DataMember(Name="riderViewAttached",EmitDefaultValue=false)]public bool? RiderViewAttached;
 }
 [DataContract] public sealed class GameplayVehicleObservation02 {
  [DataMember(Name="id",IsRequired=true)]public string Id;
  [DataMember(Name="generation",IsRequired=true)]public int Generation;
  [DataMember(Name="observationTicks",IsRequired=true)]public long ObservationTicks;
  [DataMember(Name="model",IsRequired=true)]public uint Model;
  [DataMember(Name="context",IsRequired=true)]public string Context;
  [DataMember(Name="position",IsRequired=true)]public double[] Position;
  [DataMember(Name="velocity",IsRequired=true)]public double[] Velocity;
  [DataMember(Name="forward",IsRequired=true)]public double[] Forward;
  [DataMember(Name="up",IsRequired=true)]public double[] Up;
  [DataMember(Name="operatingPoint")]public double? OperatingPoint;
  [DataMember(Name="operatingPointEvidence",IsRequired=true)]public string OperatingPointEvidence;
  [DataMember(Name="running",IsRequired=true)]public bool Running;
  [DataMember(Name="valid",IsRequired=true)]public bool Valid;
  // Attachment is independent of the selected acoustic bank context. Missing
  // legacy evidence never grants the listener-local airflow layer.
  [DataMember(Name="riderAttached",EmitDefaultValue=false)]public bool? RiderAttached;
  [DataMember(Name="riderViewAttached",EmitDefaultValue=false)]public bool? RiderViewAttached;
 }
 [DataContract] public sealed class GameplayInterior {
  [DataMember(Name="proxy",IsRequired=true)]public int Proxy;
  [DataMember(Name="archetype",IsRequired=true)]public uint Archetype;
  [DataMember(Name="origin",IsRequired=true)]public double[] Origin;
  [DataMember(Name="observationTicks",IsRequired=true)]public long ObservationTicks;
 }
 // Observation evidence only. The scene consumes GameplayInterior separately.
 [DataContract] public sealed class CameraInteriorReadback {
  [DataMember(Name="proxy")]public int? Proxy;
  [DataMember(Name="ready")]public bool? Ready;
  [DataMember(Name="archetype")]public uint? Archetype;
  [DataMember(Name="origin")]public double[] Origin;
  [DataMember(Name="sampleTicks")]public long SampleTicks;
  [DataMember(Name="outcome")]public string Outcome;
 }
 [DataContract] public sealed class GameplayFrame {
  [DataMember(Name="version",IsRequired=true)]public int Version=1;
  [DataMember(Name="session",IsRequired=true)]public string Session;
  [DataMember(Name="listener",IsRequired=true)]public ListenerState Listener;
  [DataMember(Name="vehicles",IsRequired=true)]public GameplayVehicle[] Vehicles;
  [DataMember(Name="vehicleObservations02",EmitDefaultValue=false)]public GameplayVehicleObservation02[] VehicleObservations02;
  // Absolute expiry in the original publisher's host-clock domain. Zero is the
  // unchanged legacy contract; accepted SHV frames carry their shorter lease.
  [DataMember(Name="validThroughTicks",EmitDefaultValue=false)]public long ValidThroughTicks;
  // The normal supervisor's immutable validation epoch. This is neither an
  // observation timestamp nor runtime map-activation evidence.
  [DataMember(Name="worldPreparationStartedUtc",EmitDefaultValue=false)]public string WorldPreparationStartedUtc;
  [DataMember(Name="worldPreparationManifestSha256",EmitDefaultValue=false)]public string WorldPreparationManifestSha256;
  [DataMember(Name="worldPreparationCatalogueSha256",EmitDefaultValue=false)]public string WorldPreparationCatalogueSha256;
  [DataMember(Name="worldPreparationRevision",EmitDefaultValue=false)]public long WorldPreparationRevision;
  [DataMember(Name="cameraInterior01",EmitDefaultValue=false)]public GameplayInterior CameraInterior01;
  [DataMember(Name="cameraInteriorReadback",EmitDefaultValue=false)]public CameraInteriorReadback CameraInteriorReadback;
  // Used by the one-car developer host. Ordinary gameplay frames omit these.
  [DataMember(Name="powertrainRevision",EmitDefaultValue=false)]public long PowertrainRevision;
  [DataMember(Name="powertrainGate",EmitDefaultValue=false)]public string PowertrainGate;
  [DataMember(Name="operatingPointEvidence",EmitDefaultValue=false)]public string OperatingPointEvidence;
 }
 public static class GameplayWire {
  public const int MaximumBytes=32768;
  public const int MaximumVehicles=32;
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetNamedPipeClientProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe,out uint pid);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetNamedPipeServerProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe,out uint pid);
  public static void Peer(PipeStream pipe,int expected,bool server){uint pid;bool ok=server?GetNamedPipeClientProcessId(pipe.SafePipeHandle,out pid):GetNamedPipeServerProcessId(pipe.SafePipeHandle,out pid);Protocol.Check(ok&&pid==(uint)expected,"owned gameplay peer PID");}
  public static PipeSecurity Security(){var sid=WindowsIdentity.GetCurrent().User;var s=new PipeSecurity();s.SetAccessRuleProtection(true,false);s.SetOwner(sid);s.AddAccessRule(new PipeAccessRule(sid,PipeAccessRights.FullControl,AccessControlType.Allow));return s;}
  public static void Validate(GameplayFrame f,string session){
   Protocol.Check(f!=null&&f.Version==1&&f.Session==session,"gameplay session");Protocol.Validate(f.Listener);Protocol.Check(f.Listener.Session==session&&f.Vehicles!=null&&f.Vehicles.Length<=MaximumVehicles,"gameplay frame budget");
   Protocol.Check(f.ValidThroughTicks==0||f.ValidThroughTicks>=f.Listener.ObservationTicks&&(decimal)f.ValidThroughTicks-f.Listener.ObservationTicks<=Stopwatch.Frequency/4m,"gameplay original source expiry");
   if(f.WorldPreparationStartedUtc!=null){DateTimeOffset epoch;Protocol.Check(f.WorldPreparationStartedUtc.Length<=40&&f.WorldPreparationStartedUtc.EndsWith("Z",StringComparison.Ordinal)&&DateTimeOffset.TryParse(f.WorldPreparationStartedUtc,System.Globalization.CultureInfo.InvariantCulture,System.Globalization.DateTimeStyles.RoundtripKind,out epoch),"world preparation epoch");}
   if(f.WorldPreparationManifestSha256!=null||f.WorldPreparationCatalogueSha256!=null||f.WorldPreparationRevision!=0)
    Protocol.Check(f.WorldPreparationRevision>0&&f.WorldPreparationStartedUtc!=null&&PreparationDigest(f.WorldPreparationManifestSha256)&&
     PreparationDigest(f.WorldPreparationCatalogueSha256),"exact map preparation artifacts");
   var interior=f.CameraInterior01;
   if(interior!=null){
    Protocol.Check(f.Listener.Valid&&!f.Listener.Paused&&f.WorldPreparationStartedUtc!=null&&interior.Proxy>0&&interior.Archetype!=0&&
     interior.ObservationTicks>=0&&Math.Abs((decimal)interior.ObservationTicks-f.Listener.ObservationTicks)<=Stopwatch.Frequency/20m&&
     interior.Origin!=null&&interior.Origin.Length==3,"camera interior observation");
    foreach(double coordinate in interior.Origin)Protocol.Check(Protocol.Finite(coordinate)&&Math.Abs(coordinate)<=100000,"camera interior origin");
   }
   var seen=new HashSet<string>();foreach(var v in f.Vehicles){Protocol.Check(v!=null&&v.Id!=null&&System.Text.RegularExpressions.Regex.IsMatch(v.Id,"\\A[\\w:-]{1,64}\\z")&&seen.Add(v.Id)&&v.Generation>0&&(v.Context=="player"||v.Context=="npc"),"vehicle identity/context");
    Protocol.Check(Protocol.Finite(v.OperatingPoint)&&v.OperatingPoint>=0&&v.OperatingPoint<=1,"observed operating ratio");
    Protocol.Check(v.ObservationTicks>=0&&Math.Abs(v.ObservationTicks-f.Listener.ObservationTicks)<=Stopwatch.Frequency/20,"source sampling clock");
    foreach(var a in new[]{v.Position,v.Velocity,v.Forward,v.Up}){Protocol.Check(a!=null&&a.Length==3,"vehicle vector");foreach(double x in a)Protocol.Check(Protocol.Finite(x)&&Math.Abs(x)<=100000,"vehicle vector bounds");}
    double speed=Norm(v.Velocity),dot=0;for(int i=0;i<3;i++)dot+=v.Forward[i]*v.Up[i];Protocol.Check(speed<=100&&Math.Abs(Norm(v.Forward)-1)<1e-4&&Math.Abs(Norm(v.Up)-1)<1e-4&&Math.Abs(dot)<1e-4,"vehicle basis/speed");
   }
   if(f.PowertrainGate!=null||f.PowertrainRevision!=0){
    Protocol.Check(f.PowertrainRevision>0,"powertrain revision");
    if(f.PowertrainGate=="withdraw")Protocol.Check(f.Vehicles.Length==0,"powertrain withdrawal must carry no audio contributors");
    else{
     Protocol.Check((f.PowertrainGate=="prepare"||f.PowertrainGate=="voice"||f.PowertrainGate=="mute")&&f.Vehicles.Length==1,
       "single contributor required for private powertrain PCM");
     var car=f.Vehicles[0];
     long earliest=Math.Min(f.Listener.ObservationTicks,car.ObservationTicks);
     // The receiving host separately binds this admissible wire shape to
     // its single configured model and context.
     Protocol.Check((car.Model==0xb779a091u&&car.Context=="player"||car.Model==PlayableConfiguration.X80StockModel)&&car.Running&&car.Valid&&
       f.ValidThroughTicks>0&&(decimal)f.ValidThroughTicks-earliest<=Stopwatch.Frequency/4m,
       "powertrain original contributor expiry");
    }
   }
   if(f.VehicleObservations02!=null){Protocol.Check(f.VehicleObservations02.Length<=MaximumVehicles,"diagnostic observation budget");
   var seenObservations=new HashSet<string>();foreach(var v in f.VehicleObservations02){Protocol.Check(v!=null&&v.Valid&&v.Model!=0&&v.Id!=null&&System.Text.RegularExpressions.Regex.IsMatch(v.Id,"\\A[\\w:-]{1,64}\\z")&&seenObservations.Add(v.Id)&&v.Generation>0&&(v.Context=="player"||v.Context=="npc"),"vehicle identity/context");
    Protocol.Check(!v.OperatingPoint.HasValue&&v.OperatingPointEvidence=="unavailable","transport mechanical signal must remain unavailable");
    if(v.OperatingPoint.HasValue)Protocol.Check(Protocol.Finite(v.OperatingPoint.Value)&&v.OperatingPoint.Value>=0&&v.OperatingPoint.Value<=1,"observed operating ratio");
    Protocol.Check(v.ObservationTicks>=0&&Math.Abs(v.ObservationTicks-f.Listener.ObservationTicks)<=Stopwatch.Frequency/20,"source sampling clock");
    foreach(var a in new[]{v.Position,v.Velocity,v.Forward,v.Up}){Protocol.Check(a!=null&&a.Length==3,"vehicle vector");foreach(double x in a)Protocol.Check(Protocol.Finite(x)&&Math.Abs(x)<=100000,"vehicle vector bounds");}
    double speed=Norm(v.Velocity),dot=0;for(int i=0;i<3;i++)dot+=v.Forward[i]*v.Up[i];Protocol.Check(speed<=100&&Math.Abs(Norm(v.Forward)-1)<1e-4&&Math.Abs(Norm(v.Up)-1)<1e-4&&Math.Abs(dot)<1e-4,"vehicle basis/speed");
   }
   }
  }
  static bool PreparationDigest(string value){
   if(value==null||value.Length!=64)return false;
   foreach(char c in value)if(!(c>='a'&&c<='f'||c>='0'&&c<='9'))return false;
   return true;
  }
  static double Norm(double[] a){return Math.Sqrt(a[0]*a[0]+a[1]*a[1]+a[2]*a[2]);}
  public static byte[] Encode(GameplayFrame f,string session){Validate(f,session);using(var m=new MemoryStream()){new DataContractJsonSerializer(typeof(GameplayFrame)).WriteObject(m,f);Protocol.Check(m.Length<=MaximumBytes,"gameplay packet size");return m.ToArray();}}
  public static GameplayFrame Decode(byte[] b,string session){Protocol.Check(b!=null&&b.Length>0&&b.Length<=MaximumBytes,"gameplay packet size");new UTF8Encoding(false,true).GetString(b);using(var m=new MemoryStream(b)){var f=(GameplayFrame)new DataContractJsonSerializer(typeof(GameplayFrame)).ReadObject(m);Validate(f,session);return f;}}
  public static NamedPipeServerStream Server(string name){return new NamedPipeServerStream(name,PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous,MaximumBytes,MaximumBytes,Security());}
  public static byte[] Read(PipeStream p){return Read(p,1000);}
  public static byte[] Read(PipeStream p,int idleMilliseconds){
   Protocol.Check(idleMilliseconds>=1000&&idleMilliseconds<=30000,"bounded gameplay idle wait");
   var h=ReadExact(p,4,idleMilliseconds);int n=BitConverter.ToInt32(h,0);Protocol.Check(n>0&&n<=MaximumBytes,"gameplay frame length");return ReadExact(p,n,1000);
  }
  static byte[] ReadExact(PipeStream p,int n,int firstWaitMs){var b=new byte[n];int at=0;while(at<n){int got=PipeDeadline.Read(p,b,at,n-at,at==0?firstWaitMs:1000,"gameplay transport stalled");if(got==0)throw new EndOfStreamException();at+=got;}return b;}
  public static void Write(PipeStream p,byte[] b){var frame=new byte[b.Length+4];Buffer.BlockCopy(BitConverter.GetBytes(b.Length),0,frame,0,4);Buffer.BlockCopy(b,0,frame,4,b.Length);TransportStop.Write(p,frame);}
 }
 public sealed class GameplayPublisher:IDisposable {
  readonly object gate=new object();readonly AutoResetEvent wake=new AutoResetEvent(false);readonly string session;Thread thread;volatile bool stop;GameplayFrame latest;readonly GameplayOperatingPending operating;string endpoint;int expectedPid;NamedPipeClientStream pipe;
  public long Sent,Expired,Failures,Superseded,Unavailable;readonly TimingSeries02 serialization=new TimingSeries02();
  public object Metrics(){return new{sent=Interlocked.Read(ref Sent),expired=Interlocked.Read(ref Expired),failures=Interlocked.Read(ref Failures),superseded=Interlocked.Read(ref Superseded),unavailable=Interlocked.Read(ref Unavailable),queueCapacity=1,serialization=serialization.Snapshot()};}
  public GameplayPublisher(string session,bool operatingFeed=false){this.session=session;if(operatingFeed)operating=new GameplayOperatingPending(session);}
  internal object[] OperatingDelivery(){return operating==null?new object[0]:operating.Readback();}
  public void Start(){thread=new Thread(Run){IsBackground=true,Name="RichAudio gameplay latest snapshot"};thread.Start();}
  public void Configure(string name,int pid){lock(gate){endpoint=name;expectedPid=pid;var p=pipe;pipe=null;if(p!=null)p.Dispose();}wake.Set();}
  public void Publish(GameplayFrame frame){if(Interlocked.Exchange(ref latest,frame)!=null)Interlocked.Increment(ref Superseded);if(operating!=null)operating.Pose(frame,Stopwatch.GetTimestamp());wake.Set();}
  public void PublishOperating(GameplayOperatingBatch batch){if(operating==null)return;batch.Validate(session);operating.Offer(batch,Stopwatch.GetTimestamp());wake.Set();}
  void Run(){while(!stop){wake.WaitOne(50);if(stop)break;var f=Interlocked.Exchange(ref latest,null);var samples=operating==null?null:operating.Take(Stopwatch.GetTimestamp());if(f==null&&(samples==null||samples.Length==0))continue;
   try{string name;int pid;lock(gate){name=endpoint;pid=expectedPid;}if(name==null||pid<=0){Interlocked.Increment(ref Unavailable);continue;}
    if(f!=null&&((Stopwatch.GetTimestamp()-f.Listener.ObservationTicks)*1000d/Stopwatch.Frequency>250||
       f.ValidThroughTicks!=0&&Stopwatch.GetTimestamp()>f.ValidThroughTicks)){Expired++;continue;}
    NamedPipeClientStream p;lock(gate)p=pipe;if(p==null){p=new NamedPipeClientStream(".",name,PipeDirection.InOut,PipeOptions.Asynchronous);bool kept=false;try{p.Connect(150);GameplayWire.Peer(p,pid,false);lock(gate){if(stop||name!=endpoint||pid!=expectedPid)continue;pipe=p;kept=true;}}finally{if(!kept)p.Dispose();}}
    if(f!=null){
     long encodeBegan=Stopwatch.GetTimestamp();byte[] b;try{b=GameplayWire.Encode(f,session);}finally{serialization.Add(ObservationTiming02.Ms(Stopwatch.GetTimestamp()-encodeBegan));}
     long now=Stopwatch.GetTimestamp();if((now-f.Listener.ObservationTicks)*1000d/Stopwatch.Frequency>250||f.ValidThroughTicks!=0&&now>f.ValidThroughTicks){Expired++;continue;}
     GameplayWire.Write(p,b);TransportStop.Ack(p,TransportStop.Accepted);Sent++;
    }
    if(samples!=null)foreach(var item in samples){
     if(item.Samples[0].Expires<=Stopwatch.GetTimestamp()){operating.Mark("expired",item,Stopwatch.GetTimestamp());continue;}
     GameplayWire.Write(p,item.Encode(session));TransportStop.Ack(p,TransportStop.Accepted);
     operating.Mark("forwarded",item,Stopwatch.GetTimestamp());
    }
   }catch(ThreadAbortException){throw;}catch{Failures++;lock(gate){var p=pipe;pipe=null;if(p!=null)p.Dispose();}wake.WaitOne(200);}
  }}
  public void RequestStop(){stop=true;wake.Set();lock(gate){if(pipe!=null)pipe.Dispose();pipe=null;}}
  public void Dispose(){RequestStop();if(thread!=null&&!thread.Join(1500))throw new TimeoutException("gameplay publisher cleanup");wake.Dispose();}
 }
}
