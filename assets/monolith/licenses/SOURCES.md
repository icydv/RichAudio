# Monolith drawing dependencies

The three unmodified fonts have the exact identities in the approved reference manifest:

| File | SHA-256 | Source |
| --- | --- | --- |
| NimbusSans-Regular.otf | 7c25be4d78155523080ab85b10277150657ff7dabbcad7037bdd536c9b6d0d08 | https://github.com/ArtifexSoftware/urw-base35-fonts/tree/master/fonts |
| NimbusSans-Bold.otf | 7f33328e6b4d4cd21b45fa625791928c9407dc702db6780e56b09ca9a3ecaa67 | Same upstream |
| UbuntuMono-R.ttf | b35dd9d2131d5d83a9b87fe9ad22c6288fa3d17688d43302c14da29812417d63 | https://github.com/google/fonts/tree/main/ufl/ubuntumono (upstream filename UbuntuMono-Regular.ttf) |

Nimbus is supplied with its upstream GNU Affero General Public License version 3 and the upstream document-embedding exception in Nimbus-LICENSE.txt. Full license: Nimbus-COPYING.txt. Ubuntu Mono uses the Ubuntu Font Licence in Ubuntu-UFL.txt. Original font binaries and their embedded copyright notices are unchanged. Font binaries and notices are distributed as separate files in the UI dependency directory; the code does not install fonts into Windows or replace their licenses.

The prepared transparent identity uses the approved kit's exact luminance/crop algorithm and supplied artwork. The supplied original logo and frozen design sources remain in the preserved reference kit; they are not regenerated.

The renderer uses SkiaSharp 2.88.9, SkiaSharp.HarfBuzz 2.88.9, HarfBuzzSharp 7.3.0.3 and their matching Windows x64 native assets, from https://www.nuget.org/packages/SkiaSharp/2.88.9 and the corresponding NuGet packages. Their MIT licenses and complete upstream third-party notices are copied into every built UI dependency directory. HarfBuzz shapes actual font glyphs, including kerning and ligatures. System.Memory, System.Buffers, System.Numerics.Vectors and System.Runtime.CompilerServices.Unsafe are pinned framework compatibility dependencies from NuGet. Package versions and archive hashes are in tools/Shvdne-MonolithAssets.ps1.
