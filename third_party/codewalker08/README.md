# My integrated CodeWalker dependency

I chose to integrate the required CodeWalker.Core functionality into RichAudio. The build compiles the pinned public C# source and packages the worker, dependencies, corresponding adapted source and notices. Users do not need to download or launch CodeWalker separately.

Credit: **CodeWalker by dexyfex**. [Author's download page](https://www.gta5-mods.com/tools/codewalker-gtav-interactive-3d-map) · [Pinned source](https://github.com/dexyfex/CodeWalker/tree/485d56bec00262ed7fa472261cce7bbc6202b96e).

Original source headers, `Notice.txt` and `Readme_Src.txt` are preserved. The decision to redistribute this component does not establish a blanket upstream licence or written authorisation. The notices retain their original meanings.

The build adapts bounded in-memory archive admission, unavailable implicit-bootstrap errors and WORLD09's explicit bounded memory initializer. It includes no `magic.dat`, `.resx`, game executable, archive, exported game asset or private key material. Protected bootstrap material is unavailable in this package. The memory initializer can consume separately approved opaque/AES inputs through the supervised worker; authored containers exercise it offline. Actual archive/resource readers remain functional for supported inputs; that is not proof of installed Enhanced compatibility.

SharpDX and SharpDX.Mathematics are version 4.2.0 from public NuGet, using the net45 libraries. Their upstream notice is included. CodeWalker's notice also credits Neodymium, Cameron Berry and Hamish Milne's FBX library; the upstream GPL/LGPL texts are retained alongside that notice. No original copyright header is removed.

Pinned notice sources:

- SharpDX: `8e5df9f17b1d328c595a9df5851dbb2537b55621/License.txt`.
- FbxWriter: `a4e33d55c9fe0847dd31628aa22579ea2c3fbf5b/GPL.LICENSE` and `LGPL.LICENSE`.

The original standalone provider build and packaging scripts are in the [development branch](https://github.com/icydv/RichAudio/tree/development/traffic-playback/tools). The current SHVDNE source build takes its supported parser from a local dependency workspace. See [pre-alpha development](../../docs/PRE_ALPHA_DEVELOPMENT.md).
