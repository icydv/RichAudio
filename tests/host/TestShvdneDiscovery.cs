using System;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;

// No GTA class is constructed. Reproduce the reviewed API3 loader's script
// AppDomain, LoadFrom, recursive suffix resolution and full type enumeration.
public sealed class TestShvdneDiscovery : MarshalByRefObject
{
    private static void Need(bool condition,string reason)
    { if(!condition)throw new InvalidOperationException(reason); }

    public override object InitializeLifetimeService(){return null;}

    public void Run(string scripts,string apiPath,bool withRenderer)
    {
        var api=Assembly.LoadFrom(apiPath);
        ResolveEventHandler resolve=(sender,request)=>{
            string name=new AssemblyName(request.Name).Name;
            if(name=="ScriptHookVDotNet3")return api;
            var first=Directory.GetFiles(scripts,"*.dll",SearchOption.AllDirectories)
                .FirstOrDefault(path=>path.EndsWith(name+".dll",StringComparison.OrdinalIgnoreCase));
            if(first!=null)Console.WriteLine("SHVDNE fixture resolves "+name+" as "+Path.GetFileName(first));
            return first==null?null:Assembly.LoadFrom(first);
        };
        AppDomain.CurrentDomain.AssemblyResolve+=resolve;
        try{
            var entry=Assembly.LoadFrom(Path.Combine(scripts,"RichAudio.Shvdne.dll"));
            var sdk=api.GetType("GTA.Script",true);
            var types=entry.GetTypes();
            var scriptsFound=types.Where(type=>type.IsSubclassOf(sdk)).ToArray();
            Need(scriptsFound.Length==1&&scriptsFound[0].FullName=="RichAudio.Integration.Shvdne.RichAudioScript"&&
                scriptsFound[0].IsPublic&&scriptsFound[0].GetConstructor(Type.EmptyTypes)!=null,
                "The entry must expose exactly one public SHVDNE script");
            Need(!entry.GetReferencedAssemblies().Any(name=>name.Name.StartsWith("SkiaSharp",StringComparison.OrdinalIgnoreCase)||
                name.Name.StartsWith("HarfBuzz",StringComparison.OrdinalIgnoreCase)||name.Name=="RichAudio.Shvdne.Monolith"),
                "The script entry has a private renderer metadata reference");
            Need(!AppDomain.CurrentDomain.GetAssemblies().Any(assembly=>assembly.GetName().Name.StartsWith("SkiaSharp",StringComparison.OrdinalIgnoreCase)),
                "Discovery loaded a renderer dependency before script startup");
            Console.WriteLine("PASS full entry GetTypes before renderer loading. Types="+types.Length);

            string files=Path.Combine(scripts,"RichAudio");
            var prepare=entry.GetType("RichAudio.Integration.Shvdne.ShvdneMonolithPackage",true)
                .GetMethod("Load",BindingFlags.Static|BindingFlags.NonPublic);
            if(!withRenderer){
                try{prepare.Invoke(null,new object[]{files});}
                catch(TargetInvocationException error){
                    Need(error.InnerException is IOException,"Missing renderer must fail at the package boundary");
                    Console.WriteLine("PASS missing renderer leaves discovery intact and startup unavailable.");
                    return;
                }
                throw new InvalidOperationException("Missing renderer was admitted");
            }

            var companion=(Assembly)prepare.Invoke(null,new object[]{files});
            Need(!companion.GetReferencedAssemblies().Any(name=>name.Name.StartsWith("ScriptHookVDotNet",StringComparison.OrdinalIgnoreCase)),
                "Private companion must stay outside script discovery");
            Need(companion.GetTypes().All(type=>!type.IsSubclassOf(sdk)),"Private companion exposed a second SHVDNE script");
            var namespacePrefix="RichAudio.Settings.InGame.";
            Type preferences=entry.GetType(namespacePrefix+"MenuPreferences",true), status=entry.GetType(namespacePrefix+"MenuStatus",true);
            Type modelType=entry.GetType(namespacePrefix+"AcousticMenuModel",true);
            var model=Activator.CreateInstance(modelType);
            modelType.GetMethod("Open").Invoke(model,new[]{preferences.GetProperty("Defaults").GetValue(null,null),(object)true});
            var frame=modelType.GetMethod("BuildMonolithFrame",new[]{typeof(int),typeof(int),status})
                .Invoke(model,new[]{(object)1600,1000,status.GetMethod("NativeOnly").Invoke(null,null)});
            var rendererType=companion.GetType("RichAudio.Settings.Monolith.MonolithRenderer",true);
            using(var renderer=(IDisposable)Activator.CreateInstance(rendererType)){
                rendererType.GetMethod("Draw").Invoke(renderer,new[]{frame});
                var pixels=(IntPtr)rendererType.GetProperty("Pixels").GetValue(renderer,null);
                var stride=(int)rendererType.GetProperty("Stride").GetValue(renderer,null);
                Need(pixels!=IntPtr.Zero&&stride>=1600*4&&Marshal.ReadByte(pixels,3)==0&&
                    Marshal.ReadByte(pixels,500*stride+800*4+3)==255,
                    "The staged Monolith renderer must draw its opaque panel over transparent outside pixels");
            }
            Console.WriteLine("PASS exact staged managed and native Monolith, offscreen renderer and shared settings model.");

            var pendingMap=Activator.CreateInstance(modelType,new object[]{true});
            var stage=entry.GetType(namespacePrefix+"MapSetupStage",true);
            var setupStatus=entry.GetType(namespacePrefix+"MapSetupStatus",true);
            var missingMap=Activator.CreateInstance(setupStatus,new[]{Enum.Parse(stage,"Missing"),null,null});
            modelType.GetMethod("SetMapSetupStatus").Invoke(pendingMap,new[]{missingMap});
            modelType.GetMethod("Open").Invoke(pendingMap,new[]{preferences.GetProperty("Defaults").GetValue(null,null),(object)true});
            var gated=modelType.GetMethod("BuildMonolithFrame",new[]{typeof(int),typeof(int),status})
                .Invoke(pendingMap,new[]{(object)1600,1000,status.GetMethod("NativeOnly").Invoke(null,null)});
            var commands=(System.Collections.IEnumerable)gated.GetType().GetField("Commands").GetValue(gated);
            var words=commands.Cast<object>().Select(command=>(string)command.GetType().GetField("Text").GetValue(command)).ToArray();
            Need(words.Contains("Acoustic map required")&&words.Contains("Build acoustic map")&&words.Contains("Open SoundMap")&&
                !words.Contains("APPLY CHANGES"),"Exact staged setup must offer passive SoundMap before exposing Sound Settings");
            Console.WriteLine("PASS exact staged map gate includes passive SoundMap before verified readiness.");
        }catch(ReflectionTypeLoadException error){
            Console.Error.WriteLine(error);
            foreach(var loader in error.LoaderExceptions)if(loader!=null)Console.Error.WriteLine(loader);
            throw new InvalidOperationException("Script discovery failed full type enumeration.");
        }finally{AppDomain.CurrentDomain.AssemblyResolve-=resolve;}
    }

    public static int Main(string[] args)
    {
        try{
            for(int i=0;i<3;i++){
                bool withRenderer=i!=1;
                string scripts=Path.GetFullPath(withRenderer?args[0]:args[1]);
                var setup=new AppDomainSetup{
                    ApplicationBase=scripts,ShadowCopyFiles="true",ShadowCopyDirectories=scripts};
                var domain=AppDomain.CreateDomain("SHVDNE authored discovery "+i,null,setup);
                try{
                    var probe=(TestShvdneDiscovery)domain.CreateInstanceFromAndUnwrap(
                        typeof(TestShvdneDiscovery).Assembly.Location,typeof(TestShvdneDiscovery).FullName);
                    probe.Run(scripts,Path.GetFullPath(args[2]),withRenderer);
                }finally{AppDomain.Unload(domain);}
            }
            return 0;
        }catch(Exception error){Console.Error.WriteLine(error);}
        return 1;
    }
}
