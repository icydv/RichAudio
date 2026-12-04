using System;
using System.IO;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;

namespace RichAudio.Integration
{
    [DataContract]
    public sealed class ShvdneConfiguration
    {
        [DataMember(Name="schema",IsRequired=true)] public int Schema=1;
        [DataMember(Name="enabled",IsRequired=true)] public bool Enabled;
        [DataMember(Name="allowMemoryTelemetry",IsRequired=true)] public bool AllowMemoryTelemetry;
        [DataMember(Name="useEnhancedNativeTelemetry",EmitDefaultValue=false)] public bool UseEnhancedNativeTelemetry;
        [DataMember(Name="hostEnabled",IsRequired=true)] public bool HostEnabled;
        [DataMember(Name="menuEnabled",IsRequired=true)] public bool MenuEnabled=true;
        [DataMember(Name="soundMapEnabled",IsRequired=true)] public bool SoundMapEnabled;
        [DataMember(Name="worldWarmupEnabled",IsRequired=true)] public bool WorldWarmupEnabled;
        [DataMember(Name="sampleHz",IsRequired=true)] public int SampleHz=20;
        [DataMember(Name="operatingSampleHz",EmitDefaultValue=false)]public int OperatingSampleHz;
        [DataMember(Name="maximumVehicles",IsRequired=true)] public int MaximumVehicles=16;
        [DataMember(Name="transportValidationOnly",EmitDefaultValue=false)] public bool TransportValidationOnly;
        [DataMember(Name="startupTiming02B",EmitDefaultValue=false)] public bool StartupTiming02B;
        [DataMember(Name="routeObservationSeconds",EmitDefaultValue=false)] public int RouteObservationSeconds;
        [DataMember(Name="routeObservationRun",EmitDefaultValue=false)] public string RouteObservationRun;
        [DataMember(Name="quietShadowSha256",EmitDefaultValue=false)] public string QuietShadowSha256;
        [DataMember(Name="quietArchiveSha256",EmitDefaultValue=false)] public string QuietArchiveSha256;
        public bool HasX80QuietAssetBinding {get{return QuietArchiveSha256!=null;}}
        public bool ShouldCaptureObservations(bool soundMapRequested)
        { return RouteObservationSeconds==0&&(HostEnabled||WorldWarmupEnabled||OperatingSampleHz>0||!SoundMapEnabled||soundMapRequested); }
        public void Validate()
        {
            if(Schema!=1||SampleHz<1||SampleHz>20||MaximumVehicles<1||MaximumVehicles>32)
                throw new InvalidDataException("Unsupported integration configuration");
            if(OperatingSampleHz<0||OperatingSampleHz>60||
              OperatingSampleHz>0&&(!UseEnhancedNativeTelemetry||TransportValidationOnly))
                throw new InvalidDataException("Operating observation requires the opted-in native provider outside transport-only mode");
            if(StartupTiming02B&&!TransportValidationOnly)throw new InvalidDataException("Startup diagnostics require disarmed transport-only configuration");
            if(TransportValidationOnly&&(!HostEnabled||AllowMemoryTelemetry||UseEnhancedNativeTelemetry||MenuEnabled||SoundMapEnabled||WorldWarmupEnabled))throw new InvalidDataException("Transport validation excludes mechanical providers and auxiliary output");
            if(AllowMemoryTelemetry&&UseEnhancedNativeTelemetry)
                throw new InvalidDataException("Select one operating-point provider; automatic fallback is not supported");
            if(RouteObservationSeconds<0||RouteObservationSeconds>60||
                (RouteObservationSeconds>0)!=RouteObservationCaptureHasRun()||RouteObservationSeconds>0&&
                (!Enabled||HostEnabled||MenuEnabled||SoundMapEnabled||WorldWarmupEnabled||AllowMemoryTelemetry||
                 OperatingSampleHz!=0||TransportValidationOnly||StartupTiming02B||QuietArchiveSha256!=null||QuietShadowSha256!=null||
                 MaximumVehicles>8))
                throw new InvalidDataException("Route observation requires a bounded native-audio-only configuration");
            if(QuietShadowSha256!=null||QuietArchiveSha256!=null)
            {
                if(TransportValidationOnly||!IsSha256(QuietShadowSha256)||!IsSha256(QuietArchiveSha256))
                    throw new InvalidDataException("A paired X80 quiet-asset binding is required outside transport-only mode");
            }
            // These switches configure the independent observation/host paths;
            // no profile setter, suppression or probe switch exists here.
        }
        bool RouteObservationCaptureHasRun()
        {
            if(RouteObservationRun==null)return false;
            if(RouteObservationRun.Length!=32)throw new InvalidDataException("Bounded route observation run required");
            foreach(char c in RouteObservationRun)if(!(c>='a'&&c<='f'||c>='0'&&c<='9'))
                throw new InvalidDataException("Bounded route observation run required");
            return true;
        }
        static bool IsSha256(string value)
        {
            if(value==null||value.Length!=64)return false;
            foreach(char ch in value)if(!Uri.IsHexDigit(ch))return false;
            return true;
        }
        public static ShvdneConfiguration Read(string path)
        {
            string unusedDigest;
            return Read(path,out unusedDigest);
        }
        public static ShvdneConfiguration Read(string path,out string digest)
        {
            digest=null;
            if(!File.Exists(path))return new ShvdneConfiguration();
            using(var stream=File.OpenRead(path)){
                if(stream.Length>4096)throw new InvalidDataException("Bounded integration configuration required");
                using(var sha=System.Security.Cryptography.SHA256.Create())
                    digest=BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant();
                stream.Position=0;
                var value=(ShvdneConfiguration)new DataContractJsonSerializer(typeof(ShvdneConfiguration)).ReadObject(stream);
                if(value==null)throw new InvalidDataException("Missing integration configuration");value.Validate();return value;
            }
        }
    }
}
