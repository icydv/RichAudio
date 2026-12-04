// Preparation worker and advisory initial-pose writer. No native call, audio,
// game mutation or endpoint; Capture offers only copied in-memory values.
using System;
using System.Diagnostics;
using System.IO;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;
namespace RichAudio.Preparation {
 [DataContract] sealed class InitialObservation01 {
  [DataMember(IsRequired=true)] public int Schema=1;
  [DataMember(IsRequired=true)] public string Kind="RichAudioInitialWorldObservation01";
  [DataMember(IsRequired=true)] public string GameExecutableSHA256,session,origin="normal-gameplay-observation",receivedUtc;
  [DataMember(IsRequired=true)] public long sequence,generation;
  [DataMember(IsRequired=true)] public double geometryTimeMs,sourceAgeMs;
  [DataMember(IsRequired=true)] public double[] listener;
  [DataMember(IsRequired=true)] public double[][] sources=new double[0][];
 }
 [DataContract] public sealed class WarmupBinding {
  [DataMember] public string RelativePath;
  [DataMember] public string SHA256;
 }
 [DataContract] public sealed class WarmupConfiguration {
  [DataMember] public int Schema;
  [DataMember] public bool Enabled;
  [DataMember] public string WorkspaceRoot;
  [DataMember] public string GameRoot;
  [DataMember] public string GameExecutableSHA256;
  [DataMember] public string CodeWalkerRoot;
  [DataMember] public string CodeWalkerCoreSHA256;
  [DataMember] public string PowerShellPath;
  [DataMember] public string PowerShellSHA256;
  [DataMember] public string OutputRoot;
  [DataMember] public WarmupBinding[] Sources;
  [DataMember] public int MaximumSeconds;
  [DataMember] public int MaximumStageSeconds;
  [DataMember] public int MaximumMemoryMiB;
  [DataMember] public int MaximumGeometryResources;
  [DataMember] public bool ImportQualifiedGeometry;
  [DataMember(EmitDefaultValue=false)] public string NodeExecutable;
  [DataMember(EmitDefaultValue=false)] public string NodeSHA256;
  [DataMember(EmitDefaultValue=false)] public WarmupBinding[] CodeWalkerDependencies;
  [DataMember(EmitDefaultValue=false)] public int MaximumBatches;
  [DataMember(EmitDefaultValue=false)] public int MaximumTotalSeconds;
 }
 [DataContract] sealed class SupervisorStatus01 {
  [DataMember] public int Schema=1;
  [DataMember] public string RecordedUtc,State,Stage,InitialObservationState;
  [DataMember(EmitDefaultValue=false)] public string BatchId,BatchStartedUtc;
  [DataMember] public int Batch,MaximumBatches;
  [DataMember] public bool Running,WorkerJoined;
 }
 [DataContract] internal sealed class WorldGeometrySummary01 {
  [DataMember] public int Schema {get;set;}
  [DataMember] public int SelectedYbnCount {get;set;}
  [DataMember] public string ResolvedCatalogSHA256 {get;set;}
  [DataMember] public string ValidationEpochUtc01 {get;set;}
  [DataMember] public WorldGeometryBinding01 InputBinding {get;set;}
  [DataMember] public WorldGeometryQueue01 GeometryQueue {get;set;}
 }
 [DataContract] internal sealed class WorldGeometryBinding01 {
  [DataMember] public string GameExecutableSHA256 {get;set;}
  [DataMember] public string CodeWalkerCoreSHA256 {get;set;}
 }
 [DataContract] internal sealed class WorldGeometryQueue01 {
  [DataMember] public int? eligible {get;set;}
  [DataMember] public int? prepared {get;set;}
  [DataMember] public int? pending {get;set;}
  [DataMember] public int? failed {get;set;}
  [DataMember] public int? unattempted {get;set;}
 }
 [DataContract] sealed class WorldPreparationStage01 {
  [DataMember] public string RunId {get;set;}
  [DataMember] public string State {get;set;}
  [DataMember] public string Stage {get;set;}
 }
 [DataContract] sealed class WorldGeometryPhase01 {
  [DataMember] public int Schema {get;set;}
  [DataMember] public string RunId {get;set;}
  [DataMember] public string SupervisorBatchId {get;set;}
  [DataMember] public string ParentInvocationId {get;set;}
  [DataMember] public string State {get;set;}
 }
 [DataContract] internal sealed class WorldIndexProgress01 {
  [DataMember] public string RunId {get;set;}
  [DataMember] public string SupervisorBatchId {get;set;}
  [DataMember] public string State {get;set;}
  [DataMember] public string Archive {get;set;}
  [DataMember] public int? CompletedArchives {get;set;}
  [DataMember] public int? PlannedArchives {get;set;}
  [DataMember] public int? PlacementFilesChecked {get;set;}
  [DataMember] public int? PlacementFilesSelected {get;set;}
  [DataMember] public int? PlacementFilesFailed {get;set;}
  [DataMember] public double? ElapsedSeconds {get;set;}
 }
 internal sealed class WorldWarmupProgress01 {
  internal readonly string State,Stage,Epoch,GeometryPhase;
  internal readonly int Batch,MaximumBatches;
  internal readonly bool Running,WorkerJoined,Resumable;
  internal readonly WorldGeometryQueue01 Count;
  internal readonly WorldIndexProgress01 Index;
  internal WorldWarmupProgress01(string state,string stage,string epoch,int batch,int maximum,bool running,bool joined,bool resumable,WorldGeometryQueue01 count,WorldIndexProgress01 index,string geometryPhase){
   State=state;Stage=stage;Epoch=epoch;Batch=batch;MaximumBatches=maximum;Running=running;WorkerJoined=joined;Resumable=resumable;Count=count;Index=index;GeometryPhase=geometryPhase;
  }
 }
 [DataContract] sealed class ContinuationCheckpoint01 {
  [DataMember] public int Schema {get;set;}
  [DataMember] public string Kind {get;set;}
  [DataMember] public string SupervisorBatchId {get;set;}
  [DataMember] public string RunId {get;set;}
  [DataMember] public string Reason {get;set;}
  [DataMember] public string InputFingerprint {get;set;}
  [DataMember] public string GameExecutableSHA256 {get;set;}
  [DataMember] public string CodeWalkerCoreSHA256 {get;set;}
  [DataMember] public string CatalogSHA256 {get;set;}
  [DataMember] public string ManifestSHA256 {get;set;}
  [DataMember] public string GeneratedUtc {get;set;}
  [DataMember] public bool Resumable {get;set;}
  [DataMember] public bool WorkerClosureVerified {get;set;}
  [DataMember] public bool UnknownClosure {get;set;}
  [DataMember] public int PendingResources {get;set;}
  [DataMember] public int FailedResources {get;set;}
  [DataMember] public int EligibleResources {get;set;}
 }
 [DataContract] sealed class ContinuationBinding01 {[DataMember] public string Fingerprint {get;set;}}
 public sealed class WorldWarmupSupervisor {
  readonly ManualResetEvent stop=new ManualResetEvent(false);
  volatile string state="not-started";
  string workflowStartedUtc;
  sealed class PriorityPose01 {internal string Session;internal long Sequence,Generation,Ticks;internal double[] Position;}
  sealed class PriorityBinding01 {internal string Output,GameSHA256;}
  readonly object priorityGate=new object();PriorityPose01 priorityPending;PriorityBinding01 priorityBinding;
  string prioritySession;bool priorityAccepted;int priorityWriter,priorityAttempts;long priorityNextAttempt;
  volatile string priorityState="waiting-valid-configuration";
  int used;
  OwnedJob activeJob;
  public string State { get { return state; } }
  public string StartedUtc { get { return workflowStartedUtc; } }
  public string InitialObservationState {get{return priorityState;}}
  // Capture offers memory only. No file operation, wait or host is involved.
  // A contended metadata lock simply withholds this advisory offer.
  public bool OfferInitialObservation01(string session,long sequence,long generation,long observedTicks,long clockFrequency,double[] position){
   if(stop.WaitOne(0)||clockFrequency!=Stopwatch.Frequency||sequence<0||sequence>9007199254740991L||generation<1||generation>9007199254740991L||session==null||!System.Text.RegularExpressions.Regex.IsMatch(session,"\\A[a-f0-9]{32}\\z")||position==null||position.Length!=3)return false;
   foreach(double x in position)if(Double.IsNaN(x)||Double.IsInfinity(x)||Math.Abs(x)>100000)return false;
   long now=Stopwatch.GetTimestamp();if(observedTicks<0||(decimal)now-observedTicks>Stopwatch.Frequency/2m||(decimal)observedTicks-now>Stopwatch.Frequency/500m)return false;
   if(!Monitor.TryEnter(priorityGate))return false;
   try{
    if(stop.WaitOne(0)||priorityAccepted||priorityAttempts>=8||prioritySession!=null&&prioritySession!=session)return false;
    if(prioritySession==null)prioritySession=session;
    if(priorityPending==null||(decimal)now-priorityPending.Ticks>Stopwatch.Frequency/2m)priorityPending=new PriorityPose01{Session=session,Sequence=sequence,Generation=generation,Ticks=observedTicks,Position=(double[])position.Clone()};
   }finally{Monitor.Exit(priorityGate);}
   QueuePriority01();return true;
  }
  void QueuePriority01(){
   if(stop.WaitOne(0)||Volatile.Read(ref priorityBinding)==null||Stopwatch.GetTimestamp()<Interlocked.Read(ref priorityNextAttempt))return;
   if(Interlocked.CompareExchange(ref priorityWriter,1,0)==0)ThreadPool.QueueUserWorkItem(delegate{WritePriority01();});
  }
  static bool ExistingPriority01(string target,PriorityPose01 pose,string gameSHA,string epoch){
   if(!File.Exists(IoPath(target)))return false;
   var value=ReadStatus<InitialObservation01>(target,8192);
   DateTimeOffset received,start;if(value==null||value.Schema!=1||value.Kind!="RichAudioInitialWorldObservation01"||value.GameExecutableSHA256!=gameSHA||value.session!=pose.Session||value.origin!="normal-gameplay-observation"||value.sequence<0||value.sequence>9007199254740991L||value.generation<1||value.generation>9007199254740991L||Double.IsNaN(value.geometryTimeMs)||Double.IsInfinity(value.geometryTimeMs)||value.geometryTimeMs<0||value.listener==null||value.listener.Length!=3||value.sources==null||value.sources.Length>2||Double.IsNaN(value.sourceAgeMs)||Double.IsInfinity(value.sourceAgeMs)||value.sourceAgeMs<0||value.sourceAgeMs>500||value.receivedUtc==null||!System.Text.RegularExpressions.Regex.IsMatch(value.receivedUtc,"\\A[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\\.[0-9]{1,7})?Z\\z")||!DateTimeOffset.TryParse(value.receivedUtc,CultureInfo.InvariantCulture,DateTimeStyles.RoundtripKind,out received)||!DateTimeOffset.TryParse(epoch,CultureInfo.InvariantCulture,DateTimeStyles.RoundtripKind,out start)||received<start.AddSeconds(-2)||received>DateTimeOffset.UtcNow.AddMilliseconds(250))return false;
   foreach(double x in value.listener)if(Double.IsNaN(x)||Double.IsInfinity(x)||Math.Abs(x)>100000)return false;
   foreach(var p in value.sources){if(p==null||p.Length!=3)return false;foreach(double x in p)if(Double.IsNaN(x)||Double.IsInfinity(x)||Math.Abs(x)>100000)return false;}return true;
  }
  void WritePriority01(){
   string pendingFile=null,lockPath=null;FileStream writerLock=null;PriorityPose01 pose=null;
   try{
    var binding=Volatile.Read(ref priorityBinding);if(binding==null||stop.WaitOne(0))return;
    lock(priorityGate){if(priorityAccepted||priorityAttempts>=8)return;pose=priorityPending;priorityPending=null;}
    if(pose==null)return;long now=Stopwatch.GetTimestamp();double age=(now-pose.Ticks)*1000d/Stopwatch.Frequency;
    if(age< -2||age>500){priorityState="stale-offer-withheld";return;}
    Interlocked.Increment(ref priorityAttempts);string target=Path.Combine(binding.Output,"geometry","initial-observation01.json");NoLinks(target);Directory.CreateDirectory(IoPath(Path.GetDirectoryName(target)));lockPath=target+".lock";
    writerLock=new FileStream(IoPath(lockPath),FileMode.CreateNew,FileAccess.Write,FileShare.None);
    if(ExistingPriority01(target,pose,binding.GameSHA256,workflowStartedUtc)){lock(priorityGate){priorityAccepted=true;priorityPending=null;}priorityState=stop.WaitOne(0)?"cancelled":"existing-first-position-preserved";return;}
    pendingFile=target+".pending-"+Guid.NewGuid().ToString("N");
    age=(Stopwatch.GetTimestamp()-pose.Ticks)*1000d/Stopwatch.Frequency;
    var value=new InitialObservation01{GameExecutableSHA256=binding.GameSHA256,session=pose.Session,sequence=pose.Sequence,generation=pose.Generation,geometryTimeMs=pose.Ticks*1000d/Stopwatch.Frequency,sourceAgeMs=Math.Max(0,age),listener=pose.Position,receivedUtc=DateTime.UtcNow.ToString("o",CultureInfo.InvariantCulture)};
    using(var stream=new FileStream(IoPath(pendingFile),FileMode.CreateNew,FileAccess.Write,FileShare.None))new DataContractJsonSerializer(typeof(InitialObservation01)).WriteObject(stream,value);
    // Recheck original acquisition after directory/lock/serialization work.
    // Stop cannot preempt an OS rename already executing; it prevents any
    // queued offer from entering this commit after cancellation is observed.
    now=Stopwatch.GetTimestamp();age=(now-pose.Ticks)*1000d/Stopwatch.Frequency;
    if(stop.WaitOne(0)||age< -2||age>500){priorityState=stop.WaitOne(0)?"cancelled":"stale-offer-withheld";return;}
    if(File.Exists(IoPath(target)))File.Replace(IoPath(pendingFile),IoPath(target),null);else File.Move(IoPath(pendingFile),IoPath(target));pendingFile=null;
    lock(priorityGate){priorityAccepted=true;priorityPending=null;}priorityState=stop.WaitOne(0)?"cancelled":"initial-position-retained";
   }catch(Exception){priorityState=stop.WaitOne(0)?"cancelled":priorityAttempts>=8?"bounded-priority-write-failed":"priority-write-deferred";Interlocked.Exchange(ref priorityNextAttempt,Stopwatch.GetTimestamp()+Stopwatch.Frequency);}
   finally{if(pendingFile!=null)try{File.Delete(IoPath(pendingFile));}catch(Exception){}if(writerLock!=null){writerLock.Dispose();try{File.Delete(IoPath(lockPath));}catch(Exception){}}Interlocked.Exchange(ref priorityWriter,0);}
  }
  // RPH can load the DLL from its cache. Configuration remains beside the
  // installed plugin in the game's Plugins directory, not beside that copy.
  public static string ConfigurationForGameExecutable(string executable){return Path.Combine(Path.GetDirectoryName(Path.GetFullPath(executable)),"Plugins","RichAudio.WorldWarmup.json");}
  bool Begin() {
   if(Interlocked.Exchange(ref used,1)!=0)return false;
   workflowStartedUtc=DateTime.UtcNow.ToString("o",CultureInfo.InvariantCulture);
   state="queued";return true;
  }
  public void Start(string configurationPath,string currentGameExecutable) {
   if(Begin())ThreadPool.QueueUserWorkItem(delegate { Run(configurationPath,currentGameExecutable,false,false,null); });
  }
  // The on-demand bridge already runs on a worker and waits there through the
  // owned job's closure. The automatic RPH entry keeps its existing API.
  internal void RunRequested(string configurationPath,string gameExecutable,bool forceRefresh,bool nativeAudioOnly,Action<WorldWarmupProgress01> publish) {
   if(Begin())Run(configurationPath,gameExecutable,forceRefresh,nativeAudioOnly,publish);
  }
  // No file IO or join on the game fiber. The worker cooperatively cancels,
  // then closes its owned Windows job after a bounded cleanup grace period.
  public void Stop(){stop.Set();priorityState="cancelled";}
  // A framework unload can abort managed workers before cooperative cleanup.
  // Closing the safe job handle needs no worker join or filesystem operation.
  public void AbortAndCloseContainment(){Stop();var owned=Volatile.Read(ref activeJob);if(owned!=null)owned.Dispose();}
  public static string Hash(string filename) {
   using(var stream=OpenRead(filename,FileShare.Read))using(var sha=SHA256.Create())
    return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant();
  }
  static bool Same(string a,string b){return String.Equals(a,b,StringComparison.OrdinalIgnoreCase);}
  static string Full(string value){if(String.IsNullOrWhiteSpace(value)||!Path.IsPathRooted(value))throw new InvalidDataException("absolute-path");return CanonicalPath(value).TrimEnd(Path.DirectorySeparatorChar);}
  internal static string Inside(string root,string relative) {
   if(String.IsNullOrWhiteSpace(relative)||Path.IsPathRooted(relative))throw new InvalidDataException("relative-path");
   string value=CanonicalPath(Path.Combine(root,relative));
   if(!value.StartsWith(root+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new InvalidDataException("path-boundary");
   return value;
  }
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,ExactSpelling=true)]
  static extern uint GetFullPathNameW(string path,uint length,StringBuilder buffer,IntPtr filePart);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,ExactSpelling=true)]
  static extern uint GetFileAttributesW(string path);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,ExactSpelling=true)]
  static extern SafeFileHandle CreateFileW(string path,uint access,FileShare share,IntPtr security,uint disposition,uint flags,IntPtr template);
  static bool IsLongWindowsPath(string value){return Path.DirectorySeparatorChar=='\\'&&value.Length>=248;}
  internal static string CanonicalPath(string value) {
   if(value.StartsWith(@"\\?\",StringComparison.Ordinal)||value.StartsWith(@"\\.\",StringComparison.Ordinal))
    throw new InvalidDataException("device-path");
   if(!IsLongWindowsPath(value))return Path.GetFullPath(value);
   // Win32 normalizes the ordinary path without consulting the CLR host's
   // legacy path switches. Apply the extended prefix only after validation.
   if(value.IndexOf('\0')>=0)throw new InvalidDataException("invalid-path");
   var buffer=new StringBuilder(Math.Min(32768,value.Length+512));
   uint length=GetFullPathNameW(value,(uint)buffer.Capacity,buffer,IntPtr.Zero);
   if(length==0)throw ReadError(Marshal.GetLastWin32Error());
   if(length>=buffer.Capacity)throw new PathTooLongException();
   return buffer.ToString();
  }
  internal static string IoPath(string filename) {
   if(!IsLongWindowsPath(filename)||filename.StartsWith(@"\\?\",StringComparison.Ordinal))return filename;
   string full=CanonicalPath(filename);
   return full.StartsWith(@"\\",StringComparison.Ordinal)?@"\\?\UNC\"+full.Substring(2):@"\\?\"+full;
  }
  static Exception ReadError(int error) {
   if(error==2)return new FileNotFoundException();
   if(error==3)return new DirectoryNotFoundException();
   if(error==5)return new UnauthorizedAccessException();
   return new IOException(new System.ComponentModel.Win32Exception(error).Message,unchecked((int)(0x80070000u|(uint)error)));
  }
  static FileStream OpenRead(string filename,FileShare share) {
   if(!IsLongWindowsPath(filename))return new FileStream(filename,FileMode.Open,FileAccess.Read,share);
   // Passing an extended string to FileStream still runs it through the
   // host's legacy CLR checks. Open the native handle first.
   var handle=CreateFileW(IoPath(filename),0x80000000,share,IntPtr.Zero,3,0x80,IntPtr.Zero);
   if(handle.IsInvalid){int error=Marshal.GetLastWin32Error();handle.Dispose();throw ReadError(error);}
   try{return new FileStream(handle,FileAccess.Read);}
   catch{handle.Dispose();throw;}
  }
  internal static void NoLinks(string filename) {
   for(string p=CanonicalPath(filename);!String.IsNullOrEmpty(p);
       p=IsLongWindowsPath(p)?p.Substring(0,p.LastIndexOf('\\')):Path.GetDirectoryName(p)){
    try{
     uint attributes;
     if(IsLongWindowsPath(p)){
      attributes=GetFileAttributesW(IoPath(p));
      if(attributes==uint.MaxValue)throw ReadError(Marshal.GetLastWin32Error());
     }else attributes=(uint)File.GetAttributes(p);
     if((attributes&(uint)FileAttributes.ReparsePoint)!=0)throw new InvalidDataException("linked-path");
    }
    catch(FileNotFoundException){}
    catch(DirectoryNotFoundException){}
   }
  }
  internal static void Bound(string filename,string expected){NoLinks(filename);if(expected==null||expected.Length!=64||!Same(Hash(filename),expected))throw new InvalidDataException("input-binding");}
  public static WarmupConfiguration ReadConfiguration(string filename,string currentGameExecutable) {
   var c=ReadStatus<WarmupConfiguration>(filename,65536);
   if(c.Schema!=1)throw new InvalidDataException("config-schema");if(!c.Enabled)return c;
   string root=Full(c.WorkspaceRoot),game=Full(c.GameRoot),current=Full(currentGameExecutable),cw=Full(c.CodeWalkerRoot);
   if(!Same(Path.GetFileName(current),"GTA5_Enhanced.exe")||!Same(Path.GetDirectoryName(current),game))throw new InvalidDataException("game-binding");
   Bound(current,c.GameExecutableSHA256);Bound(Path.Combine(cw,"CodeWalker.Core.dll"),c.CodeWalkerCoreSHA256);
   if(c.CodeWalkerDependencies!=null){if(c.CodeWalkerDependencies.Length!=3)throw new InvalidDataException("parser-dependency-count");var names=new System.Collections.Generic.HashSet<string>(StringComparer.OrdinalIgnoreCase);foreach(var b in c.CodeWalkerDependencies){if(b==null||b.RelativePath==null||(b.RelativePath!="CodeWalker.Core.dll"&&b.RelativePath!="SharpDX.dll"&&b.RelativePath!="SharpDX.Mathematics.dll")||!names.Add(b.RelativePath))throw new InvalidDataException("parser-dependency-binding");Bound(Inside(cw,b.RelativePath),b.SHA256);}}
   if(c.NodeExecutable!=null||c.NodeSHA256!=null){string node=Full(c.NodeExecutable);if(!Same(node,Inside(root,"runtime/node.exe")))throw new InvalidDataException("bundled-node-path");Bound(node,c.NodeSHA256);}
   if(!Same(Path.GetFileName(c.PowerShellPath),"pwsh.exe"))throw new InvalidDataException("powershell-host");Bound(Full(c.PowerShellPath),c.PowerShellSHA256);
   string output=Full(c.OutputRoot),local=Path.Combine(root,".local");
   if(!output.StartsWith(local+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)||output.StartsWith(game+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)||Same(output,game))throw new InvalidDataException("private-output");
   NoLinks(output);
   if(c.MaximumSeconds<20||c.MaximumSeconds>3600||c.MaximumStageSeconds<5||c.MaximumStageSeconds>1800||c.MaximumMemoryMiB<256||c.MaximumMemoryMiB>4096||c.MaximumGeometryResources<1||c.MaximumGeometryResources>262144)throw new InvalidDataException("worker-budgets");
   if(c.MaximumBatches!=0||c.MaximumTotalSeconds!=0){if(c.MaximumBatches<1||c.MaximumBatches>4||c.MaximumTotalSeconds<20||c.MaximumTotalSeconds>7200||c.MaximumSeconds>1800||c.MaximumTotalSeconds<c.MaximumSeconds)throw new InvalidDataException("continuation-budgets");}
   if(c.Sources==null||c.Sources.Length<1||c.Sources.Length>256)throw new InvalidDataException("source-bindings");
   bool coordinator=false;var seen=new System.Collections.Generic.HashSet<string>(StringComparer.OrdinalIgnoreCase);
   foreach(var binding in c.Sources){string source=Inside(root,binding.RelativePath);if(!seen.Add(source))throw new InvalidDataException("duplicate-source");Bound(source,binding.SHA256);if(Same(binding.RelativePath.Replace('/','\\'),"tools\\Prepare-InstalledAudioWorld.ps1"))coordinator=true;}
   if(!coordinator)throw new InvalidDataException("missing-coordinator-binding");return c;
  }
  static string Literal(string text){return "'"+text.Replace("'","''")+"'";}
  static bool Within(string root,string value){return Same(root,value)||value.StartsWith(root+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase);}
  internal static WarmupConfiguration ReadMapConfiguration(string filename,string gameExecutable){
   var c=ReadConfiguration(filename,gameExecutable);
   if(!c.Enabled||!c.ImportQualifiedGeometry||c.CodeWalkerDependencies==null||c.NodeExecutable==null)throw new InvalidDataException("world-build-dependencies");
   string game=Full(c.GameRoot);
   if(Within(game,Full(c.WorkspaceRoot))||Within(game,Full(c.CodeWalkerRoot))||Within(game,Full(c.PowerShellPath)))throw new InvalidDataException("world-build-workspace");
   var bound=new System.Collections.Generic.HashSet<string>(StringComparer.OrdinalIgnoreCase);
   foreach(var pin in c.Sources)bound.Add(pin.RelativePath.Replace('\\','/'));
   foreach(string path in new[]{"tools/Prepare-InstalledAudioWorld.ps1","tools/Build-InstalledAcousticCatalog.ps1","tools/Resolve-InstalledGameCache.ps1",
    "tools/Prepare-InstalledCollisionWorld.ps1","tools/Export-InstalledCollision.ps1","src/acoustics/startup/InstalledCatalog.psm1","src/acoustics/startup/CatalogLifecycle.psm1",
    "src/acoustics/startup/CodeWalkerInitialization01.psm1","src/acoustics/integration/PreparationCoordinator.psm1","src/acoustics/world/CodeWalkerCollisionAdapter.cs","src/acoustics/world/world-warmup.mjs"})
    if(!bound.Contains(path))throw new InvalidDataException("world-build-source-closure");
   return c;
  }
  internal static T ReadStatus<T>(string filename,int maximum,string expectedSha256=null) where T:class {
   NoLinks(filename);
   using(var stream=OpenRead(filename,FileShare.Read|FileShare.Delete)){
    if(stream.Length<1||stream.Length>maximum)throw new InvalidDataException("world-status-size");
    if(expectedSha256!=null){
     using(var sha=SHA256.Create())if(!Same(BitConverter.ToString(sha.ComputeHash(stream)).Replace("-",""),expectedSha256))
      throw new InvalidDataException("Setup launcher differs from the package binding.");
     stream.Position=0;
    }
    return (T)new DataContractJsonSerializer(typeof(T)).ReadObject(stream);
   }
  }
  internal static bool ValidDigest(string text){return text!=null&&System.Text.RegularExpressions.Regex.IsMatch(text,"\\A[0-9a-f]{64}\\z");}
  internal static void ValidateStatusArtifact(string filename,long bytes,string sha) {
   NoLinks(filename);
   using(var stream=OpenRead(filename,FileShare.Read|FileShare.Delete))using(var algorithm=SHA256.Create()){
    if(stream.Length!=bytes||!Same(BitConverter.ToString(algorithm.ComputeHash(stream)).Replace("-",""),sha))throw new InvalidDataException("world-artifact-binding");
   }
  }
  internal static WorldGeometrySummary01 ReadGeometrySummary(string output){
   var s=ReadStatus<WorldGeometrySummary01>(Path.Combine(output,"geometry","summary.json"),65536);
   var q=s==null?null:s.GeometryQueue;
   DateTimeOffset epoch;
   if(s==null||s.Schema!=1||s.SelectedYbnCount<0||s.SelectedYbnCount>262144||s.InputBinding==null||
    !ValidDigest(s.InputBinding.GameExecutableSHA256)||!ValidDigest(s.InputBinding.CodeWalkerCoreSHA256)||!ValidDigest(s.ResolvedCatalogSHA256)||
    !DateTimeOffset.TryParse(s.ValidationEpochUtc01,CultureInfo.InvariantCulture,DateTimeStyles.RoundtripKind,out epoch)||epoch.Offset!=TimeSpan.Zero||
    q==null||!q.eligible.HasValue||!q.prepared.HasValue||!q.pending.HasValue||!q.failed.HasValue||!q.unattempted.HasValue||
    q.eligible<0||q.eligible>s.SelectedYbnCount||q.prepared<0||q.prepared>q.eligible||q.pending!=q.eligible-q.prepared||
    q.failed<0||q.failed>q.pending||q.unattempted!=q.pending-q.failed)throw new InvalidDataException("world-geometry-summary");
   return s;
  }
  static WorldIndexProgress01 ReadIndexProgress(string output,string stage,string batchId,DateTime began){
   if(String.IsNullOrEmpty(batchId))return null;
   string file=Path.Combine(output,stage,"status.json");
   var index=ReadStatus<WorldIndexProgress01>(file,8192);
   Guid run;
   if(index==null||index.SupervisorBatchId!=batchId||!Guid.TryParseExact(index.RunId,"N",out run)||File.GetLastWriteTimeUtc(file)<began||
    String.IsNullOrEmpty(index.State)||index.State.Length>64)return null;
   if(index.CompletedArchives<0||index.CompletedArchives>512)index.CompletedArchives=null;
   if(index.PlannedArchives<1||index.PlannedArchives>512||index.PlannedArchives<index.CompletedArchives)index.PlannedArchives=null;
   if(index.PlacementFilesSelected<1||index.PlacementFilesSelected>500000||index.PlacementFilesChecked<0||
    index.PlacementFilesChecked>index.PlacementFilesSelected||index.PlacementFilesFailed<0||index.PlacementFilesFailed>index.PlacementFilesChecked){
    index.PlacementFilesSelected=index.PlacementFilesChecked=index.PlacementFilesFailed=null;
   }
   if(index.ElapsedSeconds.HasValue&&(Double.IsNaN(index.ElapsedSeconds.Value)||Double.IsInfinity(index.ElapsedSeconds.Value)||
    index.ElapsedSeconds<0||index.ElapsedSeconds>7200))index.ElapsedSeconds=null;
   return index;
  }
  static string ReadGeometryPhase(string output,string batchId,string invocationId,DateTime began){
   if(String.IsNullOrEmpty(batchId)||String.IsNullOrEmpty(invocationId))return null;
   string file=Path.Combine(output,"geometry","status.json");
   var phase=ReadStatus<WorldGeometryPhase01>(file,8192);
   Guid run;
   if(phase==null||phase.Schema!=1||phase.SupervisorBatchId!=batchId||phase.ParentInvocationId!=invocationId||
    !Guid.TryParseExact(phase.RunId,"N",out run)||File.GetLastWriteTimeUtc(file)<began||String.IsNullOrEmpty(phase.State)||phase.State.Length>64)return null;
   return phase.State;
  }
  void ReportProgress(Action<WorldWarmupProgress01> publish,WarmupConfiguration c,int batch,int batches,bool running,bool joined,bool resumable,DateTime began,string batchId){
   if(publish==null)return;
   string stage=null,invocationId=null,geometryPhase=null;WorldGeometryQueue01 count=null;WorldIndexProgress01 index=null;
   if(c!=null){
    try{
     string file=Path.Combine(c.OutputRoot,"status.json");
     var current=ReadStatus<WorldPreparationStage01>(file,8192);
     Guid id;if(File.GetLastWriteTimeUtc(file)>=began&&current!=null&&Guid.TryParseExact(current.RunId,"N",out id)&&current.State=="running"&&
      (current.Stage=="catalog"||current.Stage=="resolved"||current.Stage=="geometry")){
      stage=current.Stage;invocationId=current.RunId;
     }
    }catch(Exception e){if(e is ThreadAbortException)throw;}
    if(running&&stage=="geometry"){
     try{geometryPhase=ReadGeometryPhase(c.OutputRoot,batchId,invocationId,began);}
     catch(Exception e){if(e is ThreadAbortException)throw;}
    }
    try{
     if(stage=="catalog"||stage=="resolved")index=ReadIndexProgress(c.OutputRoot,stage,batchId,began);
     else{
      var summary=ReadGeometrySummary(c.OutputRoot);
      if(summary.ValidationEpochUtc01==workflowStartedUtc&&Same(summary.InputBinding.GameExecutableSHA256,c.GameExecutableSHA256)&&
       Same(summary.InputBinding.CodeWalkerCoreSHA256,c.CodeWalkerCoreSHA256))count=summary.GeometryQueue;
     }
    }catch(Exception e){if(e is ThreadAbortException)throw;}
   }
   publish(new WorldWarmupProgress01(state,stage,workflowStartedUtc,batch,batches,running,joined,resumable,count,index,geometryPhase));
  }
  void PublishStatus(string output,int batch,int batches,bool running,bool joined,string batchId=null,DateTime? batchStarted=null) {
   try{var value=new SupervisorStatus01{RecordedUtc=DateTime.UtcNow.ToString("o"),State=state,InitialObservationState=priorityState,Stage=running?(File.Exists(IoPath(Path.Combine(output,"geometry","summary.json")))?"building":"preparing/indexing"):state,Batch=batch,MaximumBatches=batches,Running=running,WorkerJoined=joined,
    BatchId=batchId,BatchStartedUtc=batchStarted.HasValue?batchStarted.Value.ToString("o",CultureInfo.InvariantCulture):null};
    string target=Path.Combine(output,"supervisor-status.json"),temporary=target+".next";
    NoLinks(target);NoLinks(temporary);
    using(var stream=File.Create(IoPath(temporary)))new DataContractJsonSerializer(typeof(SupervisorStatus01)).WriteObject(stream,value);
    if(File.Exists(IoPath(target)))File.Replace(IoPath(temporary),IoPath(target),null);else File.Move(IoPath(temporary),IoPath(target));
   }catch(Exception){}
  }
  static bool CanContinue(WarmupConfiguration c,string output,string batchId,DateTime began) {
   try{
    string filename=Path.Combine(output,"continuation-checkpoint.json");
    var p=ReadStatus<ContinuationCheckpoint01>(filename,16384);
    Guid run;DateTime generated;
    if(p.Schema!=1||p.Kind!="RichAudioWorldContinuation01"||p.SupervisorBatchId!=batchId||!Guid.TryParseExact(p.RunId,"N",out run)||p.Reason!="budget-deadline"||!p.Resumable||!p.WorkerClosureVerified||p.UnknownClosure||p.PendingResources<=p.FailedResources||p.FailedResources<0||p.EligibleResources<p.PendingResources||p.EligibleResources>262144||!Same(p.GameExecutableSHA256,c.GameExecutableSHA256)||!Same(p.CodeWalkerCoreSHA256,c.CodeWalkerCoreSHA256)||!DateTime.TryParse(p.GeneratedUtc,CultureInfo.InvariantCulture,DateTimeStyles.RoundtripKind,out generated)||generated.ToUniversalTime()<began||generated.ToUniversalTime()>DateTime.UtcNow.AddSeconds(1)||File.Exists(IoPath(Path.Combine(output,"cancel.request"))))return false;
    string bindingPath=Path.Combine(output,"input-binding.json");
    var binding=ReadStatus<ContinuationBinding01>(bindingPath,67108864);
    if(p.InputFingerprint==null||p.InputFingerprint.Length!=64||!Same(binding.Fingerprint,p.InputFingerprint))return false;
    Bound(Path.Combine(output,"resolved","resolved-catalog.json"),p.CatalogSHA256);Bound(Path.Combine(output,"geometry","manifest.json"),p.ManifestSHA256);return true;
   }catch(Exception){return false;}
  }
  internal static bool CanResumeRetained(WarmupConfiguration c) {
   try{
    var pulse=ReadStatus<SupervisorStatus01>(Path.Combine(c.OutputRoot,"supervisor-status.json"),8192);
    DateTime recorded,began;Guid batch;
    return pulse!=null&&pulse.Schema==1&&!pulse.Running&&pulse.WorkerJoined&&pulse.Batch>0&&
     Guid.TryParseExact(pulse.BatchId,"N",out batch)&&DateTime.TryParse(pulse.RecordedUtc,CultureInfo.InvariantCulture,DateTimeStyles.RoundtripKind,out recorded)&&
     DateTime.TryParse(pulse.BatchStartedUtc,CultureInfo.InvariantCulture,DateTimeStyles.RoundtripKind,out began)&&
     recorded.Kind==DateTimeKind.Utc&&began.Kind==DateTimeKind.Utc&&began<=recorded&&recorded<=DateTime.UtcNow.AddSeconds(1)&&
     CanContinue(c,c.OutputRoot,pulse.BatchId,began);
   }catch(ThreadAbortException){throw;}
   catch(Exception){return false;}
  }
  void Run(string filename,string gameExecutable,bool forceRefresh,bool nativeAudioOnly,Action<WorldWarmupProgress01> publish) {
   OwnedJob job=null;Process worker=null;string output=null,batchId=null;int batch=0,batches=1;bool joined=false,resumable=false;
   WarmupConfiguration c=null;DateTime began=DateTime.UtcNow;
   try {
    if(stop.WaitOne(0)){state="cancelled";return;}
    if(!File.Exists(IoPath(filename))){state="not-configured";priorityState="configuration-not-found";return;}
    state="validating";c=publish==null?ReadConfiguration(filename,gameExecutable):ReadMapConfiguration(filename,gameExecutable);string configurationSHA256=Hash(filename);if(!c.Enabled){state="disabled";priorityState="configuration-disabled";return;}
    if(stop.WaitOne(0)){state="cancelled";return;}
    output=Full(c.OutputRoot);Directory.CreateDirectory(IoPath(output));
    Volatile.Write(ref priorityBinding,new PriorityBinding01{Output=output,GameSHA256=c.GameExecutableSHA256});QueuePriority01();
    string cancel=IoPath(Path.Combine(output,"cancel.request"));
    if(File.Exists(cancel)){
     string marker=File.ReadAllText(cancel);Guid id;
     if(marker.StartsWith("plugin-startup:",StringComparison.Ordinal)&&Guid.TryParseExact(marker.Substring(15),"N",out id))
      File.Move(cancel,IoPath(Path.Combine(output,"cancel.request.acknowledged-"+Guid.NewGuid().ToString("N"))));
     else {state="cancel-request-pending";return;}
    }
    batches=c.MaximumBatches==0?1:c.MaximumBatches;int totalSeconds=c.MaximumTotalSeconds==0?c.MaximumSeconds+3:c.MaximumTotalSeconds;var total=Stopwatch.StartNew();double lastPublication=-1000;
    while(batch<batches){
     if(stop.WaitOne(0)){state="cancelled";break;}if(File.Exists(cancel)){state="cancel-request-pending";break;}
     // Every resumed worker is validated again, after the preceding job is
     // observed empty. No source or executable pin can drift between batches.
     if(batch>0){state="validating-continuation";Bound(filename,configurationSHA256);c=publish==null?ReadConfiguration(filename,gameExecutable):ReadMapConfiguration(filename,gameExecutable);}
     if(stop.WaitOne(0)){state="cancelled";break;}if(File.Exists(cancel)){state="cancel-request-pending";break;}
     int budget=Math.Min(c.MaximumSeconds,(int)Math.Ceiling(totalSeconds-total.Elapsed.TotalSeconds));if(budget<20){state="total-budget-exhausted";break;}
     batch++;joined=false;resumable=false;batchId=Guid.NewGuid().ToString("N");string permit=Path.Combine(output,"hook-start-permit-"+batchId);began=DateTime.UtcNow;
     string command="$permit="+Literal(permit)+";$gate=[Diagnostics.Stopwatch]::StartNew();while(![IO.File]::Exists($permit)){if($gate.Elapsed.TotalSeconds -gt 10){throw 'Startup permit expired'};Start-Sleep -Milliseconds 10};& "+Literal(Path.Combine(c.WorkspaceRoot,"tools","Prepare-InstalledAudioWorld.ps1"))+" -GameRoot "+Literal(c.GameRoot)+" -CodeWalkerRoot "+Literal(c.CodeWalkerRoot)+" -OutputRoot "+Literal(output)+" -MaximumSeconds "+budget+" -MaximumStageSeconds "+Math.Min(c.MaximumStageSeconds,budget)+" -MaximumMemoryMiB "+c.MaximumMemoryMiB+" -MaximumGeometryResources "+c.MaximumGeometryResources+(c.ImportQualifiedGeometry?" -ImportQualifiedGeometry":"");
     if(forceRefresh&&batch==1)command+=" -ForceRefresh";
     if(nativeAudioOnly)command+=" -OwnedNativeMapBuild -ShareArchiveScan -OfflineArchiveWorkers 4 -OfflineArchiveBatchSize 256";
     var start=new ProcessStartInfo(c.PowerShellPath,"-NoProfile -NonInteractive -EncodedCommand "+Convert.ToBase64String(Encoding.Unicode.GetBytes(command))){UseShellExecute=false,CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden,WorkingDirectory=c.WorkspaceRoot};
     if(c.NodeExecutable!=null)start.EnvironmentVariables["PATH"]=Path.GetDirectoryName(c.NodeExecutable)+Path.PathSeparator+(start.EnvironmentVariables["PATH"]??"");
     start.EnvironmentVariables["RICHAUDIO_WORLD_BATCH_ID"]=batchId;
     if(nativeAudioOnly)start.EnvironmentVariables["RICHAUDIO_COLLISION_CONVERTER_POOL"]="4";
     start.EnvironmentVariables["RICHAUDIO_WORLD_START_UTC"]=workflowStartedUtc??DateTime.UtcNow.ToString("o",CultureInfo.InvariantCulture);
     job=new OwnedJob((ulong)c.MaximumMemoryMiB*1024*1024);Volatile.Write(ref activeJob,job);
     if(stop.WaitOne(0)){job.Dispose();state="cancelled";break;}
     worker=job.StartContained(start);
     if(stop.WaitOne(0)){state="cancelled";break;}
     File.WriteAllText(IoPath(permit),"owned-startup-job");
     state="preparing";var clock=Stopwatch.StartNew();bool stopping=false;double stopAt=0;
     while(!worker.HasExited) {
      if(total.Elapsed.TotalMilliseconds-lastPublication>=1000){PublishStatus(output,batch,batches,true,false);ReportProgress(publish,c,batch,batches,true,false,false,began,batchId);lastPublication=total.Elapsed.TotalMilliseconds;}
      if(!stopping&&(stop.WaitOne(100)||clock.Elapsed.TotalSeconds>=budget+3||total.Elapsed.TotalSeconds>=totalSeconds)){stopping=true;stopAt=clock.Elapsed.TotalSeconds;state=stop.WaitOne(0)?"cancelling":"deadline";File.WriteAllText(cancel,"plugin-startup:"+Guid.NewGuid().ToString("N"));}
      if(stopping&&clock.Elapsed.TotalSeconds-stopAt>=2)break;
      if(stopping)Thread.Sleep(50);worker.Refresh();
     }
     bool exited=worker.HasExited;int exitCode=-1;if(exited){worker.WaitForExit();exitCode=worker.ExitCode;}
     joined=job.TerminateAndJoin(2000);job.Dispose();job=null;Volatile.Write(ref activeJob,null);
     if(!exited)worker.WaitForExit(2000);worker.Dispose();worker=null;
     if(!joined){state="worker-closure-unverified";break;}
     if(stopping){if(state=="cancelling")state="cancelled";break;}
     bool inContinuationBudget=batch<batches&&!stop.WaitOne(0)&&total.Elapsed.TotalSeconds<totalSeconds;
     resumable=(inContinuationBudget||publish!=null&&!stop.WaitOne(0))&&CanContinue(c,output,batchId,began);
     if(inContinuationBudget&&resumable){state="continuing-pending-geometry";continue;}
     state=exitCode==0?"preparation-finished-read-summary":"preparation-incomplete";break;
    }
   }catch(ThreadAbortException){state="unloaded";throw;}
   catch(Exception e){state=stop.WaitOne(0)?"cancelled":"blocked-"+e.GetType().Name;}
   finally {
    if(job!=null){try{joined=job.TerminateAndJoin(2000);}catch(Exception){}job.Dispose();}
    Volatile.Write(ref activeJob,null);
    if(worker!=null){try{if(!worker.HasExited)worker.Kill();worker.Dispose();}catch(Exception){}}
    if(state=="cancelling")state="cancelled";
    // Private evidence contains state only; detailed coordinator readiness lives
    // in preparation.json. Successful indexing never authorizes replacement.
    if(output!=null){PublishStatus(output,batch,batches,false,joined,publish!=null&&resumable?batchId:null,publish!=null&&resumable?(DateTime?)began:null);try{File.WriteAllText(IoPath(Path.Combine(output,"startup-hook-state.txt")),state);}catch(Exception){}}
    ReportProgress(publish,c,batch,batches,false,joined,resumable,began,batchId);
   }
  }
  internal sealed class OwnedJob : IDisposable {
   [StructLayout(LayoutKind.Sequential)] struct Basic {public long ProcessTime,JobTime;public uint Flags;public UIntPtr Min,Max;public uint Processes;public UIntPtr Affinity;public uint Priority,Scheduling;}
   [StructLayout(LayoutKind.Sequential)] struct Io {public ulong R,W,O,RB,WB,OB;}
   [StructLayout(LayoutKind.Sequential)] struct Extended {public Basic Basic;public Io Io;public UIntPtr ProcessMemory,JobMemory,PeakProcessMemory,PeakJobMemory;}
   [StructLayout(LayoutKind.Sequential)] struct Accounting {public long User,Kernel,PeriodUser,PeriodKernel;public uint PageFaults,TotalProcesses,ActiveProcesses,TerminatedProcesses;}
   [DllImport("kernel32.dll",SetLastError=true)]static extern IntPtr CreateJobObject(IntPtr attributes,string name);
   [DllImport("kernel32.dll",SetLastError=true)]static extern bool SetInformationJobObject(JobHandle job,int type,IntPtr value,uint length);
   [DllImport("kernel32.dll",SetLastError=true)]static extern bool AssignProcessToJobObject(JobHandle job,IntPtr process);
   [DllImport("kernel32.dll",SetLastError=true)]static extern bool TerminateJobObject(JobHandle job,uint exitCode);
   [DllImport("kernel32.dll",SetLastError=true)]static extern bool QueryInformationJobObject(JobHandle job,int kind,IntPtr value,uint length,IntPtr returned);
   [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr value);
   sealed class JobHandle:Microsoft.Win32.SafeHandles.SafeHandleZeroOrMinusOneIsInvalid {
    internal JobHandle(IntPtr value):base(true){SetHandle(value);}protected override bool ReleaseHandle(){return CloseHandle(handle);}
   }
   readonly JobHandle handle;
   [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]struct Startup{public uint Size;public string Reserved,Desktop,Title;public uint X,Y,Width,Height,CharsX,CharsY,Fill,Flags;public ushort Show,ReservedBytes;public IntPtr ReservedData,Input,Output,Error;}
   [StructLayout(LayoutKind.Sequential)]struct Created{public IntPtr Process,Thread;public uint Pid,Tid;}
   [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CreateProcess(string app,StringBuilder command,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr environment,string directory,ref Startup startup,out Created created);
   [DllImport("kernel32.dll",SetLastError=true)]static extern uint ResumeThread(IntPtr thread);
   [DllImport("kernel32.dll",SetLastError=true)]static extern bool TerminateProcess(IntPtr process,uint code);
   [DllImport("kernel32.dll")]static extern uint WaitForSingleObject(IntPtr value,uint milliseconds);
   public OwnedJob(ulong memory){handle=new JobHandle(CreateJobObject(IntPtr.Zero,null));if(handle.IsInvalid)throw new System.ComponentModel.Win32Exception();var data=new Extended();data.Basic.Flags=0x2000|0x8|0x200;data.Basic.Processes=16;data.JobMemory=new UIntPtr(memory);int size=Marshal.SizeOf(typeof(Extended));IntPtr p=Marshal.AllocHGlobal(size);try{Marshal.StructureToPtr(data,p,false);if(!SetInformationJobObject(handle,9,p,(uint)size)){int error=Marshal.GetLastWin32Error();Dispose();throw new System.ComponentModel.Win32Exception(error);}}finally{Marshal.FreeHGlobal(p);}}
   public Process StartContained(ProcessStartInfo info){
    if(handle.IsClosed||info.UseShellExecute||info.RedirectStandardInput||info.RedirectStandardOutput||info.RedirectStandardError)throw new InvalidOperationException("contained preparation startup");
    if(String.IsNullOrWhiteSpace(info.FileName)||info.FileName.IndexOf('"')>=0)throw new ArgumentException("literal preparation executable");
    var environment=new System.Collections.Generic.SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase);
    foreach(string key in info.EnvironmentVariables.Keys)environment[key]=info.EnvironmentVariables[key];
    var block=new StringBuilder();foreach(var pair in environment)block.Append(pair.Key).Append('=').Append(pair.Value).Append('\0');block.Append('\0');
    IntPtr environmentBlock=Marshal.StringToHGlobalUni(block.ToString());Created child=new Created();Process observed=null;bool returned=false;
    try{
     var startup=new Startup{Size=(uint)Marshal.SizeOf(typeof(Startup)),Flags=1,Show=0};
     if(!CreateProcess(info.FileName,new StringBuilder("\""+info.FileName+"\" "+info.Arguments),IntPtr.Zero,IntPtr.Zero,false,0x4|0x400|0x08000000,environmentBlock,info.WorkingDirectory,ref startup,out child))throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
     if(!AssignProcessToJobObject(handle,child.Process))throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
     observed=Process.GetProcessById((int)child.Pid);if(observed.Handle==IntPtr.Zero)throw new InvalidOperationException("preparation process handle unavailable");
     if(ResumeThread(child.Thread)==UInt32.MaxValue)throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
     returned=true;return observed;
    }finally{
     if(!returned&&child.Process!=IntPtr.Zero){TerminateProcess(child.Process,1);WaitForSingleObject(child.Process,1000);if(observed!=null)observed.Dispose();}
     if(child.Thread!=IntPtr.Zero)CloseHandle(child.Thread);if(child.Process!=IntPtr.Zero)CloseHandle(child.Process);Marshal.FreeHGlobal(environmentBlock);
    }
   }
   public void Assign(Process process){if(!AssignProcessToJobObject(handle,process.Handle))throw new System.ComponentModel.Win32Exception();}
   public bool TerminateAndJoin(int milliseconds){if(!TerminateJobObject(handle,1))return false;int size=Marshal.SizeOf(typeof(Accounting));IntPtr data=Marshal.AllocHGlobal(size);var clock=Stopwatch.StartNew();try{do{if(!QueryInformationJobObject(handle,1,data,(uint)size,IntPtr.Zero))return false;if(((Accounting)Marshal.PtrToStructure(data,typeof(Accounting))).ActiveProcesses==0)return true;Thread.Sleep(10);}while(clock.ElapsedMilliseconds<milliseconds);return false;}finally{Marshal.FreeHGlobal(data);}}
   public void Dispose(){handle.Dispose();}
  }
 }
}
