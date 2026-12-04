// Product route through the existing RA07 decoder and PCM ring. The immutable
// observation mode and the test fixture use a clocked, device-free sink.
using System;using System.Collections.Generic;using System.Diagnostics;using System.Globalization;using System.IO;using System.IO.Pipes;using System.Text;using System.Threading;using System.Web.Script.Serialization;using RichAudio.Beacon.Transport;using RichAudio.Beacon.Windows.Recording;
namespace RichAudio.Beacon.Windows {
 public sealed class GameplayHost {
  volatile bool stop,readerEnded,workerReady,shutdownRequested;volatile string failure,failureDetail,workerFailure;volatile string workerStatus;Process child;OwnedProcessJob nodeJob;NamedPipeServerStream pipe;
  sealed class PendingFrame {internal GameplayFrame Frame;internal long ReceivedQpc;}
  volatile GameplayFrame sentMapObservation;
  GameplayOperatingPending operatingPending;
  GameplayStartupDemand startupDemand;
  PcmRing ring;GameplayLatencyProfile latencyProfile;GameplayCreditWindow creditWindow;readonly AutoResetEvent supervisorWake=new AutoResetEvent(false), writerWake=new AutoResetEvent(false);PendingFrame latest;int credits;long received,rejected,expired,frames,lastPcmTicks,lastSnapshotTicks;int started;
  long supersededSnapshots,controlDeliveryRows,pcmTimingRows,producerTimingRows,producerTimingRowsRejected,preparedSourceAtQpc,steadyWindowAtQpc;GameplayFixtureLatency fixtureLatency;GameplayFixtureCadence01 fixtureCadence;
  readonly object sync=new object();JavaScriptSerializer Json {get{return new JavaScriptSerializer{MaxJsonLength=65536,RecursionLimit=24};}}
  PlayableConfiguration config;string session,pipeName;int ownerId;long ownerStart;AcousticSettings settings;WasapiOutput audio;Thread writer,reader,diagnostics,receiver,sink;bool fixture;int fixtureCallbackFrames=960;long fixtureCallbacks;string directory;int childId;
  readonly object transportGate=new object();readonly TransportObservationState02 transport=new TransportObservationState02();Thread ownerCommand;long transportConnections;
  PowertrainOutputGate powertrain;int hostPid;
  int blockedPowertrainPublications;
  object firstPowertrainFileFault, firstPowertrainEvidenceFault;
  List<string> powertrainPathTrace;
  bool demo;long admittedLease;GameplayRecording recording;GameplayDemoPermit demoPermit;string recordingFailure,recordingDirectory;object lastRecordingMetrics;readonly GameplayShutdownFade shutdownFade=new GameplayShutdownFade();
  GameplayDeliveryTrace01 delivery;long creditBatch,issuedCredits;
  ClockedPcmStageTrace01 clockedPcmStages;
  ClockedOutputCapture clockedOutput;
  PowertrainFixtureCapture powertrainCapture;
  int ringHighWaterFrames;long maximumAdmissionIntervalTicks;
  readonly object terminalGate=new object();long shutdownRequestedQpc,terminalStopQpc;
  const int NormalFadeMilliseconds=120, CreditSealLeadMilliseconds=30;
  GameplayTerminal terminal;
  string stopReason;object producerIdentity;bool drainProducer;
  long fixtureTrailingSilentFrames;double fixtureLastPeak,fixtureLastSumSquares;
  public static int Run(string[] args){var host=new GameplayHost();return host.Execute(args);}
  static string Q(string s){if(s.IndexOf('"')>=0)throw new ArgumentException("quoted path");return "\""+s+"\"";}
  bool OwnerAlive(){try{using(var p=Process.GetProcessById(ownerId))return !p.HasExited&&p.StartTime.ToUniversalTime().Ticks==ownerStart;}catch(ArgumentException){return false;}}
  void WakeControlAndSupervisor(){writerWake.Set();supervisorWake.Set();}
  void Fail(Exception e){failure=e.GetType().Name;failureDetail=e.Message;StopStreaming();WakeControlAndSupervisor();}
  void RequestShutdown(string reason){
   lock(terminalGate){
    if(stopReason==null){shutdownRequestedQpc=Stopwatch.GetTimestamp();stopReason=reason;}
    shutdownRequested=true;
   }
   WakeControlAndSupervisor();
  }
  // The owner request starts the existing fade. The terminal fence after it
  // serializes admission and new credit authorization without holding pipe I/O.
  void StopStreaming(){lock(terminalGate){if(stop)return;terminalStopQpc=Stopwatch.GetTimestamp();stop=true;}}
  // Caller holds terminalGate and has a credit to authorize. A retired
  // callback can wake the writer before the fade supervisor fences it.
  bool HoldFadeCreditsLocked(string observer){
   if(terminal==null)return false;
   if(terminal.CreditSealedQpc!=0)return true;
   long deadline=Interlocked.Read(ref terminal.FadeDeadlineQpc);
   if(deadline==0)return false;
   long now=Stopwatch.GetTimestamp(),frequency=Stopwatch.Frequency,remaining=deadline-now;
   if(remaining>frequency*CreditSealLeadMilliseconds/1000)return false;
   // Leave the running callback cadence and fade deadline intact. The ring
   // must already cover the remaining fade and one callback before sealing.
   // Count only complete slots behind the consumer's partially read slot.
   int epoch=Volatile.Read(ref terminal.DeviceFreeCallbackEpoch);
   int buffered=Math.Max(0,ring.Count-1)*PcmRing.MaximumFrames;
   if(audio==null&&((epoch&1)!=0||epoch!=Volatile.Read(ref terminal.DeviceFreeCallbackEpoch))){
    if(observer=="control-writer")terminal.CreditChecksDeferred++;
    return true;
   }
   int callbackFrames=audio==null?Math.Max(1056,fixtureCallbackFrames):(int)audio.BufferFrames;
   // The physical sink does not publish an epoch here. Budget the pending
   // device fill as well as the later callback reserve.
   if(audio!=null)callbackFrames*=2;
   long remainingFrames=(Math.Max(0,remaining)*48000+frequency-1)/frequency;
   if(buffered<remainingFrames+callbackFrames)return false;
   terminal.CreditSealedQpc=now;
   terminal.CreditSealObserver=observer;
   terminal.CreditSealReserveFrames=buffered;
   return true;
  }
  void Record(string stage,string reason,object detail){if(config!=null&&(config.DiscardEnvironmentalOutput||config.TransportValidationOnly))GameplayLifecycle01.Record(directory,"host",session,stage,reason,detail);}
  internal static int ClockedFleetCallbackFrames(string mode,bool discardEnvironmentalOutput){
   if(mode!="--gameplay-fixture"||!discardEnvironmentalOutput||Environment.GetEnvironmentVariable("RICHAUDIO_CLOCKED_FLEET_EVIDENCE02")!="1")return 960;
   string size=Environment.GetEnvironmentVariable("RICHAUDIO_CLOCKED_FLEET_CALLBACK_FRAMES");
   if(size==null||size=="960")return 960;
   if(size=="480")return 480;
   throw new InvalidDataException("clocked fleet fixture callback must be 480 or 960 frames");
  }
  int Execute(string[] args){
   if(args.Length!=8)return 2;fixture=args[0]=="--gameplay-fixture"||args[0]=="--powertrain-fixture";
   bool powertrainMode=args[0]=="--powertrain-host"||args[0]=="--powertrain-fixture";
   if(fixture)fixtureLatency=new GameplayFixtureLatency();int code=1;
   try{
    config=PlayableConfiguration.Load(args[1]);if(!String.Equals(PlayableConfiguration.Digest(args[1]),args[2],StringComparison.OrdinalIgnoreCase))throw new InvalidDataException("playable manifest changed");
    if((config.PowertrainVoice!=null)!=powertrainMode)throw new InvalidDataException("Powertrain mode must match the explicit private manifest");
    if(powertrainMode)powertrain=new PowertrainOutputGate(config.Eligible[0].Model,config.Eligible[0].Context);
    var route=fixture?GameplayPlaybackRoute.AuthoredFixture:powertrain!=null?GameplayPlaybackRoute.PrivatePowertrain:GameplayPlaybackRoute.Normal;
    string playbackBlock=MountedWorldAudioGate.BlockReason(config,route);
    if(playbackBlock!=null)throw new InvalidOperationException(playbackBlock);
    using(var self=Process.GetCurrentProcess())hostPid=self.Id;
    ownerId=int.Parse(args[3],CultureInfo.InvariantCulture);ownerStart=long.Parse(args[4],CultureInfo.InvariantCulture);session=args[5];pipeName=args[6];
    if(!System.Text.RegularExpressions.Regex.IsMatch(session,"\\A[a-f0-9]{32}\\z")||pipeName!="RichAudio.Playable01."+ownerId+"."+session)throw new InvalidDataException("owned gameplay endpoint");
    string permit=Path.GetFullPath(args[7]),privateRoot=Path.Combine(config.Root,".local")+Path.DirectorySeparatorChar;if(!permit.StartsWith(privateRoot,StringComparison.OrdinalIgnoreCase))throw new InvalidDataException("private startup permit");
    var gate=Stopwatch.StartNew();while(!File.Exists(permit)){if(gate.Elapsed.TotalSeconds>10||!OwnerAlive())throw new TimeoutException("startup ownership permit");Thread.Sleep(10);}
    if(!OwnerAlive())throw new InvalidOperationException("owner ended");if(!fixture){using(var p=Process.GetProcessById(ownerId))if(!String.Equals(p.MainModule.FileName,config.GameExecutable,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException("game owner differs");}
    demo=config.DemoProfile=="PLAYABLE-13";if(demo)demoPermit=GameplayDemoPermit.Load(permit,session,fixture);
    directory=Path.Combine(config.Root,".local","gameplay",session);Directory.CreateDirectory(directory);
    using(var self=Process.GetCurrentProcess())Record("host-started","owner-permit-verified",new{host=GameplayLifecycle01.Identity(self),ownerPid=ownerId,ownerStartUtcTicks=ownerStart});
    string settingFile=AcousticSettingsStore.DefaultPath(config.Root);settings=powertrain==null?AcousticSettingsStore.Load(config.Root,settingFile):new AcousticSettings("performance","cpu",1,true,.8,config.PowertrainWorld,false,"experimental-additive",soundMapVisible:config.PowertrainWorld);
    if(config.TransportValidationOnly){code=RunTransportOnly();}
    else {
    if(config.DiscardEnvironmentalOutput||powertrain!=null)delivery=new GameplayDeliveryTrace01();
    if(powertrain!=null&&config.PowertrainWorld)powertrainPathTrace=new List<string>(512);
    latencyProfile=GameplayLatencyProfile.Resolve(config.LatencyProfile,powertrain!=null,config.PowertrainVoicing);ring=new PcmRing(latencyProfile.StartupBlocks,writerWake);creditWindow=new GameplayCreditWindow(latencyProfile);credits=latencyProfile.StartupBlocks;
    if(config.OperatingControlFeed){startupDemand=new GameplayStartupDemand();operatingPending=new GameplayOperatingPending(session);}
    fixtureCallbackFrames=ClockedFleetCallbackFrames(args[0],config.DiscardEnvironmentalOutput);
    if(fixture&&powertrain!=null){
     string callback=Environment.GetEnvironmentVariable("RICHAUDIO_POWERTRAIN_FIXTURE_CALLBACK_FRAMES");
     if(callback!=null&&callback!="960"&&callback!="480")throw new InvalidDataException("powertrain fixture callback must be 480 or 960 frames");
     if(callback=="480")fixtureCallbackFrames=480;
     string frames=Environment.GetEnvironmentVariable(PowertrainFixtureCapture.EnvironmentName);
     if(frames!=null){
      powertrainCapture=new PowertrainFixtureCapture(int.Parse(frames,CultureInfo.InvariantCulture));
      ring.PowertrainPcmObserver=powertrainCapture;
     }
    }
    string captureLimit=Environment.GetEnvironmentVariable("RICHAUDIO_CLOCKED_CAPTURE_FRAMES");
    if(config.DiscardEnvironmentalOutput&&powertrain==null&&captureLimit!=null&&
       Environment.GetEnvironmentVariable("RICHAUDIO_CLOCKED_FLEET_EVIDENCE02")=="1")
     clockedOutput=new ClockedOutputCapture(int.Parse(captureLimit,CultureInfo.InvariantCulture),
      fixture&&Environment.GetEnvironmentVariable("RICHAUDIO_CLOCKED_PCM_WITNESS")=="1",fixtureCallbackFrames);
    if(!fixture&&!config.WorldPreparationObservation&&(!settings.RichAudioEnabled||settings.IntegrationMode!="experimental-additive"))throw new InvalidOperationException("stock fallback selected");
    nodeJob=new OwnedProcessJob(1024);
    string producerArgs=Q(PlayableConfiguration.Inside(config.Root,"tools/Run-Gameplay.mjs"))+" --manifest "+Q(config.Manifest)+" --session "+session;
    // Keep startup-warmed synthesis bytecode through camera-only traversal and
    // its garbage collections. The package binds the Node runtime and the
    // owned job keeps the existing producer memory limit.
    if(latencyProfile.Id=="street-01")producerArgs="--no-flush-bytecode "+producerArgs;
    child=new Process{StartInfo=new ProcessStartInfo{FileName=PlayableConfiguration.Inside(config.Root,"runtime/node.exe"),Arguments=producerArgs,WorkingDirectory=config.Root,UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true}};
    if(config.CatalogueFleet)child.StartInfo.EnvironmentVariables["RICHAUDIO_FLEET_STARTUP_ACCELERATION"]=settings.Acceleration;
    if(config.PreparedPlacementFixture)child.StartInfo.EnvironmentVariables["RICHAUDIO_PREPARED_PLACEMENT_FIXTURE"]="1";
    if(delivery!=null)child.StartInfo.EnvironmentVariables["RICHAUDIO_DISCARD_DELIVERY_TRACE01"]="1";
    string stageRequest=Environment.GetEnvironmentVariable(ClockedPcmStageTrace01.EnvironmentName);
    bool tracePcm=Stopwatch.IsHighResolution&&ClockedPcmStageTrace01.Enabled(args[0],config.DiscardEnvironmentalOutput,
     Environment.GetEnvironmentVariable("RICHAUDIO_CLOCKED_FLEET_EVIDENCE02"),stageRequest);
    if(!tracePcm&&stageRequest!=null)child.StartInfo.EnvironmentVariables.Remove(ClockedPcmStageTrace01.EnvironmentName);
    child.Start();childId=child.Id;nodeJob.Assign(child);
    if(tracePcm)clockedPcmStages=new ClockedPcmStageTrace01(session,childId,Stopwatch.Frequency);
    drainProducer=config.DiscardEnvironmentalOutput||config.Shvdne&&powertrain==null&&!demo;
    if(drainProducer)terminal=new GameplayTerminal();
    producerIdentity=GameplayLifecycle01.Identity(child);
    Record("producer-started","assigned-to-owned-job",producerIdentity);
    writer=new Thread(WriteControls){IsBackground=true,Name="RichAudio gameplay control"};reader=new Thread(ReadPcm){IsBackground=true,Name="RichAudio RA07 reader"};diagnostics=new Thread(ReadDiagnostics){IsBackground=true};receiver=new Thread(Receive){IsBackground=true,Name="RichAudio gameplay pipe"};
    writerWake.Set();writer.Start();reader.Start();diagnostics.Start();receiver.Start();lastPcmTicks=lastSnapshotTicks=Stopwatch.GetTimestamp();
    // Preparation finishes before either output sink starts. The demo lease
    // and worker share the existing five-second startup allowance.
    var startup=Stopwatch.StartNew();while(!workerReady){
     if(!OwnerAlive())RequestShutdown("owner-lost");else if(readerEnded||child.HasExited)RequestShutdown("producer-ended");
      if(shutdownRequested||stop||startup.ElapsedMilliseconds>=5000)throw new InvalidOperationException("producer preparation unavailable before output startup: "+(workerFailure??failureDetail??stopReason??"readiness timed out"));supervisorWake.WaitOne(10);}
    if(demo){while(Interlocked.Read(ref admittedLease)<=Stopwatch.GetTimestamp()){
      if(shutdownRequested||stop||!OwnerAlive()||child.HasExited||startup.ElapsedMilliseconds>=5000)throw new InvalidOperationException("fresh accepted Bati snapshot unavailable before output startup");supervisorWake.WaitOne(10);}
     recording=GameplayRecording.TryStart(config.Root,demoPermit,out recordingFailure);
     if(recording!=null)recordingDirectory=recording.DirectoryPath;
     if(shutdownRequested||Interlocked.Read(ref admittedLease)<=Stopwatch.GetTimestamp())throw new InvalidOperationException("Bati lease expired during output preparation");
    }
    if(shutdownRequested||stop||readerEnded||!OwnerAlive()||child.HasExited||startup.ElapsedMilliseconds>=5000)throw new InvalidOperationException("producer preparation ended before output startup");
    if(fixture||config.DiscardEnvironmentalOutput){sink=new Thread(ConsumeDeviceFree){IsBackground=true};sink.Start();}
    else{audio=new WasapiOutput(ring,-1,true);if(startupDemand!=null)audio.WaitStartupDemand=startupDemand.Wait;audio.Powertrain=powertrain;audio.PowertrainDelivery=powertrain==null?null:delivery;audio.Volume=1;audio.Muted=false;if(recording!=null)audio.OwnedRecorder=recording.Tap;audio.Start();if(!audio.Ready.WaitOne(5000)||audio.Error!=null)throw new InvalidOperationException("playback endpoint unavailable: "+(audio.Error??"preparation timed out"));if(recording!=null)recording.StartLoopback(audio.SelectedEndpointId);}
    ownerCommand=new Thread(ReadOwnerCommands){IsBackground=true};ownerCommand.Start();
    long lastPowertrainStatus=-40,lastSettings=0,lastStatus=0,fadeAt=-1,lastGeometry=0;DateTime geometryModified=DateTime.MinValue;
    long supervisorClockStart=Stopwatch.GetTimestamp();var clock=Stopwatch.StartNew();
    while(!stop){
     if(!OwnerAlive()){RequestShutdown("owner-lost");StopStreaming();break;}
      if(child.HasExited||readerEnded){RequestShutdown("producer-ended");throw new IOException("producer ended"+(workerFailure==null?"":": "+workerFailure));}if(audio!=null&&audio.Error!=null)throw new IOException("endpoint stopped: "+audio.Error);
     if((Stopwatch.GetTimestamp()-Interlocked.Read(ref lastPcmTicks))*1000d/Stopwatch.Frequency>5000){RequestShutdown("producer-progress-timeout");throw new TimeoutException("producer stopped progressing");}
     if(demo&&Interlocked.Read(ref admittedLease)<=Stopwatch.GetTimestamp()){shutdownRequested=true;WakeControlAndSupervisor();}
     // A paused/background GTA fiber may stop supplying observations. The
     // producer's independent250ms freshness guard retires/mutes sources;
     // keep the healthy owned host ready for the next genuine observation.

     if(powertrain!=null){
      if(powertrain.Expired(Stopwatch.GetTimestamp()))throw new TimeoutException("powertrain source telemetry expired");
      if(shutdownRequested)break;
      if(clock.ElapsedMilliseconds-lastPowertrainStatus>=35){
       lastPowertrainStatus=clock.ElapsedMilliseconds;PublishPowertrainStatus(null);
       if(powertrain.Withdrawn)break;
      }
     }
     if(powertrain==null&&clock.ElapsedMilliseconds-lastSettings>=200){lastSettings=clock.ElapsedMilliseconds;if(fixtureLatency!=null)fixtureLatency.Progress("settings-start",-1,Stopwatch.GetTimestamp(),0,ring.BufferedFrames,0);long settingsAt=delivery==null?0:Stopwatch.GetTimestamp();
      if(delivery!=null)delivery.Supervisor.Add(GameplayDeliveryTrace01.Row("settings-start",-1,settingsAt));
      var s=AcousticSettingsStore.Load(config.Root,settingFile);
      if(delivery!=null)delivery.Supervisor.Add(GameplayDeliveryTrace01.Row("settings-done",-1,Stopwatch.GetTimestamp(),settingsAt));
      if(fixtureLatency!=null)fixtureLatency.Progress("settings-done",-1,Stopwatch.GetTimestamp(),0,ring.BufferedFrames,0);lock(sync)settings=s;writerWake.Set();if(!config.WorldPreparationObservation&&(!s.RichAudioEnabled||s.IntegrationMode!="experimental-additive"))RequestShutdown("settings-stock-fallback");}
     if(shutdownRequested&&fadeAt<0){
      fadeAt=clock.ElapsedMilliseconds;
      if(terminal!=null&&!demo)Interlocked.Exchange(ref terminal.FadeDeadlineQpc,
       supervisorClockStart+(fadeAt+NormalFadeMilliseconds)*Stopwatch.Frequency/1000);
      shutdownFade.Begin(fadeAt,Interlocked.Read(ref ring.ConsumedFrames),ring.BufferedFrames);
      if(recording!=null)recording.Event("output-fade-request",Stopwatch.GetTimestamp(),new{bufferedFrames=ring.BufferedFrames,minimumMilliseconds=GameplayShutdownFade.MinimumMilliseconds,maximumMilliseconds=GameplayShutdownFade.MaximumMilliseconds});
      writerWake.Set();
     }
     if(fadeAt>=0){
      long remaining=NormalFadeMilliseconds-(clock.ElapsedMilliseconds-fadeAt);
      if(demo?shutdownFade.Complete(clock.ElapsedMilliseconds,Interlocked.Read(ref ring.ConsumedFrames)):remaining<=0){StopStreaming();break;}
     }
     if(recording!=null&&!recording.Accepting){if(audio!=null)audio.OwnedRecorder=null;recordingFailure=recording.Snapshot.Reason??recording.Failure;recording.Dispose();lastRecordingMetrics=recording.Metrics();recording=null;}
     if(powertrain==null&&!config.WorldPreparationObservation&&clock.ElapsedMilliseconds-lastGeometry>=200){lastGeometry=clock.ElapsedMilliseconds;string file=Path.Combine(config.Root,".local","qualified-geometry.json");if(File.Exists(file)&&File.GetLastWriteTimeUtc(file)!=geometryModified){geometryModified=File.GetLastWriteTimeUtc(file);try{string value=AcousticSettingsStore.ReadBounded(file,131072);lock(sync)pendingGeometry=value;writerWake.Set();}catch(IOException){}}}
     if(powertrain==null&&clock.ElapsedMilliseconds-lastStatus>=(config.WorldPreparationObservation?200:500)){lastStatus=clock.ElapsedMilliseconds;if(fixtureLatency!=null)fixtureLatency.Progress("status-start",-1,Stopwatch.GetTimestamp(),0,ring.BufferedFrames,0);long statusAt=delivery==null?0:Stopwatch.GetTimestamp();if(delivery!=null)delivery.Supervisor.Add(GameplayDeliveryTrace01.Row("status-start",-1,statusAt));
      try{PublishStatus("running");}catch(IOException e){int nativeCode=e.HResult&0xffff;if(!config.DiscardEnvironmentalOutput||(nativeCode!=32&&nativeCode!=33))throw;}
      if(delivery!=null)delivery.Supervisor.Add(GameplayDeliveryTrace01.Row("status-done",-1,Stopwatch.GetTimestamp(),statusAt));
      if(fixtureLatency!=null)fixtureLatency.Progress("status-done",-1,Stopwatch.GetTimestamp(),0,ring.BufferedFrames,0);}
     Thread.Sleep(2);
    }
    code=0;
    }
   }catch(Exception e){failure=e.GetType().Name;failureDetail=e.Message;Console.Error.WriteLine("RichAudio gameplay stock fallback: "+failure+": "+failureDetail);}
   finally{
    StopStreaming();
    Record("host-stop",stopReason??(failure==null?"host-ended":"host-fault"),new{failure,failureDetail,workerFailure,producer=producerIdentity,shutdownRequestedQpc=Interlocked.Read(ref shutdownRequestedQpc),terminalStopQpc,lastPcmQpc=Interlocked.Read(ref lastPcmTicks),lastSnapshotQpc=Interlocked.Read(ref lastSnapshotTicks),receivedBlocks=Interlocked.Read(ref received),consumedFrames=ring==null?0:Interlocked.Read(ref ring.ConsumedFrames)});
    WakeControlAndSupervisor();if(pipe!=null)try{pipe.Dispose();}catch(IOException){}if(audio!=null){try{audio.Dispose();}catch(Exception e){failure=failure??e.GetType().Name;code=1;}}
    if(recording!=null){try{recording.Event("host-audio-stopped",Stopwatch.GetTimestamp(),new{underflowFrames=ring.UnderflowFrames,consumedFrames=ring.ConsumedFrames,fadeReserveConsumed=shutdownFade.FullyConsumed(ring.ConsumedFrames)});recording.Dispose();}catch(Exception e){recordingFailure=e.GetType().Name;}}
    CloseProducer();
    bool joined=true;
    // The legacy console reader belongs to the host process lifetime. The
    // SHVDNE owner event supports a bounded join before publishing evidence.
    foreach(var t in new[]{writer,reader,diagnostics,receiver,sink,config!=null&&config.Shvdne?ownerCommand:null})
     if(t!=null&&t.IsAlive&&!t.Join(1500)){joined=false;failure="cleanup-timeout";code=1;}
    DisposeProducer();
    if(terminal!=null&&directory!=null)try{
     terminal.ThreadsJoined=joined;
     terminal.OwnerControlExited=ownerCommand==null||!ownerCommand.IsAlive;
     terminal.OwnerControlLifetime=config.Shvdne?"joined-in-host":"host-process-exit";
     bool verified;
     var accounting=terminal.Snapshot(stopReason,terminalStopQpc,Interlocked.Read(ref received),Interlocked.Read(ref lastPcmTicks),ring,
      latencyProfile.StartupBlocks,creditWindow.Retired,credits,out verified);
     File.WriteAllText(Path.Combine(directory,"terminal-pcm.json"),Json.Serialize(accounting),new UTF8Encoding(false));
     if(!verified){failure=failure??"terminal-pcm-accounting-failed";code=1;}
    }catch(Exception e){failure=failure??"terminal-pcm-receipt-failed";failureDetail=e.Message;code=1;}
    if(powertrainCapture!=null&&sink!=null&&!sink.IsAlive)try{
     powertrainCapture.Save(directory,session,ring.ConsumedFrames);
    }catch(Exception e){failure=failure??"fixture-pcm-witness-failed";Console.Error.WriteLine(e.Message);code=1;}
    if(clockedOutput!=null&&sink!=null&&!sink.IsAlive)try{
     if(clockedOutput.Frames!=ring.ConsumedFrames)throw new InvalidDataException("Clocked capture differs from sink frame count");
     using(var file=new FileStream(Path.Combine(directory,"clocked-output.wav"),FileMode.CreateNew,FileAccess.Write,FileShare.None))
      clockedOutput.Save(file);
     if(clockedOutput.HasCallbacks)using(var file=new FileStream(Path.Combine(directory,"clocked-callbacks.csv"),FileMode.CreateNew,FileAccess.Write,FileShare.None))
      clockedOutput.SaveCallbacks(file);
     if(clockedOutput.HasCallbacks)using(var file=new FileStream(Path.Combine(directory,"clocked-admissions.csv"),FileMode.CreateNew,FileAccess.Write,FileShare.None))
      using(var text=new StreamWriter(file,new UTF8Encoding(false)))fixtureLatency.WriteAdmissions(text);
    }catch(Exception e){failure=failure??"clocked-capture-failed";Record("clocked-capture-fault",e.GetType().Name,e.Message);code=1;}
    if(delivery!=null&&directory!=null)try{
     var receipt=delivery.Snapshot(session,Process.GetCurrentProcess().Id,childId,latencyProfile.StartupBlocks,latencyProfile.ProducerBlocks,Interlocked.Read(ref received),Interlocked.Read(ref ring.ConsumedFrames),issuedCredits,creditWindow.Retired,creditWindow.SourcePrepared);
     string file=Path.Combine(directory,delivery.Underflow?"first-underflow.json":"delivery-timing.json");
     using(var output=new FileStream(file,FileMode.CreateNew,FileAccess.Write,FileShare.Read)){
      byte[] bytes=new UTF8Encoding(false).GetBytes(new JavaScriptSerializer{MaxJsonLength=1048576}.Serialize(receipt));
      output.Write(bytes,0,bytes.Length);output.Flush(true);
     }
    }catch(Exception e){Record("delivery-receipt-fault",e.GetType().Name,e.Message);code=1;}
     if(clockedPcmStages!=null&&directory!=null&&(writer==null||!writer.IsAlive)&&(reader==null||!reader.IsAlive)&&
        (diagnostics==null||!diagnostics.IsAlive)&&(sink==null||!sink.IsAlive))try{
      using(var output=new FileStream(Path.Combine(directory,"host-pcm-stage-trace01.json"),FileMode.CreateNew,FileAccess.Write,FileShare.Read)){
       byte[] bytes=new UTF8Encoding(false).GetBytes(Json.Serialize(clockedPcmStages.Snapshot(ring.FirstUnderflowFrame)));
       output.Write(bytes,0,bytes.Length);output.Flush(true);
      }
     }catch(Exception e){Record("pcm-stage-receipt-fault",e.GetType().Name,e.Message);code=1;}
    if(powertrain!=null&&directory!=null){
     try{PublishPowertrainStatus(failureDetail??failure);}catch(IOException){code=1;}catch(UnauthorizedAccessException){code=1;}
     try{
      File.WriteAllText(Path.Combine(directory,"powertrain-file-io.json"),Json.Serialize(new{blockedPowertrainPublications,firstPowertrainFileFault,firstPowertrainEvidenceFault}),new UTF8Encoding(false));
      if(powertrainPathTrace!=null)
       File.WriteAllLines(Path.Combine(directory,"powertrain-path-trace.jsonl"),powertrainPathTrace,new UTF8Encoding(false));
     }catch(IOException){}catch(UnauthorizedAccessException){}
    }
    if(powertrain==null&&config!=null&&directory!=null)try{if(fixtureLatency!=null){var first=fixtureLatency.FirstUnderflow01();if(first!=null&&delivery==null)File.WriteAllText(Path.Combine(directory,"first-underflow.json"),Json.Serialize(first),new UTF8Encoding(false));}PublishStatus("stopped");}catch(Exception e){Record("terminal-status-fault",e.GetType().Name,e.Message);code=1;}
    Record("host-closed",stopReason??(failure==null?"host-ended":"host-fault"),new{exitCode=failure==null?code:1,failure,failureDetail});
   }
   return failure==null?code:1;
  }
  int RunTransportOnly(){
   Record("transport-ready","no-producer-no-endpoint",new{protocol=1,extension="vehicleObservations02",queueCapacity=0});
   receiver=new Thread(ReceiveTransportOnly){IsBackground=true,Name="RichAudio transport validation"};receiver.Start();
   ownerCommand=new Thread(ReadOwnerCommands){IsBackground=true,Name="RichAudio normal stop event"};ownerCommand.Start();
   while(!stop&&!shutdownRequested){if(!OwnerAlive()){RequestShutdown("owner-lost");break;}PublishTransportStatus("running");supervisorWake.WaitOne(200);}
   StopStreaming();return failure==null?0:1;
  }
  void ReceiveTransportOnly(){try{while(!stop){pipe=GameplayWire.Server(pipeName);pipe.WaitForConnection();GameplayWire.Peer(pipe,ownerId,true);Interlocked.Increment(ref transportConnections);
   try{while(!stop){var frame=GameplayWire.Decode(GameplayWire.Read(pipe),session);bool accepted;lock(transportGate)accepted=transport.Accept(frame,session,Stopwatch.GetTimestamp());if(accepted){Interlocked.Increment(ref frames);Interlocked.Exchange(ref lastSnapshotTicks,Stopwatch.GetTimestamp());}else Interlocked.Increment(ref expired);TransportStop.Write(pipe,new[]{TransportStop.Accepted});}}
   catch(TimeoutException){if(!stop)Interlocked.Increment(ref expired);}
   catch(Exception e){if(e is ThreadAbortException)throw;if(!stop){Interlocked.Increment(ref rejected);Record("transport-rejected",e.GetType().Name,e.Message);}}
   finally{var current=pipe;pipe=null;if(current!=null)current.Dispose();}
  }}catch(Exception e){if(!stop)Fail(e);}}
  void PublishTransportStatus(string state){
   object observations;lock(transportGate)observations=transport.Snapshot(Stopwatch.GetTimestamp());
   var status=new{schema=1,hostState=state,session,publicationQpc=Stopwatch.GetTimestamp(),publicationClockFrequency=Stopwatch.Frequency,ownerPid=ownerId,ownerStartUtcTicks=ownerStart,hostPid=Process.GetCurrentProcess().Id,nodePid=0,transportValidationOnly=true,endpointOpened=false,rendererStarted=false,pcmFrames=0,nativeSuppression=false,queueCapacity=0,connections=Interlocked.Read(ref transportConnections),receivedSnapshots=Interlocked.Read(ref frames),expiredSnapshots=Interlocked.Read(ref expired),rejectedConnections=Interlocked.Read(ref rejected),observations,failure,failureDetail};
   string path=Path.Combine(directory,"host.json"),tmp=path+".pending";File.WriteAllText(tmp,Json.Serialize(status),new UTF8Encoding(false));if(File.Exists(path))File.Replace(tmp,path,null);else File.Move(tmp,path);
   if(state=="stopped")File.WriteAllText(Path.Combine(directory,failure==null?"last-stop.json":"last-failure.json"),Json.Serialize(status),new UTF8Encoding(false));
  }
  void ReadOwnerCommands(){
   if(config.Shvdne){
    try{using(var signal=GameplayStopSignal.Open(ownerId,session))while(!stop){if(signal.WaitOne(100)){RequestShutdown("owner-stop-event");break;}}}
    catch(Exception){if(!stop)RequestShutdown("owner-stop-event-unavailable");}return;
   }
   // The redirected .NET writer may emit a UTF-8 preamble. Use the same
   // wire encoding as the owner and allow the reader to consume that preamble.
   try{using(var input=new StreamReader(Console.OpenStandardInput(),new UTF8Encoding(false,true),true,128)){
    while(!stop){string line=input.ReadLine();if(line==null||line=="stop"){RequestShutdown(line==null?"owner-control-pipe-closed":"owner-stop-command");break;}}
   }}catch(IOException){if(!stop)RequestShutdown("owner-control-pipe-fault");}
   catch(DecoderFallbackException){if(!stop)RequestShutdown("owner-control-pipe-invalid-encoding");}
  }
  void CloseProducer(){
   bool exited=false;int? exitCode=null;
   if(child!=null&&drainProducer){
    try{
     if(!child.HasExited&&(writer==null||writer.Join(300))){
      Record("producer-stop-requested","host-stop",producerIdentity);
      PipeDeadline.Write(child.StandardInput.BaseStream,Encoding.UTF8.GetBytes("{\"type\":\"stop\"}\n"),200,"producer stop write deadline");
      child.StandardInput.Close();
      child.WaitForExit(1500);
     }
     exited=child.HasExited;
    }catch(Exception e){Record("producer-stop-signal-failed",e.GetType().Name,e.Message);}
    if(!exited)try{exited=child.HasExited;}catch(Exception){}
    if(!exited){Record("forced-containment-close","producer-exit-not-confirmed-before-job-close",producerIdentity);failure=failure??"producer-stop-timeout";}
   }
   if(terminal!=null)terminal.ProducerExitedBeforeContainment=exited;
   if(nodeJob!=null){var closed=nodeJob.CloseContainment();if(terminal!=null)terminal.ContainmentClosed=closed.Attempted&&closed.Succeeded;Record("containment-closed","producer-job",new{closed.Attempted,closed.Succeeded,closed.NativeError});}
   if(child!=null){
    try{if(!child.HasExited)child.Kill();exited=child.WaitForExit(2000);if(exited)exitCode=child.ExitCode;}catch(Exception){}
    if(drainProducer&&diagnostics!=null)diagnostics.Join(300);
    if(drainProducer&&exitCode!=0)failure=failure??"producer-exit-unverified-or-nonzero";
    Record("producer-exit-observed","owned-child",new{producer=producerIdentity,exited,exitCode});
    if(terminal!=null)terminal.ProducerExitCode=exitCode;
   }
  }
  void DisposeProducer(){
   if(child==null)return;
   bool disposed=true;
   foreach(Action close in new Action[]{()=>child.StandardInput.Dispose(),()=>child.StandardOutput.Dispose(),()=>child.StandardError.Dispose(),child.Dispose}){
    try{close();}catch(Exception e){disposed=false;failure=failure??"producer-disposal-failed";failureDetail=e.Message;}
   }
   if(terminal!=null)terminal.ProducerStreamsClosed=disposed;
  }
  string pendingGeometry;
  internal static string SettingsCommand(AcousticSettings current,bool shutdown,bool includeRevision=false,bool worldPreparationObservation=false){
   var command=new Dictionary<string,object>{{"type","settings"},{"quality",current.Quality},{"acceleration",current.Acceleration},
    {"enabled",current.RichAudioEnabled&&!shutdown&&!worldPreparationObservation},{"volume",worldPreparationObservation?0:current.OutputLevel},{"reflections",current.EarlyReflections},
    {"mode",worldPreparationObservation?"stock-fallback":current.IntegrationMode},{"soundMapVisible",current.SoundMapVisible},{"airflowEnabled",current.AirflowEnabled},{"airflowLevel",current.AirflowLevel}};
   // Forced mute does not acknowledge the saved output preference.
   if(includeRevision&&!shutdown&&!worldPreparationObservation)command["revision"]=current.Revision;
   return new JavaScriptSerializer{MaxJsonLength=65536,RecursionLimit=24}.Serialize(command);
  }
  // Credits belong to the existing control worker, independent of settings/status IO.
  void ReturnCredits01(){
   int returned=ring.TakeCredits(),n=creditWindow.Return(returned);
   if(delivery!=null&&returned>0)delivery.Control.Add(GameplayDeliveryTrace01.Row("credits-returned",creditBatch,Stopwatch.GetTimestamp(),0,0,returned,creditWindow.Retired,n,creditWindow.SourcePrepared?1:0));if(latencyProfile.Id!="baseline"&&creditWindow.Retired==latencyProfile.StartupBlocks-latencyProfile.ProducerBlocks&&steadyWindowAtQpc==0){steadyWindowAtQpc=Stopwatch.GetTimestamp();if(fixtureLatency!=null)fixtureLatency.EnterSteady(steadyWindowAtQpc);}if(n>0){if(fixtureLatency!=null)fixtureLatency.Progress("credits-returned",-1,Stopwatch.GetTimestamp(),0,ring.BufferedFrames,n);Interlocked.Add(ref credits,n);}}
  int AuthorizeCredits(out long authorizedAt){
   authorizedAt=0;
   lock(terminalGate){
    if(stop||credits==0)return 0;
    if(shutdownRequested&&HoldFadeCreditsLocked("control-writer"))return 0;
    int n=Interlocked.Exchange(ref credits,0);
    if(n>0&&(delivery!=null||terminal!=null))authorizedAt=Stopwatch.GetTimestamp();
    if(terminal!=null&&n>0){terminal.Authorized+=n;terminal.LastCreditAuthorizedQpc=authorizedAt;}
    return n;
   }
  }
  void WriteControls(){try{AcousticSettings sent=null;bool sentShutdown=false;
   bool worldPreparation=config.WorldPreparationObservation;
   if(worldPreparation&&!stop){
    // Put mute on the pipe before the first producer credit.
    lock(sync)sent=settings;
    child.StandardInput.WriteLine(SettingsCommand(sent,false,worldPreparationObservation:true));
    child.StandardInput.Flush();
   }
   while(!stop){writerWake.WaitOne(20);if(stop)break;long authorizedAt;ReturnCredits01();int n=AuthorizeCredits(out authorizedAt);if(n>0&&fixtureLatency!=null)fixtureLatency.Progress("credits-sent",-1,Stopwatch.GetTimestamp(),0,ring.BufferedFrames,n);if(n>0){
    long id=++creditBatch;
     if(clockedPcmStages!=null&&workerReady){
      int token=clockedPcmStages.BeforeCredit(issuedCredits,n,id,Stopwatch.GetTimestamp());
      if(token!=0)child.StandardInput.WriteLine("{\"type\":\"diagnostic-clock-sample\",\"token\":"+token.ToString(CultureInfo.InvariantCulture)+"}");
     }
    if(delivery!=null)delivery.Control.Add(GameplayDeliveryTrace01.Row("credit-write-start",id,Stopwatch.GetTimestamp(),authorizedAt,0,ring.BufferedFrames,ring.PendingCredits,n,creditWindow.Retired));
    child.StandardInput.WriteLine("{\"type\":\"credit\",\"blocks\":"+n+(delivery==null?"":",\"deliveryId\":"+id)+"}");
    if(delivery!=null){issuedCredits+=n;delivery.Control.Add(GameplayDeliveryTrace01.Row("credit-write-return",id,Stopwatch.GetTimestamp(),authorizedAt,0,ring.BufferedFrames,ring.PendingCredits,n,creditWindow.Retired));}
   }
   if(stop)break;
   AcousticSettings current;string geometry;lock(sync){current=settings;geometry=pendingGeometry;pendingGeometry=null;}if(sent==null||sent.Revision!=current.Revision||shutdownRequested&&!sentShutdown){sent=current;sentShutdown=shutdownRequested;child.StandardInput.WriteLine(SettingsCommand(current,sentShutdown,powertrain==null,worldPreparation));}
   if(geometry!=null&&workerReady)child.StandardInput.WriteLine("{\"type\":\"geometry\",\"value\":"+geometry+"}");
   var pending=workerReady?Interlocked.Exchange(ref latest,null):null;if(pending!=null){var frame=pending.Frame;long now=Stopwatch.GetTimestamp();double age=(now-frame.Listener.ObservationTicks)*1000d/Stopwatch.Frequency;bool leased=frame.ValidThroughTicks<=0||now<frame.ValidThroughTicks;if(age<=250&&leased){string payload=Encoding.UTF8.GetString(GameplayWire.Encode(frame,session));string remaining=frame.ValidThroughTicks>0?",\"validForMs\":"+((frame.ValidThroughTicks-now)*1000d/Stopwatch.Frequency).ToString("R",CultureInfo.InvariantCulture):"";long before=Stopwatch.GetTimestamp();child.StandardInput.WriteLine("{\"type\":\"snapshot\",\"ageMs\":"+age.ToString("R",CultureInfo.InvariantCulture)+remaining+",\"hostWriteBeforeQpc\":"+before+",\"hostQpcFrequency\":"+Stopwatch.Frequency+",\"frame\":"+payload+"}");child.StandardInput.Flush();if(worldPreparation)sentMapObservation=frame;long after=Stopwatch.GetTimestamp();var capture=recording;if(capture!=null&&Interlocked.Read(ref controlDeliveryRows)<2400){if(capture.Event("gameplay-control-delivery",before,new{listenerSequence=frame.Listener.Sequence,observationTicks=frame.Listener.ObservationTicks,receivedHostQpc=pending.ReceivedQpc,writeBeforeQpc=before,writeAfterQpc=after,qpcFrequency=Stopwatch.Frequency,observationAgeAtWriteMs=age,controlQueueResidenceMs=(before-pending.ReceivedQpc)*1000d/Stopwatch.Frequency,supersededSnapshots=Interlocked.Read(ref supersededSnapshots)}))Interlocked.Increment(ref controlDeliveryRows);}}else{Interlocked.Increment(ref expired);if(demo)shutdownRequested=true;}}
   if(workerReady&&operatingPending!=null)foreach(var operating in operatingPending.Take(Stopwatch.GetTimestamp())){
    var bytes=operating.Encode(session);
    var payload=Encoding.UTF8.GetString(bytes,1,bytes.Length-1);
    child.StandardInput.WriteLine("{\"type\":\"operating\",\"batch\":"+payload+",\"hostWriteBeforeQpc\":"+Stopwatch.GetTimestamp().ToString(CultureInfo.InvariantCulture)+"}");
    operatingPending.Mark("forwarded",operating,Stopwatch.GetTimestamp());
   }
   child.StandardInput.Flush();
   if(delivery!=null&&n>0)delivery.Control.Add(GameplayDeliveryTrace01.Row("control-flushed",creditBatch,Stopwatch.GetTimestamp()));
   if(terminal!=null&&n>0){terminal.Flushed+=n;terminal.LastCreditFlushedQpc=Stopwatch.GetTimestamp();}
  }}catch(Exception e){if(!stop)Fail(e);}}
  void ReadPcm(){try{var h=new byte[16];var payload=new byte[4096];var samples=new float[1024];uint sequence=0;
   while(!stop||drainProducer){long readBefore=Stopwatch.GetTimestamp();
    if(delivery!=null)delivery.Pcm.Add(GameplayDeliveryTrace01.Row("pcm-read-start",sequence,readBefore,0,0,ring.BufferedFrames));
    if(terminal==null){if(!BlockProtocol.ReadExact(child.StandardOutput.BaseStream,h,16))break;}
    else{
     terminal.ReadPhase="header";
     if(!GameplayTerminal.ReadPart(child.StandardOutput.BaseStream,h,16,ref terminal.ReadBytes)){
      if(terminal.ReadBytes!=0)throw new EndOfStreamException("truncated gameplay PCM header");
      terminal.PipeEofQpc=Stopwatch.GetTimestamp();
      break;
     }
    }
    uint blockSequence=sequence;uint tag=powertrain==null?0:BlockProtocol.UInt(h,12);if(powertrain!=null)Array.Clear(h,12,4);
    int n=BlockProtocol.ValidateHeader(h,sequence++);if(n!=512)throw new InvalidDataException("gameplay block size");
    long headerAt=0;
    if(delivery!=null){headerAt=Stopwatch.GetTimestamp();delivery.Pcm.Add(GameplayDeliveryTrace01.Row("pcm-header-read",blockSequence,headerAt));}
    if(terminal!=null)terminal.ReadPhase="payload";
    if(!(terminal==null?BlockProtocol.ReadExact(child.StandardOutput.BaseStream,payload,n*8):
     GameplayTerminal.ReadPart(child.StandardOutput.BaseStream,payload,n*8,ref terminal.ReadBytes)))
     throw new EndOfStreamException("truncated gameplay PCM payload");
    if(terminal!=null)terminal.Framed++;
    if(stop){if(terminal!=null)terminal.Reject();continue;}long readAfter=Stopwatch.GetTimestamp();
    if(config.WorldPreparationObservation)foreach(byte value in payload)if(value!=0)throw new InvalidDataException("silent preparation returned nonzero PCM");
    if(delivery!=null)delivery.Payload(blockSequence,readBefore,readAfter,ring.BufferedFrames);
    var stamp=powertrain==null?null:powertrain.Rendered(tag);Buffer.BlockCopy(payload,0,samples,0,n*8);
    long admitted=0,previous=0;
    while(!stop){
     lock(terminalGate){
      if(stop)break;
      if(ring.TryWrite(samples,n,stamp,readAfter,blockSequence,tag)){
       admitted=Stopwatch.GetTimestamp();
       Interlocked.Increment(ref received);previous=Interlocked.Exchange(ref lastPcmTicks,admitted);
       break;
      }
     }
     Thread.Sleep(1);
    }
    if(admitted==0){if(terminal!=null)terminal.Reject();continue;}
    if(startupDemand!=null)startupDemand.Admitted(blockSequence,admitted);
    if(delivery!=null){
     int depth=ring.BufferedFrames;delivery.Admit(blockSequence,readAfter,admitted,depth,n);
      if(clockedPcmStages!=null)clockedPcmStages.RecordAdmission(blockSequence,readBefore,headerAt,readAfter,admitted,depth);
     ringHighWaterFrames=Math.Max(ringHighWaterFrames,depth);
     if(blockSequence>0)Interlocked.Exchange(ref maximumAdmissionIntervalTicks,Math.Max(Interlocked.Read(ref maximumAdmissionIntervalTicks),admitted-previous));
    }
    if(fixtureLatency!=null){fixtureLatency.Admission((long)blockSequence*512,admitted);fixtureLatency.Progress("admission",blockSequence,readBefore,readAfter,ring.BufferedFrames,n,admitted);}var capture=recording;if(!stop&&capture!=null&&blockSequence%8==0&&Interlocked.Read(ref pcmTimingRows)<1500){if(capture.Event("host-producer-block",admitted,new{sequence=blockSequence,producerFrameStart=(long)blockSequence*512,frames=n,readBeforeQpc=readBefore,payloadReadAfterQpc=readAfter,ringAdmittedAfterQpc=admitted,qpcFrequency=Stopwatch.Frequency,bufferedFramesAfterConcurrentSnapshot=ring.BufferedFrames,ringCapacityFrames=PcmRing.Slots*PcmRing.MaximumFrames}))Interlocked.Increment(ref pcmTimingRows);}}
  }catch(Exception e){if(terminal!=null)terminal.ReadFault=e.GetType().Name+": "+e.Message;if(!stop)Fail(e);}
   finally{readerEnded=true;ring.EndOfStream=true;}}
  static bool TimingNumber(string s,out double n){return Double.TryParse(s,NumberStyles.Float,CultureInfo.InvariantCulture,out n)&&!Double.IsNaN(n)&&!Double.IsInfinity(n)&&n>=0;}
  void ReadDelivery(string line,long receivedAt){
   string[] f=line.Split('|');
   if(f.Length!=8){delivery.InvalidNodeRow();return;}
   string phase=f[1]=="b"?"render-start":f[1]=="w"?"stdout-attempt":f[1]=="d"?"stdout-complete":f[1]=="c"?"credit-received":null;
   long id;int dropped;
   if(phase==null||!Int64.TryParse(f[2],NumberStyles.None,CultureInfo.InvariantCulture,out id)){delivery.InvalidNodeRow();return;}
   var row=GameplayDeliveryTrace01.Row(phase,id,receivedAt);
   if(!TimingNumber(f[3],out row.NodeMs)||!TimingNumber(f[4],out row.NodeStartMs)||!TimingNumber(f[5],out row.NodeRenderMs)||
      !Int32.TryParse(f[6],NumberStyles.None,CultureInfo.InvariantCulture,out row.Amount)||!Int32.TryParse(f[7],NumberStyles.None,CultureInfo.InvariantCulture,out dropped)){
    delivery.InvalidNodeRow();return;
   }
   delivery.Node(row,dropped);
  }
  void ReadDiagnostics(){try{string line;Dictionary<string,object> pendingPowertrainStatus=null;while((!stop||drainProducer)&&(line=child.StandardError.ReadLine())!=null){long receivedAt=Stopwatch.GetTimestamp();if(line.Length>32768)throw new InvalidDataException("producer diagnostic size");
    if(clockedPcmStages!=null&&line.StartsWith("clock01",StringComparison.Ordinal)){clockedPcmStages.AcceptClockLine(line,receivedAt);continue;}
   if(delivery!=null&&line.StartsWith("delivery01|",StringComparison.Ordinal)){ReadDelivery(line,receivedAt);continue;}
   var d=Json.DeserializeObject(line)as Dictionary<string,object>;object type;
   if(d==null||!d.TryGetValue("type",out type))continue;
   if(powertrain!=null&&(string)type=="gameplay-status"){
    object raw;
    pendingPowertrainStatus=d.TryGetValue("status",out raw)?raw as Dictionary<string,object>:null;
    object legacyVoice;
    if(pendingPowertrainStatus!=null&&pendingPowertrainStatus.TryGetValue("powertrainVoiceEvidence",out legacyVoice)){
     RetainPowertrainSourceEvidence(pendingPowertrainStatus,legacyVoice,receivedAt);
     pendingPowertrainStatus=null;
    }
   }
   if(powertrain!=null&&(string)type=="powertrain-voice-evidence"){
    object statusFrame,voiceFrame,voice;
    if(pendingPowertrainStatus!=null&&pendingPowertrainStatus.TryGetValue("powertrainEvidenceFrame",out statusFrame)&&
       d.TryGetValue("frame",out voiceFrame)&&Object.Equals(statusFrame,voiceFrame)&&d.TryGetValue("voice",out voice))
     RetainPowertrainSourceEvidence(pendingPowertrainStatus,voice,receivedAt);
    pendingPowertrainStatus=null;
    continue;
   }
   lock(sync){if(d!=null){
    string kind=(string)type;
    object hardMiss;
    if(delivery!=null&&kind=="complete-render-overrun"&&d.TryGetValue("hardMiss",out hardMiss)&&true.Equals(hardMiss))
     delivery.HardRenderMiss(receivedAt,d);
    if(delivery!=null&&kind=="first-source-render")delivery.FirstSourceRender(receivedAt,d);
    if(delivery!=null&&kind=="installed-world-producer-admission"){
     var row=GameplayDeliveryTrace01.Row("worker-publication",Convert.ToInt64(d["requestId"]),receivedAt);
     row.NodeMs=d.ContainsKey("nodeAtMs")?Convert.ToDouble(d["nodeAtMs"]):0;
     row.NodeStartMs=Convert.ToDouble(d["workerPreparationMs"]);row.NodeRenderMs=Convert.ToDouble(d["validationMs"]);delivery.Worker.Add(row);
    }
    if(kind=="producer-pcm-terminal"&&terminal!=null){
     if(terminal.Producer!=null||!Object.Equals(d["session"],session))throw new InvalidDataException("producer PCM terminal identity");
     terminal.Producer=d;
    }
    if(kind=="producer-terminal"||kind=="installed-world-worker-closed"||kind=="installed-world-worker-close-failed"||kind=="npc-render-worker-joined"||kind=="gameplay-error")Record("producer-evidence",kind,d);
    if(kind=="gameplay-ready"&&config.X80KnownStockPowertrain){
     if(!Object.Equals(d["powertrainVoice"],config.PowertrainVoice)||Convert.ToUInt32(d["observedModel"])!=config.Eligible[0].Model||
      !Object.Equals(d["observedContext"],config.Eligible[0].Context)||!Object.Equals(d["voiceModel"],"prototipo")||
      !true.Equals(d["exhaustEventsPrepared"])||Convert.ToInt32(d["startupVoices"])!=1||Convert.ToInt32(d["warmedBanks"])!=1)
      throw new InvalidDataException("bound X80 bank, event and source startup preparation required before credits");
     Record("producer-evidence","x80-startup-prepared",d);
    }
    if((string)type=="gameplay-status"){workerStatus=line;if(latencyProfile.Id!="baseline"&&!creditWindow.SourcePrepared&&PreparedSource(d)){preparedSourceAtQpc=receivedAt;creditWindow.SourcePrepared=true;}}if((string)type=="gameplay-error"){object code;workerFailure=d.TryGetValue("code",out code)?Convert.ToString(code):"unspecified worker failure";}if((string)type=="gameplay-ready"){workerReady=true;WakeControlAndSupervisor();}if((string)type=="producer-block-timing"){if(fixtureLatency!=null){fixtureLatency.Producer(d,receivedAt);object nodeDone;if(d.TryGetValue("stdoutCompletedNodeMs",out nodeDone))fixtureLatency.Progress("node-output",Convert.ToInt64(d["producerFrameStart"])/512,receivedAt,0,ring.BufferedFrames,512,0,Convert.ToDouble(nodeDone));}var capture=recording;if(capture!=null&&line.Length<=1900&&Interlocked.Read(ref producerTimingRows)<1500){if(capture.Event("producer-block-timing",receivedAt,d))Interlocked.Increment(ref producerTimingRows);else Interlocked.Increment(ref producerTimingRowsRejected);}else Interlocked.Increment(ref producerTimingRowsRejected);}}}}if(terminal!=null)terminal.DiagnosticsEof=true;}
   catch(Exception e){if(terminal!=null)terminal.DiagnosticsFault=e.GetType().Name+": "+e.Message;if(!stop)Fail(e);}}
  void RetainPowertrainSourceEvidence(Dictionary<string,object> status,object voice,long receivedAt){
   object raw,playout,geometry=null,reflectionPaths=null,provenance=null;
   status.TryGetValue("playoutTiming",out playout);
   if(config.PowertrainWorld){
    status.TryGetValue("installedScene",out geometry);
    status.TryGetValue("reflectionPathsSelected",out reflectionPaths);
    var propagation=status.TryGetValue("installedPropagation",out raw)?raw as Dictionary<string,object>:null;
    if(propagation!=null)propagation.TryGetValue("paths",out provenance);
   }
   if(powertrainPathTrace!=null && powertrainPathTrace.Count<512){
    object trace;
    status.TryGetValue("passageSample",out trace);
    if(trace!=null)powertrainPathTrace.Add(Json.Serialize(new{receivedQpc=receivedAt,sample=trace,geometry,reflectionPaths,provenance}));
   }
   try{
    if(config.X80KnownStockPowertrain){
     object sourceStates;
     status.TryGetValue("sourceStates",out sourceStates);
     WritePowertrainPublication("powertrain-source.json",Json.Serialize(new{session,receivedQpc=receivedAt,qpcFrequency=Stopwatch.Frequency,voice,playout,geometry,reflectionPaths,provenance,sourceStates}),false);
    }else WritePowertrainPublication("powertrain-source.json",Json.Serialize(new{session,receivedQpc=receivedAt,qpcFrequency=Stopwatch.Frequency,voice,playout,geometry,reflectionPaths,provenance}),false);
   }
   catch(IOException){}catch(UnauthorizedAccessException){}
  }
  static bool PreparedSource(Dictionary<string,object> row){object raw;var status=row.TryGetValue("status",out raw)?raw as Dictionary<string,object>:null;var stages=status!=null&&status.TryGetValue("stageCounters",out raw)?raw as Dictionary<string,object>:null;if(stages==null)return false;foreach(string key in new[]{"engine","exhaust","stereo"}){var stage=stages.TryGetValue(key,out raw)?raw as Dictionary<string,object>:null;if(stage==null||!stage.TryGetValue("nonzeroBlocks",out raw)||Convert.ToInt64(raw)<=0)return false;}return true;}
  void Receive(){try{var validator=new StateValidator();while(!stop){pipe=GameplayWire.Server(pipeName);pipe.WaitForConnection();GameplayWire.Peer(pipe,ownerId,true);
   try{while(!stop){byte[] b=GameplayWire.Read(pipe);
     if(GameplayOperatingBatch.IsOperating(b)){
      Protocol.Check(config.OperatingControlFeed,"operating feed disabled");
      var batch=GameplayOperatingBatch.Decode(b,session);
      operatingPending.Offer(batch,Stopwatch.GetTimestamp());writerWake.Set();
      TransportStop.Write(pipe,new[]{TransportStop.Accepted});continue;
     }
     var f=GameplayWire.Decode(b,session);Protocol.Check(f.Vehicles.Length<=config.MaximumVehicleObservations,"gameplay package vehicle budget");double age=(Stopwatch.GetTimestamp()-f.Listener.ObservationTicks)*1000d/Stopwatch.Frequency;
     long now=Stopwatch.GetTimestamp();bool leased=f.ValidThroughTicks<=0||now<f.ValidThroughTicks;
     if(powertrain!=null){
      if(f.PowertrainGate=="withdraw"){powertrain.Accept(f,now);TransportStop.Write(pipe,new[]{TransportStop.Accepted});writerWake.Set();continue;}
      if(powertrain.ExpiredBeforeFirstPrepare(f,now)){Interlocked.Increment(ref expired);TransportStop.Write(pipe,new[]{TransportStop.Accepted});continue;}
      if(age>250||age< -2||!leased)throw new InvalidDataException("expired powertrain observation");
      powertrain.Accept(f,now);
     }
     if(age<=250&&age>=-2&&leased){validator.Accept(f.Listener,now);if(demo){
       if(f.Vehicles.Length==0){Interlocked.Exchange(ref admittedLease,0);shutdownRequested=true;WakeControlAndSupervisor();}
       else if(f.Vehicles.Length!=1||f.Vehicles[0].Model!=0xF9300CC5||f.Vehicles[0].Context!="player"||!f.Vehicles[0].Valid||!f.Vehicles[0].Running||!f.Listener.Valid||f.Listener.Paused||f.ValidThroughTicks<=now)throw new InvalidDataException("accepted running player-Bati lease required");
       else Interlocked.Exchange(ref admittedLease,f.ValidThroughTicks);
      }foreach(var v in f.Vehicles)if(!config.Allows(v.Model,v.Context))v.Valid=false;if(operatingPending!=null)operatingPending.Pose(f,now);if(Interlocked.Exchange(ref latest,new PendingFrame{Frame=f,ReceivedQpc=now})!=null)Interlocked.Increment(ref supersededSnapshots);Interlocked.Exchange(ref lastSnapshotTicks,now);Interlocked.Increment(ref frames);var capture=recording;if(capture!=null)capture.Frame(f,f.ValidThroughTicks);writerWake.Set();if(demo)supervisorWake.Set();}else{Interlocked.Increment(ref expired);if(demo){Interlocked.Exchange(ref admittedLease,0);shutdownRequested=true;WakeControlAndSupervisor();}}
     TransportStop.Write(pipe,new[]{TransportStop.Accepted});
    }}catch(TimeoutException){if(!stop)Interlocked.Increment(ref expired);}
    catch(IOException e){if(powertrain!=null&&!stop&&!powertrain.Withdrawn&&powertrain.Requested.Mode!="withdraw")throw;if(!stop&&Interlocked.Increment(ref rejected)==1&&config.CatalogueFleet)Record("snapshot-rejected",e.GetType().Name,e.Message);}
    finally{pipe.Dispose();pipe=null;}
  }}catch(Exception e){if(!stop)Fail(e);}}
  unsafe void ConsumeDeviceFree(){GameplayFixtureWait wait=null;try{var clock=Stopwatch.StartNew();while(!stop&&ring.Count<ring.GameplayPrefillBlocks&&clock.Elapsed.TotalSeconds<5)Thread.Sleep(1);if(stop)return;if(ring.Count<ring.GameplayPrefillBlocks)throw new TimeoutException("device-free sink prefill");if(fixtureCallbackFrames==480)wait=new GameplayFixtureWait();
   if(startupDemand!=null&&!startupDemand.Wait(fixtureCallbackFrames==480?1056:960,Stopwatch.GetTimestamp()+Stopwatch.Frequency,()=>stop)){if(stop)return;throw new TimeoutException("initial demand reserve unavailable");}
   Interlocked.Exchange(ref started,1);long begin=Stopwatch.GetTimestamp(),block=0;fixtureCadence=new GameplayFixtureCadence01(begin,Stopwatch.Frequency,fixtureCallbackFrames);var buffer=new float[fixtureCadence.Frames(0)*2];
   var x80Clock=powertrain!=null&&config.X80KnownStockPowertrain?new X80FixturePresentation(begin):null;
   // Match the physical prime to the 480-frame fixture, independently of its
   // subsequent callback size. No change to ring or credit limits.
   int x80PrimeFrames=fixtureCadence.Frames(0);
   while(!stop){long due=fixtureCadence.Due(block);if(wait!=null)wait.Until(due);else while(!stop&&Stopwatch.GetTimestamp()<due)Thread.Sleep(1);if(stop)break;due=fixtureCadence.Begin(block,Stopwatch.GetTimestamp());
    if(powertrain!=null){
     var next=powertrain.Requested;
     if((block!=0||fixtureCallbackFrames!=480)&&powertrain.NeedsBoundary(next)){
      bool voicePrime=x80Clock!=null&&next.Mode=="voice";
      if(voicePrime&&!powertrain.X80VoicePrimeReady(ring,next,x80PrimeFrames)){
       x80Clock.Submit(fixtureCadence.Frames(block),0,Stopwatch.GetTimestamp());block++;continue;
      }
      if(x80Clock!=null&&!x80Clock.Boundary(powertrain,next,fixtureCadence.Frames(block),Stopwatch.GetTimestamp())){block++;continue;}
      if(x80Clock==null)powertrain.BoundaryComplete(next);
      if(powertrainCapture!=null)powertrainCapture.Reset(ring.ConsumedFrames,Stopwatch.GetTimestamp(),next.Revision);
      if(x80Clock!=null&&next.Mode=="withdraw")break;
      if(voicePrime)lock(powertrain.ActivationFence){
       if(next!=powertrain.Requested)throw new InvalidOperationException("X80 fixture prime superseded");
       long first=ring.ConsumedFrames;
       PowertrainSubmission prime;
       fixed(float* p=buffer)powertrain.Fill(ring,p,x80PrimeFrames,out prime);
       if(!powertrain.ValidX80Prime(next,prime,x80PrimeFrames))throw new InvalidOperationException("X80 fixture prime lost its qualification");
       x80Clock.Submit(x80PrimeFrames,next.Revision,Stopwatch.GetTimestamp());
       powertrain.Submitted(prime,x80PrimeFrames);
       if(powertrainCapture!=null)powertrainCapture.Submit(buffer,x80PrimeFrames,first);
      }
      block++;continue;
     }
    }
    int callbackFrames=fixtureCadence.Frames(block);int bufferedBefore=ring.BufferedFrames;long callbackBefore=Stopwatch.GetTimestamp();int callbackSupplied=0;long before=ring.ConsumedFrames,under=ring.UnderflowFrames,end=ring.EndSilenceFrames;
    bool terminalCallback=terminal!=null&&shutdownRequested;
    if(terminalCallback)Interlocked.Increment(ref terminal.DeviceFreeCallbackEpoch);
    try{fixed(float* p=buffer){int supplied;if(powertrain==null)supplied=ring.FillCalibrated(p,callbackFrames,1);else{
    PowertrainSubmission result;supplied=powertrain.Fill(ring,p,callbackFrames,out result);
    bool withhold=x80Clock!=null&&result.Peak>0&&!powertrain.AudibleCommitCurrent(result.EarliestQualifiedDeadline);
    if(withhold)Array.Clear(buffer,0,callbackFrames*2);
    if(x80Clock!=null)x80Clock.Submit(callbackFrames,!withhold&&result.Peak>0?powertrain.OutputRevision:0,Stopwatch.GetTimestamp());
    if(!withhold)powertrain.Submitted(result);
    }callbackSupplied=supplied;var capture=recording;if(capture!=null){int slot=capture.Tap.Prepare(p,callbackFrames,before,ring.ConsumedFrames,before-under-end,supplied,ring.UnderflowFrames-under,ring.EndSilenceFrames-end);capture.Tap.Commit(slot);}}}
    finally{if(terminalCallback){Interlocked.Increment(ref terminal.DeviceFreeCallbackEpoch);writerWake.Set();}}
    if(delivery!=null){
     long callbackAfter=Stopwatch.GetTimestamp(),firstProducer=before-under-end;
     delivery.Callback(block,due,callbackBefore,callbackAfter,callbackFrames,callbackSupplied,(int)(ring.UnderflowFrames-under),bufferedBefore,ring.BufferedFrames,ring.FirstUnderflowFrame,firstProducer,ring.UnderflowFrames>under?ring.PendingCredits:0);
     if(clockedPcmStages!=null)clockedPcmStages.RecordSink(block,callbackBefore,callbackAfter,before,firstProducer,callbackFrames,callbackSupplied,ring.FirstUnderflowFrame);
    }
   if(clockedOutput!=null)clockedOutput.Append(buffer,callbackFrames,before,before-under-end,callbackSupplied,callbackBefore,Stopwatch.GetTimestamp());
   if(powertrainCapture!=null)powertrainCapture.Submit(buffer,callbackFrames,before);
   if(fixtureLatency!=null){fixtureLatency.Submission(before-under-end,callbackFrames,Stopwatch.GetTimestamp());fixtureLatency.Callback01(block,due,callbackBefore,Stopwatch.GetTimestamp(),callbackFrames,callbackSupplied,bufferedBefore,ring.BufferedFrames,ring.UnderflowFrames>under,ring.FirstUnderflowFrame,shutdownRequested,Interlocked.Read(ref admittedLease),Interlocked.Read(ref lastSnapshotTicks));}double peak=0,energy=0;long silent=Interlocked.Read(ref fixtureTrailingSilentFrames);for(int i=0;i<callbackFrames;i++){float l=buffer[i*2],r=buffer[i*2+1];peak=Math.Max(peak,Math.Max(Math.Abs(l),Math.Abs(r)));energy+=(double)l*l+(double)r*r;silent=l==0&&r==0?silent+1:0;}Interlocked.Exchange(ref fixtureTrailingSilentFrames,silent);Interlocked.Exchange(ref fixtureLastPeak,peak);Interlocked.Exchange(ref fixtureLastSumSquares,energy);ring.RequireContinuousProducer();Interlocked.Increment(ref fixtureCallbacks);block++;}
  }catch(Exception e){if(!stop)Fail(e);}finally{if(wait!=null)wait.Dispose();}}
  void PublishPowertrainStatus(string error){
   bool startedSink=fixture?Thread.VolatileRead(ref started)!=0:audio!=null&&audio.Started;
   string json=Json.Serialize(powertrain.Status(session,hostPid,fixture,startedSink,ring==null?0:Interlocked.Read(ref ring.UnderflowFrames),error));
   if(!WritePowertrainPublication("powertrain.json",json,true))
    WritePowertrainPublication("powertrain-alternate.json",json,true);
  }
  bool WritePowertrainPublication(string name,string body,bool control){
   string file=Path.Combine(directory,name),tmp=file+".pending",operation="write-pending";
   try{
    File.WriteAllText(tmp,body,new UTF8Encoding(false));
    operation=File.Exists(file)?"replace":"move";
    if(operation=="replace")File.Replace(tmp,file,null);else File.Move(tmp,file);
    return true;
   }catch(Exception e){
    if(!(e is IOException)&&!(e is UnauthorizedAccessException))throw;
    int native=e.HResult&0xffff;
    var note=new{operation,path=operation=="write-pending"?tmp:file,pending=tmp,
      exception=e.GetType().FullName,message=e.Message,hresult=e.HResult,windowsError=native,qpc=Stopwatch.GetTimestamp()};
    if(!control){firstPowertrainEvidenceFault=firstPowertrainEvidenceFault??note;return false;}
    firstPowertrainFileFault=firstPowertrainFileFault??note;
    // Preserve the prior report and its original timestamps. The link still
    // enforces its existing progress timeout if publication cannot recover.
    if(e is IOException && (native==32 || native==33)){blockedPowertrainPublications++;return false;}
    throw new IOException("Powertrain "+operation+" failed for "+file+" (Windows "+native+"): "+e.Message,e);
   }
  }
  internal static bool AppliedSettingsMatch(object candidate,string session,long loadedRevision,long receivedBlocks){
   var receipt=candidate as Dictionary<string,object>;object owner,revision,block;
   if(receipt==null||!receipt.TryGetValue("session",out owner)||!Equals(owner,session)||
    !receipt.TryGetValue("revision",out revision)||!(revision is int||revision is long)||
    !receipt.TryGetValue("blockSequence",out block)||!(block is int||block is long))return false;
   long applied=Convert.ToInt64(revision),sequence=Convert.ToInt64(block);
   return applied>0&&applied<=loadedRevision&&sequence>=0&&sequence<=UInt32.MaxValue&&sequence<receivedBlocks;
  }
  static long MapReceiptNumber(Dictionary<string,object> receipt,string key){
   object value;
   return receipt.TryGetValue(key,out value)&&(value is int||value is long)?Convert.ToInt64(value):-1;
  }
  internal static bool MapReceiptUsesObservation(Dictionary<string,object> receipt,GameplayFrame sent,long now){
   object owner;
   if(receipt==null||sent==null||sent.Listener==null||!sent.Listener.Valid||sent.Listener.Paused||
      !receipt.TryGetValue("session",out owner)||String.IsNullOrEmpty(owner as string)||
      !Equals(owner,sent.Session)||!Equals(owner,sent.Listener.Session)||
      sent.Listener.ClockFrequency!=Stopwatch.Frequency||sent.Listener.ObservationTicks<0||
      now<sent.Listener.ObservationTicks||now-sent.Listener.ObservationTicks>=Stopwatch.Frequency/4||
      (sent.ValidThroughTicks>0&&now>=sent.ValidThroughTicks)||
      sent.WorldPreparationRevision!=MapReceiptNumber(receipt,"preparationRevision")||
      sent.Listener.Generation!=MapReceiptNumber(receipt,"generation"))return false;
   object epoch,manifest,catalogue;
   return receipt.TryGetValue("epoch",out epoch)&&Equals(epoch,sent.WorldPreparationStartedUtc)&&
    receipt.TryGetValue("manifestSha256",out manifest)&&Equals(manifest,sent.WorldPreparationManifestSha256)&&
    receipt.TryGetValue("catalogueSha256",out catalogue)&&Equals(catalogue,sent.WorldPreparationCatalogueSha256);
  }
  internal static bool AppliedMapMatches(object candidate,string session,long receivedBlocks,long nowUnixMs){
   var receipt=candidate as Dictionary<string,object>;
   object owner,catalogue,manifest,epoch,mounted;
   DateTimeOffset parsed;
   if(receipt==null||!receipt.TryGetValue("session",out owner)||!Equals(owner,session)||
      !receipt.TryGetValue("mountedWorldVerified",out mounted)||!Equals(mounted,false)||
      !receipt.TryGetValue("catalogueSha256",out catalogue)||
      !System.Text.RegularExpressions.Regex.IsMatch(catalogue as string??"",@"\A[a-f0-9]{64}\z")||
      !receipt.TryGetValue("manifestSha256",out manifest)||
      !System.Text.RegularExpressions.Regex.IsMatch(manifest as string??"",@"\A[a-f0-9]{64}\z")||
      !receipt.TryGetValue("epoch",out epoch)||!(epoch is string)||((string)epoch).Length>40||
      !((string)epoch).EndsWith("Z",StringComparison.Ordinal)||
      !DateTimeOffset.TryParse((string)epoch,CultureInfo.InvariantCulture,DateTimeStyles.RoundtripKind,out parsed))
    return false;
   long sequence=MapReceiptNumber(receipt,"blockSequence"),expires=MapReceiptNumber(receipt,"validUntilUnixMs");
   return sequence>=0&&sequence<=UInt32.MaxValue&&sequence<receivedBlocks&&receivedBlocks-sequence<=32&&
    expires>nowUnixMs&&expires-nowUnixMs<=250&&MapReceiptNumber(receipt,"requestId")>0&&MapReceiptNumber(receipt,"preparationRevision")>0&&
    MapReceiptNumber(receipt,"generation")>0&&MapReceiptNumber(receipt,"activeSurfaces")>0&&MapReceiptNumber(receipt,"reflectionPaths")>=0;
  }
  void PublishStatus(string state){
   if(config.TransportValidationOnly){PublishTransportStatus(state);return;}
   AcousticSettings s;Dictionary<string,object> measured=null;lock(sync){s=settings;if(workerStatus!=null){var d=Json.DeserializeObject(workerStatus)as Dictionary<string,object>;object raw;if(d!=null&&d.TryGetValue("status",out raw))measured=raw as Dictionary<string,object>;}}
   var status=new Dictionary<string,object>{{"requestedQuality",s.Quality},{"requestedAcceleration",s.Acceleration},{"settingsRevision",s.Revision},{"integrationMode",s.IntegrationMode}};
   if(measured!=null){
    object applied;
    if(measured.TryGetValue("appliedSettings",out applied)&&!AppliedSettingsMatch(applied,session,s.Revision,Interlocked.Read(ref received)))measured.Remove("appliedSettings");
    if(measured.TryGetValue("appliedMap",out applied)&&(!config.WorldPreparationObservation||state!="running"||shutdownRequested||
       !AppliedMapMatches(applied,session,Interlocked.Read(ref received),DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())||
       !MapReceiptUsesObservation(applied as Dictionary<string,object>,sentMapObservation,Stopwatch.GetTimestamp())))
     measured.Remove("appliedMap");
    foreach(var kv in measured)status[kv.Key]=kv.Value;
   }
   status["settingsRevision"]=s.Revision;
   // Publish this after copying the worker row. A prepared renderer or a
   // discard callback cannot establish physical mapped playback or takeover.
   bool preparingPlayback=state=="running"&&!shutdownRequested&&config.WorldPreparationObservation;
   status["playback"]=new{state=preparingPlayback?"preparing":"native-fallback",
    reason=preparingPlayback?"Checking the renderer with a device-free sink.":state!="running"||shutdownRequested?
     "RichAudio output stopped.":config.DiscardEnvironmentalOutput||fixture?
     "Device-free renderer. GTA audio remains active.":"Live map and native takeover are unverified."};
   status["nativeUnderflowFrames"]=Interlocked.Read(ref ring.UnderflowFrames);status["nativeConsumedFrames"]=Interlocked.Read(ref ring.ConsumedFrames);status["hostMemoryBytes"]=Process.GetCurrentProcess().WorkingSet64;
   status["observationAgeMs"]=(Stopwatch.GetTimestamp()-Interlocked.Read(ref lastSnapshotTicks))*1000d/Stopwatch.Frequency;
   status["producerStartupBlocks"]=ring.GameplayPrefillBlocks;status["producerReserveMs"]=ring.SelectedGameplayReserveMilliseconds;status["bufferedFrames"]=ring.BufferedFrames;
   var wrapper=new Dictionary<string,object>{{"schemaVersion",1},{"hostState",state},{"recordedAtUtc",DateTime.UtcNow.ToString("o")},{"session",session},{"hostPid",hostPid},{"status",status}};
   AcousticSettingsStore.WriteAtomic(config.Root,AcousticSettingsStore.StatusPath(AcousticSettingsStore.DefaultPath(config.Root)),Json.Serialize(wrapper),16384);
   var evidence=new Dictionary<string,object>{{"schema",1},{"hostState",state},{"fixture",fixture},{"endpointOpened",!fixture&&audio!=null&&audio.DeviceOpened},{"failure",failure},{"ownerPid",ownerId},{"hostPid",Process.GetCurrentProcess().Id},{"nodePid",childId},{"receivedBlocks",Interlocked.Read(ref received)},{"receivedSnapshots",Interlocked.Read(ref frames)},{"expiredSnapshots",Interlocked.Read(ref expired)},{"rejectedConnections",Interlocked.Read(ref rejected)},{"consumedFrames",Interlocked.Read(ref ring.ConsumedFrames)},{"underflowFrames",Interlocked.Read(ref ring.UnderflowFrames)},{"peak",ring.Peak},{"hostCpuMs",Process.GetCurrentProcess().TotalProcessorTime.TotalMilliseconds},{"hostMemoryBytes",Process.GetCurrentProcess().WorkingSet64},{"fixtureCallbacks",Interlocked.Read(ref fixtureCallbacks)},{"fixtureStarted",Thread.VolatileRead(ref started)!=0},{"nativeSuppression",false},{"worker",measured}};
   evidence["outputSink"]=config.DiscardEnvironmentalOutput?"environment-observation":fixture?"authored-fixture":"wasapi";
   evidence["publicationQpc"]=Stopwatch.GetTimestamp();evidence["publicationClockFrequency"]=Stopwatch.Frequency;evidence["session"]=session;evidence["firstUnderflowFrame"]=ring.FirstUnderflowFrame;evidence["failureDetail"]=failureDetail;evidence["workerFailure"]=workerFailure;evidence["audioError"]=audio==null?null:audio.Error;evidence["outputMetrics"]=audio==null?null:audio.Metrics();evidence["producerStartupBlocks"]=ring.GameplayPrefillBlocks;evidence["producerReserveMs"]=ring.SelectedGameplayReserveMilliseconds;evidence["bufferedFrames"]=ring.BufferedFrames;evidence["fixtureCallbackFrames"]=fixture?fixtureCallbackFrames:0;evidence["deviceFreeCallbackFrames"]=config.DiscardEnvironmentalOutput?fixtureCallbackFrames:0;evidence["sumSquares"]=ring.SumSquares;
   evidence["latencyDiagnostics"]=new{hostClockDomain="host-Stopwatch-QPC",qpcFrequency=Stopwatch.Frequency,controlDeliveryRows=Interlocked.Read(ref controlDeliveryRows),producerTimingRows=Interlocked.Read(ref producerTimingRows),producerTimingRowsRejected=Interlocked.Read(ref producerTimingRowsRejected),pcmTimingRows=Interlocked.Read(ref pcmTimingRows),supersededSnapshots=Interlocked.Read(ref supersededSnapshots),sampleEveryProducerBlocks=8,maximumProducerRows=1500,maximumControlRows=2400,ringDepthScope="Concurrent snapshot; not an atomic occupancy or speaker latency measurement"};
   if(config.DiscardEnvironmentalOutput){
    evidence["discardCadence"]=fixtureCadence==null?null:fixtureCadence.Snapshot();
    evidence["ringObservedHighWaterFrames"]=Thread.VolatileRead(ref ringHighWaterFrames);
    evidence["maximumAdmissionIntervalMs"]=Interlocked.Read(ref maximumAdmissionIntervalTicks)*1000d/Stopwatch.Frequency;
    evidence["terminalDrainSilenceFrames"]=Interlocked.Read(ref ring.EndSilenceFrames);
   }
   if(latencyProfile.Id!="baseline"){evidence["latencyProfile"]=latencyProfile.Id;evidence["steadyProducerCreditBlocks"]=latencyProfile.ProducerBlocks;evidence["sourcePreparedForSteadyWindow"]=creditWindow.SourcePrepared;evidence["startupCreditsRetired"]=creditWindow.Retired;evidence["preparedSourceAtQpc"]=preparedSourceAtQpc;evidence["steadyWindowAtQpc"]=steadyWindowAtQpc;evidence["profileClockFrequency"]=Stopwatch.Frequency;}
   if(fixture){evidence["fixtureCadence"]=fixtureCadence==null?null:fixtureCadence.Snapshot();evidence["offlineLatencyMeasurements"]=fixtureLatency.Snapshot();evidence["fixtureTrailingSilentFrames"]=Interlocked.Read(ref fixtureTrailingSilentFrames);evidence["fixtureLastPeak"]=Interlocked.CompareExchange(ref fixtureLastPeak,0,0);evidence["fixtureLastSumSquares"]=Interlocked.CompareExchange(ref fixtureLastSumSquares,0,0);}
   if(demo){evidence["demoProfile"]="PLAYABLE-13";evidence["recordingRequested"]=demoPermit!=null&&demoPermit.RecordingAllowed;evidence["loopbackRequested"]=demoPermit!=null&&demoPermit.LoopbackAllowed;evidence["recordingFailure"]=recordingFailure;evidence["recordingDirectory"]=recordingDirectory;evidence["recording"]=recording==null?lastRecordingMetrics:recording.Metrics();evidence["fadeReserveConsumed"]=shutdownFade.FullyConsumed(ring.ConsumedFrames);evidence["humanListeningApproved"]=false;var capture=recording;object sourceCounters=null;if(measured!=null)measured.TryGetValue("stageCounters",out sourceCounters);if(capture!=null)capture.Event("host-buffer-state",Stopwatch.GetTimestamp(),new{receivedBlocks=received,consumedFrames=ring.ConsumedFrames,bufferedFrames=ring.BufferedFrames,underflowFrames=ring.UnderflowFrames,outputFrames=audio==null?ring.ConsumedFrames:audio.SubmittedFrames,outputPeak=ring.Peak,endpointOpened=audio!=null&&audio.DeviceOpened,sourceCounters=sourceCounters});}
   string path=Path.Combine(directory,"host.json"),tmp=path+".pending";File.WriteAllText(tmp,Json.Serialize(evidence),new UTF8Encoding(false));if(File.Exists(path))File.Replace(tmp,path,null);else File.Move(tmp,path);
   if(state=="stopped")File.WriteAllText(Path.Combine(directory,failure==null?"last-stop.json":"last-failure.json"),Json.Serialize(evidence),new UTF8Encoding(false));
  }
 }
}
