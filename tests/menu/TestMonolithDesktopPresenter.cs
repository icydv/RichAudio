using System;
using System.Linq;
using System.Runtime.InteropServices;
using RichAudio.Integration.Shvdne;

internal static class TestMonolithDesktopPresenter
{
    public static int Main()
    {
        // Two authored rows with source padding. The destination has the
        // contiguous 32-bit row layout used by the layered popup.
        byte[] source = { 0, 0, 0, 0, 12, 24, 48, 255, 99, 99, 99, 99,
            9, 18, 33, 128, 16, 24, 32, 64, 88, 88, 88, 88 };
        byte[] expected = { 0, 0, 0, 46, 12, 24, 48, 255,
            9, 18, 33, 151, 16, 24, 32, 98 };
        byte[] unchanged = { 0, 0, 0, 0, 12, 24, 48, 255,
            9, 18, 33, 128, 16, 24, 32, 64 };
        IntPtr input = Marshal.AllocHGlobal(source.Length), output = Marshal.AllocHGlobal(expected.Length);
        try
        {
            Marshal.Copy(source, 0, input, source.Length);
            byte[] row = new byte[8], actual = new byte[expected.Length];
            MonolithDesktopPresenter.CopyPixels(input, 12, output, 2, row, 46);
            Marshal.Copy(output, actual, 0, actual.Length);
            if (!actual.SequenceEqual(expected)) throw new InvalidOperationException("Original BGRA and premultiplied dimmer composition differ");
            MonolithDesktopPresenter.CopyPixels(input, 12, output, 2, row, 0);
            Marshal.Copy(output, actual, 0, actual.Length);
            if (!actual.SequenceEqual(unchanged)) throw new InvalidOperationException("Transparent presentation must preserve exact source pixels");
            Console.WriteLine("PASS original BGRA channels, padded source stride and alpha composition; no window created");
            return 0;
        }
        finally { Marshal.FreeHGlobal(output); Marshal.FreeHGlobal(input); }
    }
}
