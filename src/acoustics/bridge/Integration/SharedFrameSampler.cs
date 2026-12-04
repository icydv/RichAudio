using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using RichAudio.Beacon.Transport;

namespace RichAudio.Integration
{
    public sealed class NearbyVehicleObservation
    {
        public uint Model;
        public bool PlayerDriver, VehicleView, Running;
        public long ObservationTicks;
        public double[] Position, Velocity, Forward, Up;
    }

    public sealed class SharedFrameSampler
    {
        const int DiscoverySlots = 8;
        static readonly NearbyVehicleObservation[] NoNearbyVehicles = new NearbyVehicleObservation[0];
        static readonly RouteVehicleRejection[] NoRouteRejections = new RouteVehicleRejection[0];

        sealed class Tracked
        {
            internal string Id, Context;
            internal uint Model;
            internal int Driver;
            internal int Generation = 1;
            internal long Ticks;
            internal long LastSeen;
            internal long RouteLeaseUntil;
            internal double[] Position;
            internal Tracked Copy(){return (Tracked)MemberwiseClone();}
        }
        sealed class Candidate
        {
            internal int Handle;
            internal bool Player, Existing;
            internal double Distance;
            internal GameplayVehicle Wire;
            internal GameplayVehicleObservation02 Observation;
            internal int Driver;
            internal long Before;
            internal Tracked Proposed;
            internal int Attempt;
        }
        struct NearbyCandidate
        {
            internal double Distance;
            internal VehicleObservation Observation;
        }
        readonly string session;
        readonly IGameObservationSource source;
        readonly Func<uint, string, bool> allows;
        readonly int maximum;
        readonly Func<long> now;
        readonly Dictionary<int, Tracked> tracked = new Dictionary<int, Tracked>();
        readonly CameraListenerTracker listener = new CameraListenerTracker();
        int[] discovered = new int[0];
        long nextDiscovery, instance;
        int cursor;
        public readonly ObservationTiming02 Timing;
        public StartupTrace02B StartupTrace {get;set;}
        public bool IncludeTransportObservations;
        public bool IncludeRouteObservations;
        public bool UseQualifiedVehicleContinuity;
        public bool IncludeNearbyVehicles;
        public string LastStatus { get; private set; }
        public VehicleObservation[] LastObservations { get; private set; }
        public NearbyVehicleObservation[] LastNearbyVehicles { get; private set; }
        public RouteVehicleRejection[] LastRouteRejections { get; private set; }
        public long Captures, MissingOperatingPoints, Retirements, GetterFailures, OverBudget;
        public double MaximumObservationMs { get; private set; }
        readonly Candidate[] operatingTargets=new Candidate[2];
        GameplayFrame operatingParent;
        long operatingSequence,playerOperatingQpc,npcOperatingQpc;
        double? playerOperatingValue,npcOperatingValue;
        string playerOperatingId,npcOperatingId;
        public bool IncludeOperatingFeed;
        public readonly TimingSeries02 OperatingCost=new TimingSeries02(),PlayerOperatingGap=new TimingSeries02(),NpcOperatingGap=new TimingSeries02();
        public long OperatingRejected,PlayerOperatingChanges,NpcOperatingChanges;
        public GameplayOperatingBatch LastOperatingBatch {get;private set;}
        public string WorldPreparationStartedUtc { get; set; }
        public string WorldPreparationManifestSha256 { get; set; }
        public string WorldPreparationCatalogueSha256 { get; set; }
        public long WorldPreparationRevision { get; set; }

        public SharedFrameSampler(string session, IGameObservationSource source, Func<uint, string, bool> allows, int maximum, Func<long> monotonicNow = null)
        {
            if (source == null || allows == null || maximum < 1 || maximum > GameplayWire.MaximumVehicles)
                throw new ArgumentException("sampler configuration");
            this.session = session; this.source = source; this.allows = allows; this.maximum = maximum;
            now = monotonicNow ?? Stopwatch.GetTimestamp;Timing=new ObservationTiming02(now);
            LastStatus = "not-sampled"; LastObservations = new VehicleObservation[0];
            LastNearbyVehicles = NoNearbyVehicles;
            LastRouteRejections = NoRouteRejections;
            operatingParent=null;operatingTargets[0]=operatingTargets[1]=null;LastOperatingBatch=null;
        }
        public GameplayOperatingBatch CaptureOperating(long budgetUntil)
        {
            LastOperatingBatch=null;
            var getter=source as IOperatingObservationSource;
            var parent=operatingParent;
            long requested=now();
            if(!IncludeOperatingFeed||getter==null||parent==null||!parent.Listener.Valid||parent.Listener.Paused||
               requested>=parent.Listener.ObservationTicks+Stopwatch.Frequency/4||
               parent.ValidThroughTicks>0&&requested>=parent.ValidThroughTicks)return null;
            var samples=new List<GameplayOperatingSample>(2);
            for(int i=0;i<operatingTargets.Length&&now()<budgetUntil;i++){
                var target=operatingTargets[i];if(target==null)continue;
                var v=target.Wire;
                long began=now();
                OperatingObservation value=getter.ReadOperating(target.Handle,target.Driver,v.Model,v.Context);
                long finished=now();
                OperatingCost.Add(ObservationTiming02.Ms(finished-began));
                if(value==null||value.Before<v.ObservationTicks||value.Before<parent.Listener.ObservationTicks||
                   value.After>finished||value.After<value.Before||
                   value.After-value.Before>Stopwatch.Frequency/100||!Protocol.Finite(value.RpmRatio)||value.RpmRatio<0||value.RpmRatio>1){
                    OperatingRejected++;continue;
                }
                long observed=value.Before+(value.After-value.Before)/2;
                long expires=observed+Stopwatch.Frequency/4;
                if(parent.ValidThroughTicks>0)expires=Math.Min(expires,parent.ValidThroughTicks);
                if(finished>=expires){OperatingRejected++;continue;}
                string identity=v.Id+"/"+v.Generation;
                if(i==0)RecordOperating(identity,observed,value.RpmRatio,ref playerOperatingId,ref playerOperatingQpc,ref playerOperatingValue,PlayerOperatingGap,ref PlayerOperatingChanges);
                else RecordOperating(identity,observed,value.RpmRatio,ref npcOperatingId,ref npcOperatingQpc,ref npcOperatingValue,NpcOperatingGap,ref NpcOperatingChanges);
                samples.Add(new GameplayOperatingSample{Id=v.Id,Generation=v.Generation,Model=v.Model,Context=v.Context,
                    Before=value.Before,After=value.After,Observed=observed,Expires=expires,
                    OperatingPoint=value.RpmRatio,Running=value.Running});
            }
            if(samples.Count==0)return null;
            return LastOperatingBatch=new GameplayOperatingBatch{Session=session,Sequence=++operatingSequence,
                PoseSequence=parent.Listener.Sequence,Frequency=Stopwatch.Frequency,Samples=samples.ToArray()};
        }
        static void RecordOperating(string id,long observed,double value,ref string lastId,ref long lastQpc,
            ref double? lastValue,TimingSeries02 gaps,ref long changes)
        {
            if(lastId==id&&lastQpc>0&&observed>lastQpc){
                gaps.Add(ObservationTiming02.Ms(observed-lastQpc));if(value!=lastValue)changes++;
            }
            lastId=id;lastQpc=observed;lastValue=value;
        }
        public void Invalidate()
        {
            Retirements += tracked.Count; tracked.Clear(); discovered = new int[0];
            nextDiscovery = 0; cursor = 0; listener.Invalidate(); LastObservations = new VehicleObservation[0];
            LastNearbyVehicles = NoNearbyVehicles;
            LastRouteRejections = NoRouteRejections;
            operatingParent=null; operatingTargets[0]=operatingTargets[1]=null; LastOperatingBatch=null;
        }
        static bool Vector(double[] v, double bound)
        {
            if (v == null || v.Length != 3) return false;
            foreach (double x in v) if (!Protocol.Finite(x) || Math.Abs(x) > bound) return false;
            return true;
        }
        static double Distance(double[] a, double[] b)
        { double s = 0; for (int i = 0; i < 3; i++) s += (a[i] - b[i]) * (a[i] - b[i]); return Math.Sqrt(s); }
        static double Dot(double[] a, double[] b)
        { double s = 0; for (int i = 0; i < 3; i++) s += a[i] * b[i]; return s; }
        static bool ValidPose(VehicleObservation o)
        {
            return Vector(o.Position, 100000) && Vector(o.Velocity, 100000) && Vector(o.Forward, 1.00001) &&
                Vector(o.Up, 1.00001) && Dot(o.Velocity, o.Velocity) <= 10000 &&
                Math.Abs(Math.Sqrt(Dot(o.Forward, o.Forward)) - 1) < .0001 &&
                Math.Abs(Math.Sqrt(Dot(o.Up, o.Up)) - 1) < .0001 && Math.Abs(Dot(o.Forward, o.Up)) < .0001;
        }
        void Retire(int handle)
        { if (tracked.Remove(handle)) Retirements++; }
        static void NoteRoute(List<RouteVehicleRejection> rejections,int attempt,Tracked track,string kind,string reason)
        {
            if(rejections==null||rejections.Count>=RouteVehicleRejection.MaximumPerFrame)return;
            rejections.Add(new RouteVehicleRejection{Candidate=attempt,Id=track==null?null:track.Id,
                Generation=track==null?0:track.Generation,Kind=kind,Reason=reason});
        }
        void ExpireRouteTracks(long at,List<RouteVehicleRejection> rejections)
        {
            foreach(int handle in new List<int>(tracked.Keys)){
                var track=tracked[handle];
                if(at<track.RouteLeaseUntil)continue;
                NoteRoute(rejections,0,track,"terminal","source-lease-expired");
                Retire(handle);
            }
        }
        static string RoutePoseRejection(VehicleObservation o,long cameraObserved,long finished)
        {
            if(o.Before<0||o.After<o.Before||o.Observed!=o.Before+(o.After-o.Before)/2)return "acquisition-bracket-invalid";
            if(o.After>finished)return "acquisition-from-future";
            if(o.After-o.Before>Stopwatch.Frequency/100)return "acquisition-over-budget";
            if(Math.Abs((decimal)o.Observed-cameraObserved)>Stopwatch.Frequency/20m)return "acquisition-outside-listener-window";
            return ValidPose(o)?null:"pose-invalid";
        }

        static NearbyVehicleObservation[] CopyNearest(List<NearbyCandidate> nearby)
        {
            if (nearby == null || nearby.Count == 0) return NoNearbyVehicles;
            nearby.Sort(delegate(NearbyCandidate a, NearbyCandidate b) {
                int distance = a.Distance.CompareTo(b.Distance);
                return distance != 0 ? distance : a.Observation.Handle.CompareTo(b.Observation.Handle);
            });
            var snapshots = new NearbyVehicleObservation[Math.Min(nearby.Count, DiscoverySlots)];
            for (int i = 0; i < snapshots.Length; i++)
            {
                var o = nearby[i].Observation;
                snapshots[i] = new NearbyVehicleObservation {
                    Model = o.Model, PlayerDriver = o.PlayerDriver, VehicleView = o.PlayerDriver && o.VehicleView,
                    Running = o.Running, ObservationTicks = o.Observed,
                    Position = (double[])o.Position.Clone(), Velocity = (double[])o.Velocity.Clone(),
                    Forward = (double[])o.Forward.Clone(), Up = (double[])o.Up.Clone()
                };
            }
            return snapshots;
        }

        public GameplayFrame Capture()
        {
            long began=now(),allocation=ObservationTiming02.AllocationStart(),cameraTicks=0,enumerationTicks=0,getterTicks=0;int count=0;var trace=StartupTrace;bool returned=false;string traceException=null;if(trace!=null)trace.Begin(began);
            bool qualifiedContinuity=IncludeRouteObservations||UseQualifiedVehicleContinuity&&!IncludeTransportObservations;
            var routeRejections=qualifiedContinuity?new List<RouteVehicleRejection>(maximum+DiscoverySlots):null;
            try { Captures++; LastObservations = new VehicleObservation[0]; LastNearbyVehicles = NoNearbyVehicles;
            LastRouteRejections=NoRouteRejections;
            operatingParent=null;operatingTargets[0]=operatingTargets[1]=null;LastOperatingBatch=null;
            bool ready;if(trace!=null)trace.Mark(ObservationStage02B.Other);try{ready=source.StoryReady;}finally{if(trace!=null)trace.Mark(ObservationStage02B.Readiness);}
            if (!ready) { LastStatus = "story-not-ready";if(routeRejections!=null)foreach(var trackedSource in tracked.Values)NoteRoute(routeRejections,0,trackedSource,"terminal",LastStatus); Invalidate();if(trace!=null)trace.Mark(ObservationStage02B.EarlyReturn); return null; }
            long cameraBegan=now();CameraObservation camera;CameraListenerTracker.Decision decision;
            try{camera=source.ReadCamera();if(trace!=null)trace.Mark(ObservationStage02B.CameraManaged);try{decision=listener.Observe(session,camera);}finally{if(trace!=null)trace.Mark(ObservationStage02B.ListenerValidation);}}finally{cameraTicks=now()-cameraBegan;Timing.CameraListener.Add(ObservationTiming02.Ms(cameraTicks));if(trace!=null)trace.Mark(ObservationStage02B.Instrumentation);}
            LastStatus = decision.Classification;
            if (decision.Terminal) { if(routeRejections!=null)foreach(var trackedSource in tracked.Values)NoteRoute(routeRejections,0,trackedSource,"terminal",LastStatus); Invalidate();if(trace!=null)trace.Mark(ObservationStage02B.EarlyReturn); return null; }
            if (!decision.Publish){if(trace!=null)trace.Mark(ObservationStage02B.EarlyReturn);return null;}
            CameraInteriorReadback raw = null;
            GameplayInterior interior;try{interior=source.ReadCameraInterior(decision.Listener,out raw);}finally{if(trace!=null)trace.Mark(ObservationStage02B.Interior);}
            // Interior activation retains the existing preparation-epoch contract.
            if (WorldPreparationStartedUtc == null) interior = null;
            var handles = new List<int>(maximum + DiscoverySlots);
            int player = source.PlayerVehicleHandle;
            if (player != 0) handles.Add(player);
            foreach (int h in new List<int>(tracked.Keys))
                if (!handles.Contains(h)) handles.Add(h);
            if(routeRejections!=null)ExpireRouteTracks(began,routeRejections);
            if(trace!=null)trace.Mark(ObservationStage02B.PlayerTrackedHandles);
            if (began >= nextDiscovery)
            {
                // A slow callback cadence can leave part of a dense pool unread
                // at refresh. Continue its scan while preserving the experiment's reset.
                int resumeCursor = !IncludeTransportObservations && cursor < discovered.Length ? cursor : 0;
                int resumeHandle = resumeCursor > 0 ? discovered[resumeCursor] : 0;
                long enumerationBegan=now();try{discovered=source.DiscoverVehicles(camera.Position,600)??new int[0];}finally{enumerationTicks=now()-enumerationBegan;if(trace!=null)trace.Mark(ObservationStage02B.Discovery);Timing.Enumeration.Add(ObservationTiming02.Ms(enumerationTicks));if(trace!=null)trace.Mark(ObservationStage02B.Instrumentation);}
                cursor = resumeCursor < discovered.Length ? resumeCursor : 0;
                if (resumeHandle != 0)
                {
                    int refreshedIndex = Array.IndexOf(discovered, resumeHandle);
                    if (refreshedIndex >= 0) cursor = refreshedIndex;
                }
                nextDiscovery = began + Stopwatch.Frequency;
            }
            // Refresh passive poses between pool enumerations using the same
            // discovery slots. Render-tracked handles still get sampled first.
            if (IncludeNearbyVehicles && cursor == discovered.Length) cursor = 0;
            for (int n = 0; n < DiscoverySlots && cursor < discovered.Length; n++)
            {
                int h = discovered[cursor++]; if (h != 0 && !handles.Contains(h)) handles.Add(h);
            }
            if(trace!=null)trace.Mark(ObservationStage02B.HandleCandidates);
            var result = new List<GameplayVehicle>(maximum);
            var observed = new List<VehicleObservation>(maximum);
            var candidates = new List<Candidate>(maximum + DiscoverySlots);
            bool capturesPose=IncludeTransportObservations||IncludeRouteObservations;
            var nearby = IncludeNearbyVehicles ? new List<NearbyCandidate>(handles.Count) : null;
            for(int attempt=0;attempt<handles.Count;attempt++)
            {
                int handle=handles[attempt];
                if (now() - began > Stopwatch.Frequency / 100) {
                    if(routeRejections!=null)for(int missed=attempt;missed<handles.Count;missed++){
                        Tracked skipped;tracked.TryGetValue(handles[missed],out skipped);
                        NoteRoute(routeRejections,missed+1,skipped,"gap","sample-budget-not-attempted");
                    }
                    break;
                }
                Tracked originalTrack=null;
                if(routeRejections!=null)tracked.TryGetValue(handle,out originalTrack);
                try
                {
                    if(trace!=null)trace.Mark(ObservationStage02B.Other);long getterBegan=now();VehicleObservation o;try{o=source.ReadVehicle(handle);}finally{getterTicks+=now()-getterBegan;if(trace!=null)trace.Mark(ObservationStage02B.VehicleGetters);}count++;
                    if(o==null&&routeRejections!=null){
                        NoteRoute(routeRejections,attempt+1,originalTrack,"gap","vehicle-read-unavailable");continue;
                    }
                    if (o == null || o.Handle != handle || !o.Exists || o.Dead || o.Failure != null)
                    {
                        NoteRoute(routeRejections,attempt+1,originalTrack,"terminal",o==null?"vehicle-read-unavailable":
                            o.Handle!=handle?"vehicle-handle-mismatch":o.Failure??(o.Dead?"vehicle-dead":"vehicle-no-longer-present"));
                        Retire(handle);continue;
                    }
                    observed.Add(o);
                    string context = o.PlayerDriver ? "player" : "npc";
                    if(routeRejections!=null){
                        string conflict=originalTrack==null?null:originalTrack.Model!=o.Model?"vehicle-model-changed":
                            originalTrack.Context!=context?"vehicle-role-changed":originalTrack.Driver!=o.DriverHandle?"vehicle-driver-changed":null;
                        if(conflict!=null){NoteRoute(routeRejections,attempt+1,originalTrack,"terminal",conflict);Retire(handle);originalTrack=null;}
                        if(o.DriverHandle==0||o.Model==0){
                            NoteRoute(routeRejections,attempt+1,originalTrack,"terminal",o.DriverHandle==0?"vehicle-no-driver":"vehicle-model-unavailable");
                            Retire(handle);LastStatus="vehicle-observation-invalid";continue;
                        }
                        var reason=RoutePoseRejection(o,camera.Observed,now());
                        if(reason!=null){
                            NoteRoute(routeRejections,attempt+1,originalTrack,"gap",reason);
                            LastStatus="vehicle-observation-invalid";continue;
                        }
                        if(originalTrack!=null&&o.Observed<=originalTrack.LastSeen){
                            NoteRoute(routeRejections,attempt+1,originalTrack,"terminal","vehicle-time-not-increasing");
                            Retire(handle);LastStatus="vehicle-time-reversed";continue;
                        }
                        if(originalTrack!=null&&o.After>=originalTrack.RouteLeaseUntil){
                            NoteRoute(routeRejections,attempt+1,originalTrack,"terminal","source-lease-expired");
                            Retire(handle);originalTrack=null;
                        }
                    }else if (o.Before < 0 || o.After < o.Before || o.Observed != o.Before + (o.After - o.Before) / 2 ||
                        o.After - o.Before > Stopwatch.Frequency / 100 ||
                        Math.Abs((decimal)o.Observed - camera.Observed) > Stopwatch.Frequency / 20m || !ValidPose(o))
                    { LastStatus = "vehicle-observation-invalid"; continue; }
                    double distance = Distance(o.Position, camera.Position);
                    if (nearby != null && o.Model != 0 && distance <= 600)
                        nearby.Add(new NearbyCandidate { Distance = distance, Observation = o });
                    if (distance > 600 && !o.PlayerDriver) { NoteRoute(routeRejections,attempt+1,originalTrack,"terminal","vehicle-outside-sampling-scope");Retire(handle); continue; }
                    Tracked t;
                    bool existing = tracked.TryGetValue(handle, out t);
                    // Render banks and histories belong to one context. The
                    // transport-only experiment tracks attachment independently.
                    if (existing && routeRejections==null && (t.Model != o.Model || (!IncludeTransportObservations && t.Context != context) ||
                        o.Observed <= t.LastSeen || o.Observed - t.LastSeen > Stopwatch.Frequency / 4))
                    { Retire(handle); t = null; existing = false; }
                    if (t == null)
                    {
                        if (!allows(o.Model, context)) { NoteRoute(routeRejections,attempt+1,null,"terminal","model-context-outside-scope");continue; }
                        t = new Tracked { Id = "shvdne-" + (++instance), Model = o.Model, Context = context, Driver = o.DriverHandle };
                        if(routeRejections==null)tracked[handle] = t;
                    }
                    if (!allows(o.Model, t.Context)) { NoteRoute(routeRejections,attempt+1,originalTrack,"terminal","model-context-outside-scope");Retire(handle); continue; }
                    if(routeRejections!=null&&existing)t=t.Copy();
                    t.LastSeen = o.Observed;
                    var candidate = new Candidate { Handle = handle, Player = o.PlayerDriver, Existing = existing, Distance = distance,Driver=o.DriverHandle,Before=o.Before,
                        Proposed=routeRejections==null?null:t,Attempt=attempt+1 };
                    if(!qualifiedContinuity)candidates.Add(candidate);
                    // Retain the original synthesis history when its provider
                    // is missing. Only diagnostic transport tracks pose alone.
                    if(!capturesPose&&(!o.RpmRatio.HasValue||!Protocol.Finite(o.RpmRatio.Value)||o.RpmRatio<0||o.RpmRatio>1))
                    {MissingOperatingPoints++;LastStatus="vehicle-operating-point-unavailable";
                        NoteRoute(routeRejections,attempt+1,originalTrack,"gap","operating-point-unavailable");continue;}
                    if(qualifiedContinuity)candidates.Add(candidate);
                    if (t.Position != null && o.Observed <= t.Ticks) { Retire(handle); LastStatus = "vehicle-time-reversed"; continue; }
                    if (t.Position != null && (o.Observed - t.Ticks > Stopwatch.Frequency / 4 ||
                        Distance(t.Position, o.Position) > 100 * (o.Observed - t.Ticks) / (double)Stopwatch.Frequency + .5)) t.Generation++;
                    t.Position = (double[])o.Position.Clone(); t.Ticks = o.Observed;
                    if(capturesPose)candidate.Observation=new GameplayVehicleObservation02{Id=t.Id,Generation=t.Generation,Model=o.Model,Context=t.Context,ObservationTicks=o.Observed,Position=(double[])o.Position.Clone(),Velocity=(double[])o.Velocity.Clone(),Forward=(double[])o.Forward.Clone(),Up=(double[])o.Up.Clone(),Running=o.Running,Valid=true,RiderAttached=o.PlayerDriver,RiderViewAttached=o.PlayerDriver&&o.VehicleView,OperatingPoint=null,OperatingPointEvidence="unavailable"};
                    if (!o.RpmRatio.HasValue || !Protocol.Finite(o.RpmRatio.Value) || o.RpmRatio < 0 || o.RpmRatio > 1)
                    { MissingOperatingPoints++; LastStatus = "vehicle-operating-point-unavailable";
                        NoteRoute(routeRejections,attempt+1,originalTrack,"gap","operating-point-unavailable");continue; }
                    candidate.Wire = new GameplayVehicle { Id = t.Id, Generation = t.Generation, Model = o.Model, Context = t.Context,
                        ObservationTicks = o.Observed, Position = (double[])o.Position.Clone(), Velocity = (double[])o.Velocity.Clone(),
                        Forward = (double[])o.Forward.Clone(), Up = (double[])o.Up.Clone(), Running = o.Running,
                        OperatingPoint = o.RpmRatio.Value, SourceOperatingEvidence=o.OperatingPointEvidence,
                        Valid = true, RiderAttached = o.PlayerDriver,
                        RiderViewAttached = o.PlayerDriver && o.VehicleView };
                }
                catch (ThreadAbortException) { throw; }
                catch (Exception) { GetterFailures++;if(routeRejections==null)Retire(handle);else NoteRoute(routeRejections,attempt+1,originalTrack,"gap","vehicle-getter-failed");LastStatus = "vehicle-getter-failed"; }
                finally{if(trace!=null)trace.Mark(ObservationStage02B.SourceBookkeeping);}
            }
            // Admit newly discovered nearby NPCs even when the fleet is full.
            // Existing lifetimes receive the same 1.3 distance hysteresis as the
            // RPH path. Full integer handle breaks ties deterministically.
            if(trace!=null)trace.Mark(ObservationStage02B.Other);
            candidates.Sort(delegate(Candidate a, Candidate b) {
                int p = b.Player.CompareTo(a.Player); if (p != 0) return p;
                int d = (a.Distance / (a.Existing ? 1.3 : 1)).CompareTo(b.Distance / (b.Existing ? 1.3 : 1));
                return d != 0 ? d : a.Handle.CompareTo(b.Handle);
            });
            var diagnostic=capturesPose?new List<GameplayVehicleObservation02>(maximum):null;
            var admitted = new HashSet<int>();
            long earliest=camera.Before;
            for (int i = 0; i < candidates.Count && i < maximum; i++)
            {
                var c=candidates[i];
                admitted.Add(c.Handle);
                if(diagnostic!=null&&c.Observation!=null){diagnostic.Add(c.Observation);earliest=Math.Min(earliest,c.Before);}
                if(c.Wire!=null){result.Add(c.Wire);if(qualifiedContinuity)earliest=Math.Min(earliest,c.Before);}
            }
            if(routeRejections==null)foreach (int h in new List<int>(tracked.Keys)) if (!admitted.Contains(h)) Retire(h);
            var nearbySnapshots = CopyNearest(nearby);
            LastObservations = observed.ToArray();if(trace!=null)trace.Mark(ObservationStage02B.SortingAdmission);
            double elapsed = (now() - began) * 1000d / Stopwatch.Frequency;
            MaximumObservationMs = Math.Max(MaximumObservationMs, elapsed);
            if (elapsed > 10) { OverBudget++; result.Clear();if(diagnostic!=null)diagnostic.Clear(); LastStatus = "vehicle-batch-over-budget"; }
            bool lostReceiver=!decision.Listener.Valid||decision.Listener.Paused;
            if(routeRejections!=null&&(elapsed>10||lostReceiver)){
                foreach(var candidate in candidates){
                    Tracked old;
                    tracked.TryGetValue(candidate.Handle,out old);
                    NoteRoute(routeRejections,candidate.Attempt,old,lostReceiver?"terminal":"gap",
                        lostReceiver?"listener-unavailable":"batch-budget-withheld");
                }
                if(lostReceiver){Retirements+=tracked.Count;tracked.Clear();}
                result.Clear();if(diagnostic!=null)diagnostic.Clear();earliest=decision.Listener.ObservationTicks;
                ExpireRouteTracks(now(),routeRejections);
            }
            if(trace!=null)trace.Mark(ObservationStage02B.Other);
            var frame = new GameplayFrame { Session = session, Listener = decision.Listener, Vehicles = result.ToArray(),
                VehicleObservations02=diagnostic==null?null:diagnostic.ToArray(),
                ValidThroughTicks=qualifiedContinuity?earliest+Stopwatch.Frequency/4:0,WorldPreparationStartedUtc = WorldPreparationStartedUtc,
                WorldPreparationManifestSha256 = WorldPreparationManifestSha256,WorldPreparationCatalogueSha256 = WorldPreparationCatalogueSha256,
                WorldPreparationRevision = WorldPreparationRevision,
                CameraInterior01 = interior, CameraInteriorReadback = raw };
            if(trace!=null)trace.Mark(ObservationStage02B.FrameConstruction);
            try{GameplayWire.Validate(frame,session);}finally{if(trace!=null)trace.Mark(ObservationStage02B.WireValidation);}
            if(routeRejections!=null&&!lostReceiver&&elapsed<=10){
                for(int i=0;i<candidates.Count&&i<maximum;i++){
                    var candidate=candidates[i];
                    if(candidate.Observation==null&&candidate.Wire==null)continue;
                    candidate.Proposed.RouteLeaseUntil=frame.ValidThroughTicks;
                    tracked[candidate.Handle]=candidate.Proposed;
                }
                for(int i=maximum;i<candidates.Count;i++){
                    var candidate=candidates[i];
                    Tracked old;
                    tracked.TryGetValue(candidate.Handle,out old);
                    NoteRoute(routeRejections,candidate.Attempt,old,"terminal","capture-capacity");
                    Retire(candidate.Handle);
                }
                if(tracked.Count>maximum)foreach(int handle in new List<int>(tracked.Keys)){
                    if(tracked.Count<=maximum)break;
                    if(admitted.Contains(handle))continue;
                    NoteRoute(routeRejections,0,tracked[handle],"terminal","capture-capacity");
                    Retire(handle);
                }
                ExpireRouteTracks(now(),routeRejections);
            }
            if(IncludeOperatingFeed&&elapsed<=10&&frame.Listener.Valid&&!frame.Listener.Paused){
                operatingParent=frame;
                for(int i=0;i<candidates.Count&&i<maximum;i++){
                    var c=candidates[i];if(c.Wire==null||c.Wire.Model!=0xf9300cc5u||c.Driver==0)continue;
                    int role=c.Player?0:1;if(operatingTargets[role]==null)operatingTargets[role]=c;
                }
            }
            if (elapsed <= 10) LastNearbyVehicles = nearbySnapshots;
            returned=true;return frame;
            }catch(ThreadAbortException){traceException="ThreadAbortException";throw;}catch(Exception e){traceException=e.GetType().Name;throw;}finally{if(routeRejections!=null&&routeRejections.Count>0)LastRouteRejections=routeRejections.ToArray();long elapsed=now()-began;Timing.VehicleGetters.Add(ObservationTiming02.Ms(getterTicks));Timing.Conversion.Add(ObservationTiming02.Ms(Math.Max(0,elapsed-cameraTicks-enumerationTicks-getterTicks)));long ended=Timing.FinishBatch(began,count,allocation);if(trace!=null)trace.Complete(ended,LastStatus,returned,traceException);}
        }
    }
}
