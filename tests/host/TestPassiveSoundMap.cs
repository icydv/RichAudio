using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Web.Script.Serialization;
using RichAudio.Beacon.Windows;
using RichAudio.Integration;

internal static class TestPassiveSoundMap
{
    public static int Main(string[] args)
    {
        if(args.Length==2&&args[0]=="--validate"){
            try{InGameSettingsLink.Load(args[1]);Console.WriteLine("PASS strict passive sidecar");return 0;}
            catch(Exception error){Console.WriteLine("REJECT "+error.GetType().Name);return 2;}
        }
        string root=args[0],pointer=Path.Combine(root,"menu.json"),stop=Path.Combine(root,"stop-fixture");
        bool showWindow=args.Length>3&&args[3]=="window";
        bool map=args.Length>3&&args[3]=="view-only-map";
        bool sidecarFailure=args.Length>3&&args[3]=="sidecar-failure";
        bool startFailure=args.Length>3&&args[3]=="start-failure";
        bool onDemand=sidecarFailure||startFailure||args.Length>3&&args[3]=="demand";
        var json=new JavaScriptSerializer();
        File.WriteAllText(pointer,json.Serialize(new{schemaVersion=1,workspaceRoot=root,settingsPath=".local/settings.json",toggleKey="F10",controllerEnabled=!map,soundMap=new{enabled=true,autoStartService=!map,openWindow=showWindow,sampleHz=20,port=Int32.Parse(args[2]),nodeExecutable=args[1]}}));
        if(sidecarFailure)File.WriteAllText(pointer,"{broken");
        using(var bridge=new PassiveSoundMapBridge(pointer,viewOnlyMap:map,openOnRequest:onDemand)){
            bridge.Start();Thread.Sleep(350);
            if(!map&&File.Exists(Path.Combine(root,".local","soundmap","service.json")))throw new Exception("Service started before Story ready");
            bridge.SetStoryReady(true);
            if(sidecarFailure||startFailure){
                bridge.RequestOpen();
                string expected=sidecarFailure?"passive-failed-":"passive-open-failed-";
                var failureDeadline=Stopwatch.StartNew();
                while((!bridge.Diagnostic.StartsWith(expected,StringComparison.Ordinal)||bridge.WantsObservations)&&failureDeadline.ElapsedMilliseconds<2500)Thread.Sleep(20);
                if(!bridge.Diagnostic.StartsWith(expected,StringComparison.Ordinal)||bridge.WantsObservations)throw new Exception("A failed viewer kept requesting vehicle observations");
                if(sidecarFailure){
                    bridge.RequestOpen();
                    if(bridge.WantsObservations)throw new Exception("A terminal viewer restart requested vehicle observations");
                }
                Console.WriteLine("PASS failed SoundMap returns to idle");return 0;
            }
            if(onDemand){
                var configuration=new ShvdneConfiguration{Enabled=true,SoundMapEnabled=true};
                Thread.Sleep(500);
                if(File.Exists(Path.Combine(root,".local","soundmap","service.json")))throw new Exception("Service started without an explicit open request");
                if(configuration.ShouldCaptureObservations(bridge.WantsObservations))throw new Exception("Native-audio SoundMap did observation work while closed");
                if(!new ShvdneConfiguration{Enabled=true}.ShouldCaptureObservations(false)||
                    !new ShvdneConfiguration{Enabled=true,SoundMapEnabled=true,HostEnabled=true}.ShouldCaptureObservations(false)||
                    !new ShvdneConfiguration{Enabled=true,SoundMapEnabled=true,WorldWarmupEnabled=true}.ShouldCaptureObservations(false))
                    throw new Exception("A separate observation consumer was incorrectly gated by SoundMap");
                bridge.RequestOpen();
                if(!configuration.ShouldCaptureObservations(bridge.WantsObservations))throw new Exception("Open SoundMap did not enable observation work");
            }
            var deadline=Stopwatch.StartNew();long sequence=0;
            while(!File.Exists(stop)&&deadline.ElapsedMilliseconds<(showWindow?240000:15000)){
                long ticks=Stopwatch.GetTimestamp();long unix=(long)(DateTime.UtcNow-new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc)).TotalMilliseconds;
                bridge.Publish(new PassiveCameraSample{Sequence=sequence++,Generation=1,ObservationTicks=ticks,ObservedAtUnixMs=unix,
                    Position=map?new[]{0.0,0.0,1.0}:new[]{sequence*0.1,2.0,3.0},Forward=new[]{0.0,1.0,0.0},
                    Up=new[]{0.0,0.0,1.0},Velocity=null,Valid=true,Reason="device-free-injected-camera",
                    NearbyVehicles=onDemand?new[]{new PassiveNearbyVehicle{Model=0xf1234567,Position=new[]{5.0,6.0,7.0},PlayerDriver=true,ObservationTicks=ticks-Stopwatch.Frequency/100}}:null,
                    InteriorOutcome=map?"no-proxy":null,InteriorProxy=map?(int?)0:null,InteriorOffsetMs=map?(double?)0:null});Thread.Sleep(50);
            }
            if(!File.Exists(stop))throw new Exception("Passive fixture completion bound");
            if(args.Length>3&&args[3]=="abort"){
                var callback=Stopwatch.StartNew();bridge.AbortAndCloseContainment();callback.Stop();
                if(callback.ElapsedMilliseconds>=250)throw new Exception("framework abort must not wait for service cleanup");
            }else bridge.RequestStop();
        }
        Console.WriteLine("PASS actual passive worker / original sample timestamps / owned Node service / no audio or sensing");return 0;
    }
}
