using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Threading;
using System.Web.Script.Serialization;
using GTA;
using RichAudio.Beacon.Transport;
using RichAudio.Beacon.Windows;
using RichAudio.Preparation;
using RichAudio.Settings.InGame;

[assembly:TargetFramework(".NETFramework,Version=v4.8",FrameworkDisplayName=".NET Framework 4.8")]
namespace RichAudio.Integration.Shvdne
{
    // SHVDNE's normal script thread marshals Function.Call through its supported
    // domain task mechanism. It is NOT the GTA main thread. No waits/yields,
    // filesystem operations, acoustic rendering or worker joins occur in Tick.
    [ScriptAttributes(Author="RichAudio",NoScriptThread=false)]
    public sealed class RichAudioScript : Script
    {
        const string ApiSha="1e4d0bc4d34d05a6038fc87eede492d3dc4265522de473ec19cdf6746b5b0e48";
        readonly string root;
        readonly string observationSession=Guid.NewGuid().ToString("N");
        readonly AutoResetEvent diagnosticsWake=new AutoResetEvent(false);
        ShvdneConfiguration configuration;
        ShvdneHostController host;
        ShvdneGameSource source;
        SharedFrameSampler sampler;
        RouteObservationCapture routeCapture;
        int routeArmRequested;
        StartupTrace02B startupTrace;
        ShvdneMenu menu;
        PassiveSoundMapBridge soundMap;
        WorldMapSetupController world;
        GameSetupController gameSetup;
        X80QuietAssets x80QuietAssets;
        string x80QuietAssetState="not-configured";
        object latestDiagnostic;
        int stopped,initialized;
        long nextSample,nextOperating,nextDiagnostic,ticks;
        string startup="loading";
        string stopReason;
        string lastSoundMapState;
        string transportCommandState="passive";volatile bool transportArmed,transportRetired;long passiveBegan;
        bool wasSampling;
        bool pendingSoundMapOpen;
        ListenerState lastDiagnosticListener;
        readonly TimingSeries02 diagnosticSerialization=new TimingSeries02();
        public RichAudioScript()
        {
            root=Path.Combine(BaseDirectory,"RichAudio");Interval=0;
            Tick+=OnTick;Aborted+=OnAborted;KeyDown+=OnKeyDown;KeyUp+=OnKeyUp;
            AppDomain.CurrentDomain.DomainUnload+=OnDomainUnload;
            AppDomain.CurrentDomain.ProcessExit+=OnDomainUnload;
            new Thread(InitializeAndJournal){IsBackground=true,Name="RichAudio SHVDNE bootstrap"}.Start();
        }
        ShvdneMenu CreateMonolithMenu(string sidecar, bool nativeAudioOnly, Action openSoundMap, bool x80Requested)
        {
#if MONOLITH_RENDERER
            var presenter=ShvdneMonolithPackage.Create(root);
            var menuHost=host;
            try {
                var map=world;
                return new ShvdneMenu(sidecar,presenter,nativeAudioOnly,openSoundMap,
                    menuHost==null?null:menuHost.Session,menuHost==null?null:(Func<int>)(()=>menuHost.HostPid),
                    ()=>map.Snapshot,map.RequestCheck,map.Request,
                    x80Requested?(Func<MenuStatus>)(()=>MenuStatus.X80RecoveryBlocked(
                        Volatile.Read(ref x80QuietAssetState)=="local-files-verified")):null,
                    x80Requested&&menuHost!=null?(Func<string>)(()=>{
                        if(!menuHost.X80PlayerOutputConfigured)return null;
                        return Volatile.Read(ref x80QuietAssetState)=="local-files-verified"
                            ?menuHost.X80OutputState:"X80 quiet assets are unavailable.";
                    }):null,
                    x80Requested&&menuHost!=null?(Func<bool,bool>)(enable=>
                        (!enable||Volatile.Read(ref x80QuietAssetState)=="local-files-verified")&&menuHost.RequestX80Output(enable)):null,
                    menuHost==null?null:(Func<string>)(()=>menuHost.State),
                    gameSetupStatus:gameSetup==null?null:(Func<GameSetupView>)(()=>gameSetup.Snapshot),
                    requestGameSetup:gameSetup==null?null:(Func<MenuAction,bool>)gameSetup.Request,
                    checkGameSetup:gameSetup==null?null:(Func<bool>)gameSetup.RequestCheck);
            } catch {
                presenter.Abort();
                throw;
            }
#else
            throw new InvalidDataException("Monolith presentation is unavailable in this SHVDNE build");
#endif
        }
        void InitializeAndJournal()
        {
            bool routeOnly=false;
            try{
                string configurationPath=Path.Combine(root,"integration.json"),configurationDigest;
                var config=ShvdneConfiguration.Read(configurationPath,out configurationDigest);
                routeOnly=config.RouteObservationSeconds>0;
                if(config.Enabled){
                    string game=Process.GetCurrentProcess().MainModule.FileName;
                    if(FileVersionInfo.GetVersionInfo(game).FileVersion!="1.0.1158.16")throw new InvalidDataException("Exact game version not admitted");
                    string gameDigest=config.OperatingSampleHz>0||routeOnly?PlayableConfiguration.Digest(game):null;
                    if(gameDigest!=null&&gameDigest!="b48e80f5fc899eb89e5dcc9f3b68e9551cc8dcfac78b2a940b207e569e9987ea")
                        throw new InvalidDataException("Operating provider requires the pinned Enhanced executable");
                    using(var input=File.OpenRead(typeof(Script).Assembly.Location))using(var sha=SHA256.Create()){
                        if(BitConverter.ToString(sha.ComputeHash(input)).Replace("-","").ToLowerInvariant()!=ApiSha)throw new InvalidDataException("SHVDNE API3 differs from pinned release");
                    }
                    // Capture owns only its new private log. No package links,
                    // settings, browser service or audio host are needed.
                    var links=routeOnly?null:ShvdnePackageLinks.Prepare(root,config);
                    if(routeOnly){
                        PlayableConfiguration.NoLinks(configurationPath);
                        string adapter=Path.Combine(Path.GetDirectoryName(root),"RichAudio.Shvdne.dll");
                        PlayableConfiguration.NoLinks(adapter);
                        RouteObservationBinding binding;
                        using(var current=Process.GetCurrentProcess()){
                            binding=new RouteObservationBinding{Run=config.RouteObservationRun,GameSha256=gameDigest,ApiSha256=ApiSha,
                                AdapterSha256=PlayableConfiguration.Digest(adapter),ConfigurationSha256=configurationDigest,
                                ProcessId=current.Id,ProcessStartUtc=current.StartTime.ToUniversalTime().ToString("o")};
                        }
                        var capture=new RouteObservationCapture(observationSession,config.RouteObservationSeconds,config.SampleHz,
                            config.MaximumVehicles,"shvdne-native-observation",binding);
                        binding.ClaimNew(Path.Combine(RouteObservationFolder(),"route-"+binding.Run+".claim"));
                        routeCapture=capture;
                    }
                    if(config.HasX80QuietAssetBinding)
                    {
                        try{
                            x80QuietAssets=X80QuietAssets.Verify(Path.GetDirectoryName(game),
                                config.QuietShadowSha256,config.QuietArchiveSha256);
                            x80QuietAssetState="local-files-verified";
                        }catch(IOException){x80QuietAssetState="local-files-unavailable-or-mismatched";}
                         catch(UnauthorizedAccessException){x80QuietAssetState="local-files-unreadable";}
                    }
                    if(config.HostEnabled){
                        var controller=new ShvdneHostController();host=controller;
                        if(Volatile.Read(ref stopped)==0)controller.Start(links.PlayablePath,game,typeof(Script).Assembly.Location);
                    }
                    // Construction and worker startup need no GTA API. Publish
                    // completed references before the initialization barrier.
                    bool nativeAudioOnly=!config.HostEnabled;
                    bool passiveViewer=nativeAudioOnly||config.HasX80QuietAssetBinding;
                    if(Volatile.Read(ref stopped)==0&&config.SoundMapEnabled){
                        soundMap=new PassiveSoundMapBridge(links.MenuPath,useSavedVisibility:!passiveViewer,openOnRequest:passiveViewer);
                        soundMap.Start();
                    }
                    if(Volatile.Read(ref stopped)==0&&config.MenuEnabled){
                        Action openSoundMap=passiveViewer&&soundMap!=null?(Action)(()=>pendingSoundMapOpen=true):null;
                        world=new WorldMapSetupController(Path.Combine(root,"world-warmup.json"),game,nativeAudioOnly);
                        if(links.SetupLauncherSha256!=null)
                            gameSetup=new GameSetupController(Path.Combine(root,"payload"),game,links.SetupLauncherSha256);
                        menu=CreateMonolithMenu(links.MenuPath,nativeAudioOnly,openSoundMap,config.HasX80QuietAssetBinding);
                    }
                }
                if(config.Enabled&&config.StartupTiming02B){startupTrace=new StartupTrace02B();transportCommandState="diagnostic-disarmed";startupTrace.BootstrapReadyQpc=Stopwatch.GetTimestamp();}
                configuration=config;startup=config.Enabled?"ready":"disabled";Volatile.Write(ref initialized,1);
                var serializer=new JavaScriptSerializer{MaxJsonLength=65536};
                while(true){
                    if(Volatile.Read(ref stopped)==0)diagnosticsWake.WaitOne(1000);
                    if(routeCapture!=null){
                        var capture=routeCapture.Take(Stopwatch.GetTimestamp(),Volatile.Read(ref stopped)!=0);
                        if(capture!=null)WriteRouteObservation(capture);
                    }
                    if(x80QuietAssets!=null&&!x80QuietAssets.IsCurrent()){
                        x80QuietAssets=null;
                        Volatile.Write(ref x80QuietAssetState,"local-files-changed");
                        if(host!=null)host.RequestX80Output(false);
                    }
                    var value=Interlocked.Exchange(ref latestDiagnostic,null);
                    if(value!=null&&routeCapture==null)WriteDiagnostic(serializer,value);
                    if(config.Enabled&&config.TransportValidationOnly&&!config.StartupTiming02B&&Volatile.Read(ref stopped)==0){
                        var measured=sampler;
                        if(transportArmed&&measured!=null&&(measured.Timing.Batch.Over10>0||measured.Timing.Tick.Over10>0||measured.GetterFailures>0||measured.Timing.MissedIntervals>0)){
                            host.SetTransportArmed(false);transportArmed=false;transportRetired=true;transportCommandState="retired-observation-failure";
                        }
                        CheckTransportCommand(serializer);
                    }
                    if(Volatile.Read(ref stopped)!=0){
                        // A graceful script abort gives this ordinary worker a
                        // chance to drain. Domain teardown can still abort it.
                        if(config.Enabled&&routeCapture==null)WriteDiagnostic(serializer,new{schema=1,session=observationSession,state="stopped",reason=Volatile.Read(ref stopReason),forcedDomainDrainGuaranteed=false});
                        break;
                    }
                }
            }catch(ThreadAbortException){throw;}
            catch(Exception e){
                startup="bootstrap-failed:"+e.GetType().Name;Volatile.Write(ref initialized,-1);Stop("bootstrap-failed");
                try{if(!routeOnly)WriteDiagnostic(new JavaScriptSerializer{MaxJsonLength=65536},new{schema=1,session=observationSession,state="bootstrap-failed",exception=e.GetType().Name});}
                catch(ThreadAbortException){throw;}
                catch(Exception){} // The worker may have failed because its state directory is unavailable.
            }
            finally{
                // Recheck late-created resources even if Stop raced bootstrap.
                if(menu!=null)menu.Stop();
                if(soundMap!=null)soundMap.AbortAndCloseContainment();
                if(world!=null)world.AbortAndCloseContainment();
                if(gameSetup!=null)gameSetup.Dispose();
                var h=host;if(h!=null){h.AbortAndCloseContainment("script-worker-exit");h.Join(5000);h.Dispose();}
            }
        }
        string RouteObservationFolder()
        {
            string directory=Path.Combine(root,"logs");
            PlayableConfiguration.NoLinks(directory);
            Directory.CreateDirectory(directory);
            PlayableConfiguration.NoLinks(directory);
            return directory;
        }
        void WriteRouteObservation(RouteObservationTake capture)
        {
            capture.SaveNew(Path.Combine(RouteObservationFolder(),"route-"+capture.Binding.Run+".json"));
        }
        void WriteDiagnostic(JavaScriptSerializer serializer,object value)
        {
            long serializationBegan=Stopwatch.GetTimestamp();
            var packet=value as System.Collections.Generic.Dictionary<string,object>;
            if(packet==null){packet=serializer.Deserialize<System.Collections.Generic.Dictionary<string,object>>(serializer.Serialize(value));}
            var sampled=sampler;var h=host;
            packet["timing02"]=sampled==null?null:sampled.Timing.Snapshot();packet["publisher02"]=h==null?null:h.PublisherMetrics;
            packet["transportSession"]=h==null?null:h.Session;packet["transportCommandState"]=transportCommandState;
            packet["passiveGateReady"]=PassiveGateReady();packet["startupTiming02B"]=configuration!=null&&configuration.StartupTiming02B;
            packet["x80QuietAssets"]=x80QuietAssetState;
            if(h!=null&&h.X80PlayerOutputConfigured)packet["x80OutputState"]=h.X80OutputState;
            var trace=startupTrace;if(trace!=null)packet["startupTrace02B"]=trace.Drain();
            packet["diagnosticSerialization02"]=diagnosticSerialization.Snapshot();
            string encoded=serializer.Serialize(packet);
            diagnosticSerialization.Add(ObservationTiming02.Ms(Stopwatch.GetTimestamp()-serializationBegan));
            Directory.CreateDirectory(Path.Combine(root,"logs"));
            File.AppendAllText(Path.Combine(root,"logs","session-"+observationSession+".jsonl"),encoded+Environment.NewLine);
        }
        void OnTick(object sender,EventArgs args)
        {
            if(Volatile.Read(ref stopped)!=0||Volatile.Read(ref initialized)!=1||!configuration.Enabled)return;
            long tickBegan=Stopwatch.GetTimestamp();
            try{
                if(source==null){
                    if(startupTrace!=null)startupTrace.SamplerSetupBeforeQpc=Stopwatch.GetTimestamp();
                    source=new ShvdneGameSource(configuration.AllowMemoryTelemetry,configuration.UseEnhancedNativeTelemetry,routeCapture!=null);source.StartupTrace=startupTrace;
                    sampler=new SharedFrameSampler(host==null?observationSession:host.Session,source,Allows,configuration.MaximumVehicles);sampler.IncludeTransportObservations=configuration.TransportValidationOnly;sampler.IncludeOperatingFeed=configuration.OperatingSampleHz>0;sampler.StartupTrace=startupTrace;
                    sampler.IncludeRouteObservations=routeCapture!=null;
                    // The normal host accepts the original sampling lease.
                    // Keep the diagnostic and exact private takeover scopes independent.
                    sampler.UseQualifiedVehicleContinuity=host!=null&&!configuration.TransportValidationOnly&&!configuration.HasX80QuietAssetBinding;
                    if(startupTrace!=null)startupTrace.SamplerSetupAfterQpc=Stopwatch.GetTimestamp();
                }
                ticks++;bool ready=source.StoryReady;
                if(host!=null)host.SetStoryReady(ready);if(ready&&passiveBegan==0)Interlocked.CompareExchange(ref passiveBegan,Stopwatch.GetTimestamp(),0);
                if(soundMap!=null)soundMap.SetStoryReady(ready);
                if(menu!=null)menu.Tick(ready);
                if(!ready)pendingSoundMapOpen=false;
                if(pendingSoundMapOpen&&!menu.CapturesInput){pendingSoundMapOpen=false;soundMap.RequestOpen();}
                bool passiveViewer=!configuration.HostEnabled||configuration.HasX80QuietAssetBinding;
                if(soundMap!=null&&passiveViewer&&ready&&(menu==null||!menu.CapturesInput))ShowSoundMapStatus();
                bool mapDemand=soundMap!=null&&soundMap.WantsObservations;
                bool preparingWorld=world!=null&&world.Snapshot.Stage==RichAudio.Settings.InGame.MapSetupStage.Working;
                long now=Stopwatch.GetTimestamp();
                if(routeCapture!=null&&Interlocked.Exchange(ref routeArmRequested,0)!=0&&ready)routeCapture.Arm(now);
                bool recordingRoute=routeCapture!=null&&routeCapture.IsSampling(now);
                bool shouldSample=recordingRoute||ready&&(configuration.ShouldCaptureObservations(mapDemand)||preparingWorld);
                if(wasSampling&&!shouldSample)sampler.Invalidate();
                wasSampling=shouldSample;
                if(!shouldSample){
                    lastDiagnosticListener=null;
                    nextOperating=0;
                    if(!configuration.ShouldCaptureObservations(false)&&!preparingWorld)nextSample=0;
                }
                if(shouldSample&&now>=nextSample){
                    nextSample=sampler.Timing.Due(now,nextSample,Stopwatch.Frequency/configuration.SampleHz);
                    // A verified disk epoch is visible only to the muted cache
                    // consumer. It cannot authorize physical game output.
                    var playable=host==null?null:host.Configuration;
                    var cache=world!=null&&playable!=null&&playable.WorldPreparationObservation?world.VerifiedCache:null;
                    sampler.WorldPreparationStartedUtc=cache==null?null:cache.Epoch;
                    sampler.WorldPreparationManifestSha256=cache==null?null:cache.ManifestSha256;
                    sampler.WorldPreparationCatalogueSha256=cache==null?null:cache.CatalogueSha256;
                    sampler.WorldPreparationRevision=cache==null?0:cache.Revision;
                    sampler.IncludeNearbyVehicles=mapDemand&&passiveViewer;
                    long captureStarted=recordingRoute?Stopwatch.GetTimestamp():0;
                    var frame=sampler.Capture();
                    if(recordingRoute){
                        long captured=Stopwatch.GetTimestamp();
                        if(!routeCapture.Offer(frame,captured,captureStarted,sampler.LastStatus,sampler.LastRouteRejections))
                            routeCapture.Offer(null,captured,captureStarted,"route-observation-rejected",sampler.LastRouteRejections);
                    }
                    // Plain copied listener state already acquired by the sampler.
                    // Keep host-disabled smoke observations independently reviewable.
                    lastDiagnosticListener=frame==null?null:frame.Listener;
                    if(frame!=null){
                        if(host!=null&&!configuration.StartupTiming02B&&(!configuration.TransportValidationOnly||transportArmed))host.Publish(frame);
                        if(world!=null)world.OfferInitialObservation01(frame.Session,frame.Listener.Sequence,frame.Listener.Generation,frame.Listener.ObservationTicks,frame.Listener.ClockFrequency,frame.Listener.Position);
                        if(mapDemand){var l=frame.Listener;var i=frame.CameraInteriorReadback;
                            PassiveNearbyVehicle[] nearby=null;
                            if(sampler.IncludeNearbyVehicles){
                                var observations=sampler.LastNearbyVehicles;
                                nearby=new PassiveNearbyVehicle[observations.Length];
                                for(int n=0;n<nearby.Length;n++){
                                    var vehicle=observations[n];
                                    nearby[n]=new PassiveNearbyVehicle{Model=vehicle.Model,Position=vehicle.Position,PlayerDriver=vehicle.PlayerDriver,ObservationTicks=vehicle.ObservationTicks};
                                }
                            }
                            soundMap.Publish(new PassiveCameraSample{Sequence=l.Sequence,Generation=l.Generation,ObservationTicks=l.ObservationTicks,
                                ObservedAtUnixMs=(long)(DateTime.UtcNow-new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc)).TotalMilliseconds-(long)((Stopwatch.GetTimestamp()-l.ObservationTicks)*1000d/Stopwatch.Frequency),
                                Position=l.Position,Forward=l.Forward,Up=l.Up,Velocity=l.Velocity,Valid=l.Valid,Reason=l.Reason,
                                InteriorOutcome=i==null?null:i.Outcome,InteriorProxy=i==null?null:i.Proxy,InteriorReady=i==null?null:i.Ready,
                                InteriorArchetype=i==null?null:i.Archetype,InteriorOrigin=i==null?null:i.Origin,NearbyVehicles=nearby});
                        }
                    }
                }
                if(shouldSample&&sampler.IncludeOperatingFeed&&now>=nextOperating){
                    // Keep the target phase across ordinary Tick jitter. Skip
                    // a missed interval without acquiring more than once per Tick.
                    long period=Stopwatch.Frequency/configuration.OperatingSampleHz;
                    nextOperating=nextOperating==0?now+period:nextOperating+((now-nextOperating)/period+1)*period;
                    var operating=sampler.CaptureOperating(tickBegan+Stopwatch.Frequency/500);
                    if(operating!=null&&host!=null)host.PublishOperating(operating);
                }
                if(routeCapture==null&&now>=nextDiagnostic){nextDiagnostic=now+Stopwatch.Frequency;
                    QueueDiagnostic(new{schema=1,session=observationSession,ticks=ticks,state=startup,storyReady=ready,
                        playerPedHandle=source.LastReadyPlayerPedHandle,listener=lastDiagnosticListener,
                        observationStatus=ready&&!shouldSample?"soundmap-idle":sampler.LastStatus,observations=sampler.LastObservations,captures=sampler.Captures,
                        vehicleRejections=sampler.UseQualifiedVehicleContinuity?sampler.LastRouteRejections:null,
                        missingOperatingPoints=sampler.MissingOperatingPoints,retirements=sampler.Retirements,getterFailures=sampler.GetterFailures,
                        maximumObservationMs=sampler.MaximumObservationMs,hostState=host==null?"disabled":host.State,hostPid=host==null?0:host.HostPid,
                        operating=sampler.IncludeOperatingFeed?new{batch=sampler.LastOperatingBatch,rejected=sampler.OperatingRejected,
                            cost=sampler.OperatingCost.Snapshot(),playerGap=sampler.PlayerOperatingGap.Snapshot(),npcGap=sampler.NpcOperatingGap.Snapshot(),
                            playerChanges=sampler.PlayerOperatingChanges,npcChanges=sampler.NpcOperatingChanges}:null,
                        soundMapState=soundMap==null?"disabled":soundMap.Diagnostic,
                        nativeAudioOwnership=false,exactBuildQualified=false});
                }
            }catch(ThreadAbortException){throw;}
            catch(Exception e){QueueDiagnostic(new{schema=1,session=observationSession,state="callback-failed",exception=e.GetType().Name});Stop("callback-failed");}
            finally{var measured=sampler;if(measured!=null)measured.Timing.Tick.Add(ObservationTiming02.Ms(Stopwatch.GetTimestamp()-tickBegan));}
        }
        void ShowSoundMapStatus()
        {
            string status=soundMap.Diagnostic;
            if(status==lastSoundMapState)return;
            lastSoundMapState=status;
            if(status=="connected-window-unavailable")
                GTA.UI.Screen.ShowSubtitle("SoundMap could not find Edge or Chrome.",3500);
            else if(status=="owned-service-start-failed"||status=="service-unavailable"||status.StartsWith("passive-open-failed-",StringComparison.Ordinal)||status.StartsWith("passive-failed-",StringComparison.Ordinal))
                GTA.UI.Screen.ShowSubtitle("SoundMap could not open. Check the local session log.",3500);
        }
        bool PassiveGateReady(){var s=sampler;long began=Interlocked.Read(ref passiveBegan);var l=lastDiagnosticListener;return s!=null&&began>0&&ShvdneHostController.PassiveTimingGate02(Stopwatch.GetTimestamp()-began,s.Timing.Batch.Count,s.Timing.Batch.Over10,s.Timing.Tick.Over10,s.GetterFailures,l!=null&&l.Valid&&!l.Paused,s.Timing.MissedIntervals);}
        void CheckTransportCommand(JavaScriptSerializer serializer){
            string file=Path.Combine(root,"state","transport-command.json");if(!File.Exists(file))return;
            PlayableConfiguration.NoLinks(file);if(new FileInfo(file).Length>1024)throw new InvalidDataException("Bounded transport command required");
            var command=serializer.Deserialize<System.Collections.Generic.Dictionary<string,object>>(File.ReadAllText(file));File.Delete(file);
            object session,action;if(command==null||!command.TryGetValue("session",out session)||!Equals(session,host.Session)||!command.TryGetValue("action",out action)) {transportCommandState="rejected-session-command";return;}
            string decision=ShvdneHostController.CommandDecision02(host.Session,session,action,PassiveGateReady(),transportArmed,transportRetired);
            if(decision=="arm"){
                host.SetTransportArmed(true);transportArmed=true;transportCommandState="armed-after-passive-gate";
            }else if(decision=="retire"){host.SetTransportArmed(false);transportArmed=false;transportRetired=true;transportCommandState="retired-no-rearm";}
            else transportCommandState=decision;
        }
        bool Allows(uint model,string context)
        {var h=host;return h==null||h.Configuration==null||h.Configuration.Allows(model,context);}
        void QueueDiagnostic(object value){if(Volatile.Read(ref stopped)!=0)return;Interlocked.Exchange(ref latestDiagnostic,value);diagnosticsWake.Set();}
        void OnKeyDown(object sender,System.Windows.Forms.KeyEventArgs args)
        {
            if(Volatile.Read(ref stopped)!=0)return;
            if(routeCapture!=null&&args.KeyCode==System.Windows.Forms.Keys.F9)Interlocked.Exchange(ref routeArmRequested,1);
            var m=menu;if(m!=null)m.KeyDown(args.KeyCode);
        }
        void OnKeyUp(object sender,System.Windows.Forms.KeyEventArgs args){var m=menu;if(Volatile.Read(ref stopped)==0&&m!=null)m.KeyUp(args.KeyCode);}
        void OnAborted(object sender,EventArgs args){Stop("script-aborted");}
        void OnDomainUnload(object sender,EventArgs args){Stop("domain-unload");}
        void Stop(string reason)
        {
            Interlocked.CompareExchange(ref stopReason,reason,null);
            if(Interlocked.Exchange(ref stopped,1)!=0)return;
            Tick-=OnTick;Aborted-=OnAborted;KeyDown-=OnKeyDown;KeyUp-=OnKeyUp;
            AppDomain.CurrentDomain.DomainUnload-=OnDomainUnload;AppDomain.CurrentDomain.ProcessExit-=OnDomainUnload;
            var h=host;if(h!=null)h.AbortAndCloseContainment(reason);
            if(menu!=null)menu.Stop();if(soundMap!=null)soundMap.AbortAndCloseContainment();if(world!=null)world.AbortAndCloseContainment();
            if(gameSetup!=null)gameSetup.Dispose();
            diagnosticsWake.Set();
        }
    }
}
