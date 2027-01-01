using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Diagnostics;
using BepInEx.Logging;
using HarmonyLib;
using Noesis;
using SeapowerUI.ViewModels;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;
using EventWindow=SeapowerUI.Window;
using InputHandler=SeaPower.InputHandler;

namespace SeaPowerAi.PlayerBridge;

internal sealed class CommanderTraffic
{
    private static readonly Entry Empty=new Entry(CommanderFeedStore<CommanderRow,Entry>.EmptyFeedText);
    private const string RosterMarkup=@"<ListBox xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'
        Background='{DynamicResource Brush.Window.BackgroundDark}'
        HorizontalContentAlignment='Stretch' ScrollViewer.HorizontalScrollBarVisibility='Disabled'
        ScrollViewer.CanContentScroll='True' VirtualizingPanel.IsVirtualizing='True' VirtualizingPanel.VirtualizationMode='Recycling'>
        <ListBox.ItemsPanel><ItemsPanelTemplate><VirtualizingStackPanel/></ItemsPanelTemplate></ListBox.ItemsPanel>
        <ListBox.ItemTemplate>
            <DataTemplate><Border Height='66' Padding='6,5' Background='Transparent' BorderThickness='0,0,0,1' BorderBrush='#28949AA1'><Grid>
                <Grid.RowDefinitions>
                    <RowDefinition Height='Auto'/>
                    <RowDefinition Height='*'/>
                </Grid.RowDefinitions>
                <Grid Grid.Row='0' Margin='0,0,0,2'>
                    <Grid.ColumnDefinitions>
                        <ColumnDefinition Width='*'/>
                        <ColumnDefinition Width='Auto'/>
                    </Grid.ColumnDefinitions>
                    <TextBlock Grid.Column='0' Text='{Binding Name}' Foreground='{Binding NameInk}' FontSize='13' LineHeight='18' LineStackingStrategy='BlockLineHeight' FontWeight='SemiBold' TextWrapping='NoWrap' TextTrimming='CharacterEllipsis'/>
                    <TextBlock Grid.Column='1' Text='{Binding LatestTime}' FontSize='11' VerticalAlignment='Center' Opacity='0.65' Margin='8,0,0,0' TextWrapping='NoWrap'/>
                </Grid>
                <TextBlock Grid.Row='1' Text='{Binding Latest}' Opacity='0.88' FontSize='12' LineHeight='16' LineStackingStrategy='BlockLineHeight' MaxHeight='34' VerticalAlignment='Top' TextWrapping='Wrap' TextTrimming='CharacterEllipsis'/>
            </Grid></Border></DataTemplate>
        </ListBox.ItemTemplate>
    </ListBox>";
    private const string FeedMarkup=@"<ListBox xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'
        Background='{DynamicResource Brush.Window.BackgroundDark}'
        HorizontalContentAlignment='Stretch' ScrollViewer.HorizontalScrollBarVisibility='Disabled'
        ScrollViewer.CanContentScroll='True' VirtualizingPanel.IsVirtualizing='True' VirtualizingPanel.VirtualizationMode='Recycling'>
        <ListBox.ItemsPanel><ItemsPanelTemplate><VirtualizingStackPanel/></ItemsPanelTemplate></ListBox.ItemsPanel>
        <ListBox.ItemTemplate>
            <DataTemplate><Border Padding='5,4'><StackPanel>
                <TextBlock Visibility='{Binding HeadingVisibility}' TextWrapping='Wrap'><Run Text='{Binding Time}'/><Run Text='{Binding Sender}' Foreground='{Binding SenderInk}'/><Run Text='{Binding Arrow}'/><Run Text='{Binding Recipient}' Foreground='{Binding RecipientInk}'/></TextBlock>
                <TextBlock Text='{Binding Text}' TextWrapping='Wrap'/>
            </StackPanel></Border></DataTemplate>
        </ListBox.ItemTemplate>
    </ListBox>";
    private static CommanderTraffic? current;
    private readonly Harmony harmony=new Harmony("studio.heyu.seapower.companion.traffic");
    private readonly ManualLogSource log;
    private readonly Func<CommanderPrompt,bool> queuePrompt;
    private readonly CommanderFeedStore<CommanderRow,Entry> store;
    private readonly Dictionary<int,Brush> inks=new Dictionary<int,Brush>();
    private EventWindow? window;
    private TabControl? tabs;
    private TabItem? tab;
    private ListBox? rosterList;
    private ListBox? feedList;
    private Grid? composer;
    private Button? back;
    private TextBlock? feedLabel;
    private TextBox? input;
    private TextBlock? placeholder;
    private Button? send;
    private CommanderRow? activeFeed;
    private string draft="";
    private string? promptError;
    private CommanderPromptStatus? promptScope;
    private CommanderPrompt? attempt;
    private long receiptDeadline;
    private bool Sending=>receiptDeadline!=0;
    private bool promptEnabled;
    private bool syncingView;
    private bool enabled,failed;

    public sealed class Entry
    {
        public string Time {get;}="";
        public string Sender {get;}="";
        public string Recipient {get;}="";
        public string Arrow=>Recipient.Length==0?"":" → ";
        public string Text {get;}
        public Brush? SenderInk {get;}
        public Brush? RecipientInk {get;}
        public Visibility HeadingVisibility=>Sender.Length==0?Visibility.Collapsed:Visibility.Visible;

        internal Entry(string text){Text=text;}
        internal Entry(CommanderReport report,Brush senderInk,Brush? recipientInk)
            :this(report.Time!,report.Sender!,report.Recipient??"",report.Text!,senderInk,recipientInk){}
        internal Entry(string time,string sender,string recipient,string text,Brush senderInk,Brush? recipientInk)
        {Time=time+"   ";Sender=sender;Recipient=recipient;Text=text;SenderInk=senderInk;RecipientInk=recipientInk;}
    }

    public sealed class CommanderRow : ICommanderFeedRow<Entry>,INotifyPropertyChanged
    {
        private static readonly PropertyChangedEventArgs LatestChanged=new PropertyChangedEventArgs(nameof(Latest));
        private static readonly PropertyChangedEventArgs LatestTimeChanged=new PropertyChangedEventArgs(nameof(LatestTime));
        private static readonly PropertyChangedEventArgs NameInkChanged=new PropertyChangedEventArgs(nameof(NameInk));
        private readonly Func<int,Brush> resolveInk;
        private int color;
        private string latestTime="";
        private string latest=CommanderFeedStore<CommanderRow,Entry>.EmptyLatestText;

        public event PropertyChangedEventHandler? PropertyChanged;
        public string Name {get;}
        public Brush NameInk=>resolveInk(color);
        public string LatestTime=>latestTime;
        public string Latest=>latest;
        public ObservableCollection<Entry> Entries {get;}

        internal CommanderRow(string name,int color,Entry empty,Func<int,Brush> resolveInk)
        {
            Name=name;this.color=color;this.resolveInk=resolveInk;
            Entries=new ObservableCollection<Entry>{empty};
        }

        public void SetLatest(string time,string text)
        {
            if(latestTime!=time){latestTime=time;PropertyChanged?.Invoke(this,LatestTimeChanged);}
            if(latest!=text){latest=text;PropertyChanged?.Invoke(this,LatestChanged);}
        }

        public void SetColor(int value)
        {
            if(color==value)return;
            color=value;
            PropertyChanged?.Invoke(this,NameInkChanged);
        }
    }

    internal CommanderTraffic(ManualLogSource log,Func<CommanderPrompt,bool> queuePrompt)
    {
        this.log=log;this.queuePrompt=queuePrompt;
        store=new CommanderFeedStore<CommanderRow,Entry>((name,color,empty)=>new CommanderRow(name,color,empty,Ink),Empty);
        // The Event Log can already be open when Commander is enabled from the pause menu.
        try{
            harmony.Patch(AccessTools.DeclaredMethod(typeof(EventWindow),nameof(EventWindow.OnInitialized)),
                postfix:new HarmonyMethod(typeof(CommanderTraffic),nameof(WindowInitialized)));
            current=this;
        }catch(Exception e) when(e is not OutOfMemoryException){Unavailable(e);}
    }

    internal void SetEnabled(bool value)
    {
        if(enabled==value)return;
        enabled=value;
        if(value)ShowTab();else{HideTab();Reset();}
    }

    private static void WindowInitialized(EventWindow __instance)
    {
        if(current is not {} traffic||traffic.failed||__instance.DataContext is not EventLogViewModel||
            __instance.Content is not Grid grid||ReferenceEquals(traffic.window,__instance))return;
        try{
            foreach(var child in grid.Children){
                if(child is not TabControl nativeTabs)continue;
                traffic.Attach(__instance,nativeTabs);return;
            }
            traffic.Unavailable(new MissingMemberException("Event Log tabs"));
        }catch(Exception e) when(e is not OutOfMemoryException){traffic.Unavailable(e);}
    }

    private void Attach(EventWindow owner,TabControl nativeTabs)
    {
        Detach();
        window=owner;tabs=nativeTabs;window.Unloaded+=WindowUnloaded;
        if(enabled)ShowTab();
    }

    private void ShowTab()
    {
        if(tabs==null||failed)return;
        try{
            var roster=(ListBox)GUI.ParseXaml(RosterMarkup);
            var feed=(ListBox)GUI.ParseXaml(FeedMarkup);
            var content=new Grid();
            content.RowDefinitions.Add(new RowDefinition{Height=GridLength.Auto});
            content.RowDefinitions.Add(new RowDefinition{Height=new GridLength(1,GridUnitType.Star)});
            content.Children.Add(BuildComposer());
            Grid.SetRow(roster,1);content.Children.Add(roster);
            Grid.SetRow(feed,1);content.Children.Add(feed);
            var item=new TabItem{Header="Commanders",Content=content};
            tab=item;rosterList=roster;feedList=feed;
            roster.SelectionChanged+=RosterSelected;
            tabs.SelectionChanged+=TabSelected;
            tabs.Items.Add(item);
            SyncView();
        }catch(Exception e) when(e is not OutOfMemoryException){Unavailable(e);}
    }

    private Grid BuildComposer()
    {
        var row=new Grid{Margin=new Thickness(0,0,0,5)};
        row.ColumnDefinitions.Add(new ColumnDefinition{Width=GridLength.Auto});
        row.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(1,GridUnitType.Star)});
        row.ColumnDefinitions.Add(new ColumnDefinition{Width=GridLength.Auto});
        back=new Button{Content="<",MinWidth=26,Margin=new Thickness(0,0,5,0),ToolTip="Back to commanders"};
        back.Click+=BackClicked;
        row.Children.Add(back);
        feedLabel=new TextBlock{VerticalAlignment=VerticalAlignment.Center,FontSize=13,FontWeight=FontWeight.SemiBold,
            TextWrapping=TextWrapping.NoWrap,TextTrimming=TextTrimming.CharacterEllipsis};
        Grid.SetColumn(feedLabel,1);row.Children.Add(feedLabel);
        input=new TextBox{Text=draft,MaxLength=CommanderPrompt.MaximumTextLength,MaxLines=1,AcceptsReturn=false,TextWrapping=TextWrapping.NoWrap,
            VerticalContentAlignment=VerticalAlignment.Center,ToolTip="Message Theater"};
        // Capture typing directly instead of attaching TextInputCaptureBehavior, whose OnDetaching dereferences
        // AssociatedObject and InputHandler.Instance even when a removed TextBox is released during scene teardown.
        input.GotKeyboardFocus+=PromptGotKeyboardFocus;input.LostKeyboardFocus+=PromptLostKeyboardFocus;
        input.TextChanged+=DraftChanged;input.KeyDown+=PromptKeyDown;
        Grid.SetColumn(input,1);row.Children.Add(input);
        placeholder=new TextBlock{IsHitTestVisible=false,VerticalAlignment=VerticalAlignment.Center,Margin=new Thickness(6,0,0,0),Opacity=.6f};
        Grid.SetColumn(placeholder,1);row.Children.Add(placeholder);
        send=new Button{Content="Send",Margin=new Thickness(5,0,0,0)};
        send.Click+=SendClicked;
        Grid.SetColumn(send,2);row.Children.Add(send);
        composer=row;UpdateComposer();return row;
    }

    private void TabSelected(object sender,SelectionChangedEventArgs e)
    {
        if(!ReferenceEquals(e.Source,tabs)||rosterList==null||feedList==null)return;
        bool selected=ReferenceEquals(tabs!.SelectedItem,tab);
        if(!selected)ReleaseFocus();
        SyncView(selected);
    }

    private void RosterSelected(object sender,SelectionChangedEventArgs e)
    {
        if(syncingView||!ReferenceEquals(e.Source,rosterList)||rosterList?.SelectedItem is not CommanderRow row)return;
        activeFeed=row;
        UpdateComposer();
        SyncView();
    }

    private void BackClicked(object sender,RoutedEventArgs e)=>CloseFeed();

    private void CloseFeed()
    {
        if(activeFeed==null)return;
        if(back?.IsKeyboardFocusWithin==true)back.Keyboard?.ClearFocus();
        activeFeed=null;
        UpdateComposer();
        SyncView();
    }

    private void SyncView()=>SyncView(tabs!=null&&tab!=null&&ReferenceEquals(tabs.SelectedItem,tab));

    private void SyncView(bool tabSelected)
    {
        if(rosterList==null||feedList==null)return;
        if(!tabSelected){
            syncingView=true;
            try{
                rosterList.ItemsSource=null;
                feedList.ItemsSource=null;
            }finally{syncingView=false;}
            return;
        }
        bool inFeed=activeFeed!=null;
        if(inFeed){
            if(rosterList.IsKeyboardFocusWithin)rosterList.Keyboard?.ClearFocus();
            rosterList.Visibility=Visibility.Collapsed;
            feedList.Visibility=Visibility.Visible;
            if(!ReferenceEquals(feedList.ItemsSource,activeFeed!.Entries))feedList.ItemsSource=activeFeed.Entries;
        }else{
            if(feedList.IsKeyboardFocusWithin)feedList.Keyboard?.ClearFocus();
            feedList.Visibility=Visibility.Collapsed;
            feedList.ItemsSource=null;
            syncingView=true;
            try{
                if(!ReferenceEquals(rosterList.ItemsSource,store.Roster))rosterList.ItemsSource=store.Roster;
                if(rosterList.SelectedIndex!=-1)rosterList.SelectedIndex=-1;
            }finally{syncingView=false;}
            rosterList.Visibility=Visibility.Visible;
        }
    }

    private void WindowUnloaded(object sender,RoutedEventArgs e)=>Detach();

    private void Detach()
    {
        if(window!=null)window.Unloaded-=WindowUnloaded;
        HideTab();window=null;tabs=null;
    }

    private void HideTab()
    {
        if(tab==null)return;
        ReleaseFocus();
        if(back!=null)back.Click-=BackClicked;
        if(input!=null){
            input.GotKeyboardFocus-=PromptGotKeyboardFocus;input.LostKeyboardFocus-=PromptLostKeyboardFocus;
            input.TextChanged-=DraftChanged;input.KeyDown-=PromptKeyDown;
        }
        if(send!=null)send.Click-=SendClicked;
        if(rosterList!=null){rosterList.SelectionChanged-=RosterSelected;rosterList.ItemsSource=null;}
        if(feedList!=null)feedList.ItemsSource=null;
        tabs!.SelectionChanged-=TabSelected;tabs.Items.Remove(tab);
        tab=null;rosterList=null;feedList=null;composer=null;back=null;feedLabel=null;input=null;placeholder=null;send=null;
    }

    internal void Stop()
    {
        current=null;
        try{Detach();}finally{harmony.UnpatchSelf();}
    }

    internal void Receive(CommanderReport report)
    {
        if(!enabled||failed)return;
        var entry=new Entry(report,Ink(report.SenderColor),report.RecipientColor is int color?Ink(color):null);
        store.AddReport(report,entry);
    }

    internal void UpdatePrompt(bool playerAi,CommanderPromptStatus? scope)
    {
        if(promptEnabled!=playerAi||!ReferenceEquals(promptScope,scope)){
            promptEnabled=playerAi;promptScope=scope;UpdateComposer();
        }
        if(Sending&&(scope==null||!scope.Matches(attempt!)||Stopwatch.GetTimestamp()>=receiptDeadline))
            PromptFailed("No send receipt. Retry the same text to check delivery.");
    }

    private void DraftChanged(object sender,TextChangedEventArgs e)
    {
        draft=input!.Text;promptError=null;UpdateComposer();
    }

    private void UpdateComposer()
    {
        if(composer==null)return;
        bool inFeed=activeFeed!=null;
        bool ready=promptEnabled&&promptScope!=null;
        if(!ready)ReleasePromptFocus();
        composer.Visibility=promptEnabled||inFeed?Visibility.Visible:Visibility.Collapsed;
        back!.Visibility=inFeed?Visibility.Visible:Visibility.Collapsed;
        back.ToolTip=inFeed?"Back to commanders ("+activeFeed!.Name+")":"Back to commanders";
        feedLabel!.Visibility=inFeed&&!promptEnabled?Visibility.Visible:Visibility.Collapsed;
        if(inFeed&&!promptEnabled){
            feedLabel.Text=activeFeed!.Name;
            feedLabel.Foreground=activeFeed.NameInk;
        }
        input!.Visibility=promptEnabled?Visibility.Visible:Visibility.Collapsed;
        input.IsEnabled=ready;input.IsReadOnly=Sending;
        placeholder!.Text=ready?"Order theater commander...":"Waiting for Theater…";
        placeholder.Visibility=promptEnabled&&draft.Length==0?Visibility.Visible:Visibility.Collapsed;
        send!.Visibility=promptEnabled?Visibility.Visible:Visibility.Collapsed;
        send.IsEnabled=ready&&!Sending&&!string.IsNullOrWhiteSpace(draft);
        send.ToolTip=Sending?"Sending…":promptError??"Send (Enter)";
    }

    private void PromptGotKeyboardFocus(object sender,KeyboardFocusChangedEventArgs e)
    {
        if(input==null||!InputHandler.InstanceExists(false)||InputHandler.Instance is not {} handler)return;
        handler.typingActive=true;
        handler.typingElement=input;
    }

    private void PromptLostKeyboardFocus(object sender,KeyboardFocusChangedEventArgs e)=>ReleaseTypingCapture();

    private void ReleaseTypingCapture()
    {
        if(input==null||!InputHandler.InstanceExists(false)||InputHandler.Instance is not {} handler)return;
        if(!ReferenceEquals(handler.typingElement,input))return;
        handler.typingActive=false;
        handler.typingElement=null;
    }

    private void ReleasePromptFocus()
    {
        if(input?.IsKeyboardFocusWithin==true)input.Keyboard?.ClearFocus();
        else if(send?.IsKeyboardFocusWithin==true)send.Keyboard?.ClearFocus();
        ReleaseTypingCapture();
    }

    private void ReleaseFocus()
    {
        ReleasePromptFocus();
        if(back?.IsKeyboardFocusWithin==true)back.Keyboard?.ClearFocus();
        if(rosterList?.IsKeyboardFocusWithin==true)rosterList.Keyboard?.ClearFocus();
        if(feedList?.IsKeyboardFocusWithin==true)feedList.Keyboard?.ClearFocus();
    }

    private void PromptKeyDown(object sender,KeyEventArgs e)
    {
        if(e.Key!=Key.Return||input?.Keyboard?.Modifiers!=ModifierKeys.None)return;
        e.Handled=true;
        if(!e.IsRepeat)SendPrompt();
    }

    private void SendClicked(object sender,RoutedEventArgs e)=>SendPrompt();

    private void SendPrompt()
    {
        string text=draft.Trim();
        if(!promptEnabled||promptScope is not {} scope||Sending||text.Length==0)return;
        var prompt=new CommanderPrompt{SessionId=scope.SessionId,SceneGeneration=scope.SceneGeneration,PlayEpoch=scope.PlayEpoch,
            RequestId=attempt?.Text==text?attempt.RequestId:Guid.NewGuid().ToString("D"),Text=text};
        if(!queuePrompt(prompt)){PromptFailed("Theater is not ready to receive messages. Try again.");return;}
        attempt=prompt;promptError=null;
        receiptDeadline=Stopwatch.GetTimestamp()+15*Stopwatch.Frequency;UpdateComposer();
    }

    internal void ReceivePromptStatus(CommanderPromptStatus status)
    {
        // A late receipt can still settle the draft after a timeout, until a different message is sent.
        if(attempt is not {} prompt||status.RequestId!=prompt.RequestId||!status.Matches(prompt))return;
        if(status.Reason is string reason){
            if(status.NewRequest)attempt=null;
            PromptFailed(reason);return;
        }
        attempt=null;receiptDeadline=0;promptError=null;
        if(draft.Trim()==prompt.Text){draft="";if(input!=null)input.Text="";}
        var entry=new Entry(status.Time!,"Player",CommanderFeedStore<CommanderRow,Entry>.TheaterName,prompt.Text!,
            Ink(CommanderFeedStore<CommanderRow,Entry>.PlayerColor),Ink(CommanderFeedStore<CommanderRow,Entry>.TheaterColor));
        store.AddPlayerPrompt(status.Time!,prompt.Text!,entry);
        UpdateComposer();
    }

    private void PromptFailed(string reason)
    {
        receiptDeadline=0;
        if(promptError!=reason)store.AddTheaterNotice(reason,new Entry(reason));
        promptError=reason;UpdateComposer();
    }

    private Brush Ink(int color)
    {
        if(inks.TryGetValue(color,out var brush))return brush;
        brush=new SolidColorBrush(Color.FromRgb((byte)(color>>16),(byte)(color>>8),(byte)color));
        if(inks.Count<16)inks.Add(color,brush);
        return brush;
    }

    internal void Reset()
    {
        draft="";promptError=null;attempt=null;receiptDeadline=0;promptScope=null;promptEnabled=false;
        activeFeed=null;
        if(input!=null)input.Text="";
        store.Reset();
        UpdateComposer();
        SyncView();
    }

    private void Unavailable(Exception e){failed=true;log.LogWarning("Commanders tab unavailable: "+e.GetType().Name);}
}
