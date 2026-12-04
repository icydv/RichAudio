using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.Serialization;
using System.Threading;
using RichAudio.Preparation;
using RichAudio.Settings.InGame;

namespace RichAudio.Integration
{
    // SHVDNE owns the user request. The shared supervisor owns the existing
    // preparation process, its budgets, and observed closure.
    public sealed class WorldMapSetupController : IDisposable
    {
        public sealed class CacheProof
        {
            public readonly string Epoch,ManifestSha256,CatalogueSha256;
            public readonly long Revision;
            internal CacheProof(string epoch,string manifestSha256,string catalogueSha256,long revision)
            { Epoch=epoch;ManifestSha256=manifestSha256;CatalogueSha256=catalogueSha256;Revision=revision; }
        }
        [DataContract] sealed class Preparation
        {
            [DataMember] public int Schema {get;set;}
            [DataMember] public string RunId {get;set;}
            [DataMember] public string State {get;set;}
            [DataMember] public PreparationReadiness Readiness {get;set;}
            [DataMember] public PreparationStage[] Stages {get;set;}
        }
        [DataContract] sealed class PreparationReadiness
        {
            [DataMember] public bool PreparationCompleted {get;set;}
            [DataMember] public bool InputsStable {get;set;}
        }
        [DataContract] sealed class PreparationStage
        {
            [DataMember] public string Stage {get;set;}
            [DataMember] public string State {get;set;}
            [DataMember] public string Receipt {get;set;}
            [DataMember] public bool Completed {get;set;}
        }
        [DataContract] sealed class InputBinding
        {
            [DataMember] public int Schema {get;set;}
            [DataMember] public string Fingerprint {get;set;}
            [DataMember] public InstalledInputs Binding {get;set;}
        }
        [DataContract] sealed class InstalledInputs
        {
            [DataMember] public InstalledFile[] Archives {get;set;}
            [DataMember] public InstalledFile[] LooseResourceMetadata {get;set;}
        }
        [DataContract] sealed class InstalledFile
        {
            [DataMember] public string Path {get;set;}
            [DataMember] public long Bytes {get;set;}
            [DataMember] public string WriteUtc {get;set;}
        }
        [DataContract] sealed class StageReceipt
        {
            [DataMember] public int Schema {get;set;}
            [DataMember] public string Stage {get;set;}
            [DataMember] public string Fingerprint {get;set;}
            [DataMember] public string WorkflowFingerprint {get;set;}
            [DataMember] public string DependencyFingerprint {get;set;}
            [DataMember] public bool Completed {get;set;}
            [DataMember] public Artifact[] Artifacts {get;set;}
        }
        [DataContract] sealed class Artifact
        {
            [DataMember] public string RelativePath {get;set;}
            [DataMember] public string SHA256 {get;set;}
            [DataMember] public long Bytes {get;set;}
        }

        readonly string configurationPath,gameExecutable;
        readonly bool nativeAudioOnly;
        MapSetupStatus snapshot=new MapSetupStatus(MapSetupStage.Checking,"Open Monolith to check for an acoustic map.");
        WorldWarmupSupervisor active;
        CacheProof verifiedCache;
        long cacheRevision;
        int checkedOnce,busy,disposed,unknownClosure,retryJoinedWorker;

        public WorldMapSetupController(string configurationPath,string gameExecutable,bool nativeAudioOnly=false)
        {
            this.configurationPath=configurationPath;
            this.gameExecutable=gameExecutable;
            this.nativeAudioOnly=nativeAudioOnly;
        }
        public MapSetupStatus Snapshot { get { return Volatile.Read(ref snapshot); } }
        public string StartedUtc { get { var worker=Volatile.Read(ref active);return worker==null?null:worker.StartedUtc; } }
        public CacheProof VerifiedCache { get { return Volatile.Read(ref disposed)==0?Volatile.Read(ref verifiedCache):null; } }
        public bool CanRebuildVerifiedCache { get { return VerifiedCache!=null; } }

        public bool RequestCheck()
        {
            if(Interlocked.Exchange(ref checkedOnce,1)!=0)return false;
            return Enqueue(MapSetupAction.Retry,true);
        }
        public bool Request(MapSetupAction action)
        {
            return Enqueue(action,false);
        }
        bool Enqueue(MapSetupAction action,bool firstCheck)
        {
            if(Volatile.Read(ref disposed)!=0||Interlocked.CompareExchange(ref busy,1,0)!=0)return false;
            var current=Snapshot;
            if(action==MapSetupAction.None||!firstCheck&&action!=current.Action&&!(action==MapSetupAction.Rebuild&&current.Stage==MapSetupStage.SavedVerified&&CanRebuildVerifiedCache))
            {Interlocked.Exchange(ref busy,0);return false;}
            bool checking=action==MapSetupAction.Retry&&(firstCheck||current.Stage!=MapSetupStage.Failed||Volatile.Read(ref retryJoinedWorker)==0);
            Volatile.Write(ref verifiedCache,null);
            Volatile.Write(ref snapshot,new MapSetupStatus(checking?MapSetupStage.Checking:MapSetupStage.Working,
                checking?"Checking map configuration and cache receipts.":"Preparing the acoustic map worker."));
            ThreadPool.QueueUserWorkItem(delegate { Work(action,checking); });
            return true;
        }
        public bool OfferInitialObservation01(string session,long sequence,long generation,long observedTicks,long clockFrequency,double[] position)
        {
            var worker=Volatile.Read(ref active);
            return !nativeAudioOnly&&worker!=null&&worker.OfferInitialObservation01(session,sequence,generation,observedTicks,clockFrequency,position);
        }
        public void AbortAndCloseContainment()
        {
            if(Interlocked.Exchange(ref disposed,1)!=0)return;
            var worker=Volatile.Read(ref active);
            if(worker!=null)worker.AbortAndCloseContainment();
        }
        public void Dispose(){AbortAndCloseContainment();}

        void Work(MapSetupAction action,bool checking)
        {
            MapSetupStatus result=null;
            Volatile.Write(ref retryJoinedWorker,0);
            try
            {
                if(Volatile.Read(ref disposed)!=0)return;
                result=CheckOrBuild(action,checking);
            }
            catch(ThreadAbortException){throw;}
            catch(Exception){result=new MapSetupStatus(MapSetupStage.Failed,"Map preparation could not be verified. Check the configured workspace and retry the check.");}
            finally
            {
                Volatile.Write(ref active,null);
                if(result!=null&&Volatile.Read(ref disposed)==0)Volatile.Write(ref snapshot,result);
                Interlocked.Exchange(ref busy,0);
            }
        }
        MapSetupStatus CheckOrBuild(MapSetupAction action,bool checking)
        {
            if(Volatile.Read(ref unknownClosure)!=0)return new MapSetupStatus(MapSetupStage.Failed,
                "The previous worker's closure could not be confirmed. Check that preparation has stopped before restarting RichAudio.");
            WarmupConfiguration config;
            try { config=WorldWarmupSupervisor.ReadMapConfiguration(configurationPath,gameExecutable); }
            catch(ThreadAbortException){throw;}
            catch(FileNotFoundException){return new MapSetupStatus(MapSetupStage.Uncertain,"Install the map preparation configuration and its pinned tools, then retry the check.");}
            catch(DirectoryNotFoundException){return new MapSetupStatus(MapSetupStage.Uncertain,"Install the map preparation configuration and its pinned tools, then retry the check.");}
            catch(Exception){return new MapSetupStatus(MapSetupStage.Uncertain,"Map configuration or tool bindings could not be verified. Check the external workspace, CodeWalker, PowerShell and Node.");}

            if(checking)return CheckCache(config,null);
            if(PreparationLeaseHeld(config.OutputRoot))return new MapSetupStatus(MapSetupStage.Uncertain,
                "Another map preparation worker owns this cache. Retry the check after it closes.");
            if(action==MapSetupAction.Resume)
            {
                var checkpoint=CheckRetainedCheckpoint(config);
                if(checkpoint==null)return DamagedCheckpoint();
                if(checkpoint.Stage!=MapSetupStage.Interrupted)return checkpoint;
            }
            var worker=new WorldWarmupSupervisor();
            Volatile.Write(ref active,worker);
            if(Volatile.Read(ref disposed)!=0){worker.AbortAndCloseContainment();return null;}
            WorldWarmupProgress01 terminal=null;
            worker.RunRequested(configurationPath,gameExecutable,action==MapSetupAction.Rebuild,nativeAudioOnly,delegate(WorldWarmupProgress01 progress) {
                if(!progress.Running){terminal=progress;return;}
                if(Volatile.Read(ref disposed)==0)Volatile.Write(ref snapshot,WorkingStatus(progress));
            });
            if(Volatile.Read(ref disposed)!=0)return null;
            if(terminal!=null&&(terminal.State=="worker-closure-unverified"||terminal.Batch>0&&!terminal.WorkerJoined))
            {
                Volatile.Write(ref unknownClosure,1);
                return new MapSetupStatus(MapSetupStage.Failed,"The preparation worker's closure could not be confirmed.");
            }
            if(terminal!=null&&terminal.WorkerJoined&&terminal.Resumable)
                return CheckRetainedCheckpoint(config)??DamagedCheckpoint();
            if(terminal!=null&&terminal.WorkerJoined&&terminal.State=="preparation-finished-read-summary")
                return CheckCache(config,terminal.Epoch);
            if(terminal!=null&&terminal.WorkerJoined)Volatile.Write(ref retryJoinedWorker,1);
            return new MapSetupStatus(MapSetupStage.Failed,terminal!=null&&terminal.State=="cancel-request-pending"?
                "Preparation is blocked by an existing cancellation request in the configured workspace.":
                "Map preparation did not finish. Check the preparation report in the external workspace, then retry the check.");
        }

        static bool PreparationLeaseHeld(string output)
        {
            string file=WorldWarmupSupervisor.IoPath(Path.Combine(output,"preparation.lock"));
            try{
                if((File.GetAttributes(file)&FileAttributes.ReparsePoint)!=0)return true;
                using(File.Open(file,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete))return false;
            }
            catch(FileNotFoundException){return false;}
            catch(DirectoryNotFoundException){return false;}
            catch(UnauthorizedAccessException){return true;}
            catch(IOException){return true;}
        }
        static MapSetupStatus DamagedCheckpoint()
        {return new MapSetupStatus(MapSetupStage.Corrupt,"The saved continuation no longer verifies. Rebuild in the configured workspace.");}
        static MapSetupStatus ChangedInput(string relative)
        {return new MapSetupStatus(MapSetupStage.Stale,"Installed map input changed or disappeared. Rebuild for "+relative+".");}
        static InputBinding ReadInputBinding(string output)
        {
            var binding=WorldWarmupSupervisor.ReadStatus<InputBinding>(Path.Combine(output,"input-binding.json"),67108864);
            if(binding==null||binding.Schema!=1||!WorldWarmupSupervisor.ValidDigest(binding.Fingerprint))throw new InvalidDataException("workflow-fingerprint");
            return binding;
        }
        static MapSetupStatus CheckRetainedCheckpoint(WarmupConfiguration config)
        {
            if(!WorldWarmupSupervisor.CanResumeRetained(config))return null;
            try
            {
                var recorded=ReadInputBinding(config.OutputRoot).Binding;
                if(recorded==null||recorded.Archives==null||recorded.LooseResourceMetadata==null)return DamagedCheckpoint();
                string changed=ChangedMapInput(config.GameRoot,recorded);
                if(changed!=null)return ChangedInput(changed);
                return new MapSetupStatus(MapSetupStage.Interrupted,"A verified checkpoint and worker closure were found. Resume continues pending work.");
            }
            catch(ThreadAbortException){throw;}
            catch(Exception){return DamagedCheckpoint();}
        }
        static MapSetupStatus WorkingStatus(WorldWarmupProgress01 progress)
        {
            var queue=progress.Count;
            bool checkingSaved=IsRevalidatingSavedGeometry(progress.GeometryPhase);
            if(queue!=null&&queue.eligible.Value>0)
            {
                string detail=String.Format(CultureInfo.InvariantCulture,"{0} of {1} eligible resources prepared. {2} pending, including {3} failed.",
                    queue.prepared.Value,queue.eligible.Value,queue.pending.Value,queue.failed.Value);
                if(checkingSaved)detail+=" The prepared count can change as saved geometry is checked.";
                return new MapSetupStatus(MapSetupStage.Working,detail,Math.Min(99,100d*queue.prepared.Value/queue.eligible.Value),
                    checkingSaved?"Checking saved geometry":null);
            }
            if(checkingSaved)return new MapSetupStatus(MapSetupStage.Working,"Checking previously prepared geometry against the current archive.",null,"Checking saved geometry");
            if(progress.Stage=="catalog")return CatalogueStatus(progress.Index);
            if(progress.Stage=="resolved")return ResolvedStatus(progress.Index);
            if(progress.Stage=="geometry")return new MapSetupStatus(MapSetupStage.Working,"Reading the eligible geometry queue.",null,phaseLabel:"Preparing acoustic geometry");
            return new MapSetupStatus(MapSetupStage.Working,"Checking the installed inputs and cached stages.");
        }

        static bool IsRevalidatingSavedGeometry(string phase)
        {
            switch(phase){
                case "validating-current-local-cache":
                case "validating-private-geometry-cache":
                case "validating-remaining-private-geometry-cache":
                case "publishing-current-local-cache":
                case "binding-checkpoints-to-current-archive":return true;
                default:return false;
            }
        }

        static string WithElapsed(string detail,WorldIndexProgress01 index)
        {
            if(index==null||!index.ElapsedSeconds.HasValue)return detail;
            int seconds=(int)index.ElapsedSeconds.Value;
            return detail+String.Format(CultureInfo.InvariantCulture," Stage elapsed {0:D2}:{1:D2}.",seconds/60,seconds%60);
        }

        static MapSetupStatus CatalogueStatus(WorldIndexProgress01 index)
        {
            string detail="Waiting for the archive count from this run.";
            if(index!=null&&index.CompletedArchives.HasValue){
                detail=index.PlannedArchives.HasValue?
                    String.Format(CultureInfo.InvariantCulture,"{0} archives catalogued · {1} paths planned.",index.CompletedArchives,index.PlannedArchives):
                    String.Format(CultureInfo.InvariantCulture,"{0} archives catalogued.",index.CompletedArchives);
                string archive=index.Archive;
                if(index.State=="scanning"&&!String.IsNullOrEmpty(archive)&&archive.Length<=1024){
                    string name=archive.Substring(Math.Max(archive.LastIndexOf('/'),archive.LastIndexOf('\\'))+1);
                    if(name.Length>0&&name.Length<=80)detail+=" Current archive "+name+".";
                }
            }
            string label=index!=null&&index.State=="summarizing"?"Summarizing the archive catalogue":"Indexing installed archives";
            return new MapSetupStatus(MapSetupStage.Working,WithElapsed(detail,index),null,phaseLabel:label);
        }

        static MapSetupStatus ResolvedStatus(WorldIndexProgress01 index)
        {
            string label="Resolving installed map metadata",detail="Waiting for a measured resource count.";
            if(index!=null)switch(index.State){
                case "initializing-codewalker":label="Initializing map indexes";break;
                case "indexing-audio-entries":label="Indexing archive audio metadata";break;
                case "projecting-map-resources":label="Projecting selected map resources";break;
                case "resolving-vehicle-models":label="Resolving vehicle metadata";break;
                case "verifying-bank-stream-tables":label="Checking audio bank metadata";break;
                case "projecting-placement-index":
                case "projecting-mlo-archetypes":label="Indexing map placements";break;
                case "projecting-selected-mlo-instances":
                    label="Projecting map placements";
                    if(index.PlacementFilesChecked.HasValue&&index.PlacementFilesSelected.HasValue){
                        detail=String.Format(CultureInfo.InvariantCulture,"{0} of {1} YMAPs checked.",
                            index.PlacementFilesChecked,index.PlacementFilesSelected);
                        if(index.PlacementFilesFailed.HasValue)detail+=String.Format(CultureInfo.InvariantCulture," {0} failed.",index.PlacementFilesFailed);
                    }
                    break;
                case "finalizing-resolved-metadata":label="Finalizing resolved map metadata";break;
            }
            return new MapSetupStatus(MapSetupStage.Working,WithElapsed(detail,index),null,phaseLabel:label);
        }

        MapSetupStatus CheckCache(WarmupConfiguration config,string requiredEpoch)
        {
            string output=config.OutputRoot,summaryFile=Path.Combine(output,"geometry","summary.json"),manifest=Path.Combine(output,"geometry","manifest.json");
            string preparationFile=Path.Combine(output,"preparation.json");
            if(PreparationLeaseHeld(output))return new MapSetupStatus(MapSetupStage.Uncertain,"Map preparation is still running in the configured workspace.");
            if(requiredEpoch==null)
            {
                var checkpoint=CheckRetainedCheckpoint(config);
                if(checkpoint!=null)return checkpoint;
            }
            if(!File.Exists(WorldWarmupSupervisor.IoPath(summaryFile))&&!File.Exists(WorldWarmupSupervisor.IoPath(manifest))&&
                !File.Exists(WorldWarmupSupervisor.IoPath(preparationFile))&&!File.Exists(WorldWarmupSupervisor.IoPath(Path.Combine(output,"input-binding.json"))))
                return new MapSetupStatus(MapSetupStage.Missing,"No acoustic map cache was found. Build starts preparation in the external workspace.");
            try
            {
                var geometry=WorldWarmupSupervisor.ReadGeometrySummary(output);
                if(!geometry.ValidationEpochUtc01.EndsWith("Z",StringComparison.Ordinal))
                    throw new InvalidDataException("map-preparation-wire-epoch");
                if(!String.Equals(geometry.InputBinding.GameExecutableSHA256,config.GameExecutableSHA256,StringComparison.OrdinalIgnoreCase)||
                    !String.Equals(geometry.InputBinding.CodeWalkerCoreSHA256,config.CodeWalkerCoreSHA256,StringComparison.OrdinalIgnoreCase))
                    return new MapSetupStatus(MapSetupStage.Stale,"The cached map uses a different installed game or parser. Rebuild for this installation.");
                if(requiredEpoch!=null&&geometry.ValidationEpochUtc01!=requiredEpoch)
                    return new MapSetupStatus(MapSetupStage.Failed,"The worker did not produce current-run map evidence.");
                var preparation=WorldWarmupSupervisor.ReadStatus<Preparation>(preparationFile,65536);
                Guid run;
                if(preparation==null||preparation.Schema!=1||!Guid.TryParseExact(preparation.RunId,"N",out run))throw new InvalidDataException("preparation-receipt");
                if(preparation.State=="incomplete")return new MapSetupStatus(MapSetupStage.Failed,"The saved preparation run is incomplete. Review its report before retrying the check.");
                if(preparation.State!="prepared-with-explicit-gaps"||preparation.Readiness==null||!preparation.Readiness.PreparationCompleted||!preparation.Readiness.InputsStable||
                    preparation.Stages==null||preparation.Stages.Length!=3)throw new InvalidDataException("preparation-receipt");
                var binding=ReadInputBinding(output);
                string changed=ChangedMapInput(config.GameRoot,binding.Binding);
                if(changed!=null)return ChangedInput(changed);
                string manifestSha256=ValidateArtifacts(output,geometry,preparation,binding.Fingerprint);
                Volatile.Write(ref verifiedCache,new CacheProof(geometry.ValidationEpochUtc01,manifestSha256,geometry.ResolvedCatalogSHA256,Interlocked.Increment(ref cacheRevision)));
                var count=geometry.GeometryQueue;
                string detail=String.Format(CultureInfo.InvariantCulture,"Cached artifacts verified on disk. {0} of {1} eligible resources prepared, {2} pending.",
                    count.prepared.Value,count.eligible.Value,count.pending.Value);
                return new MapSetupStatus(MapSetupStage.SavedVerified,detail);
            }
            catch(ThreadAbortException){throw;}
            catch(CacheReadException e){return new MapSetupStatus(MapSetupStage.Uncertain,e.Message);}
            catch(UnauthorizedAccessException){return CacheReadFailure("map cache files","access was denied");}
            catch(FileNotFoundException){return CacheReadFailure("map cache files","a required file is missing");}
            catch(DirectoryNotFoundException){return CacheReadFailure("map cache files","a required path could not be opened");}
            catch(IOException){return CacheReadFailure("map cache files","a file is locked or unavailable");}
            catch(Exception){return new MapSetupStatus(MapSetupStage.Corrupt,"Map cache receipts or files did not verify. Rebuild in the configured workspace.");}
        }

        static MapSetupStatus CacheReadFailure(string item,string reason)
        {return new MapSetupStatus(MapSetupStage.Uncertain,CacheReadMessage(item,reason));}
        static string CacheReadMessage(string item,string reason)
        {return "Could not read "+item+" because "+reason+". Check the configured workspace and file access, then select Retry to recheck the saved map.";}
        sealed class CacheReadException : IOException
        {
            public CacheReadException(string item,string reason,Exception inner) : base(CacheReadMessage(item,reason),inner) {}
        }
        static StageReceipt ReadStageReceipt(string file,string stage)
        {
            string item="the "+stage+" stage receipt";
            try{return WorldWarmupSupervisor.ReadStatus<StageReceipt>(file,131072);}
            catch(FileNotFoundException e){throw new CacheReadException(item,"the file is missing",e);}
            catch(DirectoryNotFoundException e){throw new CacheReadException(item,"the path could not be opened",e);}
            catch(UnauthorizedAccessException e){throw new CacheReadException(item,"access was denied",e);}
            catch(IOException e){throw new CacheReadException(item,"the file is locked or unavailable",e);}
        }

        static bool IsMapInput(string relative)
        {
            string extension=Path.GetExtension(relative).ToLowerInvariant();
            if(extension==".rpf"||extension==".ymap"||extension==".ytyp"||extension==".ybn")return true;
            string name=Path.GetFileName(relative).ToLowerInvariant();
            return name=="dlclist.xml"||name=="content.xml"||name=="setup2.xml"||name=="mapgroups.xml";
        }
        static string ChangedMapInput(string gameRoot,InstalledInputs binding)
        {
            if(binding==null||binding.Archives==null||binding.LooseResourceMetadata==null)throw new InvalidDataException("map-input-binding");
            if(binding.Archives.Length>2048||binding.LooseResourceMetadata.Length>100000)throw new InvalidDataException("map-input-count");
            var remaining=new Dictionary<string,InstalledFile>(StringComparer.OrdinalIgnoreCase);
            foreach(var list in new[]{binding.Archives,binding.LooseResourceMetadata})foreach(var file in list)
            {
                if(file==null||String.IsNullOrWhiteSpace(file.Path)||file.Path.Length>8192||file.Path.IndexOf(':')>=0||file.Path.IndexOf('\\')>=0||
                    file.Path[0]=='/'||Array.Exists(file.Path.Split('/'),part=>part==".."||part=="."||part==""))throw new InvalidDataException("map-input-path");
                if(IsMapInput(file.Path)&&!file.Path.StartsWith("scripts/RichAudio/",StringComparison.OrdinalIgnoreCase))remaining.Add(file.Path,file);
            }
            gameRoot=Path.GetFullPath(gameRoot).TrimEnd(Path.DirectorySeparatorChar);
            var pending=new Stack<DirectoryInfo>();pending.Push(new DirectoryInfo(gameRoot));
            int directories=0,files=0,archives=0;
            while(pending.Count>0)
            {
                if(++directories>100000)throw new InvalidDataException("map-input-directory-count");
                foreach(var current in pending.Pop().EnumerateFileSystemInfos())
                {
                    string relative=current.FullName.Substring(gameRoot.Length+1).Replace(Path.DirectorySeparatorChar,'/');
                    bool linked=(current.Attributes&FileAttributes.ReparsePoint)!=0;
                    if((current.Attributes&FileAttributes.Directory)!=0)
                    {
                        if(!linked&&!String.Equals(relative,"scripts/RichAudio",StringComparison.OrdinalIgnoreCase))pending.Push((DirectoryInfo)current);
                        continue;
                    }
                    if(++files>100000)throw new InvalidDataException("map-input-count");
                    if(!IsMapInput(relative))continue;
                    if(String.Equals(Path.GetExtension(relative),".rpf",StringComparison.OrdinalIgnoreCase)&&++archives>2048)
                        throw new InvalidDataException("map-archive-count");
                    InstalledFile known;DateTime write;
                    if(linked||!remaining.TryGetValue(relative,out known)||!DateTime.TryParse(known.WriteUtc,CultureInfo.InvariantCulture,DateTimeStyles.RoundtripKind,out write)||
                        write.Kind!=DateTimeKind.Utc||known.Bytes!=((FileInfo)current).Length||write!=current.LastWriteTimeUtc)return relative;
                    remaining.Remove(relative);
                }
            }
            foreach(string missing in remaining.Keys)return missing;
            return null;
        }

        static string ValidateArtifacts(string output,WorldGeometrySummary01 geometry,Preparation preparation,string workflowFingerprint)
        {
            var stages=new HashSet<string>(StringComparer.Ordinal);
            string manifestSha256=null;
            foreach(var stage in preparation.Stages)
            {
                if(stage==null||!stage.Completed||stage.State!="complete"&&stage.State!="reused"||
                    stage.Stage!="catalog"&&stage.Stage!="resolved"&&stage.Stage!="geometry"||!stages.Add(stage.Stage)||String.IsNullOrEmpty(stage.Receipt))
                    throw new InvalidDataException("stage-receipt");
                string file=WorldWarmupSupervisor.CanonicalPath(stage.Receipt),prefix=Path.Combine(output,"receipts",stage.Stage+"-");
                if(!file.StartsWith(prefix,StringComparison.OrdinalIgnoreCase)||!file.EndsWith(".json",StringComparison.OrdinalIgnoreCase)||
                    !WorldWarmupSupervisor.ValidDigest(file.Substring(prefix.Length,file.Length-prefix.Length-5)))throw new InvalidDataException("stage-path");
                var receipt=ReadStageReceipt(file,stage.Stage);
                if(receipt==null||receipt.Schema!=1||!receipt.Completed||receipt.Stage!=stage.Stage||receipt.WorkflowFingerprint!=workflowFingerprint||
                    receipt.Fingerprint!=file.Substring(prefix.Length,64)||stage.Stage=="geometry"&&receipt.DependencyFingerprint!=geometry.ResolvedCatalogSHA256||
                    receipt.Artifacts==null||receipt.Artifacts.Length<2||receipt.Artifacts.Length>3)
                    throw new InvalidDataException("stage-binding");
                var expected=stage.Stage=="catalog"?new[]{"catalog.json","summary.json","current-input-binding.json"}:
                    stage.Stage=="resolved"?new[]{"resolved-catalog.json","resolved-binding01.json","summary.json"}:new[]{"summary.json","manifest.json"};
                var files=new HashSet<string>(expected,StringComparer.Ordinal);
                string expectedPrefix=stage.Stage+"/";
                foreach(var artifact in receipt.Artifacts)
                {
                    if(artifact==null||artifact.RelativePath==null||!artifact.RelativePath.StartsWith(expectedPrefix,StringComparison.Ordinal)||
                        !files.Remove(artifact.RelativePath.Substring(expectedPrefix.Length))||artifact.Bytes<1||artifact.Bytes>67108864||
                        !WorldWarmupSupervisor.ValidDigest(artifact.SHA256))throw new InvalidDataException("world-artifact");
                    string artifactPath=Path.Combine(output,artifact.RelativePath.Replace('/',Path.DirectorySeparatorChar));
                    WorldWarmupSupervisor.ValidateStatusArtifact(artifactPath,artifact.Bytes,artifact.SHA256);
                    if(artifact.RelativePath=="geometry/manifest.json")manifestSha256=artifact.SHA256;
                    if(artifact.RelativePath=="resolved/resolved-catalog.json"&&artifact.SHA256!=geometry.ResolvedCatalogSHA256)
                        throw new InvalidDataException("geometry-catalogue-binding");
                }
                if(files.Count!=0)throw new InvalidDataException("missing-world-artifact");
            }
            if(manifestSha256==null)throw new InvalidDataException("missing-geometry-artifact");
            return manifestSha256;
        }
    }
}
