using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.Serialization;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using RichAudio.Preparation;
using RichAudio.Settings.InGame;

namespace RichAudio.Integration
{
    // The F10 thread only posts requests and reads the last immutable view.
    // Node resolves the installation and verifies the selected generation.
    public sealed class GameSetupController : IDisposable
    {
        [DataContract] sealed class Pin {
            [DataMember] public string file {get;set;}
            [DataMember] public string sha256 {get;set;}
        }
        [DataContract] sealed class Launcher {
            [DataMember] public int schema {get;set;}
            [DataMember] public string profile {get;set;}
            [DataMember] public string store {get;set;}
            [DataMember] public Pin[] files {get;set;}
        }
        [DataContract] sealed class Preference {
            [DataMember] public int schema {get;set;}
            [DataMember] public string audioSourcePolicy {get;set;}
        }
        [DataContract] sealed class Component {
            [DataMember] public string id {get;set;}
            [DataMember] public string path {get;set;}
        }
        [DataContract] sealed class SourceRow {
            [DataMember] public string model {get;set;}
            [DataMember] public uint? modelHash {get;set;}
            [DataMember] public string role {get;set;}
            [DataMember] public string classification {get;set;}
            [DataMember] public string selectedLayer {get;set;}
            [DataMember] public string basis {get;set;}
            [DataMember] public string eligibilityReason {get;set;}
            [DataMember] public bool eligible {get;set;}
            [DataMember] public bool prepared {get;set;}
            [DataMember] public Component[] components {get;set;}
        }
        [DataContract] sealed class InstalledBankMetrics {
            [DataMember] public int? reused {get;set;}
        }
        [DataContract] sealed class SetupMetrics {
            [DataMember] public InstalledBankMetrics installedBanks {get;set;}
        }
        [DataContract] sealed class Result {
            [DataMember] public string state {get;set;}
            [DataMember] public string runId {get;set;}
            [DataMember] public string profile {get;set;}
            [DataMember] public string policy {get;set;}
            [DataMember] public string phase {get;set;}
            [DataMember] public string reason {get;set;}
            [DataMember] public string generationId {get;set;}
            [DataMember] public string receiptSha256 {get;set;}
            [DataMember] public string verification {get;set;}
            [DataMember] public int? completed {get;set;}
            [DataMember] public int? total {get;set;}
            [DataMember] public int? preparedMapObjects {get;set;}
            [DataMember] public int? preparedSoundObjects {get;set;}
            [DataMember] public int? remainingBankGroups {get;set;}
            [DataMember] public long? requiredPayloadBytes {get;set;}
            [DataMember] public bool payloadSizeExact {get;set;}
            [DataMember] public long? confirmedPayloadBytes {get;set;}
            [DataMember] public long? preparedPayloadBytes {get;set;}
            [DataMember] public long? reusedPayloadBytes {get;set;}
            [DataMember] public bool hadGeneration {get;set;}
            [DataMember] public bool fileSelectionObserved {get;set;}
            [DataMember] public SourceRow[] sourceRows {get;set;}
            [DataMember] public SetupMetrics metrics {get;set;}
        }

        const string Follow="follow-game",Stock="stock-only";
        const string NoLive="Live mount and playback unverified.";
        const string Node="runtime/node.exe",Tool="tools/Prepare-GameSetup.mjs",Config="setup/config.json";
        readonly string payload,gameRoot,launcherHash;
        readonly object gate=new object();
        WorldWarmupSupervisor.OwnedJob job;
        string cancelMarker;
        GameSetupView snapshot;
        int stopped,busy,cancel;
        string requestedPolicy=Follow;
        public GameSetupView Snapshot {get{return Volatile.Read(ref snapshot);}}
        public bool Busy {get{return Volatile.Read(ref busy)!=0;}}

        public GameSetupController(string payloadRoot,string gameExecutable,string setupLauncherSha256)
        {
            payload=Path.GetFullPath(payloadRoot);
            if(!String.Equals(Path.GetFileName(gameExecutable),"GTA5_Enhanced.exe",StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("Enhanced installation executable required");
            gameRoot=Path.GetDirectoryName(Path.GetFullPath(gameExecutable));
            if(!WorldWarmupSupervisor.ValidDigest(setupLauncherSha256))throw new ArgumentException("Bound setup launcher required");
            launcherHash=setupLauncherSha256;
            snapshot=Pending("Checking","Open F10 to check game setup.",false);
        }
        public bool RequestCheck(){return Start("check",null);}
        public bool Request(MenuAction action)
        {
            lock(gate){
                if(stopped!=0)return false;
                var view=Snapshot;
                if(action==MenuAction.CancelGameSetup && view.CanCancel && busy!=0){
                    Interlocked.Exchange(ref cancel,1);
                    string marker=cancelMarker;
                    if(marker!=null)ThreadPool.QueueUserWorkItem(delegate{SignalCancel(marker);});
                    Publish(Pending("Cancelling","Waiting for the preparation worker to close.",false));
                    return true;
                }
                if(action==MenuAction.SetupGame && view.CanSetup)return Start("setup",null);
                if(action==MenuAction.RefreshGame && view.CanRefresh)return Start("refresh",null);
                if(action==MenuAction.RebuildGameSetup && view.CanRebuild)return Start("rebuild",null);
                if(action==MenuAction.ResumeGameSetup && view.CanResume)return Start("resume",null);
                if(action==MenuAction.FollowGameSounds && view.CanChoose)return Start("check",Follow);
                if(action==MenuAction.StockSoundsOnly && view.CanChoose)return Start("check",Stock);
                return false;
            }
        }
        bool Start(string action,string policy)
        {
            lock(gate){
                if(stopped!=0||busy!=0)return false;
                Volatile.Write(ref busy,1);Volatile.Write(ref cancel,0);
                Publish(Pending(action=="check"?"Checking":"Building",
                    action=="check"?"Checking the installed sound and map inputs.":"Preparing sounds and acoustic maps.",action!="check"));
                ThreadPool.QueueUserWorkItem(delegate{Work(action,policy);});
                return true;
            }
        }
        void Publish(GameSetupView value){Volatile.Write(ref snapshot,value);}
        GameSetupView Pending(string state,string detail,bool canCancel,string progress="",string storage=null)
        {
            return new GameSetupView(state,"",requestedPolicy,state,detail,"Checking selected files.",
                "Waiting for verification.",NoLive,progress,canCancel:canCancel,canChoose:false,
                storage:storage??(canCancel?"Estimating prepared file size…":null));
        }
        public void Dispose()
        {
            lock(gate){
                Volatile.Write(ref stopped,1);
                if(job!=null)job.Dispose();
            }
        }
        static string DefaultStore(string game)
        {
            string digest;
            using(var sha=SHA256.Create())
                digest=BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(game.ToUpperInvariant()))).Replace("-","").ToLowerInvariant();
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"RichAudio","GameSetup",digest);
        }
        Launcher ReadLauncher()
        {
            var spec=WorldWarmupSupervisor.ReadStatus<Launcher>(Path.Combine(payload,"setup","launcher.json"),1048576,launcherHash);
            if(spec==null||spec.schema!=1||spec.files==null||spec.files.Length<3||spec.files.Length>4096)
                throw new InvalidDataException("Setup launcher or dependency list is invalid.");
            spec.profile=spec.profile??"Automatic";
            if(Array.IndexOf(new[]{"Automatic","Vanilla","Mods","Explicit"},spec.profile)<0)
                throw new InvalidDataException("Unsupported setup profile.");
            var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(var pin in spec.files){
                if(pin==null||!WorldWarmupSupervisor.ValidDigest(pin.sha256))throw new InvalidDataException("Invalid setup dependency.");
                string file=WorldWarmupSupervisor.Inside(payload,pin.file);
                if(!seen.Add(file))throw new InvalidDataException("Duplicate setup dependency.");
                WorldWarmupSupervisor.Bound(file,pin.sha256);
            }
            foreach(string required in new[]{Node,Tool,Config})
                if(!seen.Contains(WorldWarmupSupervisor.Inside(payload,required)))throw new InvalidDataException("Setup dependency missing.");
            if(spec.store!=null&&!Path.IsPathRooted(spec.store))throw new InvalidDataException("External setup store required.");
            spec.store=Path.GetFullPath(spec.store??DefaultStore(gameRoot)).TrimEnd(Path.DirectorySeparatorChar);
            if(spec.store.Length<4||Within(gameRoot,spec.store)||Within(payload,spec.store)||Within(spec.store,gameRoot)||Within(spec.store,payload))
                throw new InvalidDataException("Setup cache must be outside the game and the packaged files.");
            WorldWarmupSupervisor.NoLinks(spec.store);
            Directory.CreateDirectory(spec.store);
            return spec;
        }
        static bool Within(string root,string path)
        {return path.Equals(root,StringComparison.OrdinalIgnoreCase)||path.StartsWith(root+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase);}
        static string SetOrReadPolicy(string store,string desired)
        {
            string file=Path.Combine(store,"audio-source-policy.json");
            WorldWarmupSupervisor.NoLinks(file);
            if(desired!=null){
                string temporary=file+"."+Guid.NewGuid().ToString("N")+".tmp";
                try{
                    using(var stream=new FileStream(temporary,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                    using(var writer=new StreamWriter(stream,new UTF8Encoding(false))){
                        writer.Write("{\"schema\":1,\"audioSourcePolicy\":\""+desired+"\"}");writer.Flush();stream.Flush(true);
                    }
                    if(File.Exists(file))File.Replace(temporary,file,null);else File.Move(temporary,file);
                }finally{if(File.Exists(temporary))File.Delete(temporary);}
            }
            try{
                var pref=WorldWarmupSupervisor.ReadStatus<Preference>(file,4096);
                if(pref==null||pref.schema!=1||(pref.audioSourcePolicy!=Follow&&pref.audioSourcePolicy!=Stock))
                    throw new InvalidDataException("Select a sound policy to replace the invalid preference.");
                return pref.audioSourcePolicy;
            }catch(FileNotFoundException){return Follow;}
        }
        static string Quote(string text)
        {
            if(text.IndexOf('"')>=0||text.EndsWith("\\",StringComparison.Ordinal))throw new InvalidDataException("Invalid setup argument.");
            return "\""+text+"\"";
        }
        Process StartJob(WorldWarmupSupervisor.OwnedJob owned,Launcher spec,string action,string id,string resultFile)
        {
            string args=Quote(Path.Combine(payload,Tool))+" --action "+action+" --run-id "+id+
                " --config "+Quote(Path.Combine(payload,Config))+" --store "+Quote(spec.store)+" --game-root "+Quote(gameRoot)+
                " --policy "+requestedPolicy+" --profile "+spec.profile+" --result-file "+Quote(resultFile);
            var start=new ProcessStartInfo(Path.Combine(payload,Node),args){WorkingDirectory=payload,UseShellExecute=false,CreateNoWindow=true};
            start.EnvironmentVariables.Remove("NODE_OPTIONS");start.EnvironmentVariables.Remove("NODE_PATH");
            return owned.StartContained(start);
        }
        void Work(string action,string desiredPolicy)
        {
            string resultFile=null,cancelFile=null,marker=null;
            try{
                var spec=ReadLauncher();
                requestedPolicy=SetOrReadPolicy(spec.store,desiredPolicy);
                string id=Guid.NewGuid().ToString("N");
                resultFile=Path.Combine(spec.store,"menu-result-"+id+".json");
                cancelFile=Path.Combine(spec.store,"menu-cancel-"+id+".json");
                marker=Path.Combine(spec.store,"menu-stop-"+id+".request");
                using(var owned=new WorldWarmupSupervisor.OwnedJob(4096UL*1024*1024)){
                    lock(gate){if(stopped!=0)return;job=owned;Volatile.Write(ref cancelMarker,marker);}
                    if(Volatile.Read(ref cancel)!=0)SignalCancel(marker);
                    using(var worker=StartJob(owned,spec,action,id,resultFile)){
                        var elapsed=Stopwatch.StartNew(); bool cancelSent=false;
                        while(!worker.WaitForExit(250)){
                            if(Volatile.Read(ref stopped)!=0)return;
                            if(elapsed.Elapsed.TotalHours>=2)throw new TimeoutException("Setup time budget reached.");
                            Result pulse=ReadProgress(spec.store,id);
                            if(action!="check" && Volatile.Read(ref cancel)!=0 && !cancelSent && pulse!=null){
                                using(var signal=StartJob(owned,spec,"cancel",id,cancelFile)){
                                    if(!signal.WaitForExit(30000))throw new TimeoutException("Setup cancellation did not finish.");
                                }
                                cancelSent=true;
                            }else if(pulse!=null&&Volatile.Read(ref cancel)==0){
                                Publish(Pending(action=="check"?"Checking":"Building",Clean(pulse.phase,128),action!="check",Progress(pulse),Storage(pulse)));
                            }
                        }
                        if(!owned.TerminateAndJoin(2000))throw new InvalidDataException("Preparation worker closure could not be confirmed.");
                        var result=WorldWarmupSupervisor.ReadStatus<Result>(resultFile,33554432);
                        if(worker.ExitCode!=0 && result.state=="Ready")throw new InvalidDataException("Setup worker reported an inconsistent exit status.");
                        Publish(Describe(result,spec.profile,action!="check"));
                    }
                }
            }catch(ThreadAbortException){throw;}
            catch(Exception e){
                string reason=e is FileNotFoundException||e is DirectoryNotFoundException?"Setup configuration, a packaged dependency or the result is missing.":
                    e is InvalidDataException?Clean(e.Message,135):"Setup could not finish ("+e.GetType().Name+").";
                Publish(new GameSetupView("Failed","",requestedPolicy,"Setup needs attention",reason,"Selection unverified.",
                    "Preparation unverified.",NoLive,canRefresh:true));
            }finally{
                lock(gate){job=null;Volatile.Write(ref cancelMarker,null);Volatile.Write(ref busy,0);}
                DeleteResult(resultFile);DeleteResult(cancelFile);DeleteResult(marker);
            }
        }
        // A short setup can publish between status pulses. The per-run request
        // is visible before child startup when the user cancels package checks.
        void SignalCancel(string marker)
        {
            try{
                using(new FileStream(marker,FileMode.CreateNew,FileAccess.Write,FileShare.Read|FileShare.Delete)){}
            }catch(IOException){}catch(UnauthorizedAccessException){}
            if(Volatile.Read(ref cancelMarker)!=marker)DeleteResult(marker);
        }
        static void DeleteResult(string path){
            if(path==null)return;
            try{File.Delete(path);}catch(IOException){}catch(UnauthorizedAccessException){}
        }
        static Result ReadProgress(string store,string id)
        {
            try{
                var p=WorldWarmupSupervisor.ReadStatus<Result>(Path.Combine(store,"status.json"),8192);
                Guid parsed;
                return p!=null && Guid.TryParse(p.runId,out parsed) && parsed.ToString("N")==id?p:null;
            }catch(IOException){return null;}catch(SerializationException){return null;}
        }
        static string Progress(Result r)
        {return r.completed>=0&&r.total>0 && r.completed<=r.total?String.Format(CultureInfo.InvariantCulture,"{0} of {1}",r.completed,r.total):"";}
        static string Clean(string value,int max)
        {
            string text=(value??"").Replace('\r',' ').Replace('\n',' ').Replace('\t',' ');
            return text.Length<=max?text:text.Substring(0,max-1)+"…";
        }
        static string Count(long amount){return amount.ToString("N0",CultureInfo.InvariantCulture);}
        static string Bytes(long amount){return Count(amount)+" B";}
        static string Storage(Result r,bool includeBankReuse=false)
        {
            if(r.preparedPayloadBytes>=0){
                string text=Bytes(r.preparedPayloadBytes.Value)+" prepared";
                if(r.reusedPayloadBytes>=0&&r.reusedPayloadBytes<=r.preparedPayloadBytes){
                    text+=" / "+Bytes(r.reusedPayloadBytes.Value)+" reused";
                    int? banks=r.metrics==null||r.metrics.installedBanks==null?null:r.metrics.installedBanks.reused;
                    if(includeBankReuse&&r.reusedPayloadBytes>0&&r.state=="Ready"&&r.verification!="last-publication"&&
                        r.remainingBankGroups>=0&&banks>=0&&banks<=r.preparedSoundObjects)
                        text+=" ("+Count(banks.Value)+(banks==1?" bank)":" banks)");
                }
                return text;
            }
            if(r.requiredPayloadBytes>=0&&r.confirmedPayloadBytes>=0&&r.confirmedPayloadBytes<=r.requiredPayloadBytes&&
                r.reusedPayloadBytes>=0&&r.reusedPayloadBytes<=r.confirmedPayloadBytes)
                return (r.payloadSizeExact?"":"At least ")+Bytes(r.requiredPayloadBytes.Value)+" needed / "+
                    Bytes(r.confirmedPayloadBytes.Value)+" confirmed / "+Bytes(r.reusedPayloadBytes.Value)+" reused";
            return null;
        }
        GameSetupView Describe(Result result,string profile,bool includeBankReuse)
        {
            if(result==null||Array.IndexOf(new[]{"Ready","NeedsBuild","Unsupported","Corrupt","Cancelled","Building","Paused","Failed"},result.state)<0)
                throw new InvalidDataException("Unknown preparation result.");
            bool ready=result.state=="Ready",paused=result.state=="Paused"||result.state=="Cancelled",otherWorker=result.state=="Building";
            if(ready&&(result.policy!=requestedPolicy||!WorldWarmupSupervisor.ValidDigest(result.generationId)||!WorldWarmupSupervisor.ValidDigest(result.receiptSha256)))
                throw new InvalidDataException("Prepared generation or policy could not be verified.");
            var lines=new List<string>();int prepared=0,eligible=0;
            var rows=result.sourceRows??new SourceRow[0];
            foreach(var row in rows){
                if(row==null)throw new InvalidDataException("Invalid selection row.");
                string origin=Clean(row.selectedLayer??"unknown origin",32);
                string model=row.model??(row.modelHash.HasValue?"0x"+row.modelHash.Value.ToString("x8"):"Unknown vehicle");
                string identity=Clean(model,28)+" / "+Clean(row.role??"unknown role",16);
                string eligibility=row.eligible?"eligible":"held";
                if(!row.eligible&&!String.IsNullOrEmpty(row.eligibilityReason))eligibility+=" ("+Clean(row.eligibilityReason,70)+")";
                string detail=Clean(row.classification??"unknown",20)+" / "+origin+" / "+eligibility+" / "+(row.prepared?"prepared":"unprepared");
                if(row.eligible)eligible++;
                if(row.prepared)prepared++;
                if(row.components==null||row.components.Length==0){lines.Add(identity+" / "+detail+" / "+Clean(row.basis,64));continue;}
                foreach(var component in row.components){
                    if(component==null)throw new InvalidDataException("Invalid selection component.");
                    lines.Add(identity+" / "+Clean(component.id??"component",30)+" / "+detail+
                        (String.IsNullOrEmpty(component.path)?"":" / "+Clean(component.path,100)));
                }
            }
            bool needs=result.state=="NeedsBuild";
            string preparedDetail=ready?Count(prepared)+" prepared roles in the verified generation.":"Current preparation unverified.";
            string mapObjects=result.preparedMapObjects>=0?Count(result.preparedMapObjects.Value)+" map object"+(result.preparedMapObjects==1?"":"s"):null;
            if(ready&&mapObjects!=null&&result.preparedSoundObjects>=0)
                preparedDetail=Count(prepared)+" roles / "+Count(result.preparedSoundObjects.Value)+" sound / "+mapObjects+".";
            string roleCounts=Count(rows.Length)+" roles · "+Count(eligible)+" eligible · "+Count(rows.Length-eligible)+" held";
            string selectedDetail=rows.Length>0?roleCounts:"No verified source rows.";
            if(ready&&result.verification=="last-publication"){
                if(rows.Length>0)selectedDetail="Last setup · "+roleCounts;
                preparedDetail="Last setup prepared "+Count(prepared)+" roles"+(mapObjects!=null?" and "+mapObjects+".":".");
            }
            bool canContinue=ready&&result.remainingBankGroups>0;
            if(canContinue)preparedDetail+=" "+Count(result.remainingBankGroups.Value)+" bank groups queued.";
            return new GameSetupView(result.state,Clean(result.profile??profile,48),requestedPolicy,Clean(result.phase??result.state,100),
                Clean(result.reason,140),selectedDetail,
                preparedDetail,NoLive,Progress(result),
                canSetup:needs&&!result.hadGeneration,canRefresh:ready||needs&&result.hadGeneration||result.state=="Unsupported"||result.state=="Failed"||otherWorker,
                canResume:paused||canContinue,canChoose:!otherWorker,sources:lines.ToArray(),canRebuild:ready||result.hadGeneration||result.state=="Corrupt",
                generationId:result.generationId,receiptSha256:result.receiptSha256,fileSelectionObserved:result.fileSelectionObserved,
                storage:Storage(result,includeBankReuse));
        }
    }
}
