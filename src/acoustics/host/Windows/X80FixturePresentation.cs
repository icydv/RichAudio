using System;
using System.Collections.Generic;
using System.Diagnostics;

namespace RichAudio.Beacon.Windows
{
    // Private device-free clock. Each committed buffer becomes observable
    // 96 ms later. This is a failure injection, not an endpoint estimate.
    internal sealed class X80FixturePresentation
    {
        struct Packet { internal long Due, End; }
        readonly Queue<Packet> queued=new Queue<Packet>();
        X80EndpointPresentation epoch;
        PowertrainOutputGate.Command frozen;
        long presented;

        internal X80FixturePresentation(long startQpc){Reset(startQpc);}
        void Reset(long now){
            queued.Clear();presented=0;frozen=null;
            epoch=new X80EndpointPresentation(Stopwatch.Frequency,48000,now);
        }
        void Advance(long now){
            while(queued.Count>0&&queued.Peek().Due<=now)presented=queued.Dequeue().End;
        }
        internal void Submit(int frames,long audibleRevision,long now){
            Advance(now);
            epoch.Commit(frames,audibleRevision);
            queued.Enqueue(new Packet{Due=now+Stopwatch.Frequency*96/1000,End=epoch.SubmittedFrames});
        }
        internal bool Boundary(PowertrainOutputGate gate,PowertrainOutputGate.Command command,int frames,long now){
            if(frozen!=null&&frozen!=command)
                throw new InvalidOperationException("X80 fixture boundary superseded during drain");
            Advance(now);
            X80PresentationProof proof=null;
            if(frozen==null){frozen=command;proof=epoch.Freeze(now,command);}
            if(proof==null){
                ulong raw=(ulong)((decimal)now*10000000/Stopwatch.Frequency);
                uint padding=checked((uint)(epoch.SubmittedFrames-presented));
                proof=epoch.Observe(0,(ulong)presented,raw,now,now,padding);
                if(epoch.Invalid||now-command.AcceptedQpc>Stopwatch.Frequency)
                    throw new InvalidOperationException("X80 fixture presentation clock unavailable");
            }
            if(proof==null){Submit(frames,0,now);return false;}
            gate.BoundaryCompleteFixture(command,proof);
            if(gate.NeedsBoundary(command)||gate.Requested!=command)
                throw new InvalidOperationException("Unaccepted X80 fixture boundary");
            Reset(now);
            return true;
        }
    }
}
