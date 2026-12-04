using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;

namespace RichAudio.Beacon.Transport {
 [DataContract] public sealed class GameplayOperatingSample {
  [DataMember(Name="id",IsRequired=true)]public string Id;
  [DataMember(Name="generation",IsRequired=true)]public int Generation;
  [DataMember(Name="model",IsRequired=true)]public uint Model;
  [DataMember(Name="context",IsRequired=true)]public string Context;
  [DataMember(Name="beforeQpc",IsRequired=true)]public long Before;
  [DataMember(Name="afterQpc",IsRequired=true)]public long After;
  [DataMember(Name="observedQpc",IsRequired=true)]public long Observed;
  [DataMember(Name="expiresQpc",IsRequired=true)]public long Expires;
  [DataMember(Name="operatingPoint",IsRequired=true)]public double OperatingPoint;
  [DataMember(Name="running",IsRequired=true)]public bool Running;
 }
 [DataContract] public sealed class GameplayOperatingBatch {
  [DataMember(Name="session",IsRequired=true)]public string Session;
  [DataMember(Name="poseSequence",IsRequired=true)]public long PoseSequence;
  [DataMember(Name="sequence",IsRequired=true)]public long Sequence;
  [DataMember(Name="clockFrequency",IsRequired=true)]public long Frequency;
  [DataMember(Name="samples",IsRequired=true)]public GameplayOperatingSample[] Samples;
  const byte Marker=0x4f;
  static DataContractJsonSerializer Serializer(){return new DataContractJsonSerializer(typeof(GameplayOperatingBatch));}
  public static bool IsOperating(byte[] bytes){return bytes!=null&&bytes.Length>0&&bytes[0]==Marker;}
  public void Validate(string session){
   Protocol.Check(Session==session&&Sequence>0&&PoseSequence>=0&&Frequency==Stopwatch.Frequency&&
    Samples!=null&&Samples.Length>0&&Samples.Length<=2,"operating batch identity and bound");
   var contexts=new HashSet<string>();
   foreach(var s in Samples){
    Protocol.Check(s!=null&&s.Model==0xf9300cc5u&&s.Generation>0&&(s.Context=="player"||s.Context=="npc")&&
     contexts.Add(s.Context)&&s.Id!=null&&System.Text.RegularExpressions.Regex.IsMatch(s.Id,"\\A[\\w:-]{1,64}\\z")&&
     s.Before>0&&s.After>=s.Before&&s.After-s.Before<=Frequency/100&&s.Observed==s.Before+(s.After-s.Before)/2&&
     s.Expires>s.Observed&&s.Expires-s.Observed<=Frequency/4&&
     Protocol.Finite(s.OperatingPoint)&&s.OperatingPoint>=0&&s.OperatingPoint<=1,"bounded original operating observation");
   }
  }
  public bool Matches(GameplayFrame parent,long now){
   if(parent==null||parent.Session!=Session||parent.Listener.Sequence!=PoseSequence||!parent.Listener.Valid||parent.Listener.Paused||
      now>=parent.Listener.ObservationTicks+Frequency/4||parent.ValidThroughTicks>0&&now>=parent.ValidThroughTicks)return false;
   foreach(var s in Samples){
    if(s.After>now||now>=s.Expires||s.Before<parent.Listener.ObservationTicks)return false;
    if(!Array.Exists(parent.Vehicles,v=>v.Valid&&v.Id==s.Id&&v.Generation==s.Generation&&v.Context==s.Context&&
       v.Model==s.Model&&v.ObservationTicks<=s.Before))return false;
   }
   return true;
  }
  public byte[] Encode(string session){
   Validate(session);
   using(var m=new MemoryStream()){m.WriteByte(Marker);Serializer().WriteObject(m,this);return m.ToArray();}
  }
  public static GameplayOperatingBatch Decode(byte[] bytes,string session){
   Protocol.Check(IsOperating(bytes)&&bytes.Length<=4096,"bounded operating packet");
   using(var m=new MemoryStream(bytes,1,bytes.Length-1)){
    var batch=(GameplayOperatingBatch)Serializer().ReadObject(m);
    Protocol.Check(batch!=null,"operating batch required");batch.Validate(session);return batch;
   }
  }
 }
 internal sealed class GameplayOperatingPending {
  sealed class Lifetime {
   internal long FirstPose,FirstTicks,Sequence,Observed;
   internal GameplayOperatingBatch Pending;
  }
  readonly object gate=new object();
  readonly Dictionary<string,Lifetime> lifetimes=new Dictionary<string,Lifetime>();
  readonly List<object> rows;
  readonly string session;
  GameplayFrame pose;
  internal GameplayOperatingPending(string session){
   this.session=session;
   if(Environment.GetEnvironmentVariable("RICHAUDIO_OPERATING_DELIVERY_TRACE10")=="1")rows=new List<object>();
  }
  static string Key(string id,int generation,uint model,string context){return id+"/"+generation+"/"+model+"/"+context;}
  bool Current(long now){return pose!=null&&pose.Listener.Valid&&!pose.Listener.Paused&&
   now<pose.Listener.ObservationTicks+Stopwatch.Frequency/4&&(pose.ValidThroughTicks<=0||now<pose.ValidThroughTicks);}
  internal void Pose(GameplayFrame frame,long now){
   lock(gate){
    if(frame.Session!=session||pose!=null&&frame.Listener.Sequence<=pose.Listener.Sequence)return;
    if(!Current(now))Clear("pose-expired",now);
    pose=frame;
    var current=new HashSet<string>();
    if(Current(now))foreach(var v in frame.Vehicles){
     if(!v.Valid||v.Model!=0xf9300cc5u)continue;
     var key=Key(v.Id,v.Generation,v.Model,v.Context);
     current.Add(key);
     if(!lifetimes.ContainsKey(key))lifetimes.Add(key,new Lifetime{FirstPose=frame.Listener.Sequence,
      FirstTicks=Math.Max(v.ObservationTicks,frame.Listener.ObservationTicks)});
    }
    foreach(var key in lifetimes.Keys.Where(k=>!current.Contains(k)).ToArray()){
     Mark("withdrawn",lifetimes[key].Pending,now);lifetimes.Remove(key);
    }
   }
  }
  void Clear(string reason,long now){
   foreach(var life in lifetimes.Values)Mark(reason,life.Pending,now);
   lifetimes.Clear();
  }
  internal void Offer(GameplayOperatingBatch batch,long now){
   lock(gate){
    if(!Current(now))Clear("pose-expired",now);
    foreach(var sample in batch.Samples){
     var item=new GameplayOperatingBatch{Session=batch.Session,PoseSequence=batch.PoseSequence,
      Sequence=batch.Sequence,Frequency=batch.Frequency,Samples=new[]{sample}};
     Mark("offered",item,now);
     Lifetime life;
     if(batch.Session!=session||!Current(now)||!lifetimes.TryGetValue(Key(sample.Id,sample.Generation,sample.Model,sample.Context),out life)||
        batch.PoseSequence<life.FirstPose||batch.PoseSequence>pose.Listener.Sequence||sample.Before<life.FirstTicks||
        sample.After>now||now>=sample.Expires||batch.Sequence<=life.Sequence||sample.Observed<=life.Observed){
      Mark("rejected",item,now);continue;
     }
     Mark(life.Pending!=null&&life.Pending.Samples[0].Expires<=now?"expired":"superseded",life.Pending,now);
     life.Pending=item;life.Sequence=batch.Sequence;life.Observed=sample.Observed;
     Mark("accepted",item,now);
    }
   }
  }
  internal GameplayOperatingBatch[] Take(long now){
   lock(gate){
    if(!Current(now)){Clear("pose-expired",now);return new GameplayOperatingBatch[0];}
    var pending=new List<GameplayOperatingBatch>();
    foreach(var life in lifetimes.Values){
     var item=life.Pending;life.Pending=null;
     if(item==null)continue;
     if(item.Samples[0].Expires<=now){Mark("expired",item,now);continue;}
     Mark("dequeued",item,now);pending.Add(item);
    }
    return pending.OrderBy(b=>b.Sequence).ToArray();
   }
  }
  internal void Mark(string state,GameplayOperatingBatch item,long now){
   if(rows==null||item==null)return;
   var sample=item.Samples[0];
   lock(gate)if(rows.Count<32768)rows.Add(new{state,item.Session,item.Sequence,item.PoseSequence,sample.Id,
    sample.Generation,sample.Context,sample.Model,sample.Observed,sample.Expires,qpc=now});
  }
  internal object[] Readback(){lock(gate)return rows==null?new object[0]:rows.ToArray();}
 }
}
