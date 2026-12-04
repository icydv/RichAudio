#if MONOLITH_RENDERER
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using RichAudio.Beacon.Transport;

namespace RichAudio.Integration.Shvdne
{
    // SHVDNE enumerates every type in a script before its constructor runs.
    // Keep the desktop renderer and its assets out of the script's metadata.
    internal static class ShvdneMonolithPackage
    {
        internal const string PresenterFile="RichAudio.Shvdne.Monolith.bin";
        private const string PresenterType="RichAudio.Integration.Shvdne.MonolithDesktopPresenter";
        private static readonly string[,] Managed={
            {"System.Numerics.Vectors.dll","1d3ef8698281e7cf7371d1554afef5872b39f96c26da772210a33da041ba1183"},
            {"System.Buffers.dll","accccfbe45d9f08ffeed9916e37b33e98c65be012cfff6e7fa7b67210ce1fefb"},
            {"System.Runtime.CompilerServices.Unsafe.dll","66409f670315afe8610f17a4d3a1ee52d72b6a46c544cec97544e8385f90ad74"},
            {"System.Memory.dll","bf3fb84664f4097f1a8a9bc71a51dcf8cf1a905d4080a4d290da1730866e856f"},
            {"HarfBuzzSharp.dll","8be4a7032d553a70c2bda46c6aec3711becc11bd571823efe7b1f66a8bc5cfff"},
            {"SkiaSharp.dll","e70c3c876fc7fcb33a35738431076490eae47d348133bad0808d6abf5a716056"},
            {"SkiaSharp.HarfBuzz.dll","82859fac2b2474d4f2c07ef52d4f8eed9f16e2aa064f234a253857ba8b594176"}
        };
        private static readonly string[,] Native={
            {"libSkiaSharp.dll","9a0d95e8caaa852c70d085af6a40a744242172ad9ea3fd6bc7599875a8a1dbcd"},
            {"libHarfBuzzSharp.dll","a54cfda99ffb965d4daa307c381763051ee638b629bfc0f424feb7a8046a7e36"}
        };

        [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
        private static extern IntPtr LoadLibraryEx(string path,IntPtr reserved,uint flags);
        [DllImport("kernel32.dll",SetLastError=true)]
        private static extern bool FreeLibrary(IntPtr handle);

        private static void Verify(string path,string digest)
        {
            PlayableConfiguration.NoLinks(path);
            if(!String.Equals(PlayableConfiguration.Digest(path),digest,StringComparison.OrdinalIgnoreCase))
                throw new FileLoadException("Monolith package file differs from its pin",path);
        }

        private static Assembly LoadManaged(string path,string digest)
        {
            var assembly=Assembly.LoadFrom(path);
            // Location can be SHVDNE's shadow copy. Verify the loaded image
            // as well as the original to reject a same-name foreign binding.
            if(assembly.IsDynamic||assembly.GlobalAssemblyCache)
                throw new FileLoadException("Monolith requires its packaged assembly",path);
            Verify(assembly.Location,digest);
            return assembly;
        }

        private static void VerifyNativeLocation(string path)
        {
            using(var process=Process.GetCurrentProcess())
                foreach(ProcessModule module in process.Modules)
                    using(module)
                        if(String.Equals(module.ModuleName,Path.GetFileName(path),StringComparison.OrdinalIgnoreCase)&&
                            !String.Equals(module.FileName,path,StringComparison.OrdinalIgnoreCase))
                            throw new FileLoadException("Conflicting native Monolith drawing module",module.FileName);
        }

        private static string ReadPresenterPin(string root)
        {
            string descriptor=Path.Combine(root,"package.json");
            PlayableConfiguration.NoLinks(descriptor);
            if(new FileInfo(descriptor).Length>4096)throw new InvalidDataException("Bounded Monolith package descriptor required");
            var data=new JavaScriptSerializer{MaxJsonLength=4096,RecursionLimit=8}
                .Deserialize<Dictionary<string,object>>(File.ReadAllText(descriptor));
            object schema,pin;
            if(data==null||!data.TryGetValue("schema",out schema)||!Equals(schema,1)||
                !data.TryGetValue("monolithPresenterSha256",out pin)||!(pin is string)||
                !Regex.IsMatch((string)pin,"\\A[a-f0-9]{64}\\z"))
                throw new InvalidDataException("Pinned Monolith presenter required");
            return (string)pin;
        }

        internal static Assembly Load(string root)
        {
            root=Path.GetFullPath(root);
            string directory=Path.Combine(root,"monolith");
            string presenter=Path.Combine(directory,PresenterFile),pin=ReadPresenterPin(root);
            Verify(presenter,pin);
            for(int i=0;i<Managed.GetLength(0);i++)Verify(Path.Combine(directory,Managed[i,0]),Managed[i,1]);
            for(int i=0;i<Native.GetLength(0);i++)Verify(Path.Combine(directory,Native[i,0]),Native[i,1]);
            // Explicit paths and collocation keep ScriptHookVDotNet's suffix
            // resolver from confusing libSkiaSharp.dll with SkiaSharp.dll.
            for(int i=0;i<Managed.GetLength(0);i++)LoadManaged(Path.Combine(directory,Managed[i,0]),Managed[i,1]);
            var assembly=LoadManaged(presenter,pin);
            if(assembly.GetName().Name!="RichAudio.Shvdne.Monolith")
                throw new FileLoadException("Unexpected Monolith presenter identity",presenter);
            var factory=assembly.GetType(PresenterType,true).GetMethod("Create",BindingFlags.NonPublic|BindingFlags.Static);
            if(factory==null||factory.GetParameters().Length!=0||factory.ReturnType!=typeof(IMonolithPresenter))
                throw new FileLoadException("Unexpected Monolith presenter factory",presenter);
            var handles=new List<IntPtr>();
            try{
                for(int i=0;i<Native.GetLength(0);i++){
                    string path=Path.Combine(directory,Native[i,0]);
                    VerifyNativeLocation(path);
                    var module=LoadLibraryEx(path,IntPtr.Zero,0x100|0x800);
                    if(module==IntPtr.Zero)throw new Win32Exception(Marshal.GetLastWin32Error(),"Monolith native drawing library unavailable");
                    handles.Add(module);
                    VerifyNativeLocation(path);
                }
                assembly.GetType("RichAudio.Settings.InGame.MonolithDependencies",true)
                    .GetMethod("UsePreparedDirectory",BindingFlags.Public|BindingFlags.Static).Invoke(null,new object[]{directory});
                // A shutdown callback may only signal the renderer. Keep
                // these references through process exit, including script
                // domain reloads and native renderer disposal.
                return assembly;
            }catch{
                ReleaseNative(handles);
                throw;
            }
        }

        private static void ReleaseNative(List<IntPtr> handles)
        {for(int i=handles.Count-1;i>=0;i--)FreeLibrary(handles[i]);}

        internal static IMonolithPresenter Create(string root)
        {
            var assembly=Load(root);
            return (IMonolithPresenter)assembly.GetType(PresenterType,true)
                .GetMethod("Create",BindingFlags.NonPublic|BindingFlags.Static).Invoke(null,null);
        }
    }
}
#endif
