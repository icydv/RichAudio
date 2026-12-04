using System;

namespace RichAudio.Beacon.Windows
{
    internal sealed class X80PresentationProof
    {
        internal readonly long LastPossibleFrameExclusive, ClockFrame, PlaybackRevision, FreezeQpc, ObservedQpc;
        internal readonly PowertrainOutputGate.Command Command;
        internal X80PresentationProof(long lastPossibleFrameExclusive,long clockFrame,long playbackRevision,long freezeQpc,long observedQpc,PowertrainOutputGate.Command command)
        {
            LastPossibleFrameExclusive=lastPossibleFrameExclusive;
            ClockFrame=clockFrame;
            PlaybackRevision=playbackRevision;
            FreezeQpc=freezeQpc;
            ObservedQpc=observedQpc;
            Command=command;
        }
    }

    // Tracks one uninterrupted stream-clock epoch. Only the output thread
    // records accepted submissions and queries the clock before Stop/Reset.
    internal sealed class X80EndpointPresentation
    {
        readonly long qpcFrequency, devicePeriod100ns;
        long startQpc;
        bool startMarked;
        readonly ulong deviceFrequency;
        long frozenAt=-1, firstRawQpc=-1, lastRawQpc=-1, lastQueryQpc=-1, playbackRevision;
        PowertrainOutputGate.Command frozenCommand;
        ulong firstPosition, lastPosition;
        internal long SubmittedFrames { get; private set; }
        internal long LastPossibleFrameExclusive { get; private set; }
        internal bool Invalid { get; private set; }

        internal X80EndpointPresentation(long qpcFrequency,ulong deviceFrequency,long startQpc,long devicePeriod100ns=100000)
        {
            if(qpcFrequency<1||qpcFrequency>1000000000||deviceFrequency<1||deviceFrequency>1000000000000UL||
               startQpc<0||devicePeriod100ns<1||devicePeriod100ns>1000000)
                throw new ArgumentOutOfRangeException("clock");
            this.qpcFrequency=qpcFrequency;
            this.deviceFrequency=deviceFrequency;
            this.startQpc=startQpc;
            this.devicePeriod100ns=devicePeriod100ns;
        }

        internal void MarkStarted(long nowQpc)
        {
            if(startMarked||nowQpc<startQpc||lastRawQpc>=0||frozenAt>=0)
                throw new InvalidOperationException("One start timestamp before observing the X80 endpoint clock");
            startQpc=nowQpc;
            startMarked=true;
        }

        // Call only after ReleaseBuffer succeeds. A partially known callback
        // may contain sound up to its final frame. Silence after the fence
        // can keep the clock advancing without creating another audible tail.
        internal void Commit(int frames,long possibleAudibleRevision)
        {
            if(Invalid||frames<=0||possibleAudibleRevision<0||possibleAudibleRevision!=0&&frozenAt>=0||
               possibleAudibleRevision!=0&&playbackRevision!=0&&possibleAudibleRevision!=playbackRevision)
                throw new InvalidOperationException("Submission does not match the current X80 stream epoch");
            SubmittedFrames=checked(SubmittedFrames+frames);
            if(possibleAudibleRevision==0)return;
            LastPossibleFrameExclusive=SubmittedFrames;
            playbackRevision=possibleAudibleRevision;
        }

        internal X80PresentationProof Freeze(long nowQpc,PowertrainOutputGate.Command command=null)
        {
            if(nowQpc<startQpc||frozenAt>=0)throw new InvalidOperationException("One fence per X80 stream epoch");
            frozenAt=nowQpc;
            frozenCommand=command;
            return !Invalid&&LastPossibleFrameExclusive==0?new X80PresentationProof(0,0,0,nowQpc,nowQpc,command):null;
        }

        internal X80PresentationProof Observe(int status,ulong position,ulong rawQpc100ns,long beforeQpc,long afterQpc,uint padding)
        {
            if(Invalid)return null;
            // A clock timestamp inside the query bracket fences stale and
            // cross-epoch samples. A clock warning is never a receipt.
            if(status!=0||beforeQpc<startQpc||afterQpc<beforeQpc||beforeQpc<lastQueryQpc||
               afterQpc-beforeQpc>qpcFrequency/500||rawQpc100ns>Int64.MaxValue||padding>SubmittedFrames)
                return Reject();
            long timestamp=(long)rawQpc100ns;
            decimal before=beforeQpc*10000000m/qpcFrequency,after=afterQpc*10000000m/qpcFrequency;
            if(timestamp<Math.Floor(before)-1||timestamp>Math.Ceiling(after)+1||timestamp<lastRawQpc||
               position<lastPosition||timestamp==lastRawQpc&&position!=lastPosition)return Reject();
            decimal frame=Math.Floor(position*48000m/deviceFrequency);
            if(frame>SubmittedFrames)return Reject();
            // Event-mode positions can be period-quantized. Larger jumps in
            // either the adjacent pair or the epoch span cannot prove drain.
            decimal origin=startQpc*10000000m/qpcFrequency;
            if(TooFast(position,0,timestamp-origin)||lastRawQpc>=0&&
               (TooFast(position,lastPosition,timestamp-lastRawQpc)||TooFast(position,firstPosition,timestamp-firstRawQpc)))
                return Reject();

            bool advancing=lastRawQpc>=0&&position>lastPosition;
            if(firstRawQpc<0){firstRawQpc=timestamp;firstPosition=position;}
            lastPosition=position;
            lastRawQpc=timestamp;
            lastQueryQpc=afterQpc;
            // Never use the period allowance above to certify the terminal
            // edge before its nominal elapsed time from this stream's Start.
            if(!advancing||frozenAt<0||beforeQpc<frozenAt||frame<LastPossibleFrameExclusive||
               timestamp-origin<LastPossibleFrameExclusive*10000000m/48000m||
               SubmittedFrames-padding<LastPossibleFrameExclusive)return null;
            return new X80PresentationProof(LastPossibleFrameExclusive,(long)frame,playbackRevision,frozenAt,afterQpc,frozenCommand);
        }

        bool TooFast(ulong position,ulong earlierPosition,decimal elapsed100ns)
        { return (position-earlierPosition)/(decimal)deviceFrequency>(elapsed100ns+2*devicePeriod100ns)/10000000m; }

        X80PresentationProof Reject(){Invalid=true;return null;}
    }
}
