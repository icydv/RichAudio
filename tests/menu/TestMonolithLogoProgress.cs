using System;
using System.Linq;
using System.Runtime.InteropServices;
using RichAudio.Settings.InGame;
using RichAudio.Settings.Monolith;

internal static class TestMonolithLogoProgress
{
    private const int FrameWidth = 1600, FrameHeight = 1000;
    private const int Left = 420, Top = 400, Width = 600, Height = 84, Midpoint = Left + Width / 2;

    public static int Main(string[] args)
    {
        MonolithDependencies.Initialize(args[0]);
        try
        {
            using (var renderer = new MonolithRenderer())
            {
                byte[] empty = Draw(renderer, 0, true, 0), normal = Draw(renderer, null, true, 0, logo: true);
                byte[] half = Draw(renderer, .5, true, 0), completed = Draw(renderer, 1, false, 1);
                Need(completed.SequenceEqual(normal), "Completed fill is the original logo");
                Need(half.SequenceEqual(Draw(renderer, .5, true, .75)), "Reduced motion ignores the animation clock");
                Need(empty.SequenceEqual(Draw(renderer, null, true, .75)), "Indeterminate reduced motion shows no filled progress");
                Need(empty.SequenceEqual(Draw(renderer, double.NaN, true, .75)), "Invalid measurements cannot turn into a full logo");
                // Compositing the sampled logo through a mask can round its
                // antialiased edge ink. The untouched region remains exact.
                Need(EqualRegion(half, normal, Left, Midpoint, tolerance: 8) && EqualRegion(half, empty, Midpoint, Left + Width),
                    "Reduced motion fills exactly the measured left half");
                Need(!EqualRegion(half, empty, Left, Midpoint) && !EqualRegion(half, normal, Midpoint, Left + Width),
                    "The authored mask contains visible ink on each side of the test boundary");

                byte[] start = Draw(renderer, .5, false, 0), early = Draw(renderer, .5, false, .3), late = Draw(renderer, .5, false, .55);
                Need(EqualRegion(early, empty, Midpoint, Left + Width) && EqualRegion(late, empty, Midpoint, Left + Width),
                    "Animation stays inside the measured filled interval");
                double first = ChangedInkCenter(start, early, Left, Midpoint), second = ChangedInkCenter(start, late, Left, Midpoint);
                Need(first > Left && second > first + 12, "The highlight advances from left to right");
                Need(HighestLift(start, early, Left + 12, Left + 70) >= 4, "The early slices lift above their resting pixels");
                Need(HighestLift(start, late, Left + 12, Left + 70) <= 1, "The early slices settle as the wave moves away");
                Need(HighestLift(start, late, Left + 140, Left + 200) >= 4, "Later slices lift as the wave passes them");
                Need(!Draw(renderer, null, false, .4).SequenceEqual(empty), "Indeterminate motion shows activity");
                Console.WriteLine("PASS original logo, static reduced-motion fill, bounded successive rise and settle, indeterminate activity");
            }
            return 0;
        }
        finally { MonolithDependencies.Shutdown(); }
    }

    private static byte[] Draw(MonolithRenderer renderer, double? progress, bool reduced, double seconds, bool logo = false)
    {
        var command = new DrawCommand(logo ? DrawCommandKind.Logo : DrawCommandKind.LogoProgress,
            Left, Top, Width, Height, -1, progress: progress, reducedMotion: reduced, animationSeconds: seconds);
        renderer.Draw(new MenuFrame(new[] { command }, new HitRegion[0], true, FrameWidth, FrameHeight));
        var bytes = new byte[renderer.Stride * FrameHeight];
        Marshal.Copy(renderer.Pixels, bytes, 0, bytes.Length);
        return bytes;
    }

    private static bool EqualRegion(byte[] a, byte[] b, int left, int right, int tolerance = 0)
    {
        for (int y = Top - 16; y < Top + Height; y++)
            for (int x = left; x < right; x++)
                for (int c = 0; c < 4; c++)
                {
                    int at = (y * FrameWidth + x) * 4 + c;
                    if (Math.Abs(a[at] - b[at]) > tolerance) return false;
                }
        return true;
    }

    private static double ChangedInkCenter(byte[] baseline, byte[] sample, int left, int right)
    {
        double total = 0, weight = 0;
        for (int y = Top; y < Top + Height; y++)
            for (int x = left; x < right; x++)
            {
                int offset = (y * FrameWidth + x) * 4;
                int delta = Math.Abs(sample[offset + 2] - baseline[offset + 2]);
                total += x * delta;
                weight += delta;
            }
        return weight > 0 ? total / weight : double.NaN;
    }

    private static int HighestLift(byte[] resting, byte[] sample, int left, int right)
    {
        int highest = 0;
        for (int x = left; x < right; x++)
        {
            int baseline = FirstInkRow(resting, x), moving = FirstInkRow(sample, x);
            if (baseline >= 0 && moving >= 0) highest = Math.Max(highest, baseline - moving);
        }
        return highest;
    }

    private static int FirstInkRow(byte[] pixels, int x)
    {
        // The settled panel is dark. This threshold selects visibly filled ink
        // and keeps minor antialiasing changes from counting as vertical lift.
        for (int y = Top - 16; y < Top + Height; y++)
            if (pixels[(y * FrameWidth + x) * 4 + 2] >= 160) return y;
        return -1;
    }

    private static void Need(bool condition, string message)
    { if (!condition) throw new InvalidOperationException(message); }
}
