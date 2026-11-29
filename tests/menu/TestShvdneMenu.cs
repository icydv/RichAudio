using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using GTA.Native;
using RichAudio.Beacon.Windows;
using RichAudio.Integration.Shvdne;
using RichAudio.Settings.InGame;

// Drive the real menu and preference worker with authored GTA input and draw calls.
namespace GTA
{
    public static class Game
    {
        public static readonly HashSet<Keys> KeysHeld = new HashSet<Keys>();
        public static bool IsPaused;
        public static bool IsKeyPressed(Keys key) { return KeysHeld.Contains(key); }
    }
}

namespace GTA.UI
{
    public static class Screen
    {
        public static Size Resolution = new Size(1920, 1080);
    }
}

namespace GTA.Native
{
    public enum Hash : ulong
    {
        IS_DISABLED_CONTROL_PRESSED, GET_DISABLED_CONTROL_NORMAL, IS_CONTROL_ENABLED, IS_USING_KEYBOARD_AND_MOUSE,
        DISABLE_ALL_CONTROL_ACTIONS, SET_MOUSE_CURSOR_THIS_FRAME, IS_DISABLED_CONTROL_JUST_PRESSED, DRAW_RECT,
        SET_TEXT_FONT, SET_TEXT_SCALE, SET_TEXT_COLOUR, SET_TEXT_CENTRE, SET_TEXT_WRAP, BEGIN_TEXT_COMMAND_DISPLAY_TEXT,
        ADD_TEXT_COMPONENT_SUBSTRING_PLAYER_NAME, END_TEXT_COMMAND_DISPLAY_TEXT
    }

    public static class Function
    {
        public static bool ControlsEnabled = true;
        public static bool UsingKeyboardAndMouse = true;
        public static float PointerX, PointerY;
        public static readonly HashSet<int> DisabledGroups = new HashSet<int>();
        public static readonly HashSet<int> Held = new HashSet<int>();
        public static readonly List<string> Text = new List<string>();

        public static T Call<T>(Hash hash, params object[] args)
        {
            switch (hash)
            {
                case Hash.IS_CONTROL_ENABLED: return (T)(object)ControlsEnabled;
                case Hash.IS_USING_KEYBOARD_AND_MOUSE: return (T)(object)UsingKeyboardAndMouse;
                case Hash.IS_DISABLED_CONTROL_PRESSED: return (T)(object)Held.Contains((int)args[1]);
                case Hash.IS_DISABLED_CONTROL_JUST_PRESSED: return (T)(object)false;
                case Hash.GET_DISABLED_CONTROL_NORMAL: return (T)(object)((int)args[1] == 239 ? PointerX : PointerY);
                default: throw new InvalidOperationException(hash.ToString());
            }
        }

        public static void Call(Hash hash, params object[] args)
        {
            if (hash == Hash.DISABLE_ALL_CONTROL_ACTIONS) DisabledGroups.Add((int)args[0]);
            if (hash == Hash.DRAW_RECT || hash == Hash.ADD_TEXT_COMPONENT_SUBSTRING_PLAYER_NAME) throw new InvalidOperationException("Legacy native drawing is forbidden");
        }
    }
}

internal sealed class AuthoredMonolithPresenter : IMonolithPresenter
{
    internal static MenuFrame LastFrame;
    internal static bool Available = true;
    internal bool RejectNextSubmission;
    internal int RejectedSubmissions;
    public bool Ready { get { return Available; } }
    public bool TryGetViewport(out int width, out int height)
    {
        width = GTA.UI.Screen.Resolution.Width;
        height = GTA.UI.Screen.Resolution.Height;
        return Ready && width > 0 && height > 0;
    }
    public bool Submit(MenuFrame frame, int width, int height, byte dimmerAlpha)
    {
        if (!frame.Monolith || frame.Motion == null || width != frame.Width || height != frame.Height || dimmerAlpha > 46)
            throw new InvalidOperationException("Expected an original Monolith frame");
        if (RejectNextSubmission)
        {
            RejectNextSubmission = false;
            RejectedSubmissions++;
            return false;
        }
        LastFrame = frame;
        foreach (var command in frame.Commands)
            if (command.Kind == DrawCommandKind.Text) Function.Text.Add(command.Text);
        return true;
    }
    public void Hide() { LastFrame = null; }
    public void Abort() { Hide(); }
}
internal static class TestShvdneMenu
{
    private static int checks;
    private static void Check(bool condition, string message)
    {
        checks++;
        if (!condition) throw new Exception(message);
    }

    private static void Frame(ShvdneMenu menu, bool story = true, bool controlsEnabled = true)
    {
        Function.ControlsEnabled = controlsEnabled;
        Function.DisabledGroups.Clear();
        Function.Text.Clear();
        menu.Tick(story);
    }

    private static void Key(ShvdneMenu menu, Keys key, bool down)
    {
        if (down) { GTA.Game.KeysHeld.Add(key); menu.KeyDown(key); }
        else { GTA.Game.KeysHeld.Remove(key); menu.KeyUp(key); }
    }

    private static void Tap(ShvdneMenu menu, Keys key)
    {
        Key(menu, key, true);
        Frame(menu);
        Key(menu, key, false);
        Frame(menu);
    }

    private static bool Shows(string value) { return Function.Text.Exists(line => line.Contains(value)); }

    private static void InputRelease(string sidecar)
    {
        var menu = new ShvdneMenu(sidecar, new AuthoredMonolithPresenter());
        try
        {
            // Escape is a fresh edge while Down is still held from the opening
            // frame. It must close without waiting for the edit gate to arm.
            Key(menu, Keys.Down, true);
            Key(menu, Keys.F10, true);
            Frame(menu);
            Check(Function.DisabledGroups.Count == 3, "F10 captures all gameplay groups");
            Key(menu, Keys.Escape, true);
            Key(menu, Keys.F10, false);
            Frame(menu);
            Thread.Sleep(1450);
            Frame(menu, controlsEnabled: false);
            Check(AuthoredMonolithPresenter.LastFrame == null && Function.DisabledGroups.Count == 3,
                "fresh Escape cancels opening and retains the closing gesture after the fade");
            Key(menu, Keys.Down, false);
            Key(menu, Keys.Escape, false);
            Frame(menu, controlsEnabled: false);
            Check(Function.DisabledGroups.Count == 0, "release clears gameplay capture even when control check still reflects our prior frame");
            Key(menu, Keys.F10, true);
            Frame(menu, story: false);
            Frame(menu);
            Check(Function.DisabledGroups.Count == 0, "an F10 held across loading does not reopen");
            Key(menu, Keys.F10, false);
            Frame(menu);
            GTA.UI.Screen.Resolution = new Size(0, 0);
            Key(menu, Keys.F10, true);
            Frame(menu);
            Check(Function.DisabledGroups.Count == 0, "transient invalid viewport cannot capture gameplay");
            GTA.UI.Screen.Resolution = new Size(1920, 1080);
            Frame(menu);
            Check(Function.DisabledGroups.Count == 0, "viewport recovery does not reuse held F10");
            Key(menu, Keys.F10, false);
            Frame(menu);
            AuthoredMonolithPresenter.Available = false;
            Tap(menu, Keys.F10);
            Check(Function.DisabledGroups.Count == 0 && AuthoredMonolithPresenter.LastFrame == null,
                "an unavailable presenter never substitutes a native menu or captures input");
            AuthoredMonolithPresenter.Available = true;
            Tap(menu, Keys.F10);
            Check(Function.DisabledGroups.Count == 3 && AuthoredMonolithPresenter.LastFrame.Monolith,
                "fresh F10 uses the original Monolith presentation");
            GTA.Game.IsPaused = true;
            Frame(menu);
            Check(Function.DisabledGroups.Count == 0 && AuthoredMonolithPresenter.LastFrame == null, "pause closes the menu and releases gameplay groups");
        }
        finally
        {
            GTA.Game.KeysHeld.Clear();
            GTA.UI.Screen.Resolution = new Size(1920, 1080);
            GTA.Game.IsPaused = false;
            menu.Stop();
        }
    }

    private static void FailedPresentationReleasesInput(string sidecar)
    {
        var presenter = new AuthoredMonolithPresenter();
        var menu = new ShvdneMenu(sidecar, presenter);
        try
        {
            Key(menu, Keys.F10, true);
            Frame(menu);
            Check(menu.CapturesInput && Function.DisabledGroups.Count == 3 && AuthoredMonolithPresenter.LastFrame != null,
                "successful presentation captures input");

            presenter.RejectNextSubmission = true;
            Frame(menu);
            Check(presenter.RejectedSubmissions == 1 && !menu.CapturesInput && AuthoredMonolithPresenter.LastFrame == null,
                "failed submission withdraws the menu and its managed focus in the same tick");
            Check(Function.DisabledGroups.Count == 0, "failed submission leaves all gameplay groups untouched in the same tick");

            Frame(menu);
            Check(!menu.CapturesInput && AuthoredMonolithPresenter.LastFrame == null && Function.DisabledGroups.Count == 0,
                "a held F10 does not reopen after a presentation failure");
            Key(menu, Keys.F10, false);
            Frame(menu);
            Tap(menu, Keys.F10);
            Check(menu.CapturesInput && Function.DisabledGroups.Count == 3 && AuthoredMonolithPresenter.LastFrame != null,
                "a released and pressed F10 reopens Monolith once the presenter accepts");
        }
        finally { GTA.Game.KeysHeld.Clear(); menu.Stop(); }
    }

    private static void NativeAudioAndMap(string sidecar, string root, string settingsPath)
    {
        int openRequests = 0;
        string lateSidecar = Path.Combine(root, "late-menu.json");
        var menu = new ShvdneMenu(lateSidecar, new AuthoredMonolithPresenter(), nativeAudioOnly: true, openSoundMap: () => openRequests++);
        try
        {
            var json = new JavaScriptSerializer();
            File.WriteAllText(AcousticSettingsStore.StatusPath(settingsPath), json.Serialize(new { schemaVersion = 1, hostState = "running",
                recordedAtUtc = DateTime.UtcNow.ToString("o"), status = new { requestedQuality = "quality", activeQuality = "quality",
                    requestedAcceleration = "cpu", activeAcceleration = "cpu", pathBudget = 32, settingsRevision = 1,
                    richAudioEnabled = true, outputLevel = 1, earlyReflections = true } }));
            Tap(menu, Keys.F10);
            Thread.Sleep(1450);
            Frame(menu);
            Check(Shows("APPLY UNAVAILABLE"), "F10 opens while the preference connection is unavailable");
            File.Copy(sidecar, lateSidecar);
            var until = System.Diagnostics.Stopwatch.StartNew();
            do
            {
                Frame(menu);
                if (Shows("APPLY CHANGES")) break;
                Thread.Sleep(10);
            } while (until.ElapsedMilliseconds < 2000);
            Check(Shows("GTA STOCK") && Shows("GTA native audio only") && Shows("0 vehicles / 0 paths/source"),
                "native-only runtime shows zero active vehicles and zero paths per source");
            Check(!Shows("cap 32 paths/source") && !Shows("Active: On"),
                "native-only menu ignores pre-existing producer report from another session");
            Check(Shows("OPEN SOUNDMAP"), "explicit viewer action is visible");

            Tap(menu, Keys.Right);
            for (int i = 0; i < 4; i++) Tap(menu, Keys.Up);
            Tap(menu, Keys.Enter);
            until.Restart();
            do
            {
                Frame(menu);
                if (Shows("Preferences saved for this profile")) break;
                Thread.Sleep(10);
            } while (until.ElapsedMilliseconds < 2000);
            var saved = AcousticSettingsStore.Load(root, settingsPath);
            Check(saved.Revision > 1 && saved.Quality == "performance", "Apply persists the actual edited preference");
            Check(Shows("Preferences saved for this profile") && Shows("GTA STOCK"),
                "Apply confirms a stored preference and retains native-only playback status");

            for (int i = 0; i < 3; i++) Tap(menu, Keys.Down);
            Key(menu, Keys.Enter, true);
            Frame(menu);
            Thread.Sleep(1450);
            Frame(menu, controlsEnabled: false);
            Check(openRequests == 1 && AuthoredMonolithPresenter.LastFrame == null, "explicit viewer action schedules exactly one open and dismisses the menu");
            Check(Function.DisabledGroups.Count == 3, "viewer action holds gameplay input until Accept is released");
            Key(menu, Keys.Enter, false);
            Frame(menu, controlsEnabled: false);
            Check(Function.DisabledGroups.Count == 0, "viewer action releases gameplay input after release");
        }
        finally { GTA.Game.KeysHeld.Clear(); menu.Stop(); }
    }

    private static void ControllerAndPointer(string sidecar)
    {
        var menu = new ShvdneMenu(sidecar, new AuthoredMonolithPresenter());
        try
        {
            Function.UsingKeyboardAndMouse = false;
            Function.Held.Add(205);
            Function.Held.Add(190);
            Frame(menu);
            Check(Function.DisabledGroups.Count == 3, "controller shoulder and D-pad Right chord opens the menu");
            Function.Held.Clear();
            Frame(menu);
            Thread.Sleep(1450);
            Function.Held.Add(202);
            Frame(menu);
            Function.UsingKeyboardAndMouse = true;
            Thread.Sleep(1450);
            Frame(menu, controlsEnabled: false);
            Check(AuthoredMonolithPresenter.LastFrame == null && Function.DisabledGroups.Count == 3,
                "controller Back still holds capture when the device changes during dismissal");
            Function.Held.Clear();
            Frame(menu);
            Check(Function.DisabledGroups.Count == 0, "releasing controller Back restores gameplay");
            Tap(menu, Keys.F10);
            Thread.Sleep(1450);
            Frame(menu);
            var view = AuthoredMonolithPresenter.LastFrame;
            var back = view.Regions.First(hit => hit.RowIndex == AcousticMenuModel.BackRow);
            Function.PointerX = (back.X + back.Width / 2) / (view.Width - 1);
            Function.PointerY = (back.Y + back.Height / 2) / (view.Height - 1);
            Function.Held.Add(237);
            Frame(menu);
            Thread.Sleep(1450);
            Frame(menu, controlsEnabled: false);
            Check(AuthoredMonolithPresenter.LastFrame == null && Function.DisabledGroups.Count == 3, "pointer Back consumes the held click");
            Function.Held.Clear();
            Frame(menu);
            Check(Function.DisabledGroups.Count == 0, "releasing mouse Back restores gameplay");
        }
        finally
        {
            Function.Held.Clear();
            Function.UsingKeyboardAndMouse = true;
            Function.PointerX = Function.PointerY = 0;
            menu.Stop();
        }
    }

    private static void CurrentHostReceipt(string sidecar, string root, string settingsPath)
    {
        const string appliedText = "Renderer completed a block with saved settings.";
        int hostPid = 42;
        string session = new String('a', 32);
        var menu = new ShvdneMenu(sidecar, new AuthoredMonolithPresenter(), hostSession: session, currentHostPid: () => hostPid);
        try
        {
            var json = new JavaScriptSerializer();
            long revision = AcousticSettingsStore.Load(root, settingsPath).Revision;
            Action<int> report = pid => AcousticSettingsStore.WriteAtomic(root, AcousticSettingsStore.StatusPath(settingsPath),
                json.Serialize(new { schemaVersion = 1, hostState = "running", hostPid = pid, session,
                    recordedAtUtc = DateTime.UtcNow.ToString("o"),
                    status = new { requestedQuality = "performance", activeQuality = "performance",
                        requestedAcceleration = "cpu", activeAcceleration = "cpu", pathBudget = 12,
                        fallbackReason = "Conditional direct sound", settingsRevision = revision,
                        appliedSettings = new { session, revision, blockSequence = 7 } } }), 16384);
            Action waitForReport = () =>
            {
                var clock = System.Diagnostics.Stopwatch.StartNew();
                do { Frame(menu); if (Shows(appliedText)) break; Thread.Sleep(10); }
                while (clock.ElapsedMilliseconds < 1500);
            };
            report(hostPid);
            Tap(menu, Keys.F10);
            Thread.Sleep(1450);
            waitForReport();
            Check(Shows(appliedText) && Shows("Conditional direct sound"), "matching host acknowledgement and fallback are both visible");
            hostPid = 43;
            Frame(menu);
            Check(!Shows(appliedText) && Shows("Waiting for the current RichAudio host."), "previous attempt is hidden immediately when current PID changes");
            report(hostPid);
            waitForReport();
            Check(Shows(appliedText), "matching replacement host acknowledgement becomes visible");
        }
        finally { GTA.Game.KeysHeld.Clear(); menu.Stop(); }
    }

    private static void MapSetupOnFirstOpen(string sidecar)
    {
        int checksStarted = 0, builds = 0, opens = 0;
        var snapshot = new MapSetupStatus(MapSetupStage.Checking);
        var menu = new ShvdneMenu(sidecar, new AuthoredMonolithPresenter(), nativeAudioOnly: true,
            openSoundMap: () => opens++,
            mapStatus: () => snapshot,
            checkMap: () => {
                checksStarted++;
                snapshot = new MapSetupStatus(MapSetupStage.Missing);
                return true;
            },
            requestMap: action => {
                if (action != MapSetupAction.Build) throw new InvalidOperationException("Unexpected map request");
                builds++;
                snapshot = new MapSetupStatus(MapSetupStage.Working, "Building acoustic geometry", 42);
                return true;
            });
        try
        {
            Frame(menu);
            Check(checksStarted == 0, "Story readiness alone does not start the first F10 map check");
            Tap(menu, Keys.F10);
            Thread.Sleep(1450);
            Frame(menu);
            Check(checksStarted == 1 && Shows("Acoustic map required") && Shows("Open SoundMap") && !Shows("Acoustic Quality"),
                "first usable F10 opens the Monolith map gate instead of audio controls");
            var view = AuthoredMonolithPresenter.LastFrame;
            var action = view.Regions.First(hit => hit.Kind == HitRegionKind.MapSetupAction);
            Function.PointerX = (action.X + action.Width / 2) / (view.Width - 1);
            Function.PointerY = (action.Y + action.Height / 2) / (view.Height - 1);
            Function.Held.Add(237);
            Frame(menu);
            Frame(menu);
            Function.Held.Clear();
            Frame(menu);
            Check(builds == 1 && Shows("42%"), "the real map button dispatches one build and displays measured progress");
            Tap(menu, Keys.F10);
            Tap(menu, Keys.F10);
            Frame(menu);
            Check(checksStarted == 1 && builds == 1 && Shows("42%"), "closing and reopening reuses the same map job");
            Thread.Sleep(1450);
            Function.UsingKeyboardAndMouse = false;
            Frame(menu);
            Function.Held.Add(190);
            Frame(menu);
            Function.Held.Clear();
            Frame(menu);
            Function.Held.Add(201);
            Frame(menu);
            Check(opens == 1 && builds == 1 && snapshot.Stage == MapSetupStage.Working &&
                AuthoredMonolithPresenter.LastFrame == null && menu.CapturesInput,
                "controller opens passive SoundMap, dismisses the gated menu and keeps its running map job");
            Function.Held.Clear();
            Frame(menu);
            Check(!menu.CapturesInput && Function.DisabledGroups.Count == 0,
                "setup SoundMap hands off only after the controller's selection releases");
        }
        finally
        {
            GTA.Game.KeysHeld.Clear();
            Function.Held.Clear();
            Function.UsingKeyboardAndMouse = true;
            Function.PointerX = Function.PointerY = 0;
            menu.Stop();
        }
    }

    public static void Main(string[] args)
    {
        var root = Path.GetFullPath(args[0]);
        Directory.CreateDirectory(Path.Combine(root, ".local"));
        string settingsPath = AcousticSettingsStore.DefaultPath(root);
        AcousticSettingsStore.SaveExpected(root, settingsPath, AcousticSettings.Defaults(1), 0);
        string sidecar = Path.Combine(root, "menu.json");
        var json = new JavaScriptSerializer();
        File.WriteAllText(sidecar, json.Serialize(new { schemaVersion = 1, workspaceRoot = root,
            settingsPath = ".local/acoustic-settings.json", toggleKey = "F10", controllerEnabled = true }));
        InputRelease(sidecar);
        FailedPresentationReleasesInput(sidecar);
        ControllerAndPointer(sidecar);
        NativeAudioAndMap(sidecar, root, settingsPath);
        CurrentHostReceipt(sidecar, root, settingsPath);
        MapSetupOnFirstOpen(sidecar);
        Console.WriteLine("PASS SHVDNE menu adapter checks=" + checks);
    }
}
