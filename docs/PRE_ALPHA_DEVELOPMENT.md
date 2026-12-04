# Building and checking the pre-alpha source

This is the GTA V Enhanced Story Mode development source. The [playable pre-alpha goal](PLAYABLE_PRE_ALPHA.md) defines what the tester build still has to prove.

## Build the SHVDNE adapter and Windows host

Use Windows x64 with PowerShell 7, the .NET Framework 4.8 compiler and the matching ScriptHookVDotNet Enhanced API3 assembly. Supply the assembly from your local SDK or install. For the Monolith menu, also supply the dependencies pinned by [the asset builder](../tools/Shvdne-MonolithAssets.ps1). [Font and library credits](../assets/monolith/licenses/SOURCES.md)

```powershell
./tools/Build-Shvdne.ps1 -ApiPath $api
```

To include the Monolith menu, pass `-MonolithDependencyRoot $monolithDependencies`. The command returns the local build directory. Supply its `build-receipt.json` to [Package-Shvdne.ps1](../tools/Package-Shvdne.ps1) to stage the adapter and host. Setup manifests, prepared vehicle sounds and map data belong in local workspaces. The checked-in configuration leaves Story Mode playback disabled.

## Verify the source

```powershell
./tools/Test-Offline.ps1
./tests/Test-GameSetupController.ps1
./tools/Test-Gameplay.ps1 -RingOnly
```

The GitHub offline workflow also checks source selection, Setup and Refresh, vehicle propagation and collision coverage. For an end-to-end run of the staged adapter, host and producer, use [Test-ShvdneNormalGameplay.ps1](../tools/Test-ShvdneNormalGameplay.ps1) with the matching API and a local Node runtime and licence. It runs an authored vehicle fixture on a discard sink. Live sound selection, active collision and native audio return still need Story Mode verification.
