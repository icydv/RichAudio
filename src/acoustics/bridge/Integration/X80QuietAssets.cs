using System;
using System.IO;
using System.Security.Cryptography;

namespace RichAudio.Integration
{
    /// <summary>Exact local asset bytes. This proof does not attest runtime mounting or profile selection.</summary>
    public sealed class X80QuietAssets
    {
        public const uint Model = 0x7E8F677F;
        public const string QuietProfile = "ra_x80_quiet_6d581d";
        public const string StockProfile = "PROTOTIPO";
        public const string Pack = "ra_x80_6d581d";

        private readonly FileStamp shadow;
        private readonly FileStamp archive;

        private X80QuietAssets(FileStamp shadow, FileStamp archive)
        {
            this.shadow = shadow;
            this.archive = archive;
        }

        // Hash verification must run off the game script callback.
        public static X80QuietAssets Verify(string gameRoot, string shadowSha256, string archiveSha256)
        {
            if (String.IsNullOrWhiteSpace(gameRoot) || !Path.IsPathRooted(gameRoot))
                throw new ArgumentException("Absolute game root required");
            ValidateHash(shadowSha256);
            ValidateHash(archiveSha256);
            var update = Path.Combine(Path.GetFullPath(gameRoot), "mods", "update");
            var archivePath = Path.Combine(update, "x64", "dlcpacks", Pack, "dlc.rpf");
            var shadowPath = Path.Combine(update, "update.rpf");
            var archiveProof = VerifyFile(archivePath, archiveSha256);
            var shadowProof = VerifyFile(shadowPath, shadowSha256);
            var proof = new X80QuietAssets(shadowProof, archiveProof);
            if (!proof.IsCurrent()) throw new IOException("Local X80 assets moved during verification");
            return proof;
        }

        /// <summary>Detects missing or changed metadata after verification. It is not a second byte hash.</summary>
        public bool IsCurrent()
        {
            try { return shadow.MatchesCurrent() && archive.MatchesCurrent(); }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
        }

        private static void ValidateHash(string hash)
        {
            if (hash == null || hash.Length != 64)
                throw new ArgumentException("Pinned X80 asset SHA-256 required");
            foreach (char ch in hash)
                if (!Uri.IsHexDigit(ch)) throw new ArgumentException("Invalid X80 asset SHA-256");
        }

        private static FileStamp VerifyFile(string path, string expectedHash)
        {
            var stamp = FileStamp.Read(path);
            using (var input = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (var sha = SHA256.Create())
            {
                var actual = BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "");
                if (!String.Equals(actual, expectedHash, StringComparison.OrdinalIgnoreCase))
                    throw new IOException("Pinned local X80 asset hash mismatch: " + Path.GetFileName(path));
                if (!stamp.MatchesCurrent()) throw new IOException("Local X80 asset changed during verification");
            }
            return stamp;
        }

        private sealed class FileStamp
        {
            private readonly string path;
            private readonly long bytes;
            private readonly DateTime created;
            private readonly DateTime modified;

            private FileStamp(FileInfo info)
            {
                path = info.FullName;
                bytes = info.Length;
                created = info.CreationTimeUtc;
                modified = info.LastWriteTimeUtc;
            }

            internal static FileStamp Read(string path)
            {
                for (var entry = path; entry != null; entry = Path.GetDirectoryName(entry))
                    if ((File.GetAttributes(entry) & FileAttributes.ReparsePoint) != 0)
                        throw new IOException("Linked X80 asset path refused");
                var info = new FileInfo(path);
                if (!info.Exists || info.Length == 0) throw new IOException("Local X80 asset unavailable");
                return new FileStamp(info);
            }

            internal bool MatchesCurrent()
            {
                var current = Read(path);
                return current.bytes == bytes && current.created == created && current.modified == modified;
            }
        }
    }
}
