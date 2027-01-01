using System;
using System.Collections;
using System.Collections.Generic;
using System.Windows.Input;
using BepInEx.Logging;
using HarmonyLib;
using SeaPower;
using SeaPowerAi.Adapter.Core;
using SeapowerUI.ViewModels;
using UniRx;

namespace SeaPowerAi.PlayerBridge;

/// <summary>
/// Adds a checkable "Delegate to AI" / "Delegate formation to AI" item to own
/// unit and formation context menus while Player AI is enabled.
/// </summary>
internal sealed class PlayerUnitControlMenu
{
    internal readonly struct ActiveState
    {
        public readonly NativePlayerObservationSource Source;
        public readonly PlayerUnitControl Control;
        public readonly Action NotifyChanged;
        public ActiveState(NativePlayerObservationSource source,PlayerUnitControl control,Action notifyChanged)
        {Source=source;Control=control;NotifyChanged=notifyChanged;}
    }

    private sealed class ToggleCommand : ICommand
    {
        private readonly Action run;
        public ToggleCommand(Action run)=>this.run=run;
        public event EventHandler? CanExecuteChanged {add{} remove{}}
        public bool CanExecute(object? parameter)=>true;
        public void Execute(object? parameter)=>run();
    }

    private static PlayerUnitControlMenu? active;
    private static readonly Harmony harmony=new Harmony("studio.heyu.seapower.player-unit-control-menu");
    private static bool patched;
    private readonly Func<ActiveState?> getActive;
    private readonly ManualLogSource log;

    internal PlayerUnitControlMenu(Func<ActiveState?> getActive,ManualLogSource log)
    {
        this.getActive=getActive;
        this.log=log;
    }

    internal void Start()
    {
        active=this;
        if (patched) return;
        try
        {
            harmony.Patch(AccessTools.DeclaredMethod(typeof(ObjectBaseViewModel),"GetContextMenuItems"),
                postfix:new HarmonyMethod(typeof(PlayerUnitControlMenu),nameof(AfterUnitContextMenu)));
            harmony.Patch(AccessTools.DeclaredMethod(typeof(UnitFormation),"GetContextMenuItems"),
                postfix:new HarmonyMethod(typeof(PlayerUnitControlMenu),nameof(AfterFormationContextMenu)));
            patched=true;
        }
        catch (Exception e) when (!(e is OutOfMemoryException))
        {
            harmony.UnpatchSelf();
            log.LogWarning("player_unit_control_menu_unavailable="+e.GetType().Name);
        }
    }

    internal static void Stop()
    {
        active=null;
        if (!patched) return;
        patched=false;
        harmony.UnpatchSelf();
    }

    private static void AfterUnitContextMenu(ObjectBaseViewModel __instance,IList? __result)
    {
        if (__result==null || active?.getActive() is not ActiveState state) return;
        try
        {
            var actor=__instance._objectBase;
            if (!Eligible(actor)) return;
            var formation=actor!.Formation;
            var ids=CollectActorIds(state.Source,actor,formation);
            if (ids.Count==0) return;
            string label=formation!=null ? "Delegate formation to AI" : "Delegate to AI";
            AddToggleItem(__result,label,!state.Control.IsAnyExcluded(ids),()=>{
                if (active?.getActive() is not ActiveState live || !Eligible(actor)) return;
                var currentIds=CollectActorIds(live.Source,actor!,actor!.Formation);
                if (currentIds.Count==0) return;
                bool delegated=!live.Control.IsAnyExcluded(currentIds);
                live.Control.SetExcluded(currentIds,delegated);
                live.NotifyChanged();
            });
        }
        catch (Exception e) when (!(e is OutOfMemoryException)) {}
    }

    private static void AfterFormationContextMenu(UnitFormation __instance,IList? __result)
    {
        if (__result==null || __instance==null || active?.getActive() is not ActiveState state) return;
        try
        {
            var ids=CollectActorIds(state.Source,null,__instance);
            if (ids.Count==0) return;
            AddToggleItem(__result,"Delegate formation to AI",!state.Control.IsAnyExcluded(ids),()=>{
                if (active?.getActive() is not ActiveState live) return;
                var currentIds=CollectActorIds(live.Source,null,__instance);
                if (currentIds.Count==0) return;
                bool delegated=!live.Control.IsAnyExcluded(currentIds);
                live.Control.SetExcluded(currentIds,delegated);
                live.NotifyChanged();
            });
        }
        catch (Exception e) when (!(e is OutOfMemoryException)) {}
    }

    private static bool Eligible(ObjectBase? actor)=>actor!=null && !actor.IsDestroyed && !actor.IsDespawned &&
        actor is not WeaponBase && ReferenceEquals(actor._taskforce,Globals._playerTaskforce);

    private static List<string> CollectActorIds(NativePlayerObservationSource source,ObjectBase? actor,UnitFormation? formation)
    {
        var ids=new List<string>(formation!=null ? 4 : 1);
        if (formation?.Stations is { } stations)
        {
            for (int i=0;i<stations.Count;i++)
            {
                var member=stations[i]?.UnitObject;
                if (!Eligible(member)) continue;
                if (source.CurrentOwnActorId(member!) is string memberId && !ids.Contains(memberId)) ids.Add(memberId);
            }
        }
        if (actor!=null && source.CurrentOwnActorId(actor) is string id && !ids.Contains(id)) ids.Add(id);
        return ids;
    }

    private static void AddToggleItem(IList menu,string label,bool initialChecked,Action toggle)
    {
        var checkedState=new ReactiveProperty<bool>(initialChecked);
        var item=new ContextMenuItem(
            label:label,
            items:null,
            command:new ToggleCommand(()=>{toggle();checkedState.Value=!checkedState.Value;}),
            enabled:null,
            isChecked:checkedState.ToReadOnlyReactiveProperty(),
            tooltip:null);
        item.IsCheckable=true;
        menu.Add(item);
    }
}
