using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using RichAudio.Beacon.Transport;

namespace RichAudio.Integration
{
    [DataContract]
    public sealed class RouteObservationRow
    {
        [DataMember(Name="capturedQpc")] public long Captured;
        [DataMember(Name="startedQpc",EmitDefaultValue=false)] public long Started;
        [DataMember(Name="status",EmitDefaultValue=false)] public string Status;
        [DataMember(Name="frame")] public GameplayFrame Frame;
        [DataMember(Name="operatingEvidence")] public string[] OperatingEvidence;
        [DataMember(Name="vehicleRejections",EmitDefaultValue=false)] public RouteVehicleRejection[] VehicleRejections;
    }

    [DataContract]
    public sealed class RouteObservationBinding
    {
        [DataMember(Name="run")] public string Run;
        [DataMember(Name="gameSha256")] public string GameSha256;
        [DataMember(Name="apiSha256")] public string ApiSha256;
        [DataMember(Name="adapterSha256")] public string AdapterSha256;
        [DataMember(Name="configurationSha256")] public string ConfigurationSha256;
        [DataMember(Name="processId")] public int ProcessId;
        [DataMember(Name="processStartUtc")] public string ProcessStartUtc;

        internal static bool Token(string value,int length)
        {
            if(value==null||value.Length!=length)return false;
            foreach(char c in value)if(!(c>='a'&&c<='f'||c>='0'&&c<='9'))return false;
            return true;
        }
        internal bool Valid()
        {
            DateTimeOffset started;
            return Token(Run,32)&&Token(GameSha256,64)&&Token(ApiSha256,64)&&Token(AdapterSha256,64)&&
                Token(ConfigurationSha256,64)&&ProcessId>0&&ProcessStartUtc!=null&&ProcessStartUtc.Length<=40&&
                ProcessStartUtc.EndsWith("Z",StringComparison.Ordinal)&&DateTimeOffset.TryParse(ProcessStartUtc,
                System.Globalization.CultureInfo.InvariantCulture,System.Globalization.DateTimeStyles.RoundtripKind,out started);
        }
        public void ClaimNew(string filename)
        {
            if(!Valid())throw new InvalidDataException("Exact route capture binding required");
            using(var file=new FileStream(filename,FileMode.CreateNew,FileAccess.Write,FileShare.Read)){
                new DataContractJsonSerializer(typeof(RouteObservationBinding)).WriteObject(file,this);
                file.Flush(true);
            }
        }
    }

    [DataContract]
    public sealed class RouteObservationTake
    {
        [DataMember(Name="schema")] public int Schema=1;
        [DataMember(Name="session")] public string Session;
        [DataMember(Name="source")] public string Source;
        [DataMember(Name="frequency")] public long Frequency;
        [DataMember(Name="startQpc")] public long Start;
        [DataMember(Name="endQpc")] public long End;
        [DataMember(Name="durationSeconds")] public int Duration;
        [DataMember(Name="sampleHz")] public int SampleHz;
        [DataMember(Name="maximumVehicles")] public int MaximumVehicles;
        [DataMember(Name="complete")] public bool Complete;
        [DataMember(Name="binding",EmitDefaultValue=false)] public RouteObservationBinding Binding;
        [DataMember(Name="rows")] public RouteObservationRow[] Rows;

        // Writer-thread only. A truncated serialization never appears under the
        // final name, and an earlier artifact cannot be replaced.
        public void SaveNew(string destination)
        {
            string temporary=destination+"."+Guid.NewGuid().ToString("N")+".pending";
            try {
                using(var file=new FileStream(temporary,FileMode.CreateNew,FileAccess.Write,FileShare.None)){
                    new DataContractJsonSerializer(typeof(RouteObservationTake),null,Int32.MaxValue,false,null,false).WriteObject(file,this);
                    if(file.Length>32*1024*1024)throw new InvalidDataException("Route observation file exceeds its byte bound");
                    file.Flush(true);
                }
                File.Move(temporary,destination);
            } finally {
                if(File.Exists(temporary))File.Delete(temporary);
            }
        }
    }

    // The script callback only retains bounded, already validated wire frames.
    // It never reads a file, serializes, or waits on the writer.
    public sealed class RouteObservationCapture
    {
        readonly object gate=new object();
        readonly string session,source;
        readonly RouteObservationBinding binding;
        readonly int duration,sampleHz,maximumVehicles,maximumRows;
        readonly List<RouteObservationRow> rows;
        long start,deadline,last;
        bool taken;

        public RouteObservationCapture(string session,int duration,int sampleHz,int maximumVehicles,string source,RouteObservationBinding binding=null)
        {
            if(session==null||!System.Text.RegularExpressions.Regex.IsMatch(session,"\\A[a-f0-9]{32}\\z")||
                duration<1||duration>60||sampleHz<1||sampleHz>20||maximumVehicles<1||maximumVehicles>8||
                (source!="authored-fixture"&&source!="shvdne-native-observation")||
                (source=="shvdne-native-observation"&&(binding==null||!binding.Valid()))||
                (source=="authored-fixture"&&binding!=null))
                throw new ArgumentException("Bounded route observation configuration required");
            this.session=session;this.source=source;this.duration=duration;this.sampleHz=sampleHz;this.maximumVehicles=maximumVehicles;
            this.binding=binding;
            maximumRows=duration*sampleHz+1;
            rows=new List<RouteObservationRow>(maximumRows);
        }

        public bool Arm(long timestamp)
        {
            lock(gate){
                if(start!=0||timestamp<=0||timestamp>9007199254740991L-duration*Stopwatch.Frequency)return false;
                start=timestamp;
                deadline=start+duration*Stopwatch.Frequency;
                return true;
            }
        }

        bool Sampling(long timestamp){return !taken&&start>0&&timestamp>=start&&timestamp<deadline&&rows.Count<maximumRows;}
        public bool IsSampling(long timestamp){lock(gate)return Sampling(timestamp);}

        public bool Offer(GameplayFrame frame,long timestamp,long began=0,string status=null,RouteVehicleRejection[] vehicleRejections=null)
        {
            lock(gate){
                if(!Sampling(timestamp)||timestamp<=last||began!=0&&(began<start||began>timestamp))return false;
                if(vehicleRejections!=null&&vehicleRejections.Length>RouteVehicleRejection.MaximumPerFrame)return false;
                if(frame!=null&&(frame.Session!=session||frame.Listener.ObservationTicks>timestamp||
                    frame.ValidThroughTicks<=timestamp||frame.Vehicles.Length>maximumVehicles||
                    frame.VehicleObservations02==null||frame.VehicleObservations02.Length>maximumVehicles))return false;
                var evidence=new string[frame==null?0:frame.Vehicles.Length];
                for(int i=0;i<evidence.Length;i++)evidence[i]=frame.Vehicles[i].SourceOperatingEvidence;
                rows.Add(new RouteObservationRow{Captured=timestamp,Started=began,Status=status,Frame=frame,OperatingEvidence=evidence,
                    VehicleRejections=vehicleRejections==null||vehicleRejections.Length==0?null:vehicleRejections});
                last=timestamp;
                return true;
            }
        }

        public RouteObservationTake Take(long timestamp,bool stopping)
        {
            lock(gate){
                if(taken||start==0||(!stopping&&timestamp<deadline&&rows.Count<maximumRows))return null;
                taken=true;
                return new RouteObservationTake{
                    Session=session,Source=source,Frequency=Stopwatch.Frequency,Start=start,
                    End=Math.Max(start,Math.Min(timestamp,deadline)),Duration=duration,Binding=binding,
                    SampleHz=sampleHz,MaximumVehicles=maximumVehicles,Complete=timestamp>=deadline,
                    Rows=rows.ToArray()
                };
            }
        }
    }
}
