using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Threading;
using System.Web.Script.Serialization;
using RichAudio.Beacon.Transport;
using RichAudio.Beacon.Windows;
using RichAudio.Integration;

// This authored process supplies the version proof required by the existing
// normal owner guard. It contains no game code or calls into ScriptHook.
[assembly: AssemblyFileVersion("1.0.1158.16")]
internal static class TestShvdneNormalGameplay
{
    private static int checks;

    private static void Require(bool condition, string message)
    {
        checks++;
        if (!condition) throw new InvalidOperationException(message);
    }

    public static int Main(string[] args)
    {
        bool worldPreparation = args.Length == 2 && args[1] == "--world-preparation-observation";
        if (args.Length != 1 && !worldPreparation) return 2;
        try
        {
            string owner = Assembly.GetExecutingAssembly().Location;
            string scripts = Path.Combine(Path.GetDirectoryName(owner), "scripts");
            string adapterPath = Path.Combine(scripts, "RichAudio.Shvdne.dll");
            var api = Assembly.LoadFrom(Path.GetFullPath(args[0]));
            var adapter = Assembly.LoadFrom(adapterPath);
            var baseType = api.GetType("GTA.Script", true);
            var entries = adapter.GetTypes().Where(type => type.IsSubclassOf(baseType)).ToArray();
            Require(entries.Length == 1 && entries[0].FullName == "RichAudio.Integration.Shvdne.RichAudioScript" &&
                entries[0].IsPublic && entries[0].GetConstructor(Type.EmptyTypes) != null,
                "Pinned API discovers exactly the normal public script in the packaged entry assembly");
            Require(!adapter.GetReferencedAssemblies().Any(reference => reference.Name.StartsWith("Rage", StringComparison.OrdinalIgnoreCase)),
                "Packaged entry uses no RPH assembly");
            // The authored executable probes its root, while the framework
            // discovers RichAudio under scripts. Bind only that exact assembly.
            ResolveEventHandler bindAdapter = (sender, requested) => requested.Name == adapter.FullName ? adapter : null;
            AppDomain.CurrentDomain.AssemblyResolve += bindAdapter;
            try { RunPackage(owner, Path.Combine(scripts, "RichAudio"), adapterPath, api.Location, worldPreparation); }
            finally { AppDomain.CurrentDomain.AssemblyResolve -= bindAdapter; }
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }

    // LoadFrom locates production types before the normal CLR JIT resolves
    // this body. No copy of the adapter or its source is linked into the test.
    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void RunPackage(string owner, string integrationRoot, string adapterPath, string api, bool worldPreparation)
    {
        Require(String.Equals(Path.GetFullPath(adapterPath), typeof(ShvdneHostController).Assembly.Location, StringComparison.OrdinalIgnoreCase),
            "Controller and sampler resolve from the staged adapter");
        var json = new JavaScriptSerializer { MaxJsonLength = 65536, RecursionLimit = 24 };
        string configurationFile = Path.Combine(integrationRoot, "integration.json");
        var shipped = ShvdneConfiguration.Read(configurationFile);
        Require(!shipped.Enabled && !shipped.HostEnabled && !shipped.AllowMemoryTelemetry && !shipped.UseEnhancedNativeTelemetry,
            "Standard package remains dormant before authored test opt-in");
        string payload = Path.Combine(integrationRoot, "payload");
        string manifestPath = Path.Combine(payload, "playable.json");
        var manifest = PlayableConfiguration.Load(manifestPath);
        Require(manifest.Shvdne && !manifest.TransportValidationOnly && manifest.DemoProfile == null &&
            manifest.OutputSink == "environment-observation" && manifest.GameExecutable == owner &&
            manifest.WorldPreparationObservation == worldPreparation,
            "Staged immutable SHVDNE manifest is normal playback with an authored owner and device-free sink");
        var acousticWorld = Object(Read(manifestPath, json), "acousticWorld");
        string worldManifest, worldCatalogue;
        if (worldPreparation)
        {
            Require(acousticWorld == null, "Silent world preparation carries no inline acoustic-world cache override");
            var workspace = Read(Path.Combine(integrationRoot, "world-warmup.json"), json);
            worldManifest = Path.Combine((string)Value(workspace, "OutputRoot"), "geometry", "manifest.json");
            worldCatalogue = Value(Read(worldManifest, json), "ResolvedCatalogSHA256") as string;
        }
        else
        {
            worldManifest = Path.Combine((string)Value(acousticWorld, "privateCacheRoot"), (string)Value(acousticWorld, "manifestPath"));
            worldCatalogue = Value(acousticWorld, "catalogSHA256") as string;
        }
        Require(Capability(worldCatalogue, 64), "Staged rehearsal names the authored installed-cache catalogue");
        string worldEpoch = Value(Read(worldManifest, json), "ValidationEpochUtc01") as string;
        Require(!String.IsNullOrEmpty(worldEpoch), "The authored cache carries a bound supervisor epoch");

        // Only the disposable installed-layout copy is enabled. Its immutable
        // playable manifest stays bound to the fixture image and discard sink.
        var config = (Dictionary<string, object>)json.DeserializeObject(File.ReadAllText(configurationFile));
        config["enabled"] = true;
        config["hostEnabled"] = true;
        config["soundMapEnabled"] = !worldPreparation;
        File.WriteAllText(configurationFile, json.Serialize(config));
        var active = ShvdneConfiguration.Read(configurationFile);
        var links = ShvdnePackageLinks.Prepare(integrationRoot, active);
        if (worldPreparation)
        {
            RunSilentPreparation(owner, api, integrationRoot, payload, manifestPath, links.MenuPath,
                links.PlayablePath, worldCatalogue, worldEpoch, PlayableConfiguration.Digest(worldManifest),
                active.MaximumVehicles, json);
            return;
        }
        string soundMapEndpoint = PrepareHeadlessSoundMap(links.MenuPath, json);
        string settingsFile = AcousticSettingsStore.DefaultPath(payload);
        Require(File.Exists(links.MenuPath) && File.Exists(links.PlayablePath) &&
            AcousticSettingsStore.Load(payload, settingsFile).IntegrationMode == "stock-fallback",
            "Real package bootstrap writes both sidecars and seeds stock fallback");
        using (var preferences = new InGameSettingsBridge(links.MenuPath))
        using (var controller = new ShvdneHostController())
        using (var soundMap = new PassiveSoundMapBridge(links.MenuPath, useSavedVisibility: true))
        {
            preferences.Start();
            soundMap.Start();
            controller.Start(links.PlayablePath, owner, api);
            string evidenceDir = Path.Combine(payload, ".local", "gameplay", controller.Session);
            string hostReport = Path.Combine(evidenceDir, "host.json");
            var authored = new AuthoredObservations();
            var sampler = new SharedFrameSampler(controller.Session, authored,
                (model, context) => controller.Configuration != null && controller.Configuration.Allows(model, context),
                active.MaximumVehicles) { WorldPreparationStartedUtc = worldEpoch };
            Action feed = () =>
            {
                var frame = sampler.Capture();
                if (frame != null) controller.Publish(frame);
            };
            try
            {
                Wait(() => controller.Configuration != null && preferences.Snapshot.Available, null, 5000,
                    "packaged settings and normal controller admission");
                Require(controller.HostPid == 0 && controller.Attempts == 0, "No host outside Story readiness");
                controller.SetStoryReady(true);
                soundMap.SetStoryReady(true);
                Thread.Sleep(300);
                Require(controller.HostPid == 0 && controller.Attempts == 0, "Story readiness alone leaves stock fallback in force");

                var missing = sampler.Capture();
                Require(missing != null && missing.Vehicles.Length == 0,
                    "A valid observed vehicle without an operating point does not become a source");
                authored.OperatingPoint = .5;
                Thread.Sleep(50);
                var qualified = sampler.Capture();
                Require(qualified != null && qualified.Vehicles.Length == 1 && qualified.Vehicles[0].OperatingPoint == .5,
                    "The real sampler forwards the fresh authored operating point");

                Apply(preferences, 1, "experimental-additive");
                Wait(() =>
                {
                    var evidence = Read(hostReport, json);
                    return Number(evidence, "receivedSnapshots") > 0 && Number(evidence, "sumSquares") > 0 &&
                        Number(Worker(evidence), "activeVehicles") == 1;
                }, feed, 12000, "producer PCM reaching the actual device-free ring");
                int hostPid = controller.HostPid;
                var first = Read(hostReport, json);
                int nodePid = (int)Number(first, "nodePid");
                Require(hostPid > 0 && nodePid > 0 && controller.Attempts == 1 &&
                    Equals(first["fixture"], false) && Equals(first["outputSink"], "environment-observation") &&
                    Equals(first["endpointOpened"], false) && first["outputMetrics"] == null &&
                    Equals(first["nativeSuppression"], false),
                    "A single actual normal host and packaged Node consume PCM without a device or native suppression");
                Wait(() =>
                {
                    var worker = Worker(Read(hostReport, json));
                    var readiness = Object(Object(worker, "acousticWorld"), "localReadiness");
                    var scene = Object(worker, "installedScene");
                    return Equals(Value(worker, "geometryMode"), "installed-static-conditional-partial") &&
                        Equals(Value(readiness, "state"), "active") && Equals(Value(readiness, "renewalQualified"), true) &&
                        Equals(Value(scene, "sourceCatalogueSHA256"), worldCatalogue) && Number(scene, "activeSurfaces") > 0 &&
                        Number(worker, "reflectionPathsSelected") > 0;
                }, feed, 10000, "normal producer applies and renews the real authored cache surface with a selected reflection");

                long priorRevision = preferences.Snapshot.SavedRevision;
                string menuReport = AcousticSettingsStore.StatusPath(settingsFile);
                Apply(preferences, .4, "experimental-additive");
                Wait(() =>
                {
                    long revision = preferences.Snapshot.SavedRevision;
                    var evidence = Read(hostReport, json);
                    var published = Read(menuReport, json);
                    object value;
                    var status = published != null && published.TryGetValue("status", out value) ? value as Dictionary<string, object> : null;
                    object applied;
                    var receipt = status != null && status.TryGetValue("appliedSettings", out applied) ?
                        applied as Dictionary<string, object> : null;
                    return revision > priorRevision && Number(Worker(evidence), "outputLevel") == .4 &&
                        Number(published, "hostPid") == hostPid && Equals(published["session"], controller.Session) &&
                        Number(status, "settingsRevision") == revision &&
                        receipt != null && Equals(receipt["session"], controller.Session) &&
                        Number(receipt, "revision") == revision && Number(receipt, "blockSequence") < Number(evidence, "receivedBlocks");
                }, feed, 5000, "saved output level bound to a completed producer block admitted by the real host");
                Require(controller.HostPid == hostPid, "Settings update keeps the same owned host");
                var soundMapWitness = VerifySoundMap(payload, soundMapEndpoint, soundMap, preferences, controller,
                    hostPid, nodePid, hostReport, worldCatalogue, json, feed);

                Wait(() =>
                {
                    var worker = Worker(Read(hostReport, json));
                    return worker != null && Number(worker, "activeVehicles") == 0 && Number(worker, "selectedPaths") == 0;
                }, null, 5000, "unrefreshed vehicle and listener retiring");
                var quiet = Read(hostReport, json);
                Wait(() => Number(Read(hostReport, json), "consumedFrames") > Number(quiet, "consumedFrames"), null, 2500,
                    "clocked ring advancing after the observations expired");
                var silence = Read(hostReport, json);
                Require(controller.HostPid == hostPid && Number(silence, "sumSquares") == Number(quiet, "sumSquares"),
                    "Expired observations leave the owned ring consuming sample-exact silence");
                Wait(() => Number(Read(hostReport, json), "sumSquares") > Number(silence, "sumSquares"), feed, 5000,
                    "new observations resuming nonzero PCM");

                Apply(preferences, .4, "experimental-additive", enabled: false);
                Wait(() => controller.HostPid == 0 && !Alive(hostPid) && !Alive(nodePid), feed, 7000,
                    "the saved Enable control stopping the owned host and Node");
                Wait(() => preferences.Snapshot.Available && !preferences.Snapshot.Pending, null, 3000, "completed fallback save");
                Apply(preferences, .4, "experimental-additive");
                Wait(() => controller.State.Contains("recovery budget exhausted"), null, 3000, "one-shot discard profile remaining retired");
                Require(controller.HostPid == 0 && controller.Attempts == 1, "Discard profile cannot relaunch after its one shot");
                controller.RequestStop("authored-shvdne-normal-rehearsal-complete");
                Require(controller.Join(7000), "Normal controller joined after owned cleanup");
                var result = new { passed = true, checks, candidate = PlayableConfiguration.Digest(adapterPath),
                    manifest = PlayableConfiguration.Digest(manifestPath), session = controller.Session,
                    actualPackageEntry = true, actualNormalHost = true, actualNode = true, endpointOpened = false,
                    soundMap = soundMapWitness,
                    authoredCameraVehicleAndBanks = true, installedGameAccessed = false, nativeAuthorityEstablished = false };
                File.WriteAllText(Path.Combine(integrationRoot, "normal-rehearsal-result.json"), json.Serialize(result));
                Console.WriteLine(json.Serialize(result));
            }
            finally
            {
                controller.AbortAndCloseContainment("authored-shvdne-normal-rehearsal-ended");
                controller.Join(7000);
            }
        }
    }

    private static void RunSilentPreparation(string owner, string api, string integrationRoot, string payload,
        string manifestPath, string menuPath, string playablePath, string worldCatalogue, string worldEpoch,
        string worldManifestSha256, int maximumVehicles, JavaScriptSerializer json)
    {
        using (var preferences = new InGameSettingsBridge(menuPath))
        using (var controller = new ShvdneHostController())
        {
            preferences.Start();
            controller.Start(playablePath, owner, api);
            string evidence = Path.Combine(payload, ".local", "gameplay", controller.Session, "host.json");
            var authored = new AuthoredObservations { OperatingPoint = .5 };
            var sampler = new SharedFrameSampler(controller.Session, authored,
                (model, context) => controller.Configuration != null && controller.Configuration.Allows(model, context),
                maximumVehicles);
            Action<long> publishProof = revision =>
            {
                bool present = revision > 0;
                sampler.WorldPreparationStartedUtc = present ? worldEpoch : null;
                sampler.WorldPreparationManifestSha256 = present ? worldManifestSha256 : null;
                sampler.WorldPreparationCatalogueSha256 = present ? worldCatalogue : null;
                sampler.WorldPreparationRevision = revision;
            };
            Action feed = () =>
            {
                var frame = sampler.Capture();
                if (frame != null) controller.Publish(frame);
            };
            try
            {
                Wait(() => controller.Configuration != null && preferences.Snapshot.Available, null, 5000,
                    "packaged silent settings and normal controller admission");
                Require(controller.HostPid == 0 && controller.Attempts == 0, "Silent preparation starts no host before Story readiness");
                Require(AcousticSettingsStore.Load(payload, AcousticSettingsStore.DefaultPath(payload)).IntegrationMode == "stock-fallback",
                    "Authored silent preparation starts from saved stock fallback");
                controller.SetStoryReady(true);
                Wait(() =>
                {
                    var host = Read(evidence, json);
                    return Number(host, "receivedSnapshots") >= 3 && Number(host, "consumedFrames") > 0 &&
                        SilentOutput(host) && NoAppliedMap(host);
                }, feed, 10000, "warm cache on disk cannot produce an applied map before any verified epoch and digests arrive");
                publishProof(1);
                Dictionary<string, object> first = null;
                Wait(() =>
                {
                    first = Read(evidence, json);
                    return AdmittedSilentMap(first, controller.Session, worldEpoch, worldCatalogue, worldManifestSha256, 1);
                }, feed, 15000, "silent normal producer applies the external-cache map in a host-admitted block");
                Require(SilentOutput(first), "Silent preparation observes with no endpoint and consumes sample-exact silence");
                int hostPid = controller.HostPid, nodePid = (int)Number(first, "nodePid");
                Require(hostPid > 0 && nodePid > 0 && controller.Attempts == 1, "Silent preparation owns one normal host and producer");

                var firstMap = Object(Worker(first), "appliedMap");
                publishProof(0);
                Dictionary<string, object> withdrawn = null;
                Wait(() =>
                {
                    withdrawn = Read(evidence, json);
                    return Number(withdrawn, "receivedSnapshots") > Number(first, "receivedSnapshots") &&
                        SilentOutput(withdrawn) && NoAppliedMap(withdrawn);
                }, feed, 7000, "withdrawing all proof clears the applied map while the host still receives fresh observations");
                publishProof(2);
                Dictionary<string, object> retried = null;
                Wait(() =>
                {
                    retried = Read(evidence, json);
                    return AdmittedSilentMap(retried, controller.Session, worldEpoch, worldCatalogue, worldManifestSha256, 2) &&
                        Number(Object(Worker(retried), "appliedMap"), "blockSequence") >= Number(withdrawn, "receivedBlocks");
                }, feed, 15000, "the same reverified epoch applies a fresh map block after proof withdrawal");
                var retriedMap = Object(Worker(retried), "appliedMap");

                long previousRevision = preferences.Snapshot.SavedRevision;
                Apply(preferences, 1, "experimental-additive");
                Dictionary<string, object> after = null;
                Wait(() =>
                {
                    after = Read(evidence, json);
                    return preferences.Snapshot.SavedRevision > previousRevision && !preferences.Snapshot.Pending &&
                        Number(after, "consumedFrames") > Number(retried, "consumedFrames") + 960 &&
                        AdmittedSilentMap(after, controller.Session, worldEpoch, worldCatalogue, worldManifestSha256, 2);
                }, feed, 5000, "silent host continues mapped rendering after a saved additive preference");
                Require(SilentOutput(after) && controller.HostPid == hostPid && Number(after, "nodePid") == nodePid,
                    "Saving additive output does not unmute or replace the preparation host");

                var listenerAge = Stopwatch.StartNew();
                Dictionary<string, object> aged = null;
                // Leave the verified proof attached, but stop supplying observations.
                Wait(() =>
                {
                    aged = Read(evidence, json);
                    return listenerAge.ElapsedMilliseconds >= 250 &&
                        Number(aged, "publicationQpc") > Number(after, "publicationQpc") &&
                        Number(aged, "consumedFrames") > Number(after, "consumedFrames") + 960 &&
                        Value(Worker(aged), "appliedMap") == null;
                }, null, 2500, "applied map leaves current host status when its last listener observation ages out");
                Require(SilentOutput(aged) && controller.HostPid == hostPid && Number(aged, "nodePid") == nodePid,
                    "Listener expiry leaves the same owned host consuming silence");
                Require(!File.Exists(Path.Combine(payload, ".local", "soundmap", "service.json")),
                    "Silent map preparation does not need a SoundMap service");
                controller.RequestStop("authored-shvdne-world-preparation-complete");
                Require(controller.Join(7000) && controller.HostPid == 0 && !Alive(hostPid) && !Alive(nodePid),
                    "Silent preparation joins the owned host and producer");
                var result = new { passed = true, checks, worldPreparationObservation = true,
                    manifest = PlayableConfiguration.Digest(manifestPath), session = controller.Session,
                    appliedMap = firstMap, retriedMap, proofWithdrawn = true, authoredWorldManifestSha256 = worldManifestSha256,
                    retiredAfterListenerAge = true, consumedFrames = Number(aged, "consumedFrames"), peak = Number(aged, "peak"),
                    sumSquares = Number(aged, "sumSquares"), endpointOpened = false, processesClosed = true,
                    installedGameAccessed = false, nativeAuthorityEstablished = false };
                File.WriteAllText(Path.Combine(integrationRoot, "world-preparation-rehearsal-result.json"), json.Serialize(result));
                Console.WriteLine(json.Serialize(result));
            }
            finally
            {
                controller.AbortAndCloseContainment("authored-shvdne-world-preparation-ended");
                controller.Join(7000);
            }
        }
    }

    private static bool NoAppliedMap(Dictionary<string, object> evidence)
    {
        var worker = Worker(evidence);
        return Value(worker, "appliedMap") == null && Equals(Value(worker, "geometryMode"), "conditional-direct-unobserved-space-assumed-clear");
    }

    private static bool AdmittedSilentMap(Dictionary<string, object> evidence, string session, string epoch, string catalogue,
        string manifestSha256, long preparationRevision)
    {
        var worker = Worker(evidence);
        var receipt = Object(worker, "appliedMap");
        return receipt != null && Equals(Value(receipt, "session"), session) &&
            Equals(Value(receipt, "epoch"), epoch) && Equals(Value(receipt, "catalogueSha256"), catalogue) &&
            Equals(Value(receipt, "manifestSha256"), manifestSha256) && Number(receipt, "preparationRevision") == preparationRevision &&
            Number(receipt, "requestId") > 0 && Number(receipt, "generation") > 0 &&
            Value(receipt, "blockSequence") != null && Number(receipt, "blockSequence") >= 0 &&
            Number(receipt, "blockSequence") < Number(evidence, "receivedBlocks") &&
            Number(receipt, "activeSurfaces") > 0 && Equals(Value(receipt, "mountedWorldVerified"), false) &&
            Number(receipt, "validUntilUnixMs") > DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() &&
            Equals(Value(worker, "geometryMode"), "installed-static-conditional-partial") && Number(evidence, "consumedFrames") > 0;
    }

    private static bool SilentOutput(Dictionary<string, object> evidence)
    {
        var worker = Worker(evidence);
        return Equals(Value(evidence, "fixture"), false) && Equals(Value(evidence, "endpointOpened"), false) &&
            Equals(Value(evidence, "outputSink"), "environment-observation") && Value(evidence, "outputMetrics") == null &&
            Value(evidence, "peak") != null && Number(evidence, "peak") == 0 &&
            Value(evidence, "sumSquares") != null && Number(evidence, "sumSquares") == 0 &&
            Equals(Value(worker, "richAudioEnabled"), false) && Equals(Value(worker, "integrationMode"), "stock-fallback") &&
            Value(worker, "outputLevel") != null && Number(worker, "outputLevel") == 0;
    }

    private static void Apply(InGameSettingsBridge preferences, double level, string mode, bool enabled = true,
        bool soundMapVisible = false)
    {
        var saved = preferences.Snapshot;
        Require(preferences.TryApply(new AcousticSettings("performance", "cpu", saved.SavedRevision, enabled, level,
            true, false, mode, soundMapVisible: soundMapVisible), saved.SavedRevision), "Real menu settings bridge accepted the compare-and-save");
    }

    private static string PrepareHeadlessSoundMap(string sidecar, JavaScriptSerializer json)
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        int port;
        try { port = ((IPEndPoint)listener.LocalEndpoint).Port; }
        finally { listener.Stop(); }
        var menu = Read(sidecar, json);
        var options = Object(menu, "soundMap");
        options["openWindow"] = false;
        options["port"] = port;
        File.WriteAllText(sidecar, json.Serialize(menu));
        var reviewed = InGameSettingsLink.Load(sidecar).SoundMap;
        Require(reviewed.Enabled && reviewed.AutoStartService && !reviewed.OpenWindow && reviewed.Port == port,
            "Disposable SoundMap sidecar starts an owned service with no browser window");
        return "http://127.0.0.1:" + port.ToString(CultureInfo.InvariantCulture);
    }

    private static object VerifySoundMap(string payload, string endpoint, PassiveSoundMapBridge soundMap,
        InGameSettingsBridge preferences, ShvdneHostController controller, int hostPid, int nodePid,
        string hostReport, string worldCatalogue, JavaScriptSerializer json, Action feed)
    {
        string descriptorFile = Path.Combine(payload, ".local", "soundmap", "service.json");
        var initialDemand = Object(Worker(Read(hostReport, json)), "soundMapDemand01");
        Require(!File.Exists(descriptorFile) && Equals(Value(initialDemand, "required"), false),
            "The established host with saved Hidden starts no SoundMap service or telemetry");
        Apply(preferences, .4, "experimental-additive", soundMapVisible: true);
        string token = null;
        Dictionary<string, object> acceptedFrame = null, acceptedVoice = null, acceptedReflection = null;
        long acceptedRevision = 0;
        Wait(() =>
        {
            var service = Read(descriptorFile, json);
            if (service == null) return false;
            token = Value(service, "token") as string;
            string ownerId = Value(service, "ownerId") as string;
            if (!Equals(Value(service, "url"), endpoint) || !Capability(token, 64) || !Capability(ownerId, 32))
                throw new InvalidDataException("SoundMap descriptor differs from the disposable owned service");
            var envelope = ReadSoundMapFrame(endpoint, token, json);
            var frame = Object(envelope, "frame");
            var geometry = Object(envelope, "geometry");
            var voice = Rows(frame, "liveVehicleVoices").SingleOrDefault();
            if (voice == null || !Equals(Value(Object(frame, "listener"), "valid"), true) ||
                !Equals(Value(Object(envelope, "status"), "connected"), true)) return false;
            string cameraSession = Value(frame, "listenerSessionId") as string;
            if (cameraSession == null || !cameraSession.StartsWith(controller.Session + ":", StringComparison.Ordinal) ||
                !Equals(Value(frame, "sessionId"), cameraSession) || Value(envelope, "passive") != null) return false;
            var roles = Value(voice, "appliedRoles") as object[];
            double renderGeneration = Number(voice, "renderGeneration");
            var emitters = Rows(frame, "sources").ToArray();
            if (roles == null || roles.Length == 0 || renderGeneration == 0 ||
                roles.Any(role => !emitters.Any(source => Equals(Value(source, "id"), Value(voice, (string)role)) &&
                    Equals(Value(source, "valid"), true) && Number(source, "generation") % 4294967296d == renderGeneration))) return false;
            if (geometry == null || !Equals(Value(geometry, "generation"), Value(frame, "geometryGeneration")) ||
                !Equals(Value(geometry, "sessionId"), cameraSession) ||
                !Equals(Value(Object(geometry, "observationModel"), "sourceCatalogueSHA256"), worldCatalogue)) return false;
            var surfaces = Rows(geometry, "surfaces").Select(surface => Value(surface, "id")).ToArray();
            var reflection = Rows(frame, "paths").FirstOrDefault(ray =>
                Equals(Value(ray, "status"), "selected") && Number(ray, "order") > 0 &&
                roles.Any(role => Equals(Value(ray, "sourceId"), Value(voice, (string)role))) &&
                (Value(ray, "surfaceIds") as object[] ?? new object[0]).Any(surfaces.Contains));
            if (reflection == null) return false;
            var host = Read(hostReport, json);
            var worker = Worker(host);
            var hostVoice = Rows(worker, "sourceStates").SingleOrDefault();
            var applied = Object(worker, "appliedSettings");
            if (hostVoice == null || !Equals(Value(hostVoice, "id"), Value(voice, "vehicle")) ||
                Number(hostVoice, "generation") != Number(voice, "observedGeneration") ||
                Number(voice, "model") != 0xf9300cc5u || !Equals(Value(voice, "context"), "player") ||
                !Equals(Value(hostVoice, "bank"), Value(voice, "voice")) ||
                !Equals(Value(applied, "session"), controller.Session) ||
                Number(applied, "revision") != preferences.Snapshot.SavedRevision ||
                Number(frame, "audioFrame") / 512 < Number(applied, "blockSequence") ||
                Number(frame, "audioFrame") / 512 >= Number(host, "receivedBlocks")) return false;
            acceptedFrame = frame; acceptedVoice = voice; acceptedReflection = reflection; acceptedRevision = preferences.Snapshot.SavedRevision;
            return true;
        }, feed, 7000, "authenticated SoundMap publishes the same active vehicle and a selected reflection from the authored cache");
        Apply(preferences, .4, "experimental-additive");
        int port = new Uri(endpoint).Port;
        Wait(() =>
        {
            var demand = Object(Worker(Read(hostReport, json)), "soundMapDemand01");
            return soundMap.Diagnostic == "hidden" && Equals(Value(demand, "viewer"), false) &&
                Equals(Value(demand, "required"), false) && !IPGlobalProperties.GetIPGlobalProperties()
                    .GetActiveTcpListeners().Any(listener => listener.Port == port && IPAddress.Loopback.Equals(listener.Address));
        }, feed, 5000, "saving Hidden withdraws producer demand and closes the owned loopback service");
        Require(controller.HostPid == hostPid && controller.Attempts == 1 && Alive(nodePid),
            "SoundMap open and close preserve the same normal host and renderer process");
        return new { ownedLoopback = true, browserOpened = false, demandWithdrawn = true, settingsRevision = acceptedRevision,
            producerAudioFrame = Number(acceptedFrame, "audioFrame"), vehicleGeneration = Number(acceptedVoice, "observedGeneration"),
            rendererGeneration = Number(acceptedVoice, "renderGeneration"), authoredCatalogueSha256 = worldCatalogue,
            geometryGeneration = Value(acceptedFrame, "geometryGeneration"), reflectionOrder = Number(acceptedReflection, "order"),
            reflectionSurfaces = Value(acceptedReflection, "surfaceIds") };
    }

    private static bool Capability(string value, int length)
    { return value != null && value.Length == length && value.All(c => c >= '0' && c <= '9' || c >= 'a' && c <= 'f'); }

    private static Dictionary<string, object> ReadSoundMapFrame(string endpoint, string token, JavaScriptSerializer json)
    {
        var request = (HttpWebRequest)WebRequest.Create(endpoint + "/api/frame");
        request.Proxy = null; request.AllowAutoRedirect = false; request.KeepAlive = false;
        request.Timeout = 300; request.ReadWriteTimeout = 300;
        request.Headers["X-RichAudio-Token"] = token;
        try
        {
            using (var response = request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream()))
            {
                var text = new char[json.MaxJsonLength + 1];
                int length = 0, count;
                while (length < text.Length && (count = reader.Read(text, length, text.Length - length)) != 0) length += count;
                if (length == text.Length) throw new InvalidDataException("SoundMap response exceeded the fixture bound");
                return json.DeserializeObject(new string(text, 0, length)) as Dictionary<string, object>;
            }
        }
        catch (WebException error)
        {
            if (error.Response != null) error.Response.Dispose();
            if (error.Status != WebExceptionStatus.ConnectFailure && error.Status != WebExceptionStatus.Timeout) throw;
            return null;
        }
    }

    private static void Wait(Func<bool> condition, Action action, int milliseconds, string description)
    {
        var time = Stopwatch.StartNew();
        while (!condition())
        {
            if (time.ElapsedMilliseconds >= milliseconds) throw new TimeoutException(description);
            if (action != null) action();
            Thread.Sleep(50);
        }
    }

    private static Dictionary<string, object> Read(string file, JavaScriptSerializer json)
    {
        try
        {
            using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var input = new StreamReader(stream))
                return json.DeserializeObject(input.ReadToEnd()) as Dictionary<string, object>;
        }
        catch (IOException) { return null; }
    }

    private static Dictionary<string, object> Worker(Dictionary<string, object> evidence)
    {
        object worker;
        return evidence != null && evidence.TryGetValue("worker", out worker) ? worker as Dictionary<string, object> : null;
    }

    private static object Value(Dictionary<string, object> evidence, string field)
    { object value; return evidence != null && evidence.TryGetValue(field, out value) ? value : null; }

    private static Dictionary<string, object> Object(Dictionary<string, object> evidence, string field)
    { return Value(evidence, field) as Dictionary<string, object>; }

    private static IEnumerable<Dictionary<string, object>> Rows(Dictionary<string, object> evidence, string field)
    { return (Value(evidence, field) as object[] ?? new object[0]).OfType<Dictionary<string, object>>(); }

    private static double Number(Dictionary<string, object> evidence, string field)
    {
        object value;
        return evidence != null && evidence.TryGetValue(field, out value) && value != null ?
            Convert.ToDouble(value, CultureInfo.InvariantCulture) : 0;
    }

    private static bool Alive(int pid)
    {
        try { using (var process = Process.GetProcessById(pid)) return !process.HasExited; }
        catch (ArgumentException) { return false; }
    }

    private sealed class AuthoredObservations : IGameObservationSource
    {
        private readonly Stopwatch clock = Stopwatch.StartNew();
        public double? OperatingPoint;
        public bool StoryReady { get { return true; } }
        public int PlayerVehicleHandle { get { return 7; } }
        public int[] DiscoverVehicles(double[] position, float radius) { return new[] { PlayerVehicleHandle }; }
        public CameraObservation ReadCamera()
        {
            long tick = Stopwatch.GetTimestamp();
            return new CameraObservation { Before = tick, After = tick, Observed = tick, GameTime = (uint)clock.ElapsedMilliseconds,
                Position = new[] { 0d, 0d, 1d }, Forward = new[] { 0d, 1d, 0d }, Up = new[] { 0d, 0d, 1d } };
        }
        public VehicleObservation ReadVehicle(int handle)
        {
            long tick = Stopwatch.GetTimestamp();
            return new VehicleObservation { Handle = handle, Model = 0xf9300cc5, Exists = true, Running = true, PlayerDriver = true,
                Before = tick, After = tick, Observed = tick, RpmRatio = OperatingPoint,
                Position = new[] { 2d, 3d, 0d }, Velocity = new[] { 0d, 0d, 0d }, Forward = new[] { 0d, 1d, 0d }, Up = new[] { 0d, 0d, 1d } };
        }
        public GameplayInterior ReadCameraInterior(ListenerState listener, out CameraInteriorReadback readback)
        { readback = null; return null; }
    }
}
