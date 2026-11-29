// Executes the production host serializer and persistent settings roundtrip.
// No GameplayHost instance, audio endpoint or game process is constructed.
using System;using System.Collections.Generic;using System.Web.Script.Serialization;using RichAudio.Beacon.Windows;
internal static class TestStreetSettingsWire01 {
 public static int Main(string[] args){try{
  string root=args[0],file=AcousticSettingsStore.DefaultPath(root);
  var original=new AcousticSettings("balanced","cpu",1,true,1,true,false,"experimental-additive",false,"F10",true,.4);
  AcousticSettingsStore.Save(root,file,original);var loaded=AcousticSettingsStore.Load(root,file);
  if(!loaded.SamePreferences(original))throw new Exception("persistent preference mismatch");
  string session=new String('a',32);
  var receipt=new Dictionary<string,object>{{"session",session},{"revision",1},{"blockSequence",2}};
  if(!GameplayHost.AppliedSettingsMatch(receipt,session,loaded.Revision,3)||
     GameplayHost.AppliedSettingsMatch(receipt,session,loaded.Revision,2)||
     GameplayHost.AppliedSettingsMatch(receipt,session,0,3)||
     GameplayHost.AppliedSettingsMatch(receipt,new String('b',32),loaded.Revision,3))
   throw new Exception("renderer receipt must match a received block, loaded revision and owned session");
  const long now=1780000000000L;
  var map=new Dictionary<string,object>{{"session",session},{"epoch","2026-01-01T00:00:00.0000000Z"},
   {"catalogueSha256",new String('b',64)},{"requestId",3},{"generation",1},{"blockSequence",2},
   {"manifestSha256",new String('a',64)},{"preparationRevision",1},
   {"activeSurfaces",1},{"reflectionPaths",1},{"mountedWorldVerified",false},{"validUntilUnixMs",now+150}};
  if(!GameplayHost.AppliedMapMatches(map,session,3,now)||
     GameplayHost.AppliedMapMatches(map,session,2,now)||
     GameplayHost.AppliedMapMatches(map,session,35,now)||
     GameplayHost.AppliedMapMatches(map,new String('c',32),3,now)||
     GameplayHost.AppliedMapMatches(map,session,3,now+150))
   throw new Exception("applied map evidence must be fresh and refer to recently admitted PCM in the same host session");
  map["activeSurfaces"]=0;
  if(GameplayHost.AppliedMapMatches(map,session,3,now))
   throw new Exception("missing renderer geometry cannot establish applied map evidence");
  var muted=(Dictionary<string,object>)new JavaScriptSerializer().DeserializeObject(GameplayHost.SettingsCommand(loaded,false,true,true));
  if(!Equals(muted["enabled"],false)||Convert.ToDouble(muted["volume"])!=0||!Equals(muted["mode"],"stock-fallback")||
     muted.ContainsKey("revision")||!Equals(muted["quality"],loaded.Quality)||!Equals(muted["reflections"],loaded.EarlyReflections))
   throw new Exception("silent preparation must mute output without acknowledging a saved playback preference");
  Console.WriteLine(GameplayHost.SettingsCommand(loaded,false));
  Console.WriteLine(GameplayHost.SettingsCommand(loaded,true,true));
  Console.WriteLine(GameplayHost.SettingsCommand(loaded,false,true));return 0;
 }catch(Exception e){Console.Error.WriteLine(e);return 1;}}
}
