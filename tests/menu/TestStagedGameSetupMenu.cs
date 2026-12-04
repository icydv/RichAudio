using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using GTA.Native;
using RichAudio.Integration;
using RichAudio.Integration.Shvdne;
using RichAudio.Settings.InGame;

internal static class StagedGameSetupMenu
{
    private sealed class StagedMenuRequest
    {
        public string payload {get;set;}
        public string gameExecutable {get;set;}
        public string launcherSha256 {get;set;}
        public string[] actions {get;set;}
        public string expectedState {get;set;}
        public string expectedSourceText {get;set;}
        public string receiptPath {get;set;}
        public string monolithAssetRoot {get;set;}
    }

    internal static void Click(ShvdneMenu menu,string label)
    {
        var frame=AuthoredMonolithPresenter.LastFrame;
        var hit=frame.Regions.SingleOrDefault(region=>region.AccessibleName==label);
        TestShvdneMenu.Check(hit!=null,"Control unavailable: "+label+" ("+String.Join(", ",frame.Regions.Select(r=>r.AccessibleName))+")");
        Function.PointerX=(hit.X+hit.Width/2)/(frame.Width-1);
        Function.PointerY=(hit.Y+hit.Height/2)/(frame.Height-1);
        Function.Held.Add(237);
        TestShvdneMenu.Frame(menu);
        TestShvdneMenu.Frame(menu);
        Function.Held.Clear();
        TestShvdneMenu.Frame(menu);
    }

    private static void WaitForSetupMenu(ShvdneMenu menu,GameSetupController controller)
    {
        var clock=Stopwatch.StartNew();
        while(controller.Busy&&clock.Elapsed.TotalMinutes<121)Thread.Sleep(35);
        TestShvdneMenu.Check(!controller.Busy,"The setup worker remained busy.");
        TestShvdneMenu.Frame(menu);
    }

    private static object SetupFrameEvidence(string action,GameSetupView view)
    {
        return new {
            action, view.State,view.Profile,view.Policy,view.Phase,view.Reason,view.Selected,view.Prepared,view.Active,
            view.GenerationId,view.ReceiptSha256,view.FileSelectionObserved,view.Storage,
            sourceCount=view.Sources.Count,sample=view.Sources.Take(5).ToArray(),
            drawnText=Function.Text.ToArray(),
            controls=AuthoredMonolithPresenter.LastFrame.Regions.Select(r=>r.AccessibleName).ToArray()
        };
    }

    internal static void Run(string sidecar,string requestPath)
    {
        var json=new JavaScriptSerializer{MaxJsonLength=4194304};
        var request=json.Deserialize<StagedMenuRequest>(File.ReadAllText(requestPath));
        var labels=new Dictionary<MenuAction,string>{
            {MenuAction.SetupGame,"Set up RichAudio"},{MenuAction.RefreshGame,"Refresh game setup"},
            {MenuAction.RebuildGameSetup,"Full rebuild"},{MenuAction.ResumeGameSetup,"Resume setup"},
            {MenuAction.CancelGameSetup,"Cancel setup"},{MenuAction.StockSoundsOnly,"Process stock sounds only"},
            {MenuAction.FollowGameSounds,"Follow GTA's sounds"}
        };
        var evidence=new List<object>();
        var accepted=new List<MenuAction>();
        using(var controller=new GameSetupController(request.payload,request.gameExecutable,request.launcherSha256))
        {
            int firstOpenChecks=0;
            var menu=new ShvdneMenu(sidecar,new AuthoredMonolithPresenter(),nativeAudioOnly:true,
                mapStatus:()=>new MapSetupStatus(MapSetupStage.Missing),gameSetupStatus:()=>controller.Snapshot,
                checkGameSetup:()=>{firstOpenChecks++;return controller.RequestCheck();},
                requestGameSetup:action=>{
                    if(!controller.Request(action))return false;
                    accepted.Add(action);
                    return true;
                });
            try
            {
                TestShvdneMenu.Tap(menu,Keys.F10);
                Thread.Sleep(1450);
                WaitForSetupMenu(menu,controller);
                TestShvdneMenu.Check(firstOpenChecks==1,"First F10 failed to start exactly one setup check.");
                evidence.Add(SetupFrameEvidence("Open F10",controller.Snapshot));
                Click(menu,"Sound sources");
                TestShvdneMenu.Check(TestShvdneMenu.Shows("Selected")&&TestShvdneMenu.Shows("Prepared")&&
                    TestShvdneMenu.Shows("Live playback")&&TestShvdneMenu.Shows("NATIVE FALLBACK")&&
                    TestShvdneMenu.Shows("GTA keeps its original vehicle sounds."),
                    "The source page must show file selection and preparation alongside current GTA fallback.");
                evidence.Add(SetupFrameEvidence("Sound sources",controller.Snapshot));
                for(int index=0;index<request.actions.Length;index++)
                {
                    MenuAction action=(MenuAction)Enum.Parse(typeof(MenuAction),request.actions[index],false);
                    Click(menu,labels[action]);
                    TestShvdneMenu.Check(accepted.Count==index+1&&accepted[index]==action,"The control did not dispatch once: "+labels[action]);
                    bool cancellingNext=index+1<request.actions.Length&&request.actions[index+1]=="CancelGameSetup";
                    if(!cancellingNext)WaitForSetupMenu(menu,controller);
                    evidence.Add(SetupFrameEvidence(labels[action],controller.Snapshot));
                }
                var last=controller.Snapshot;
                if(!String.IsNullOrEmpty(request.expectedState))
                    TestShvdneMenu.Check(last.State==request.expectedState,"Expected "+request.expectedState+" but got "+last.State+" "+last.Reason);
                if(!String.IsNullOrEmpty(request.expectedSourceText))
                {
                    int pages=(last.Sources.Count+4)/5;
                    for(int page=1;page<pages&&!TestShvdneMenu.Shows(request.expectedSourceText);page++)Click(menu,"Next page");
                    TestShvdneMenu.Check(TestShvdneMenu.Shows(request.expectedSourceText),"Source text was absent from rendered pages: "+request.expectedSourceText);
                    evidence.Add(SetupFrameEvidence("Source witness",last));
                }
                TestShvdneMenu.Check(last.Active=="Live mount and playback unverified.","The staged data promoted live playback.");
                if(last.State=="Ready")TestShvdneMenu.Check(!String.IsNullOrEmpty(last.Storage)&&TestShvdneMenu.Shows(last.Storage),
                    "The source page must present the measured prepared file size.");
                string rasterPath=null;
#if SETUP_MENU_RASTER
                rasterPath=Path.ChangeExtension(request.receiptPath,".png");
                MonolithDependencies.Initialize(request.monolithAssetRoot);
                try{SaveFrame(rasterPath);}
                finally{MonolithDependencies.Shutdown();}
#endif
                File.WriteAllText(request.receiptPath,json.Serialize(new{
                    schema=1,kind="compiled-shvdne-f10-setup",launcherSha256=request.launcherSha256,
                    input="authored F10 and pointer",presenter="authored Monolith draw-command capture",
                    gameStarted=false,physicalEndpointOpened=false,firstOpenChecks,evidence,rasterPath
                }));
                Console.WriteLine("PASS compiled F10 setup actions="+accepted.Count+" state="+last.State+" receipt="+request.receiptPath);
            }
            finally
            {
                GTA.Game.KeysHeld.Clear();
                Function.Held.Clear();
                Function.PointerX=Function.PointerY=0;
                menu.Stop();
            }
        }
    }
#if SETUP_MENU_RASTER
    private static void SaveFrame(string path)
    {
        using(var renderer=new RichAudio.Settings.Monolith.MonolithRenderer())
        {
            renderer.Draw(AuthoredMonolithPresenter.LastFrame);
            renderer.Save(path);
        }
    }
#endif
}
