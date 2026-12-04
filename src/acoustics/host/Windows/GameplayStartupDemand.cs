using System;
using System.Diagnostics;
using System.Threading;

namespace RichAudio.Beacon.Windows {
 // Only the opted-in prepared route uses this pre-Start guard. Occupancy
 // remains owned by the original credit window, which is never enlarged.
 internal sealed class GameplayStartupDemand {
  readonly long[] admitted = new long[PcmRing.Slots];
  readonly long margin = (Stopwatch.Frequency * 8 + 999) / 1000;
  internal void Admitted(long block,long ticks){
   if(block>=0&&block<admitted.Length)Interlocked.Exchange(ref admitted[(int)block],ticks);
  }
  internal long FirstDemandNotBefore(int frames){
   if(frames<=0||frames>admitted.Length*512)throw new ArgumentOutOfRangeException("frames");
   long ticks=Interlocked.Read(ref admitted[(frames-1)/512]);
   return ticks==0?0:checked(ticks+margin);
  }
  internal bool Wait(int frames,long deadline,Func<bool> stopped){
   using(var timer=new GameplayFixtureWait()){
    while(!stopped()){
     long now=Stopwatch.GetTimestamp(),due=FirstDemandNotBefore(frames);
     if(now>=deadline)return false;
     if(due>0&&now>=due)return true;
     if(due>0&&due<=deadline)timer.Until(due);else Thread.Sleep(1);
    }
   }
   return false;
  }
 }
}
