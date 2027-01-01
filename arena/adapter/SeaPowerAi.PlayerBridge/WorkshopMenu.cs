using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;
using Noesis;
using SeaPower;
using SeapowerUI;
using SeapowerUI.ViewModels;

namespace SeaPowerAi.PlayerBridge;

internal sealed class WorkshopMenu
{
    private readonly WorkshopHost host;
    private readonly Action<bool> setMaster;
    private readonly Func<bool> getMainMenuOpen;
    private readonly Action<bool> setMainMenuOpen;
    private readonly List<Action> bindings=new List<Action>();
    private UserControl? window;
    private Grid? grid;
    private StackPanel? panel;
    private FrameworkElement? frame;
    private Grid? shade;
    private ResourceDictionary? windowResources;
    private WorkshopSetupView? setup;
    private string? shape,failedPage,lastFailedPage,cachedProfileSig,lastHostError;
    private bool expanded,syncing,noOpponent,lastHide3d,lastLayoutExpanded,lastLayoutInMission,lastLayoutNoOpponent;
    private static bool HideUnidentified3D=>OptionsManager.InstanceExists(false)&&OptionsManager.Instance.HideUnidentifiedIn3D;
    private JObject? state,cachedProfileState,lastLayoutState;
    private static WeakReference<LinearCampaignView>? campaignView;
    private double nextCheck;
    internal volatile bool Enabled;
    internal bool InMission;
    internal string? MissionPath;
    internal WorkshopMenu(WorkshopHost host,Action<bool> setMaster,Func<bool> getMainMenuOpen,Action<bool> setMainMenuOpen){
        this.host=host;this.setMaster=setMaster;this.getMainMenuOpen=getMainMenuOpen;this.setMainMenuOpen=setMainMenuOpen;
    }
    internal void Refresh(){shape=null;}
    internal static void CreatedCampaign(LinearCampaignView __instance)=>campaignView=new WeakReference<LinearCampaignView>(__instance);
    private static bool CampaignBriefingOpen(LinearCampaignView campaign)=>campaign.IsLoaded&&campaign.IsVisible&&
        campaign.DataContext is LinearCampaignMapViewModel {IsMissionBriefingVisible:true};
    internal void Tick(double now,bool inEncyclopedia){
        if(now<nextCheck)return;nextCheck=now+.2;
        var old=state;state=host.State;
        if(state?["master"]?.Value<bool>() is bool master)setMaster(master);
        if(inEncyclopedia)return;
        var current=MenuSystemViewModel.InstanceExists(false)?MenuSystemViewModel.Instance.CurrentWindow as UserControl:null;
        if(!InMission&&current is BlankMenuView&&campaignView!=null&&campaignView.TryGetTarget(out var campaign)&&CampaignBriefingOpen(campaign))current=campaign;
        if(current is not (MainMenuView or ScenarioMenuView or MissionBriefView or PauseMenuView) &&
            !(current is LinearCampaignView linear && CampaignBriefingOpen(linear)))current=null;
        if(!ReferenceEquals(current,window)){
            Detach();window=current;
            bool autoOpen=window is MainMenuView?getMainMenuOpen():Enabled&&window is MissionBriefView or LinearCampaignView;
            if(autoOpen){
                expanded=true;
                host.Send(new{action="status"});
            }
        }
        if(window==null)return;
        if(setup!=null){setup.Tick();return;}
        if(grid==null){grid=FindGrid(window,0);if(grid==null)return;}
        noOpponent=InMission&&SceneCreator.InstanceExists(false)&&SceneCreator.Instance.IsLoadingDone&&Globals._enemyTaskforce==null;
        bool hide3d=HideUnidentified3D;
        string? hostError=host.Error;
        // Only rebuild when the set of controls or profile choices changes. Checked state, selection, and status text update in place.
        bool layoutInputsUnchanged=shape!=null && expanded==lastLayoutExpanded && ReferenceEquals(state,lastLayoutState) &&
            InMission==lastLayoutInMission && noOpponent==lastLayoutNoOpponent && failedPage==lastFailedPage && hostError==lastHostError;
        if(!layoutInputsUnchanged)
        {
            string layout=expanded?$"open:{state!=null}:{state?["providerConnected"]}:{ProfileSignature}:{InMission}:{noOpponent}:{failedPage}:{hostError}":"closed";
            lastLayoutExpanded=expanded;lastLayoutState=state;lastLayoutInMission=InMission;lastLayoutNoOpponent=noOpponent;lastFailedPage=failedPage;lastHostError=hostError;
            if(layout!=shape){Draw();shape=layout;lastHide3d=hide3d;return;}
        }
        if(!ReferenceEquals(state,old)||hide3d!=lastHide3d){lastHide3d=hide3d;syncing=true;try{foreach(var bind in bindings)bind();}finally{syncing=false;}}
    }
    private static Grid? FindGrid(DependencyObject item,int depth){
        if(item is Grid g)return g;if(depth==5)return null;
        for(int i=0;i<VisualTreeHelper.GetChildrenCount(item);i++)if(FindGrid(VisualTreeHelper.GetChild(item,i),depth+1) is Grid grid)return grid;
        return null;
    }
    private void CloseSetup(){setup?.Dispose();setup=null;if(shade!=null)grid?.Children.Remove(shade);shade=null;shape=null;}
    internal void Detach(){if(setup!=null)CloseSetup();if(frame!=null)grid?.Children.Remove(frame);frame=null;panel=null;grid=null;window=null;expanded=false;shape=null;bindings.Clear();failedPage=null;}
    private void Open(string page){
        if(state?["port"]?.Value<int>() is not int port)return;
        // The mission scripting runtime owns a network-isolated Chromium process, including at briefing.
        if(InMission||window is MissionBriefView){host.OpenBrowser(page);return;}
        failedPage=null;
        var viewport=new Border();
        var body=new StackPanel{Margin=new Thickness(4)};body.Children.Add(viewport);
        var external=Button(body,"Open in browser",()=>setup?.RequestClose(()=>host.OpenBrowser(page)));
        external.HorizontalAlignment=HorizontalAlignment.Right;
        var dialog=Popover("Providers & profiles",body,()=>setup?.RequestClose());
        dialog.HorizontalAlignment=HorizontalAlignment.Center;dialog.VerticalAlignment=VerticalAlignment.Center;
        shade=new Grid{Background=new SolidColorBrush(Color.FromArgb(90,0,0,0))};shade.Children.Add(dialog);
        void SizeViewport(){viewport.Width=Math.Max(1,Math.Min(840,grid!.ActualWidth-48));viewport.Height=Math.Max(1,Math.Min(675,grid.ActualHeight-110));}
        SizeViewport();shade.SizeChanged+=(_,__)=>{if(grid!=null)SizeViewport();};
        Attach(shade,101);shade.UpdateLayout();
        setup=new WorkshopSetupView($"http://127.0.0.1:{port}/?embedded=1#{page}",viewport,CloseSetup,()=>{CloseSetup();failedPage=page;});setup.Open();
    }
    private void Bind(Action update){bindings.Add(update);update();}
    private static readonly string[] WindowXamlPaths=
        typeof(TacticalDoctrine).GetProperty("AutoEngageRuleSet")!=null
            ? new[]{"Assets/Scripts/Noesis/View/ControlTemplates/Window.xaml","Assets/Scripts/Campaign/Window.xaml"}
            : new[]{"Assets/Scripts/Campaign/Window.xaml","Assets/Scripts/Noesis/View/ControlTemplates/Window.xaml"};
    private ResourceDictionary? LoadWindowResources(){
        if(windowResources!=null)return windowResources;
        foreach(string path in WindowXamlPaths){
            try{
                if(GUI.LoadXaml(path) is ResourceDictionary dict)return windowResources=dict;
            }catch(Exception e) when(!(e is OutOfMemoryException)){}
        }
        return null;
    }
    private SeapowerUI.Window Popover(string title,FrameworkElement body,Action close){
        // The game's menu popovers import this dictionary locally. The global theme alone has no title-bar buttons.
        var resources=LoadWindowResources();
        var popover=new SeapowerUI.Window{Header=title,Content=body,ResizeHandleWidth=0,
            Foreground=window?.TryFindResource("Brush.Foreground.Normal") as Brush??new SolidColorBrush(Color.FromRgb(0x94,0x9a,0xa1)),
            Closable=true,CloseAction=new DelegateCommand(_=>close()),CanResize=false,Draggable=false};
        if(resources?[typeof(SeapowerUI.Window)] is Style style)popover.Style=style;
        if(resources?["WindowLayoutNoScroll"] is ControlTemplate template)popover.Template=template;
        // The native drag-delta handler can move a window even when Draggable is false.
        popover.Loaded+=(_,__)=>{if(popover.HeaderThumb is Thumb grip)grip.IsHitTestVisible=false;};
        return popover;
    }
    private void Attach(FrameworkElement element,int z){
        Grid.SetRowSpan(element,Math.Max(1,grid!.RowDefinitions.Count));Grid.SetColumnSpan(element,Math.Max(1,grid.ColumnDefinitions.Count));
        Panel.SetZIndex(element,z);grid.Children.Add(element);
    }
    private Button Button(Panel parent,string label,Action click){
        var control=new Button{Content=label,Margin=new Thickness(0,2,0,2)};control.Click+=(_,__)=>click();parent.Children.Add(control);return control;
    }
    private static TextBlock Text(Panel parent,string text,int size=15,int top=0){
        var label=new TextBlock{Text=text,FontSize=size,TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,top,0,2)};parent.Children.Add(label);return label;
    }
    private const int CheckFontSize=13;
    private CheckBox Check(Panel parent,object label,Func<bool> value,Func<bool> available,Action<bool> change){
        var content=label is string text?new TextBlock{Text=text,FontSize=CheckFontSize}:label;
        var box=new CheckBox{Content=content,FontSize=CheckFontSize,Margin=new Thickness(0,2,0,2),VerticalContentAlignment=VerticalAlignment.Center};
        box.Click+=(_,__)=>{if(!syncing&&available())change(box.IsChecked==true);};parent.Children.Add(box);
        Bind(()=>{box.IsChecked=value();box.IsEnabled=available();box.Opacity=box.IsEnabled?1f:.45f;});
        return box;
    }
    private static void Divider(Panel parent)=>parent.Children.Add(new Border{
        Height=1,Background=new SolidColorBrush(Color.FromArgb(56,0x94,0x9a,0xa1)),Margin=new Thickness(0,10,0,10)
    });
    private void Toggle(Panel parent,string label,string key){
        Check(parent,label,()=>(bool?)state?[key]==true,()=>Enabled&&state!=null,v=>host.Send(new{action=key,enabled=v}));
    }
    private void Draw(){
        if(frame!=null)grid!.Children.Remove(frame);bindings.Clear();
        syncing=true;
        try{
            DrawContents();
        }finally{syncing=false;}
    }
    private void DrawContents(){
        panel=new StackPanel();
        if(expanded){
            panel.Margin=new Thickness(10,6,10,8);
            frame=Popover("Commander",panel,()=>{expanded=false;shape=null;if(window is MainMenuView)setMainMenuOpen(false);});
        }else{
            frame=panel;
            var launcher=Button(panel,"",()=>{expanded=true;shape=null;if(window is MainMenuView)setMainMenuOpen(true);host.Send(new{action="status"});});
            Bind(()=>launcher.Content=Enabled?"Commander ON":"Commander OFF");
        }
        frame.HorizontalAlignment=HorizontalAlignment.Right;frame.VerticalAlignment=VerticalAlignment.Top;
        // Clear the 44x44 top-right close button (Margin 28) on the linear campaign modal briefing overlay.
        frame.Margin=window is LinearCampaignView?new Thickness(12,28,84,12):new Thickness(12);
        frame.Width=expanded?340:150;Attach(frame,100);
        if(!expanded)return;
        // Read a fresh receipt before enabling a control; opening this panel never writes a preference.
        bool OutsideMission()=>!InMission&&window is not MissionBriefView;
        Check(panel,"Enable Commander",()=>Enabled,()=>state!=null&&(!Enabled||OutsideMission()),v=>{
            if(v||OutsideMission())host.Send(new{action="master",enabled=v,path=MissionPath});
        });
        if(state==null){Text(panel,host.Error??"Starting companion…",14,6);if(host.Error!=null)Button(panel,"Retry",()=>host.Send(new{action="status"}));}
        else{
            bool running=InMission&&window is not MissionBriefView;
            Divider(panel);
            if(!HasProfiles){
                bool connected=(bool?)state["providerConnected"]==true;
                Text(panel,connected?"Check provider setup to finish your starter profiles.":"Connect a model provider to enable AI play.",15,0);
                Button(panel,connected?"Review setup…":"Connect a provider…",()=>Open(connected?"commanders":"providers"));
            }else{
                // Match the friendly and opposing label colors in companion/shared/ntds.ts.
                CommanderSection("player","Player commander",Color.FromRgb(0x94,0xc6,0xe8),0);
                CommanderSection("opponent","Opponent commander",Color.FromRgb(0xeb,0x88,0x83),12);
                var manage=Button(panel,InMission?"Providers & profiles in browser…":"Providers & profiles…",()=>Open("commanders"));
                manage.Margin=new Thickness(0,10,0,2);
                if(running)Text(panel,"Profile & start settings apply next mission.",13);
            }
            Divider(panel);
            Text(panel,"Camera & recording",16,0);
            var cinemaRow=new Grid{Margin=new Thickness(0,2,0,2)};
            cinemaRow.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(1,GridUnitType.Star)});
            cinemaRow.ColumnDefinitions.Add(new ColumnDefinition{Width=GridLength.Auto});
            panel.Children.Add(cinemaRow);
            Check(cinemaRow,"Cinematic Camera (F6)",()=>(bool?)state?["cinematic"]==true,()=>Enabled&&state!=null,v=>host.Send(new{action="cinematic",enabled=v}));
            var bothBox=Check(cinemaRow,"See both sides",()=>!HideUnidentified3D&&(string?)state?["cinematicScope"]=="both",()=>Enabled&&state!=null&&!HideUnidentified3D,
                v=>host.Send(new{action="cinematicScope",scope=v?"both":"player"}));
            bothBox.Margin=new Thickness(8,2,0,2);Grid.SetColumn(bothBox,1);
            var bothHint=Text(panel,"Turn off \"Hide Unidentified In 3D\" to follow both sides",12,0);
            bothHint.Margin=new Thickness(0,0,0,4);bothHint.Opacity=.72f;
            Bind(()=>bothHint.Visibility=HideUnidentified3D?Visibility.Visible:Visibility.Collapsed);
            Toggle(panel,"Record tactical replay","snapshots");
            Button(panel,running?"Open live game":"Open replays",()=>host.OpenBrowser(running?"live":"replays"));
            if(failedPage is string page){Text(panel,"In-game setup could not open.",14,4);Button(panel,"Open in browser",()=>host.OpenBrowser(page));}
            if(host.Error!=null)Text(panel,host.Error,14,4);
        }
        Divider(panel);
        Text(panel,"Skynet · Commander by admiral_hy",14,0);Text(panel,"v"+CommanderRelease.MenuVersion,12);
    }
    private bool HasProfiles=>state?["profiles"] is JArray {Count:>0};
    private string ProfileSignature{
        get{
            if(ReferenceEquals(state,cachedProfileState)&&cachedProfileSig!=null)return cachedProfileSig;
            cachedProfileState=state;
            if(state?["profiles"] is not JArray profiles||profiles.Count==0)return cachedProfileSig="";
            var parts=new string[profiles.Count];
            for(int i=0;i<profiles.Count;i++)parts[i]=$"{(string?)profiles[i]["id"]}:{(string?)profiles[i]["name"]}";
            return cachedProfileSig=string.Join("|",parts);
        }
    }
    private string? SideModel(string side){
        var active=(string?)state?["current"]?[side]?["model"];
        if(active!=null||InMission&&window is not MissionBriefView)return active;
        var id=(string?)state?["assigned"]?[side];
        if(state?["profiles"] is JArray profiles)foreach(var p in profiles)if((string?)p["id"]==id)return (string?)p["model"];
        return null;
    }
    private void CommanderSection(string side,string title,Color color,int topMargin){
        bool absent=side=="opponent"&&noOpponent;
        string? Ready()=>(string?)state?["readiness"]?[side];
        var box=new StackPanel{Margin=new Thickness(0,topMargin,0,0)};
        panel!.Children.Add(box);
        var heading=Text(box,title,15,0);heading.Foreground=new SolidColorBrush(color);
        var row=new Grid{Margin=new Thickness(0,2,0,2)};box.Children.Add(row);
        row.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(105)});
        row.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(1,GridUnitType.Star)});
        Check(row,"Enable",()=>(bool?)state?[side]==true&&!absent,()=>Enabled&&!absent&&(Ready()=="ready"||(bool?)state?[side]==true),v=>host.Send(new{action=side,enabled=v}));
        var model=Text(row,"",13);Grid.SetColumn(model,1);model.VerticalAlignment=VerticalAlignment.Center;model.HorizontalAlignment=HorizontalAlignment.Right;
        Bind(()=>model.Text=absent?"Unavailable":SideModel(side)??"—");
        if(!absent&&state?["profiles"] is JArray profiles&&profiles.Count>0){
            var profileIds=new List<string>(profiles.Count);
            var picker=new ComboBox{Margin=new Thickness(0,2,0,2),VerticalContentAlignment=VerticalAlignment.Center};
            foreach(var p in profiles){
                if((string?)p["id"] is not string id)continue;
                profileIds.Add(id);
                picker.Items.Add((string?)p["name"]??id);
            }
            picker.SelectionChanged+=(_,__)=>{
                if(syncing||!Enabled||picker.SelectedIndex<0||picker.SelectedIndex>=profileIds.Count)return;
                string chosen=profileIds[picker.SelectedIndex];
                if(chosen==(string?)state?["assigned"]?[side])return;
                if(state?["revision"]?.Value<int>() is int rev)host.Send(new{action="profile",revision=rev,side,id=chosen});
            };
            var profileRow=new Grid{Margin=new Thickness(0,2,0,2)};box.Children.Add(profileRow);
            profileRow.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(60)});
            profileRow.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(1,GridUnitType.Star)});
            var label=Text(profileRow,"Profile",13);label.VerticalAlignment=VerticalAlignment.Center;
            Grid.SetColumn(picker,1);profileRow.Children.Add(picker);
            Bind(()=>{
                string? assigned=(string?)state?["assigned"]?[side];
                int idx=assigned!=null?profileIds.IndexOf(assigned):-1;
                if(idx>=0&&picker.SelectedIndex!=idx)picker.SelectedIndex=idx;
                picker.IsEnabled=Enabled;picker.Opacity=Enabled?1f:.45f;
            });
        }
        if(!absent){
            var repair=Button(box,"",()=>Open(Ready()=="provider"?"providers":"profiles"));Bind(()=>{
                repair.Visibility=Ready()=="ready"?Visibility.Collapsed:Visibility.Visible;repair.Content=Ready()=="provider"?"Reconnect provider…":"Choose another model…";
            });
        }
        if(side=="player"){
            var startAllLabel=new TextBlock{Text="Delegate all units to AI at mission start",FontSize=CheckFontSize,TextWrapping=TextWrapping.Wrap};
            Check(box,startAllLabel,()=>(bool?)state?["startAllUnits"]!=false,()=>Enabled&&state!=null,v=>host.Send(new{action="startAllUnits",enabled=v}));
            var hint=Text(box,"You can switch individual delegations in context menu.",12,0);
            hint.Margin=new Thickness(20,0,0,2);hint.Opacity=.72f;
        }
    }
}
