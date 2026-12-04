using System;
using System.Collections.Generic;
using System.IO;

namespace RichAudio.Beacon.Windows {
 internal sealed class GameplayTerminal {
  internal long FadeDeadlineQpc, CreditSealedQpc, Authorized, Flushed, PipeEofQpc;
  internal string CreditSealObserver;
  internal int CreditSealReserveFrames, DeviceFreeCallbackEpoch, CreditChecksDeferred;
  internal long Framed, Rejected, LastCreditAuthorizedQpc, LastCreditFlushedQpc, FirstRejectionQpc;
  internal string ReadFault, ReadPhase;
  internal int ReadBytes;
  internal Dictionary<string,object> Producer;
  internal bool ProducerExitedBeforeContainment, ContainmentClosed, ProducerStreamsClosed, ThreadsJoined;
  internal int? ProducerExitCode;
  internal bool DiagnosticsEof;
  internal bool OwnerControlExited;
  internal string DiagnosticsFault, OwnerControlLifetime;

  // A full pre-authorized packet still needs framing after the fence.
  // Preserve the exact bytes of an interrupted header or payload.
  internal static bool ReadPart(Stream stream,byte[] buffer,int count,ref int bytes){
   bytes=0;
   while(bytes<count){
    int next=stream.Read(buffer,bytes,count-bytes);
    if(next==0)return false;
    bytes+=next;
   }
   return true;
  }

  long ProducerCount(string key){
   object value;
   if(Producer==null||!Producer.TryGetValue(key,out value))return -1;
   if(value is int&&(int)value>=0)return (int)value;
   if(value is long&&(long)value>=0)return (long)value;
   return -1;
  }

  internal void Reject(){
   if(Rejected++==0)FirstRejectionQpc=System.Diagnostics.Stopwatch.GetTimestamp();
  }

  internal object Snapshot(string reason,long fence,long admitted,long lastAdmissionQpc,PcmRing ring,int startup,int startupRetired,int held,out bool verified){
   long consumed=ring.ConsumedFrames,supplied=consumed-ring.UnderflowFrames-ring.EndSilenceFrames;
   long retired=ring.ConsumedBlocks,partial=supplied-retired*512;
   int residual=ring.BufferedFrames,pending=ring.PendingCredits;
   long credited=ProducerCount("creditsReceived"),began=ProducerCount("rendersStarted"),produced=ProducerCount("packetsProduced");
   long written=ProducerCount("packetsWritten"),cancelled=ProducerCount("creditsCancelled");
   bool creditBalance=Authorized==Flushed&&Flushed==credited&&credited==produced+cancelled&&
    Authorized+startupRetired+held+pending==startup+retired&&cancelled>=0&&began>=produced&&began<=credited;
   bool packetBalance=written==Framed&&Framed==admitted+Rejected&&produced==written;
   bool sinkBalance=partial>=0&&partial<512&&admitted*512==supplied+residual;
   bool closed=ThreadsJoined&&DiagnosticsEof&&DiagnosticsFault==null&&ProducerExitedBeforeContainment&&
    ContainmentClosed&&ProducerStreamsClosed;
   bool producerCleanExit=ProducerExitCode==0;
   bool parsed=PipeEofQpc>fence&&ReadFault==null;
   bool rawProducedEqualsAdmitted=produced==admitted;
   bool rawIssuedEqualsProduced=Flushed==produced;
   bool fenceRespected=LastCreditAuthorizedQpc<=fence&&LastCreditFlushedQpc<=fence&&lastAdmissionQpc<=fence&&
    (Rejected==0||FirstRejectionQpc>=fence);
   verified=creditBalance&&packetBalance&&sinkBalance&&closed&&producerCleanExit&&parsed&&fenceRespected&&rawProducedEqualsAdmitted&&rawIssuedEqualsProduced;
   return new{schema=1,reason,terminalFenceQpc=fence,fadeDeadlineQpc=FadeDeadlineQpc,creditSealedQpc=CreditSealedQpc,
    creditSealObserver=CreditSealObserver,creditSealReserveFrames=CreditSealReserveFrames,creditChecksDeferred=CreditChecksDeferred,
    pcmEofQpc=PipeEofQpc,
    framingFault=ReadFault,faultPhase=ReadFault==null?null:ReadPhase,faultPhaseBytes=ReadFault==null?0:ReadBytes,
    host=new{startupCredits=startup,authorizedCredits=Authorized,issuedCredits=Flushed,returnedCredits=retired,
     lastCreditAuthorizedQpc=LastCreditAuthorizedQpc,lastCreditFlushedQpc=LastCreditFlushedQpc,lastAdmissionQpc,firstRejectionQpc=FirstRejectionQpc,
     startupCreditsRetired=startupRetired,heldCredits=held,ringPendingCredits=pending,
     framedBlocks=Framed,admittedBlocks=admitted,terminalRejectedBlocks=Rejected,
     firstRejectedSequence=Rejected==0?(long?)null:admitted},
    producer=Producer,
    callback=new{requestedFrames=consumed,suppliedFrames=supplied,retiredBlocks=retired,partialBlockFrames=partial,
     residualFrames=residual,underflowFrames=ring.UnderflowFrames,endSilenceFrames=ring.EndSilenceFrames},
    closure=new{threadsJoined=ThreadsJoined,ownerControlExited=OwnerControlExited,ownerControlLifetime=OwnerControlLifetime,
     diagnosticsEof=DiagnosticsEof,diagnosticsFault=DiagnosticsFault,
     producerExitedBeforeContainment=ProducerExitedBeforeContainment,producerExitCode=ProducerExitCode,
     containmentClosed=ContainmentClosed,producerStreamsClosed=ProducerStreamsClosed},
    creditBalance,packetBalance,sinkBalance,cleanFramedEof=parsed,ownedClosure=closed,producerCleanExit,fenceRespected,
    rawProducedEqualsAdmitted,rawIssuedEqualsProduced,verified};
  }
 }
}
