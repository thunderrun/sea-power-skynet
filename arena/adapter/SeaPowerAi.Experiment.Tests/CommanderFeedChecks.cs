using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.ComponentModel;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests;

internal static class CommanderFeedChecks
{
    private sealed class TestRow : ICommanderFeedRow<string>,INotifyPropertyChanged
    {
        public event PropertyChangedEventHandler? PropertyChanged;
        public string Name {get;}
        public int Color {get;private set;}
        public string LatestTime {get;private set;}="";
        public string Latest {get;private set;}=CommanderFeedStore<TestRow,string>.EmptyLatestText;
        public ObservableCollection<string> Entries {get;}
        public List<string> Notifications {get;}=new List<string>();

        internal TestRow(string name,int color,string empty)
        {
            Name=name;Color=color;
            Entries=new ObservableCollection<string>{empty};
        }

        public void SetLatest(string time,string latest)
        {
            if(LatestTime!=time){LatestTime=time;Notify(nameof(LatestTime));}
            if(Latest!=latest){Latest=latest;Notify(nameof(Latest));}
        }

        public void SetColor(int color)
        {
            if(Color==color)return;
            Color=color;Notify(nameof(Color));
        }

        private void Notify(string prop)
        {
            Notifications.Add(prop);
            PropertyChanged?.Invoke(this,new PropertyChangedEventArgs(prop));
        }
    }

    internal static void Run()
    {
        static void Check(bool condition,string message){if(!condition)throw new Exception(message);}

        const string empty=CommanderFeedStore<TestRow,string>.EmptyFeedText;
        var store=new CommanderFeedStore<TestRow,string>((name,color,emptyEntry)=>new TestRow(name,color,emptyEntry),empty);

        // 1. Initial roster always has All commanders then Theater, both empty.
        Check(store.Roster.Count==2,"Initial roster has All commanders and Theater");
        Check(store.Roster[0].Name=="All commanders","First row is All commanders");
        Check(store.Roster[1].Name=="Theater","Second row is Theater");
        Check(store.AllCommanders.Latest=="Latest: No transmissions received.","All commanders starts with empty Latest");
        Check(store.Theater.Latest=="Latest: No transmissions received.","Theater starts with empty Latest");
        Check(store.AllCommanders.Entries.Count==1&&store.AllCommanders.Entries[0]==empty,"All commanders starts with empty placeholder");

        // 2. Theater own report updates All commanders and Theater with Latest formatting and collapsed whitespace.
        store.AddReport(new CommanderReport{
            SessionId="s1",SceneGeneration=1,Time="08:01:00 Z",Sender="Theater",SenderColor=0xe2e3e5,
            Text="Opening picture:\n\n• Launching 2 F-14A CAP\n• Holding surface group"
        },"theater-1");
        Check(store.Roster.Count==2,"Theater report does not duplicate Theater row");
        Check(store.AllCommanders.Entries.Count==1&&store.AllCommanders.Entries[0]=="theater-1","All commanders replaces empty placeholder");
        Check(store.AllCommanders.Latest=="Latest: Theater: Opening picture: • Launching 2 F-14A CAP • Holding surface group",
            "All commanders Latest includes sender and collapses multiline text");
        Check(store.Theater.Latest=="Latest: Opening picture: • Launching 2 F-14A CAP • Holding surface group",
            "Theater Latest omits redundant own sender name");
        Check(store.Theater.LatestTime=="08:01:00 Z","LatestTime trims cleanly");
        Check(store.Theater.Notifications.Contains(nameof(TestRow.Latest)),"Row notifies Latest changes");

        // 3. Directed Theater -> Strike Group order creates Strike Group row and routes to All, Theater, and Strike Group.
        store.AddReport(new CommanderReport{
            SessionId="s1",SceneGeneration=1,Time="08:02:00 Z",Sender="Theater",SenderColor=0xe2e3e5,
            Recipient="Strike Group",RecipientColor=0x96bcff,Text="Order: Intercept convoy north of Guam."
        },"order-1");
        Check(store.Roster.Count==3&&store.Roster[2].Name=="Strike Group","Recipient creates Strike Group row after Theater");
        var strike=store.Roster[2];
        Check(strike.Color==0x96bcff,"Strike Group inherits recipient color");
        Check(store.AllCommanders.Entries[0]=="order-1","Newest entry is at index 0 in All commanders");
        Check(store.Theater.Entries[0]=="order-1","Directed order appears in Theater feed");
        Check(strike.Entries.Count==1&&strike.Entries[0]=="order-1","Directed order appears in Strike Group feed");
        Check(store.AllCommanders.Latest=="Latest: Theater → Strike Group: Order: Intercept convoy north of Guam.",
            "All commanders Latest shows sender -> recipient");
        Check(store.Theater.Latest=="Latest: → Strike Group: Order: Intercept convoy north of Guam.",
            "Sender row Latest shows -> recipient");
        Check(strike.Latest=="Latest: Theater: Order: Intercept convoy north of Guam.",
            "Recipient row Latest shows sender");

        // 4. Strike Group own report updates All commanders and Strike Group, leaving Theater untouched.
        store.AddReport(new CommanderReport{
            SessionId="s1",SceneGeneration=1,Time="08:03:00 Z",Sender="Strike Group",SenderColor=0x96bcff,
            Text="Launching 4 A-6E."
        },"strike-1");
        Check(strike.Entries[0]=="strike-1"&&strike.Entries[1]=="order-1","Strike Group feed stays newest-first");
        Check(strike.Latest=="Latest: Launching 4 A-6E.","Strike Group own report omits own name");
        Check(store.Theater.Entries[0]=="order-1","Theater feed unaffected by Strike Group own report");
        Check(store.AllCommanders.Latest=="Latest: Strike Group: Launching 4 A-6E.","All commanders Latest updated");

        // 5. Player prompt routes to All commanders and Theater without creating a Player commander row.
        store.AddPlayerPrompt("08:04:00 Z","Hold Harpoons until identified.","player-1");
        Check(store.Roster.Count==3,"Player prompt must not create a Player row");
        Check(store.AllCommanders.Entries[0]=="player-1"&&store.Theater.Entries[0]=="player-1","Player prompt routed to All and Theater");
        Check(store.AllCommanders.Latest=="Latest: Player → Theater: Hold Harpoons until identified.","All commanders Latest shows Player -> Theater");
        Check(store.Theater.Latest=="Latest: Player: Hold Harpoons until identified.","Theater Latest shows Player sender");

        // 6. Prompt failure notice routes to All commanders and Theater without affecting Strike Group.
        store.AddTheaterNotice("Theater unavailable.","err-1");
        Check(store.AllCommanders.Entries[0]=="err-1"&&store.Theater.Entries[0]=="err-1","Notice routed to All and Theater");
        Check(store.Theater.Latest=="Latest: Theater unavailable.","Notice formats Latest cleanly");
        Check(store.Theater.LatestTime=="","Notice clears LatestTime");
        Check(strike.Entries[0]=="strike-1","Strike Group unaffected by Theater prompt failure");

        // 7. Long preview text is bounded safely without splitting surrogate pairs or leaving a space before ellipsis.
        string longText=new string('a',CommanderFeedStore<TestRow,string>.MaximumPreviewLength-1)+"\U0001F6A2extra";
        string longLatest=CommanderFeedStore<TestRow,string>.FormatLatest("Theater","Theater","",longText);
        Check(longLatest.EndsWith("…")&&!char.IsHighSurrogate(longLatest[longLatest.Length-2]),
            "Long Latest preview caps safely without orphan high surrogate");
        string boundarySpaceText=new string('a',CommanderFeedStore<TestRow,string>.MaximumPreviewLength-1)+" next";
        string boundarySpaceLatest=CommanderFeedStore<TestRow,string>.FormatLatest("Theater","Theater","",boundarySpaceText);
        Check(boundarySpaceLatest.EndsWith("a…"),"Long Latest preview trims trailing space before ellipsis");

        // 8. History limit caps per-feed entries at 64.
        for(int i=0;i<70;i++){
            store.AddReport(new CommanderReport{
                SessionId="s1",SceneGeneration=1,Time=$"09:{i:00}:00 Z",Sender="SAG Alpha",SenderColor=0xb9a0ed,Text=$"msg-{i}"
            },$"sag-{i}");
        }
        var sag=store.Roster[3];
        Check(sag.Name=="SAG Alpha"&&sag.Entries.Count==CommanderFeedStore<TestRow,string>.HistoryLimit,"Per-commander feed capped at HistoryLimit");
        Check(sag.Entries[0]=="sag-69"&&sag.Entries[sag.Entries.Count-1]=="sag-6","Oldest entries evicted beyond HistoryLimit");
        Check(store.AllCommanders.Entries.Count==CommanderFeedStore<TestRow,string>.HistoryLimit,"All commanders feed capped at HistoryLimit");

        // 9. Reset removes task commanders and restores empty All commanders and Theater.
        store.Reset();
        Check(store.Roster.Count==2&&store.Roster[0]==store.AllCommanders&&store.Roster[1]==store.Theater,"Reset restores initial two rows");
        Check(store.AllCommanders.Entries.Count==1&&store.AllCommanders.Entries[0]==empty,"All commanders entries cleared");
        Check(store.Theater.Entries.Count==1&&store.Theater.Entries[0]==empty,"Theater entries cleared");
        Check(store.AllCommanders.Latest=="Latest: No transmissions received."&&store.AllCommanders.LatestTime=="","All commanders Latest reset");
        Check(store.Theater.Latest=="Latest: No transmissions received."&&store.Theater.LatestTime=="","Theater Latest reset");

        Console.WriteLine("CommanderFeedStore offline checks passed.");
    }
}
