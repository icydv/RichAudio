using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Web.Script.Serialization;
using RichAudio.Beacon.Transport;

namespace RichAudio.Beacon.Windows
{
    public sealed partial class GameplayRuntime
    {
        const string BlockedX80 = "X80 output blocked: native assignment and timed recovery unverified";
        const string LostX80 = "X80 output lost; presentation unverified";
        readonly object x80Lock = new object();
        GameplayFrame lastX80Frame;
        X80Run x80Run;
        bool x80Unproved;
        volatile string x80OutputState = "X80 output idle";
        public string X80OutputState { get { return x80OutputState; } }

        sealed class X80Run
        {
            internal string Session, Vehicle, Mode = "prepare";
            internal int Generation;
            internal long Revision = 1, CommandQpc, LastSequence = -1, FirstRendered, FirstSubmitted, FirstObservation;
            internal long LastProgressQpc, ProgressFrames, ProgressObservation=-1;
            internal bool HasPrepareSample, VoiceAcknowledged;
            internal volatile bool Withdraw;
            internal ListenerState LastListener;
        }

        // Read only the status published by the process in this claim's job.
        sealed class X80Report
        {
            public string session { get; set; }
            public int hostPid { get; set; }
            public bool fixture { get; set; }
            public bool endpointStarted { get; set; }
            public string mode { get; set; }
            public long appliedRevision { get; set; }
            public string vehicleId { get; set; }
            public int vehicleGeneration { get; set; }
            public long qpcFrequency { get; set; }
            public long publicationQpc { get; set; }
            public long lastSubmittedQpc { get; set; }
            public long submittedObservationSequence { get; set; }
            public long submittedFrames { get; set; }
            public long renderedBlocks { get; set; }
            public double outputPeak { get; set; }
            public string failure { get; set; }
            public string replacementDrainKind { get; set; }
            public bool replacementDrainProven { get; set; }
            public long replacementDrainRevision { get; set; }
            public long replacementPlaybackRevision { get; set; }
            public long replacementLastPossibleFrameExclusive { get; set; }
            public long replacementClockFrame { get; set; }
            public long replacementDrainObservedQpc { get; set; }
            public int replacementVehicleGeneration { get; set; }
        }

        static GameplayVehicle PlayerX80(GameplayFrame frame, long now)
        {
            if(frame==null || frame.Listener==null || frame.Vehicles==null || !frame.Listener.Valid || frame.Listener.Paused ||
                frame.Listener.ClockFrequency!=Stopwatch.Frequency || frame.Listener.ObservationTicks>now ||
                now-frame.Listener.ObservationTicks>=Stopwatch.Frequency/4 || frame.ValidThroughTicks>0&&frame.ValidThroughTicks<=now)return null;
            GameplayVehicle player=null;
            foreach(var v in frame.Vehicles){
                if(v==null||v.Context!="player")continue;
                if(player!=null||v.Model!=PlayableConfiguration.X80StockModel||!v.Valid||!v.Running||v.RiderAttached!=true||
                    v.SourceOperatingEvidence!="candidate-public-native-unqualified-shvdne"||String.IsNullOrEmpty(v.Id)||v.Generation<1||
                    v.ObservationTicks<=0||v.ObservationTicks>now||now-v.ObservationTicks>=Stopwatch.Frequency/4||
                    !Protocol.Finite(v.OperatingPoint)||v.OperatingPoint<=0||v.OperatingPoint>1)return null;
                player=v;
            }
            return player;
        }

        void CancelX80Target()
        {
            lock(x80Lock){lastX80Frame=null;if(x80Run!=null)x80Run.Withdraw=true;}
        }

        void ObserveX80(GameplayFrame frame)
        {
            lock(x80Lock){
                if(frame==null||frame.Listener==null||frame.Session!=session||frame.Listener.Session!=session||
                    lastX80Frame!=null&&frame.Listener.Sequence<=lastX80Frame.Listener.Sequence)return;
                lastX80Frame=frame;
                if(x80Run==null)return;
                var v=PlayerX80(frame,Stopwatch.GetTimestamp());
                if(v==null||v.Id!=x80Run.Vehicle||v.Generation!=x80Run.Generation)x80Run.Withdraw=true;
            }
            wake.Set();
        }

        public bool RequestX80Output(bool enable)
        {
            var c=Configuration;
            if(c==null||!c.Shvdne||!c.X80KnownStockPowertrain||c.Eligible[0].Context!="player"||c.PowertrainWorld||stopping)return false;
            lock(x80Lock){
                if(!fixture){x80OutputState=BlockedX80;return false;}
                if(!enable){
                    if(x80Run==null)return false;
                    x80Run.Withdraw=true;
                }else{
                    if(x80Run!=null||x80Unproved||!story)return false;
                    var now=Stopwatch.GetTimestamp();
                    var v=PlayerX80(lastX80Frame,now);
                    if(v==null){x80OutputState="Waiting for a fresh player-driven X80";return false;}
                    x80Run=new X80Run{Session=attempts==0?session:Guid.NewGuid().ToString("N"),Vehicle=v.Id,
                        Generation=v.Generation,CommandQpc=now,LastListener=lastX80Frame.Listener};
                    x80OutputState="Preparing X80 output (device-free)";
                }
            }
            wake.Set();
            return true;
        }

        void RunX80(PlayableConfiguration c,string manifestSha)
        {
            long nextSettings=0;
            while(!stopping){
                X80Run run;
                lock(x80Lock)run=x80Run;
                if(Stopwatch.GetTimestamp()>=nextSettings){
                    var current=AcousticSettingsStore.Load(c.Root,AcousticSettingsStore.DefaultPath(c.Root));
                    var previous=Settings;
                    Volatile.Write(ref settings,current);
                    if(!fixture&&(previous==null||previous.Revision!=current.Revision))PublishFallback(c,current,BlockedX80);
                    nextSettings=Stopwatch.GetTimestamp()+Stopwatch.Frequency/5;
                }
                if(!fixture){
                    state=MountedWorldAudioGate.X80RecoveryUnverifiedReason;
                    x80OutputState=BlockedX80;
                }else if(run!=null){
                    try{StepX80(c,manifestSha,run);}
                    catch(Exception error){
                        Record("x80-output-fault",error.GetType().Name,BoundedFaultText(error.Message,512));
                        FinishX80(run,LostX80,false);
                    }
                }
                wake.WaitOne(15);wake.Reset();
            }
            if(host!=null)x80OutputState=LostX80;
        }

        void StepX80(PlayableConfiguration c,string manifestSha,X80Run run)
        {
            GameplayFrame frame;
            lock(x80Lock)frame=lastX80Frame;
            var now=Stopwatch.GetTimestamp();
            var car=PlayerX80(frame,now);
            if(!story||car==null||car.Id!=run.Vehicle||car.Generation!=run.Generation)run.Withdraw=true;
            if(host==null){
                if(run.Withdraw){FinishX80(run,"X80 output cancelled before start",true);return;}
                lifecycleDirectory=Path.Combine(c.Root,".local","gameplay",run.Session);
                publisher=new GameplayPublisher(run.Session);publisher.Start();
                StartHost(c,manifestSha,run.Session);
            }
            if(run.Withdraw&&run.Mode!="withdraw"){
                run.Mode="withdraw";run.Revision++;run.CommandQpc=Stopwatch.GetTimestamp();
                x80OutputState="Withdrawing X80 output (device-free)";
                var listener=Protocol.Copy(run.LastListener);listener.Session=run.Session;
                publisher.Publish(new GameplayFrame{Session=run.Session,Listener=listener,Vehicles=new GameplayVehicle[0],
                    PowertrainGate=run.Mode,PowertrainRevision=run.Revision});
                Record("x80-withdraw-request","device-free",new{target=run.Vehicle,run.Generation,run.Revision});
            }
            var report=ReadX80Report(run);
            now=Stopwatch.GetTimestamp();
            if(report!=null){
                if(run.Mode=="withdraw"&&report.replacementDrainProven&&report.replacementDrainKind=="device-free-fixture"&&
                    report.replacementDrainRevision==run.Revision&&report.replacementVehicleGeneration==run.Generation&&
                    report.replacementLastPossibleFrameExclusive>=0&&report.replacementClockFrame>=report.replacementLastPossibleFrameExclusive&&
                    (report.replacementLastPossibleFrameExclusive==0?!run.VoiceAcknowledged&&report.replacementPlaybackRevision==0:
                    report.replacementPlaybackRevision==2)&&report.replacementDrainObservedQpc>=run.CommandQpc&&report.replacementDrainObservedQpc<=report.publicationQpc){
                    Record("x80-withdraw-ack","device-free-fixture",report);
                    FinishX80(run,"X80 output withdrawn (device-free)",true);return;
                }
                if(!run.Withdraw&&report.endpointStarted&&report.lastSubmittedQpc>=run.CommandQpc&&
                    report.lastSubmittedQpc<=now&&now-report.lastSubmittedQpc<Stopwatch.Frequency/4&&
                    report.renderedBlocks>0&&report.submittedFrames>0&&report.submittedObservationSequence>=0&&
                    report.submittedObservationSequence<=run.LastSequence){
                    if(run.Mode=="prepare"&&!run.HasPrepareSample){
                        run.HasPrepareSample=true;run.FirstRendered=report.renderedBlocks;
                        run.FirstSubmitted=report.submittedFrames;run.FirstObservation=report.submittedObservationSequence;
                    }else if(run.Mode=="prepare"&&report.renderedBlocks>run.FirstRendered&&report.submittedFrames>run.FirstSubmitted&&
                        report.submittedObservationSequence>run.FirstObservation){
                        Record("x80-prepared","advancing-muted-output",report);
                        run.Mode="voice";run.Revision++;run.CommandQpc=now;
                        x80OutputState="X80 output prepared (device-free)";
                    }else if(run.Mode=="voice"&&report.submittedFrames>run.ProgressFrames&&
                        report.submittedObservationSequence>run.ProgressObservation){
                        run.LastProgressQpc=report.lastSubmittedQpc;run.ProgressFrames=report.submittedFrames;
                        run.ProgressObservation=report.submittedObservationSequence;
                        if(report.outputPeak>0&&!run.VoiceAcknowledged){
                            run.VoiceAcknowledged=true;
                            x80OutputState="X80 output active (device-free)";
                            Record("x80-voice-ack","device-free",report);
                        }
                    }
                }
            }
            if(host.HasExited)throw new IOException("X80 host ended without a matching withdrawal receipt");
            if(run.Mode=="withdraw"){
                if(now-run.CommandQpc>Stopwatch.Frequency*2)throw new TimeoutException("X80 presentation proof unavailable");
                return;
            }
            if(!run.VoiceAcknowledged&&now-run.CommandQpc>Stopwatch.Frequency*8)throw new TimeoutException("X80 output readiness timed out");
            if(run.VoiceAcknowledged&&now-run.LastProgressQpc>=Stopwatch.Frequency/4){run.Withdraw=true;return;}
            if(run.Withdraw||car==null||frame.Listener.Sequence<=run.LastSequence)return;
            var l=Protocol.Copy(frame.Listener);l.Session=run.Session;
            long expires=Math.Min(l.ObservationTicks,car.ObservationTicks)+Stopwatch.Frequency/4;
            if(frame.ValidThroughTicks>0)expires=Math.Min(expires,frame.ValidThroughTicks);
            if(now>=expires){run.Withdraw=true;return;}
            run.LastListener=l;run.LastSequence=l.Sequence;
            lock(x80Lock){
                if(run.Withdraw||!story||stopping)return;
                publisher.Publish(new GameplayFrame{Session=run.Session,Listener=l,Vehicles=new[]{car},ValidThroughTicks=expires,
                    OperatingPointEvidence="shvdne-enhanced-native-F9DDA40BC293A61E",PowertrainRevision=run.Revision,PowertrainGate=run.Mode});
            }
        }

        X80Report ReadX80Report(X80Run run)
        {
            X80Report newest=null;
            foreach(var name in new[]{"powertrain.json","powertrain-alternate.json"}){
                var file=Path.Combine(lifecycleDirectory,name);
                try{
                    using(var input=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete)){
                        if(input.Length>8192)continue;
                        using(var reader=new StreamReader(input)){
                            var r=new JavaScriptSerializer{MaxJsonLength=8192}.Deserialize<X80Report>(reader.ReadToEnd());
                            var now=Stopwatch.GetTimestamp();
                            if(r!=null&&r.fixture&&r.failure==null&&r.session==run.Session&&r.hostPid==HostPid&&
                                r.vehicleId==run.Vehicle&&r.vehicleGeneration==run.Generation&&r.mode==run.Mode&&r.appliedRevision==run.Revision&&
                                r.qpcFrequency==Stopwatch.Frequency&&r.publicationQpc>=run.CommandQpc&&r.publicationQpc<=now&&
                                now-r.publicationQpc<Stopwatch.Frequency/4&&(newest==null||r.publicationQpc>newest.publicationQpc))newest=r;
                        }
                    }
                }catch(FileNotFoundException){}catch(DirectoryNotFoundException){}
                catch(IOException e){if((e.HResult&0xffff)!=32&&(e.HResult&0xffff)!=33)throw;}
            }
            return newest;
        }

        void FinishX80(X80Run run,string outcome,bool terminalProven)
        {
            StopHost(outcome);
            var p=publisher;publisher=null;if(p!=null)p.Dispose();
            lock(x80Lock){
                x80Unproved=!terminalProven;
                x80OutputState=outcome;state=outcome;x80Run=null;
            }
        }
    }
}

