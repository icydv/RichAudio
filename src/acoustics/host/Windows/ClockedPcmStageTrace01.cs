using System;
using System.Collections.Generic;
using System.Globalization;

namespace RichAudio.Beacon.Windows
{
    // Authored clocked runs only. The main delivery trace can wrap without
    // losing these fixed windows. Each PCM lane has one writer.
    internal sealed class ClockedPcmStageTrace01
    {
        internal const string EnvironmentName = "RICHAUDIO_CLOCKED_PCM_STAGE_TRACE01";
        const int FirstFocusedBlock = 336, LastFocusedBlock = 384, BlockFrames = 512;
        const int FocusedBlocks = LastFocusedBlock - FirstFocusedBlock + 2;
        const int RoundingTicks = 1;
        static readonly int[] ClockBlocks = { 0, 32, 128, 256, 336, 352, 368, 384 };
        readonly string session, pidText;
        readonly int producerPid;
        readonly long qpcFrequency;
        readonly object clockGate = new object();
        readonly ClockSample[] clocks = new ClockSample[ClockBlocks.Length];
        readonly Admission[] admissions = new Admission[FocusedBlocks];
        // Each 512-frame packet can overlap at most three 480-frame callbacks.
        readonly SinkSpan[] sink = new SinkSpan[FocusedBlocks * 3];
        int nextClock, rejectedClockRows, sinkCount, sinkSpansOmitted;

        struct ClockSample
        {
            internal long CreditId, TargetBlock, FirstGrantedBlock, BeforeQpc, AfterQpc, MappedQpc;
            internal int GrantedBlocks;
            internal string Nanoseconds;
        }

        public struct Admission
        {
            public long block, readStartedQpc, headerReadQpc, payloadReadQpc, admittedQpc;
            public int bufferedFrames;
        }

        public struct SinkSpan
        {
            public long block, callback, callbackStartQpc, callbackEndQpc;
            public long producerStartFrame, producerEndFrameExclusive, sinkStartFrame, sinkEndFrameExclusive;
        }

        internal ClockedPcmStageTrace01(string session, int producerPid, long qpcFrequency)
        {
            this.session = session;
            this.producerPid = producerPid;
            this.qpcFrequency = qpcFrequency;
            pidText = producerPid.ToString(CultureInfo.InvariantCulture);
        }

        internal static bool Enabled(string mode, bool discard, string fleet, string stages)
        {
            return mode == "--gameplay-fixture" && discard && fleet == "1" && stages == "1";
        }

        internal int BeforeCredit(long firstBlock, int count, long creditId, long beforeSendQpc)
        {
            if (firstBlock < 0 || count <= 0 || creditId <= 0 || beforeSendQpc <= 0) return 0;
            // Token 1 uses the first available credit after worker readiness,
            // rather than timing an echo through the producer's cold startup.
            if (nextClock > 0)
            {
                while (nextClock < ClockBlocks.Length && ClockBlocks[nextClock] < firstBlock) nextClock++;
                if (nextClock == ClockBlocks.Length || ClockBlocks[nextClock] - firstBlock >= count) return 0;
            }
            int index = nextClock++;
            lock (clockGate) clocks[index] = new ClockSample { CreditId=creditId, BeforeQpc=beforeSendQpc,
                TargetBlock=index==0?firstBlock:ClockBlocks[index], FirstGrantedBlock=firstBlock, GrantedBlocks=count };
            return index + 1;
        }

        internal bool AcceptClockLine(string line, long afterReadQpc)
        {
            bool accepted = TryAcceptClockLine(line, afterReadQpc);
            if (!accepted) rejectedClockRows++;
            return accepted;
        }

        bool TryAcceptClockLine(string line, long afterReadQpc)
        {
            if (line == null || line.Length > 128 || qpcFrequency <= 0 || qpcFrequency > 1000000000L) return false;
            var parts = line.Split('|');
            int token;
            ulong ns;
            if (parts.Length != 5 || parts[0] != "clock01" || parts[1].Length != 1 ||
                !Int32.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out token) ||
                token < 1 || token > clocks.Length || parts[2] != pidText || parts[4] != session ||
                !UInt64.TryParse(parts[3], NumberStyles.None, CultureInfo.InvariantCulture, out ns)) return false;

            // Windows libuv scales the absolute QueryPerformanceCounter value
            // to nanoseconds. Invert that scale without fitting an offset.
            decimal rawQpc = ns * (qpcFrequency / 1000000000m);
            if (rawQpc < 1 || rawQpc >= Int64.MaxValue) return false;
            long mapped = (long)Decimal.Round(rawQpc, MidpointRounding.AwayFromZero);
            lock (clockGate)
            {
                var row = clocks[token - 1];
                if (row.BeforeQpc <= 0 || row.AfterQpc != 0 || afterReadQpc < row.BeforeQpc ||
                    afterReadQpc - row.BeforeQpc > qpcFrequency / 4 ||
                    mapped < row.BeforeQpc - RoundingTicks ||
                    (mapped > afterReadQpc && mapped - afterReadQpc > RoundingTicks)) return false;
                row.AfterQpc = afterReadQpc;
                row.MappedQpc = mapped;
                row.Nanoseconds = parts[3];
                clocks[token - 1] = row;
                return true;
            }
        }

        internal void RecordAdmission(uint block, long began, long header, long payload, long admit, int depth)
        {
            int index = block == 0 ? 0 : block >= FirstFocusedBlock && block <= LastFocusedBlock ? (int)block - FirstFocusedBlock + 1 : -1;
            if (index < 0) return;
            admissions[index] = new Admission { block=block, readStartedQpc=began, headerReadQpc=header,
                payloadReadQpc=payload, admittedQpc=admit, bufferedFrames=depth };
        }

        internal void RecordSink(long callback, long startQpc, long endQpc, long firstSink, long firstProducer, int requested, int supplied, long firstUnderflowFrame)
        {
            if (supplied <= 0 || supplied > requested || firstSink < 0 || firstProducer < 0) return;
            long exact = firstUnderflowFrame < 0 ? supplied : Math.Min(supplied, firstUnderflowFrame - firstSink);
            if (exact <= 0) return;
            long end = firstProducer + exact;
            if (firstProducer < BlockFrames)
                AddSpan(callback, startQpc, endQpc, firstSink, firstProducer, firstProducer, Math.Min(end, BlockFrames));
            long focusedEnd = Math.Min(end, (LastFocusedBlock + 1L) * BlockFrames);
            for (long at = Math.Max(firstProducer, FirstFocusedBlock * (long)BlockFrames); at < focusedEnd;)
            {
                long through = Math.Min(focusedEnd, (at / BlockFrames + 1) * BlockFrames);
                AddSpan(callback, startQpc, endQpc, firstSink, firstProducer, at, through);
                at = through;
            }
        }

        void AddSpan(long callback, long startQpc, long endQpc, long firstSink, long firstProducer, long from, long through)
        {
            if (sinkCount == sink.Length) { sinkSpansOmitted++; return; }
            sink[sinkCount++] = new SinkSpan { block=from/BlockFrames, callback=callback,
                callbackStartQpc=startQpc, callbackEndQpc=endQpc, producerStartFrame=from, producerEndFrameExclusive=through,
                sinkStartFrame=firstSink+(from-firstProducer), sinkEndFrameExclusive=firstSink+(through-firstProducer) };
        }

        // Called after the writer, diagnostic reader, PCM reader and sink join.
        internal object Snapshot(long firstUnderflowFrame)
        {
            var clockRequests = new List<object>(clocks.Length);
            var clockSamples = new List<object>(clocks.Length);
            bool acceptedFocus = false;
            for (int i = 0; i < clocks.Length; i++)
            {
                var row = clocks[i];
                if (row.BeforeQpc <= 0) continue;
                clockRequests.Add(new { token=i+1, creditId=row.CreditId, targetBlock=row.TargetBlock,
                    firstGrantedBlock=row.FirstGrantedBlock, grantedBlocks=row.GrantedBlocks, beforeSendQpc=row.BeforeQpc });
                if (row.AfterQpc == 0) continue;
                acceptedFocus |= ClockBlocks[i] >= FirstFocusedBlock;
                clockSamples.Add(new { token=i+1, creditId=row.CreditId, targetBlock=row.TargetBlock, beforeSendQpc=row.BeforeQpc,
                    afterReadQpc=row.AfterQpc, nodeHrtimeNs=row.Nanoseconds, mappedQpc=row.MappedQpc });
            }
            var pcmAdmissions = new List<Admission>(admissions.Length);
            foreach (var row in admissions) if (row.admittedQpc != 0) pcmAdmissions.Add(row);
            var sinkSpans = new SinkSpan[sinkCount];
            Array.Copy(sink, sinkSpans, sinkCount);
            return new { schema=1, session, producerPid, qpcFrequency, clockRequests, clockSamples, rejectedClockRows,
                alignmentQualified=clocks[0].AfterQpc!=0&&clocks[0].FirstGrantedBlock<ClockBlocks[1]&&acceptedFocus,
                roundingToleranceQpcTicks=RoundingTicks, maximumReplyAgeQpcTicks=qpcFrequency/4,
                clockScope="Windows libuv hrtime scaled directly to host QPC. Brackets include pipe and scheduler delay; cross-process ordering within the rounding allowance is uncertain.",
                firstFocusedBlock=FirstFocusedBlock, lastFocusedBlock=LastFocusedBlock, pcmAdmissions, sinkSpans, sinkSpansOmitted, firstUnderflowFrame,
                sinkScope="Exact supplied spans in the authored discard sink, through the first missing frame only. Callback times bound delivery, not speaker playback." };
        }
    }
}
