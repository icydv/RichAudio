// Dependency loading is startup work, never a raw-render or audio operation.
using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;

namespace RichAudio.Settings.InGame
{
    public static class MonolithDependencies
    {
#if MONOLITH_SPLIT
        private static string directory;
        public static string AssetDirectory{get{if(directory==null)throw new InvalidOperationException("Prepare Monolith assets before drawing");return directory;}}
        public static void UsePreparedDirectory(string assetDirectory){directory=Path.GetFullPath(assetDirectory);}
#else
        private static string directory;private static ResolveEventHandler resolver;
        public static string AssetDirectory{get{if(directory==null)throw new InvalidOperationException("Initialize Monolith dependencies before drawing");return directory;}}
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
        private static extern IntPtr LoadLibraryEx(string file,IntPtr reserved,uint flags);
        public static void Initialize(string assetDirectory)
        {
            string root=Path.GetFullPath(assetDirectory);if(resolver!=null){if(root!=directory)throw new InvalidOperationException("Monolith dependency location changed");return;}
            directory=root;
            resolver=delegate(object sender,ResolveEventArgs args){
                string name=new AssemblyName(args.Name).Name;
                if(name!="SkiaSharp"&&name!="SkiaSharp.HarfBuzz"&&name!="HarfBuzzSharp"&&name!="System.Memory"&&name!="System.Buffers"&&name!="System.Numerics.Vectors"&&name!="System.Runtime.CompilerServices.Unsafe")return null;
                return Assembly.LoadFrom(Path.Combine(directory,name+".dll"));
            };
            AppDomain.CurrentDomain.AssemblyResolve+=resolver;
            if(LoadLibraryEx(Path.Combine(root,"libSkiaSharp.dll"),IntPtr.Zero,0x100|0x800)==IntPtr.Zero||
                LoadLibraryEx(Path.Combine(root,"libHarfBuzzSharp.dll"),IntPtr.Zero,0x100|0x800)==IntPtr.Zero)
            {Shutdown();throw new InvalidOperationException("Packaged Monolith native drawing library unavailable ("+Marshal.GetLastWin32Error()+")");}
        }
        public static void Shutdown(){if(resolver!=null)AppDomain.CurrentDomain.AssemblyResolve-=resolver;resolver=null;directory=null;}
#endif
    }
}
