#if MONOLITH_RENDERER
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using RichAudio.Settings.InGame;
using RichAudio.Settings.Monolith;

namespace RichAudio.Integration.Shvdne
{
    // The window belongs to the desktop compositor. Its client coordinates
    // coincide with GTA in windowed or borderless mode. Exclusive fullscreen
    // does not expose this overlay through GTA's swap chain.
    internal sealed class MonolithDesktopPresenter : IMonolithPresenter, IDisposable
    {
        private sealed class Viewport
        {
            internal readonly IntPtr Window;
            internal readonly int X, Y, Width, Height;

            internal Viewport(IntPtr window, int x, int y, int width, int height)
            { Window = window; X = x; Y = y; Width = width; Height = height; }

            internal bool Same(Viewport other)
            {
                return other != null && Window == other.Window && X == other.X && Y == other.Y &&
                    Width == other.Width && Height == other.Height;
            }
        }

        private sealed class Submission
        {
            internal readonly MenuFrame Frame;
            internal readonly Viewport Target;
            internal readonly int Epoch;
            internal readonly byte Dimmer;

            internal Submission(MenuFrame frame, Viewport target, int epoch, byte dimmer)
            { Frame = frame; Target = target; Epoch = epoch; Dimmer = dimmer; }

            internal bool SamePixels(Submission other)
            {
                if (other == null || Target != other.Target || Epoch != other.Epoch || Dimmer != other.Dimmer ||
                    !Object.ReferenceEquals(Frame.Commands, other.Frame.Commands)) return false;
                var a = Frame.Motion;
                var b = other.Frame.Motion;
                if (a == null || b == null) return a == b;
                return Math.Min(MonolithGeometry.SettledAt, a.Elapsed) == Math.Min(MonolithGeometry.SettledAt, b.Elapsed) &&
                    a.CursorVisible == b.CursorVisible && (!a.CursorVisible || a.CursorX == b.CursorX && a.CursorY == b.CursorY);
            }
        }

        // The script callback only exchanges immutable references. The UI
        // thread owns the renderer, message pump, surface and window handles.
        private Viewport viewport;
        private Submission pending;
        private int epoch, stopping, ready;

#if MONOLITH_SPLIT
        internal static IMonolithPresenter Create() { return new MonolithDesktopPresenter(); }
#endif

        internal MonolithDesktopPresenter()
        {
            var thread = new Thread(Run) { IsBackground = true, Name = "RichAudio Monolith desktop" };
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
        }

        public bool Ready { get { return Volatile.Read(ref ready) != 0 && Volatile.Read(ref stopping) == 0; } }

        public bool TryGetViewport(out int width, out int height)
        {
            var current = Volatile.Read(ref viewport);
            if (!Ready || current == null) { width = height = 0; return false; }
            width = current.Width;
            height = current.Height;
            return true;
        }

        public bool Submit(MenuFrame frame, int width, int height, byte dimmerAlpha)
        {
            int generation = Volatile.Read(ref epoch);
            var current = Volatile.Read(ref viewport);
            if (!Ready || current == null || frame == null || !frame.Monolith ||
                width != current.Width || height != current.Height || frame.Width != width || frame.Height != height)
                return false;
            Interlocked.Exchange(ref pending, new Submission(frame, current, generation, dimmerAlpha));
            return true;
        }

        public void Hide()
        {
            Interlocked.Increment(ref epoch);
            Interlocked.Exchange(ref pending, null);
        }

        public void Abort()
        {
            if (Interlocked.Exchange(ref stopping, 1) != 0) return;
            Hide();
            Volatile.Write(ref viewport, null);
        }

        public void Dispose() { Abort(); }

        private void Run()
        {
            IntPtr priorDpi = IntPtr.Zero;
            Popup popup = null;
            Surface surface = null;
            try
            {
                if (Volatile.Read(ref stopping) != 0) return;
                // Keep Win32 screen and client coordinates in physical pixels
                // without changing GTA's process-wide DPI configuration.
                priorDpi = SetThreadDpiAwarenessContext(new IntPtr(-4)); // per-monitor v2
                if (priorDpi == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
                using (var game = Process.GetCurrentProcess())
                using (var renderer = new MonolithRenderer())
                using (var loop = new ApplicationContext())
                using (var timer = new System.Windows.Forms.Timer { Interval = 16 })
                {
                    IntPtr gameWindow = IntPtr.Zero;
                    Submission displayed = null;
                    timer.Tick += delegate
                    {
                        try
                        {
                            if (Volatile.Read(ref stopping) != 0) { loop.ExitThread(); return; }
                            if (gameWindow == IntPtr.Zero || !IsWindow(gameWindow) || !IsWindowVisible(gameWindow))
                            {
                                if (popup != null) { popup.Dispose(); popup = null; }
                                game.Refresh();
                                gameWindow = game.MainWindowHandle;
                            }

                            var old = Volatile.Read(ref viewport);
                            var current = ReadViewport(gameWindow, (uint)game.Id);
                            if (current == null)
                            {
                                Volatile.Write(ref viewport, null);
                                Interlocked.Exchange(ref pending, null);
                                if (popup != null) popup.Hide();
                                if (surface != null) { surface.Dispose(); surface = null; }
                                displayed = null;
                                return;
                            }
                            if (popup == null) popup = new Popup(gameWindow);
                            if (!current.Same(old))
                            {
                                popup.Hide();
                                displayed = null;
                                Volatile.Write(ref viewport, current);
                            }
                            else current = old;

                            int generation = Volatile.Read(ref epoch);
                            if (displayed != null && displayed.Epoch != generation)
                            {
                                popup.Hide();
                                displayed = null;
                            }
                            var next = Interlocked.Exchange(ref pending, null);
                            if (next == null || next.Target != current || next.Epoch != generation || next.SamePixels(displayed)) return;

                            if (surface == null || surface.Width != current.Width || surface.Height != current.Height)
                            {
                                if (surface != null) { surface.Dispose(); surface = null; }
                                surface = new Surface(current.Width, current.Height);
                            }
                            renderer.Draw(next.Frame);
                            surface.Copy(renderer, next.Dimmer);
                            // Resize, foreground loss and a close gesture may
                            // occur while Skia is drawing the opening shutters.
                            if (Volatile.Read(ref stopping) != 0 || Volatile.Read(ref epoch) != generation ||
                                !current.Same(ReadViewport(gameWindow, (uint)game.Id)))
                            {
                                popup.Hide();
                                displayed = null;
                                return;
                            }
                            popup.Present(surface, current);
                            displayed = next;
                        }
                        catch (Exception error)
                        {
                            Trace.TraceWarning("RichAudio Monolith presenter stopped: " + error.GetType().Name);
                            loop.ExitThread();
                        }
                    };
                    Volatile.Write(ref ready, 1);
                    timer.Start();
                    Application.Run(loop);
                }
            }
            catch (Exception error)
            { Trace.TraceWarning("RichAudio Monolith presenter unavailable: " + error.GetType().Name); }
            finally
            {
                Abort();
                Volatile.Write(ref ready, 0);
                if (popup != null) popup.Dispose();
                if (surface != null) surface.Dispose();
                if (priorDpi != IntPtr.Zero) SetThreadDpiAwarenessContext(priorDpi);
            }
        }

        private static Viewport ReadViewport(IntPtr gameWindow, uint gamePid)
        {
            if (gameWindow == IntPtr.Zero || GetForegroundWindow() != gameWindow ||
                !IsWindowVisible(gameWindow) || IsIconic(gameWindow) || GetWindow(gameWindow, 4) != IntPtr.Zero)
                return null;
            uint owner;
            if (GetWindowThreadProcessId(gameWindow, out owner) == 0 || owner != gamePid) return null;
            Rect client;
            Point origin = new Point();
            if (!GetClientRect(gameWindow, out client) || !ClientToScreen(gameWindow, ref origin)) return null;
            int width = client.Right - client.Left, height = client.Bottom - client.Top;
            if (width < 640 || height < 360 || width > 7680 || height > 4320) return null;
            return new Viewport(gameWindow, origin.X, origin.Y, width, height);
        }

        internal static void CopyPixels(IntPtr source, int sourceStride, IntPtr destination,
            int height, byte[] row, byte dimmer)
        {
            for (int y = 0; y < height; y++)
            {
                Marshal.Copy(IntPtr.Add(source, y * sourceStride), row, 0, row.Length);
                // Source-over premultiplied Monolith pixels over a black
                // dimmer leaves the BGR channels intact and only adds alpha.
                if (dimmer != 0)
                    for (int alpha = 3; alpha < row.Length; alpha += 4)
                        row[alpha] += (byte)((dimmer * (255 - row[alpha]) + 127) / 255);
                Marshal.Copy(row, 0, IntPtr.Add(destination, y * row.Length), row.Length);
            }
        }

        private sealed class Popup : NativeWindow, IDisposable
        {
            private bool shown;
            internal Popup(IntPtr owner)
            {
                const int layered = 0x00080000, clickThrough = 0x00000020,
                    noActivate = 0x08000000, toolWindow = 0x00000080;
                CreateHandle(new CreateParams { Parent = owner, Style = unchecked((int)0x80000000),
                    ExStyle = layered | clickThrough | noActivate | toolWindow });
            }

            internal void Present(Surface surface, Viewport viewport)
            {
                var at = new Point { X = viewport.X, Y = viewport.Y };
                var size = new Size { Width = viewport.Width, Height = viewport.Height };
                var source = new Point();
                var blend = new Blend { ConstantAlpha = 255, AlphaFormat = 1 };
                if (!UpdateLayeredWindow(Handle, IntPtr.Zero, ref at, ref size, surface.Dc, ref source, 0, ref blend, 2))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                if (!shown)
                {
                    const uint noSize = 0x0001, noMove = 0x0002, noActivate = 0x0010, show = 0x0040, noOwnerZOrder = 0x0200;
                    if (!SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, noSize | noMove | noActivate | show | noOwnerZOrder))
                        throw new Win32Exception(Marshal.GetLastWin32Error());
                    shown = true;
                }
            }

            internal void Hide()
            {
                if (!shown) return;
                ShowWindow(Handle, 0);
                shown = false;
            }

            protected override void WndProc(ref Message message)
            {
                if (message.Msg == 0x0084) { message.Result = new IntPtr(-1); return; } // HTTRANSPARENT
                if (message.Msg == 0x0021) { message.Result = new IntPtr(3); return; } // MA_NOACTIVATE
                base.WndProc(ref message);
            }

            public void Dispose()
            {
                Hide();
                if (Handle != IntPtr.Zero) DestroyHandle();
            }
        }

        private sealed class Surface : IDisposable
        {
            internal readonly int Width, Height;
            internal readonly IntPtr Dc;
            private readonly byte[] row;
            private IntPtr bitmap, previous, pixels;

            internal Surface(int width, int height)
            {
                Width = width;
                Height = height;
                row = new byte[width * 4];
                Dc = CreateCompatibleDC(IntPtr.Zero);
                if (Dc == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
                try
                {
                    var info = new BitmapInfo { HeaderSize = 40, Width = width, Height = -height, Planes = 1, BitsPerPixel = 32 };
                    bitmap = CreateDIBSection(Dc, ref info, 0, out pixels, IntPtr.Zero, 0);
                    if (bitmap == IntPtr.Zero || pixels == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
                    previous = SelectObject(Dc, bitmap);
                    if (previous == IntPtr.Zero || previous == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error());
                }
                catch { Dispose(); throw; }
            }

            internal void Copy(MonolithRenderer renderer, byte dimmer)
            { CopyPixels(renderer.Pixels, renderer.Stride, pixels, Height, row, dimmer); }

            public void Dispose()
            {
                if (previous != IntPtr.Zero && previous != new IntPtr(-1)) SelectObject(Dc, previous);
                if (bitmap != IntPtr.Zero) DeleteObject(bitmap);
                DeleteDC(Dc);
            }
        }

        [StructLayout(LayoutKind.Sequential)] private struct Rect { internal int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)] private struct Point { internal int X, Y; }
        [StructLayout(LayoutKind.Sequential)] private struct Size { internal int Width, Height; }
        [StructLayout(LayoutKind.Sequential)] private struct Blend { internal byte Operation, Flags, ConstantAlpha, AlphaFormat; }
        [StructLayout(LayoutKind.Sequential)] private struct BitmapInfo
        {
            internal uint HeaderSize;
            internal int Width, Height;
            internal ushort Planes, BitsPerPixel;
            internal uint Compression, ImageSize;
            internal int XPelsPerMeter, YPelsPerMeter;
            internal uint ColorsUsed, ColorsImportant, FirstColor;
        }

        [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr window);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint command);
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
        [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr window, out Rect rect);
        [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr window, ref Point point);
        [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr window, int command);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool SetWindowPos(IntPtr window, IntPtr after,
            int x, int y, int width, int height, uint flags);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool UpdateLayeredWindow(IntPtr window,
            IntPtr destinationDc, ref Point destination, ref Size size, IntPtr sourceDc, ref Point source, uint colorKey,
            ref Blend blend, uint flags);
        [DllImport("gdi32.dll", SetLastError = true)] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll", SetLastError = true)] private static extern IntPtr CreateDIBSection(IntPtr dc,
            ref BitmapInfo info, uint usage, out IntPtr bits, IntPtr section, uint offset);
        [DllImport("gdi32.dll", SetLastError = true)] private static extern IntPtr SelectObject(IntPtr dc, IntPtr value);
        [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr value);
        [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
    }
}
#endif
