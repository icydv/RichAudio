using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using RichAudio.Beacon.Transport;

namespace RichAudio.Beacon.Windows
{
    // A single pipe reader owns admission. The output thread alone applies a revision
    // after flushing its endpoint and acknowledges PCM only after successful submission.
    internal sealed class PowertrainOutputGate
    {
        internal sealed class Command
        {
            internal readonly long Revision, AcceptedQpc;
            internal readonly string Mode;
            internal Command(long revision,string mode,long acceptedQpc=0){Revision=revision;Mode=mode;AcceptedQpc=acceptedQpc;}
        }
        sealed class Activation
        {
            internal readonly Command Command;
            internal readonly long At, Sequence, PrimedFrames;
            internal Activation(Command command,long at,long sequence,long primedFrames)
            {Command=command;At=at;Sequence=sequence;PrimedFrames=primedFrames;}
            internal object Status()
            {
                return new {revision=Command.Revision,requestAcceptedQpc=Command.AcceptedQpc,firstQualifiedOutputQpc=At,
                    observationSequence=Sequence,primedFrames=PrimedFrames,requestToFirstQualifiedMs=(At-Command.AcceptedQpc)*1000d/Stopwatch.Frequency};
            }
        }
        readonly PowertrainStamp[] history=new PowertrainStamp[256];
        readonly uint model;
        readonly string context;
        internal readonly object ActivationFence=new object();
        readonly Command initial=new Command(0,null);
        Command requested, sink, applied;
        X80PresentationProof drain;
        string drainKind;
        volatile bool x80LifetimeRevoked;
        string id;
        long generation, observation=-1, observedAt, expires, renderedObservation=-1, renderedBlocks;
        long submittedFrames, submittedObservation=-1, lastSubmitted, lastCallback, maxCallbackGap;
        long maximumObservationAge, discarded, stalePcmFrames;
        double submittedOperatingPoint, outputPeak;
        readonly AudibleContinuity audible = new AudibleContinuity();
        long initialVoiceRevision;
        Activation initialActivation,resumedActivation;
        long discardedBeforePrime;
        readonly AudibleContinuity initialAudible = new AudibleContinuity();
        readonly AudibleContinuity resumed = new AudibleContinuity();
        readonly AudibleContinuity resumedSteady = new AudibleContinuity();

        internal PowertrainOutputGate(uint model=0xb779a091u,string context="player")
        {
            if(!(model==0xb779a091u&&context=="player"||model==PlayableConfiguration.X80StockModel&&(context=="player"||context=="npc")))
                throw new InvalidDataException("unbound powertrain model/context");
            this.model=model;this.context=context;
            requested=sink=applied=initial;
        }
        internal Command Requested { get { return Volatile.Read(ref requested); } }
        internal bool NeedsX80Presentation { get { return model==PlayableConfiguration.X80StockModel; } }
        internal long OutputRevision { get { return sink.Revision; } }
        internal bool AudibleCommitCurrent(long earliestDeadline)
        {
            long now=Stopwatch.GetTimestamp();
            return !x80LifetimeRevoked&&sink==Requested&&sink.Mode=="voice"&&!Expired(now)&&earliestDeadline>now;
        }
        internal bool NeedsBoundary(Command next) { return sink!=next; }
        internal bool X80VoicePrimeReady(PcmRing ring,Command command,int frames)
        {
            long now=Stopwatch.GetTimestamp();
            if(command!=Requested)return false;
            if(x80LifetimeRevoked||Expired(now)||now-command.AcceptedQpc>=Stopwatch.Frequency/4)
                throw new TimeoutException("Fresh X80 voice prime was not ready within its activation window");
            long through=X80PrimeHorizon(now,frames);
            Interlocked.Add(ref discardedBeforePrime,ring.DiscardBeforePowertrainPrime(command.Revision,through));
            return ring.HasPowertrainPrime(frames,command.Revision,through);
        }
        static long X80PrimeHorizon(long now,int frames)
        {return now+(frames*Stopwatch.Frequency+47999)/48000;}
        internal bool ValidX80Prime(Command command,PowertrainSubmission result,int frames)
        {
            return command==Requested&&command==sink&&result.Audible&&result.Qualified==frames&&
                result.Substituted==0&&result.Peak>0&&result.EarliestQualifiedDeadline>X80PrimeHorizon(Stopwatch.GetTimestamp(),frames)&&
                AudibleCommitCurrent(result.EarliestQualifiedDeadline);
        }
        internal bool Withdrawn { get { return Volatile.Read(ref applied).Mode=="withdraw"; } }
        // A cold host can receive an observation queued during its own startup.
        // Consume it without admitting any source or extending its deadline.
        internal bool ExpiredBeforeFirstPrepare(GameplayFrame frame, long now)
        {
            return Requested.Revision == 0 && frame.PowertrainGate == "prepare" &&
                frame.PowertrainRevision == 1 && frame.ValidThroughTicks > 0 && frame.ValidThroughTicks <= now;
        }
        internal bool Expired(long now)
        {
            long deadline=Interlocked.Read(ref expires);
            return deadline!=0 && now>=deadline && Requested.Mode!="withdraw";
        }
        internal void Accept(GameplayFrame frame,long now)
        {
            if(NeedsX80Presentation){lock(ActivationFence)AcceptBound(frame,now);}
            else AcceptBound(frame,now);
        }
        void AcceptBound(GameplayFrame frame,long now)
        {
            var command=Requested;
            long revision=frame.PowertrainRevision;
            string mode=frame.PowertrainGate;
            bool withdraw=mode=="withdraw";
            if(withdraw&&frame.Vehicles.Length!=0)throw new InvalidDataException("powertrain withdrawal must carry no audio contributors");
            if(revision!=command.Revision||mode!=command.Mode){
                bool allowed=withdraw || (command.Mode==null ? mode=="prepare" :
                    command.Mode=="prepare"||command.Mode=="mute" ? mode=="voice" : command.Mode=="voice" && mode=="mute");
                // The single-slot sender can replace an unconsumed gain change
                // with a terminal withdrawal. It can only skip toward silence.
                bool validRevision=withdraw?revision>command.Revision:revision==command.Revision+1;
                if(!allowed||command.Mode=="withdraw"||!validRevision)
                    throw new InvalidDataException("powertrain gate revision or transition");
            }
            if(!withdraw){
                if(x80LifetimeRevoked||Expired(now)||frame.ValidThroughTicks<=now||frame.Listener.ClockFrequency!=Stopwatch.Frequency||
                    !frame.Listener.Valid||frame.Listener.Paused||frame.Vehicles.Length!=1||
                    frame.OperatingPointEvidence!="shvdne-enhanced-native-F9DDA40BC293A61E")
                    throw new InvalidDataException("fresh powertrain telemetry and rev-ratio provenance required");
                var car=frame.Vehicles[0];
                bool changedLifetime=id!=null&&(id!=car.Id||generation!=car.Generation||car.Context!=context||car.Model!=model);
                if(NeedsX80Presentation&&changedLifetime)x80LifetimeRevoked=true;
                if(!car.Valid||!car.Running||car.Context!=context||car.Model!=model||
                    changedLifetime||frame.Listener.Sequence<=observation||
                    frame.Listener.Sequence>=UInt32.MaxValue)
                    throw new InvalidDataException("bound running vehicle lifetime or observation chronology changed");
                id=car.Id;generation=car.Generation;
                long seq=frame.Listener.Sequence;
                Volatile.Write(ref history[seq%history.Length],new PowertrainStamp(revision,seq,
                    frame.ValidThroughTicks,car.ObservationTicks,car.OperatingPoint));
                Interlocked.Exchange(ref observedAt,frame.Listener.ObservationTicks);
                Interlocked.Exchange(ref observation,seq);
                Interlocked.Exchange(ref expires,frame.ValidThroughTicks);
            }
            if(command.Revision!=revision)Volatile.Write(ref requested,new Command(revision,mode,now));
        }
        internal PowertrainStamp Rendered(uint tag)
        {
            if(tag==0)return null;
            long sequence=(long)tag-1;
            var found=Volatile.Read(ref history[sequence%history.Length]);
            if(found==null||found.Sequence!=sequence)return null;
            Interlocked.Exchange(ref renderedObservation,sequence);
            Interlocked.Increment(ref renderedBlocks);
            return found;
        }
        // Called only on the output thread, after Stop/Reset/prime/Start succeeded.
        internal void BoundaryComplete(Command command,X80PresentationProof proof=null)
        { Complete(command,proof,"wasapi-clock"); }
        internal void BoundaryCompleteFixture(Command command,X80PresentationProof proof=null)
        { Complete(command,proof,"device-free-fixture"); }
        void Complete(Command command,X80PresentationProof proof,string kind)
        {
            if(NeedsX80Presentation&&(!Object.ReferenceEquals(command,Requested)||proof==null||!Object.ReferenceEquals(command,proof.Command)||proof.FreezeQpc<command.AcceptedQpc||
               proof.ObservedQpc<proof.FreezeQpc||proof.ClockFrame<proof.LastPossibleFrameExclusive||
               proof.PlaybackRevision!=0&&proof.PlaybackRevision!=sink.Revision))return;
            sink=command;
            if(command.Mode=="mute")outputPeak=0;
            if(command.Mode=="withdraw"){
                outputPeak=0;
                if(NeedsX80Presentation){drainKind=kind;Volatile.Write(ref drain,proof);}
                Volatile.Write(ref applied,command);
            }
        }
        internal unsafe int Fill(PcmRing ring,float* data,int frames,out PowertrainSubmission submission)
        {
            long now=Stopwatch.GetTimestamp();
            var suppression = x80LifetimeRevoked||sink != Requested ? PowertrainGapCause.GainBoundaryPending :
                Expired(now) ? PowertrainGapCause.SourceLeaseExpired : PowertrainGapCause.None;
            return ring.FillPowertrain(data,frames,sink.Mode=="voice"?1:0,
                sink.Revision,now,out submission,sink.Mode=="voice",suppression);
        }
        internal void Submitted(PowertrainSubmission result,int primedFrames=0)
        {
            long now=Stopwatch.GetTimestamp();
            if(lastCallback!=0)maxCallbackGap=Math.Max(maxCallbackGap,now-lastCallback);
            lastCallback=now;
            discarded+=result.Discarded;
            stalePcmFrames+=result.Stale;
            outputPeak=result.Peak;
            if (result.Audible)
            {
                if (initialVoiceRevision == 0) initialVoiceRevision = sink.Revision;
                audible.Record(sink.Revision, result);
                (sink.Revision == initialVoiceRevision ? initialAudible : resumed).Record(sink.Revision, result);
                if (sink.Revision != initialVoiceRevision && sink == Volatile.Read(ref applied))
                    resumedSteady.Record(sink.Revision, result);
            }
            if(result.Source==null||x80LifetimeRevoked||sink!=Requested||Expired(now)||result.Source.Revision!=sink.Revision)return;
            submittedFrames+=result.Qualified;
            submittedObservation=result.Source.Sequence;
            submittedOperatingPoint=result.Source.OperatingPoint;
            lastSubmitted=now;
            maximumObservationAge=Math.Max(maximumObservationAge,now-result.Source.ObservedAt);
            if(NeedsX80Presentation&&sink.Mode=="voice"&&result.Peak>0&&sink!=Volatile.Read(ref applied)){
                var activation=new Activation(sink,now,result.Source.Sequence,primedFrames);
                if(sink.Revision==initialVoiceRevision)Volatile.Write(ref initialActivation,activation);
                else Volatile.Write(ref resumedActivation,activation);
            }
            if(sink.Mode=="prepare"||sink.Mode=="mute"||sink.Mode=="voice"&&result.Peak>0)Volatile.Write(ref applied,sink);
        }
        internal object Status(string session,int hostPid,bool fixture,bool endpointStarted,long underflow,string failure)
        {
            var ack=Volatile.Read(ref applied);
            var presentation=ack.Mode=="withdraw"?Volatile.Read(ref drain):null;
            var firstVoice=Volatile.Read(ref initialActivation);
            var resumedVoice=Volatile.Read(ref resumedActivation);
            // The existing bridge reads at most 8 KiB. Keep even an arbitrary
            // endpoint error bounded when JSON escaping increases its length.
            if (failure != null && failure.Length > 256) failure = failure.Substring(0,256);
            // These counts start after the output worker has completed the gain
            // boundary. The explicit endpoint reset/silence prime is separate.
            return new {session,hostPid,fixture,endpointStarted,mode=ack.Mode,appliedRevision=ack.Revision,
                vehicleId=id,vehicleGeneration=Interlocked.Read(ref generation),observationSequence=Interlocked.Read(ref observation),observedQpc=Interlocked.Read(ref observedAt),
                renderedBlocks=Interlocked.Read(ref renderedBlocks),renderedObservationSequence=Interlocked.Read(ref renderedObservation),
                submittedObservationSequence=Interlocked.Read(ref submittedObservation),submittedFrames=Interlocked.Read(ref submittedFrames),
                lastSubmittedQpc=Interlocked.Read(ref lastSubmitted),submittedOperatingPoint=Volatile.Read(ref submittedOperatingPoint),
                outputPeak=Volatile.Read(ref outputPeak),discardedFrames=Interlocked.Read(ref discarded),stalePcmFrames=Interlocked.Read(ref stalePcmFrames),
                audibleFrames = Interlocked.Read(ref audible.Frames),
                audibleSubstitutedFrames = Interlocked.Read(ref audible.Substituted),
                audibleLongestGapFrames = Interlocked.Read(ref audible.LongestFrames),
                audibleLongestGapCauses = ((PowertrainGapCause)Volatile.Read(ref audible.LongestCauses)).ToString(),
                audibleLongestGapRevision = Interlocked.Read(ref audible.LongestRevision),
                audibleStaleOnArrivalFrames = Interlocked.Read(ref audible.StaleOnArrival),
                audibleStaleWaitingToEnqueueFrames = Interlocked.Read(ref audible.StaleBeforeEnqueue),
                audibleStaleWaitingFrames = Interlocked.Read(ref audible.StaleInRing),
                audibleMaxArrivalAgeMs = Ms(ref audible.MaxArrivalAge),
                audibleMaxEnqueueAgeMs = Ms(ref audible.MaxEnqueueAge),
                audibleMaxHostEnqueueWaitMs = Ms(ref audible.MaxHostEnqueueWait),
                audibleMaxRingWaitMs = Ms(ref audible.MaxRingWait),
                audibleMaxOutputPeak = Volatile.Read(ref audible.Peak),
                initialAudibleChronology = initialAudible.Chronology(),
                initialVoiceActivation = firstVoice==null?null:firstVoice.Status(),
                resumedVoiceActivation = resumedVoice==null?null:resumedVoice.Status(),
                x80FramesDiscardedBeforePrime = Interlocked.Read(ref discardedBeforePrime),
                initialAudibleRevisionMismatchFrames = Interlocked.Read(ref initialAudible.RevisionMismatch),
                resumedAudibleRevisionMismatchFrames = Interlocked.Read(ref resumed.RevisionMismatch),
                initialAudibleLongestGapFrames = Interlocked.Read(ref initialAudible.LongestFrames),
                initialAudibleLongestGapCauses = ((PowertrainGapCause)Volatile.Read(ref initialAudible.LongestCauses)).ToString(),
                resumedAudibleFrames = Interlocked.Read(ref resumed.Frames),
                resumedAudibleSubstitutedFrames = Interlocked.Read(ref resumed.Substituted),
                resumedAudibleLongestGapFrames = Interlocked.Read(ref resumed.LongestFrames),
                resumedAudibleLongestGapCauses = ((PowertrainGapCause)Volatile.Read(ref resumed.LongestCauses)).ToString(),
                resumedAudibleStaleOnArrivalFrames = Interlocked.Read(ref resumed.StaleOnArrival),
                resumedAudibleStaleWaitingToEnqueueFrames = Interlocked.Read(ref resumed.StaleBeforeEnqueue),
                resumedAudibleStaleWaitingFrames = Interlocked.Read(ref resumed.StaleInRing),
                resumedAudibleMaxOutputPeak = Volatile.Read(ref resumed.Peak),
                resumedAudibleChronology = resumed.Chronology(),
                resumedSteadyLongestGapFrames = Interlocked.Read(ref resumedSteady.LongestFrames),
                resumedSteadyLongestGapCauses = ((PowertrainGapCause)Volatile.Read(ref resumedSteady.LongestCauses)).ToString(),
                maxCallbackGapMs=Interlocked.Read(ref maxCallbackGap)*1000d/Stopwatch.Frequency,
                maxSubmittedObservationAgeMs=Interlocked.Read(ref maximumObservationAge)*1000d/Stopwatch.Frequency,
                replacementDrainProven=presentation!=null,
                replacementLastPossibleFrameExclusive=presentation==null?0:presentation.LastPossibleFrameExclusive,
                replacementClockFrame=presentation==null?0:presentation.ClockFrame,
                replacementDrainObservedQpc=presentation==null?0:presentation.ObservedQpc,
                replacementDrainRevision=presentation==null?0:ack.Revision,
                replacementPlaybackRevision=presentation==null?0:presentation.PlaybackRevision,
                replacementVehicleGeneration=Interlocked.Read(ref generation),
                replacementDrainKind=presentation==null?null:drainKind,
                underflowFrames=underflow,publicationQpc=Stopwatch.GetTimestamp(),qpcFrequency=Stopwatch.Frequency,failure};
        }

        static double Ms(ref long ticks) { return Interlocked.Read(ref ticks) * 1000d / Stopwatch.Frequency; }
    }

    // Single output-writer counters. An interrupted run joins the next output
    // callback only within the same audible revision.
    internal sealed class AudibleContinuity
    {
        internal long Frames, Substituted, LongestFrames, LongestRevision, RevisionMismatch;
        internal int LongestCauses;
        internal long StaleOnArrival, StaleBeforeEnqueue, StaleInRing;
        internal long MaxArrivalAge, MaxEnqueueAge, MaxHostEnqueueWait, MaxRingWait;
        internal float Peak;
        long trailingRevision;
        PowertrainGap trailing;
        int timingVersion;
        long timingRevision;
        PowertrainPcmTiming firstTiming, lastTiming;

        internal void Record(long revision, PowertrainSubmission result)
        {
            if (revision != trailingRevision)
            {
                trailingRevision = revision;
                trailing = new PowertrainGap();
            }
            var joined = trailing;
            joined.Add(result.Prefix.Frames, result.Prefix.Causes);
            var longest = joined.Frames >= result.Longest.Frames ? joined : result.Longest;
            if (longest.Frames > LongestFrames)
            {
                Volatile.Write(ref LongestCauses, (int)longest.Causes);
                Interlocked.Exchange(ref LongestRevision, revision);
                Interlocked.Exchange(ref LongestFrames, longest.Frames);
            }
            trailing = result.Substituted == result.OutputFrames ? joined : result.Suffix;
            Frames += result.OutputFrames;
            Substituted += result.Substituted;
            RevisionMismatch += result.RevisionMismatch;
            StaleOnArrival += result.StaleOnArrival;
            StaleBeforeEnqueue += result.StaleBeforeEnqueue;
            StaleInRing += result.StaleInRing;
            MaxArrivalAge = Math.Max(MaxArrivalAge, result.MaxArrivalAge);
            MaxEnqueueAge = Math.Max(MaxEnqueueAge, result.MaxEnqueueAge);
            MaxHostEnqueueWait = Math.Max(MaxHostEnqueueWait, result.MaxHostEnqueueWait);
            MaxRingWait = Math.Max(MaxRingWait, result.MaxRingWait);
            Peak = Math.Max(Peak, result.Peak);
            if (result.LastTiming.ArrivalQpc == 0) return;
            Interlocked.Increment(ref timingVersion);
            if (revision != timingRevision)
            {
                timingRevision = revision;
                firstTiming = result.FirstTiming;
            }
            lastTiming = result.LastTiming;
            Interlocked.Increment(ref timingVersion);
        }

        internal object Chronology()
        {
            // Read the correlated records off the output thread. Retry a
            // concurrent publication without blocking PCM submission.
            for (int i=0;i<3;i++)
            {
                int version = Volatile.Read(ref timingVersion);
                if ((version & 1) != 0) continue;
                long revision = timingRevision;
                var first = firstTiming;
                var last = lastTiming;
                Thread.MemoryBarrier();
                if (version == Volatile.Read(ref timingVersion))
                    return new { revision, first=first.Status(), last=last.Status() };
            }
            return null;
        }
    }
}
