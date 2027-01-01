using System;
using System.Collections.Generic;
using System.Reflection;
using System.Reflection.Emit;
using HarmonyLib;
using SeaPower;
using SeaPowerAi.Adapter.Core;
using SeapowerUI;
using SeapowerUI.ViewModels;
using UniRx;
using UnityEngine;

namespace SeaPowerAi.PlayerBridge;

// Guard only the stock 3D camera writers. Map input, game orders, menu input and the director toggle stay live.
internal sealed class CinemaCameraInput
{
    private static readonly Type? defaultInteraction=typeof(MainGameViewModel).Assembly.GetType("SeapowerUI.ViewModels.DefaultInteractionState");
    private static readonly Type? selectedInteraction=typeof(MainGameViewModel).Assembly.GetType("SeapowerUI.ViewModels.UnitSelectedState");
    private static readonly MethodInfo? pushSingleSelection=selectedInteraction==null?null:
        AccessTools.DeclaredMethod(typeof(InteractionStateManager),"PushSingleState")?.MakeGenericMethod(selectedInteraction);
    private static readonly Harmony hooks=new Harmony("studio.heyu.seapower.cinema.camera-input");
    private static CinemaCameraInput? owner;
    private static bool installed;
    private readonly Action beforeReplay;
    private readonly Func<bool> skipFlybyPlacement;
    private readonly CinemaLens lens;
    private readonly CinemaSelectionIdle selectionIdle=new CinemaSelectionIdle();
    private CompositeDisposable? selectionSubscriptions;
    private bool publishingSelection,pendingSelect,pendingFormation;
    private float pendingSelectAt;
    private ISelectableObject? pendingSelected;
    internal CinemaCameraInput(Action beforeReplay,CinemaLens lens,Func<bool> skipFlybyPlacement){this.beforeReplay=beforeReplay;this.lens=lens;this.skipFlybyPlacement=skipFlybyPlacement;}
    [ThreadStatic] internal static bool DirectorWrite;
    internal bool BroadcastActive;
    private static bool AllowCameraWrite()=>owner==null||DirectorWrite;

    internal void Acquire(MainGameViewModel ui){
        Install();owner=this;
        var subscriptions=selectionSubscriptions=new CompositeDisposable();
        WatchSelection(ui.Map,subscriptions);
        WatchSelection(ui.SecondMap,subscriptions);
    }
    private void WatchSelection(SceneMapViewModel? map,CompositeDisposable subscriptions){
        if(map?.SelectedObject is {} selection)subscriptions.Add(selection.Skip(1).Subscribe(v=>{
            if(v==null)ClearPendingSelection();
            else RecordPlayerSelection(v,false);
        }));
    }
    private void ClearPendingSelection(){
        if(DirectorWrite||publishingSelection)return;
        selectionIdle.RecordSelection(Time.realtimeSinceStartupAsDouble);
        pendingSelect=false;pendingFormation=false;pendingSelected=null;
    }
    internal void ExtendSelectionIdle()=>selectionIdle.RecordSelection(Time.realtimeSinceStartupAsDouble);
    private void RecordPlayerSelection(ISelectableObject? selected=null,bool formation=false){
        if(DirectorWrite||publishingSelection)return;
        selectionIdle.RecordSelection(Time.realtimeSinceStartupAsDouble);
        float now=Time.unscaledTime;
        // Same-frame MapFormationViewModel.Selected + Map.SelectedObject share one selection event.
        bool keepFormation=pendingSelect&&now-pendingSelectAt<.05f&&pendingFormation;
        pendingSelected=selected??(pendingSelect&&now-pendingSelectAt<.05f?pendingSelected:null);
        pendingFormation=formation||keepFormation;
        pendingSelectAt=now;
        pendingSelect=true;
    }
    internal bool TryConsumeSelection(float now,out ISelectableObject? selected,out bool formation){
        if(!pendingSelect||now-pendingSelectAt<.22f){selected=null;formation=false;return false;}
        selected=pendingSelected??Globals._mainGameViewModel?.SelectedObject?.Value??Globals._mainGameViewModel?.Map?.SelectedObject?.Value;
        formation=pendingFormation;
        pendingSelect=false;pendingFormation=false;pendingSelected=null;
        return selected!=null;
    }
    internal void FollowSelection(MainGameViewModel ui,ObjectBase actor,NativePlayerObservationSource source,long scene,string target){
        if(pushSingleSelection==null||!selectionIdle.CanFollow(Time.realtimeSinceStartupAsDouble))return;
        try{
            var selection=ui.Map?.SelectedObject;
            if(selection==null||ReferenceEquals(selection.Value,actor)||selection.Value is Vehicle current&&ReferenceEquals(current.BaseObject,actor)||SelectionInteractionOpen(ui))return;
            ISelectableObject candidate;
            if(target.StartsWith("track-",StringComparison.Ordinal)){
                if(source.CameraSubject(scene,target) is not Vehicle track||!track.Side.HasValue||!track.Class.HasValue||!ReferenceEquals(track.BaseObject,actor))return;
                candidate=track;
            }else if(target.StartsWith("opp:",StringComparison.Ordinal)||!ReferenceEquals(actor._taskforce,Globals._playerTaskforce)){
                if(actor.GetMapVehicle(Globals._playerTaskforce) is not Vehicle track||!track.Side.HasValue||!track.Class.HasValue||!ReferenceEquals(track.BaseObject,actor))return;
                candidate=track;
            }else candidate=MapSelection(actor);
            // Use the stock selection stream while camera writes are guarded. This updates the
            // bottom panel and map marker without re-entering the camera's subject switch.
            publishingSelection=true;
            selection.Value=candidate;
        }catch(Exception e) when(!(e is OutOfMemoryException)){
            // A rebuilding or closing game view cannot interrupt the camera.
        }finally{publishingSelection=false;}
    }
    private static bool SelectionInteractionOpen(MainGameViewModel ui){
        var menu=MainGameView.Instance?.ContextMenuCanvas?.ContextMenu;
        var interaction=ui.StateManager?.CurrentState?.Value?.GetType();
        return (menu!=null&&menu.IsOpen)||interaction==null||(interaction!=defaultInteraction&&interaction!=selectedInteraction)||
            Input.anyKeyDown||Input.GetMouseButton(0)||Input.GetMouseButton(1)||Input.GetMouseButtonUp(0)||Input.GetMouseButtonUp(1);
    }
    private static ISelectableObject MapSelection(ObjectBase actor)=>(ISelectableObject?)actor.GetMapVehicle(Globals._playerTaskforce)??actor;
    private void Install(){
        if(!installed){try{
            Guard(typeof(RenderPosition),"switchToPivot","deselectObjectAndDetachCamera","detachFromPivot","detachCameraFromTarget","moveInDirection","set_FreeCamSpeedScale");
            Guard(typeof(CameraManager),"setCurrentMode","UpdateOpticalViewRequest","SetFollowCamSmoothRotation","ToggleFollowCamRotationLock","set_RequestSecondaryReset","setFlybyCamPosition","zoomIn","zoomOut","panLeft","panRight","panUp","panDown","set_OverrideFOV","set_CameraFOV");
            Guard(typeof(CameraManager),"SetCinematicEnabled","toggleCinematicCamEnabled","disableCinematicCam","resetCinematicCamPosition",
                "toggleCinematicLRRotation","toggleCinematicLRRotationDirection","toggleCinematicUDRotation","toggleCinematicUDRotationDirection",
                "toggleCinematicTranslationFwd","toggleCinematicTranslationFwdDirection","toggleCinematicSineRotation");
            hooks.Patch(AccessTools.DeclaredMethod(typeof(RenderPosition),"switchToObject"),prefix:Patch(nameof(AllowCameraWrite)),transpiler:Patch(nameof(SeparateActiveObject)));
            hooks.Patch(AccessTools.DeclaredMethod(typeof(FlybyCamera),"setInitialPositionAndRotation"),prefix:Patch(nameof(BeforeFlybyPlacement)));
            SeparateSelection();
            Guard(typeof(CameraBase),"handleRotation","handleFOVZoomOverride");
            Guard(typeof(FollowCamera),"handleSecondaryRotation","handleSecondaryTranslation","handleCinematic");
            // Stock platform and impulse shake share this output, applied after camera tracking.
            hooks.Patch(AccessTools.DeclaredMethod(typeof(CameraShaker),"Update"),postfix:Patch(nameof(AfterShake)));
            // Replay snapshots the live lens/pose at the start of Enter and restores it on Exit.
            hooks.Patch(AccessTools.DeclaredMethod(AccessTools.TypeByName("SeaPower.RollingReplay.RollingReplayCamera"),"Enter"),prefix:Patch(nameof(BeforeReplay)));
            // Native zoom also damps distance and applies FOV. Mask just its wheel input while it runs.
            foreach(var type in new[]{typeof(FollowCamera),typeof(FollowBehindCamera),typeof(FreeCamera),typeof(FlybyCamera)})
                hooks.Patch(AccessTools.DeclaredMethod(type,"handleZoom"),prefix:Patch(nameof(BeforeZoom)),postfix:Patch(nameof(AfterZoom)));
            installed=true;
        }catch{hooks.UnpatchSelf();throw;}}
    }
    internal void Release(){
        if(!ReferenceEquals(owner,this))return;
        BroadcastActive=false;
        owner=null;selectionIdle.Reset();
        pendingSelect=false;pendingFormation=false;pendingSelected=null;
        selectionSubscriptions?.Dispose();selectionSubscriptions=null;
    }
    internal void Stop(){Release();}
    internal static void UnpatchAll(){owner?.Release();owner=null;if(installed){installed=false;hooks.UnpatchSelf();}}
    private void Guard(Type type,params string[] methods){foreach(var name in methods)hooks.Patch(AccessTools.DeclaredMethod(type,name),prefix:Patch(nameof(AllowCameraWrite)));}
    private static HarmonyMethod Patch(string name)=>new HarmonyMethod(typeof(CinemaCameraInput),name);
    private static bool BeforeFlybyPlacement()=>DirectorWrite||owner==null||!owner.skipFlybyPlacement();
    private static void BeforeReplay(){try{owner?.beforeReplay();}catch(Exception e) when(!(e is OutOfMemoryException)) {}}
    private static void AfterShake(ref Vector3 __1,ref Vector3 __2){var gain=owner?.lens.ShakeGain??1f;if(gain<1){__1*=gain;__2*=gain;}}
    private static void BeforeZoom(CameraBase __instance,out bool __state){__state=!AllowCameraWrite()&&__instance.IsMouseInteractionPossible;if(__state)__instance.IsMouseInteractionPossible=false;}
    private static void AfterZoom(CameraBase __instance,bool __state){if(__state)__instance.IsMouseInteractionPossible=true;}

    private void SeparateSelection(){
        // Stock merges DisplayedObject into the map selection. Keep the 3D pivot subject
        // separate so only explicit player input or FollowSelection can change the panel.
        hooks.Patch(AccessTools.DeclaredPropertyGetter(typeof(RenderPosition),"SelectedObject"),prefix:Patch(nameof(ReadCameraSubject)));
        hooks.Patch(AccessTools.DeclaredPropertySetter(typeof(RenderPosition),"SelectedObject"),transpiler:Patch(nameof(SeparateDisplayedObject)));
        hooks.Patch(AccessTools.DeclaredMethod(typeof(RenderPosition),"OnUpdate"),transpiler:Patch(nameof(SeparateDisplayedObject)));
        hooks.Patch(AccessTools.DeclaredMethod(typeof(InteractionStateManager),"PushState"),prefix:Patch(nameof(BeforePushState)));

        // The reactive stream reports changes; these input paths also catch selecting the same unit again.
        hooks.Patch(AccessTools.DeclaredPropertySetter(typeof(MapUnitViewModel),"Selected"),prefix:Patch(nameof(BeforeUnitSelection)));
        hooks.Patch(AccessTools.DeclaredPropertySetter(typeof(MapFormationViewModel),"Selected"),prefix:Patch(nameof(BeforeFormationSelection)));
        hooks.Patch(AccessTools.DeclaredMethod(typeof(EngagementTrackViewModel),"SelectTrack"),prefix:Patch(nameof(BeforePlayerSelection)));
        const BindingFlags declaredAny=BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Static|BindingFlags.Public|BindingFlags.NonPublic;
        var onStartSwitch=AccessTools.Inner(typeof(MainGameViewModel),"<>c") is Type mgc
            ? (mgc.GetMethod("<OnStart>b__246_1",declaredAny,null,new[]{typeof(object)},null)
                ?? mgc.GetMethod("<OnStart>b__247_1",declaredAny,null,new[]{typeof(object)},null))
            : null;
        hooks.Patch(onStartSwitch ?? throw new MissingMethodException("SeapowerUI.ViewModels.MainGameViewModel+<>c","<OnStart>b__246_1|<OnStart>b__247_1"),transpiler:Patch(nameof(SelectFromInput)));
        hooks.Patch(AccessTools.DeclaredMethod(typeof(InputHandler),"handleMouseInputs"),transpiler:Patch(nameof(SelectFromInput)));

        // These stock actions also read the camera directly. Route those reads to the
        // current UI selection so the camera cannot override a manual choice.
        RoutePlayerSelection(typeof(InputHandler),"OnUpdate","handleMouseInputs","handleVesselInputs","handleAircraftInputs","handleHelicopterInputs");
        RoutePlayerSelection(typeof(MapUnitViewModel),"GetContextMenuItems","CommunicationResult");
        RoutePlayerSelection(typeof(SceneMapViewModel),"EnterPatrolZoneDrawingMode","Update");
        RoutePlayerSelection(typeof(MissionEditorGameplayAnchorItem),"<get_ReturnSelectedAircraftCommand>b__46_0");
        RoutePlayerSelection(typeof(ObjectSensorViewModel),"ToggleAirSearchRadars","ToggleSurfaceSearchRadars");
    }
    private static bool BeforePushState(InteractionStateManager __instance,IInteractionState __0){
        if(owner?.publishingSelection!=true||__0.GetType()!=selectedInteraction||pushSingleSelection==null)return true;
        // Replace the previous unit state in one stock transition, without accumulating
        // obsolete selections or briefly falling back to the default interaction.
        pushSingleSelection.Invoke(__instance,new object[]{__0});
        return false;
    }
    private static void BeforePlayerSelection()=>owner?.RecordPlayerSelection();
    private static void BeforeUnitSelection(bool __0){if(__0)owner?.RecordPlayerSelection();}
    private static void BeforeFormationSelection(bool __0){if(__0)owner?.RecordPlayerSelection(null,true);}
    private static void SelectUnitWithoutMovingCamera(RenderPosition position,ObjectBase actor,bool smooth,bool keepRotation,bool checkLeader){
        if(owner==null){position.switchToObject(actor,smooth,keepRotation,checkLeader);return;}
        if(actor==null||actor.IsDestroyed||actor.IsDespawned||Globals._mainGameViewModel?.Map?.SelectedObject is not {} selection)return;
        if(!ReferenceEquals(actor._taskforce,Globals._playerTaskforce)){
            if(actor.GetMapVehicle(Globals._playerTaskforce) is Vehicle plot&&plot.Side.HasValue&&plot.Class.HasValue){
                owner.RecordPlayerSelection(plot,false);selection.Value=plot;
            }else if(owner.BroadcastActive)owner.RecordPlayerSelection(actor,false);
            return;
        }
        var mapped=MapSelection(actor);
        owner.RecordPlayerSelection(mapped,false);
        selection.Value=mapped;
    }
    private void RoutePlayerSelection(Type type,params string[] methods){foreach(var method in methods)
        hooks.Patch(AccessTools.DeclaredMethod(type,method),transpiler:Patch(nameof(ReadPlayerSelection)));}
    private static bool ReadCameraSubject(ref ObjectBase? __result,ObjectBase? ___selectedObject){
        if(owner==null)return true;
        __result=___selectedObject;return false;
    }
    private static void PublishDisplayedObject(ReactiveProperty<ISelectableObject> displayed,ISelectableObject value){if(owner==null)displayed.Value=value;}
    private static void SetActiveObject(ObjectsManager manager,ObjectBase value){if(owner==null)manager.setActiveObject(value);}

    private static ObjectBase? PlayerSubject(){
        var selected=Globals._mainGameViewModel?.SelectedObject?.Value;
        var actor=selected as ObjectBase??(selected as Vehicle)?.BaseObject;
        return actor!=null&&actor.AcceptsOrdersFromPlayer&&!actor.IsDestroyed&&!actor.IsDespawned?actor:null;
    }
    private static ObjectBase? SelectedForPlayer(RenderPosition position)=>owner==null?position.getSelectedObject():PlayerSubject();
    private static ObjectBase? ActiveForPlayer(ObjectsManager manager)=>owner==null?manager.getActiveObject():PlayerSubject();

    private static IEnumerable<CodeInstruction> SeparateDisplayedObject(IEnumerable<CodeInstruction> instructions,MethodBase original)=>ReplaceCalls(instructions,original,
        (AccessTools.PropertySetter(typeof(ReactiveProperty<ISelectableObject>),"Value"),nameof(PublishDisplayedObject)));
    private static IEnumerable<CodeInstruction> SeparateActiveObject(IEnumerable<CodeInstruction> instructions,MethodBase original)=>ReplaceCalls(instructions,original,
        (AccessTools.DeclaredMethod(typeof(ObjectsManager),"setActiveObject"),nameof(SetActiveObject)));
    private static IEnumerable<CodeInstruction> SelectFromInput(IEnumerable<CodeInstruction> instructions,MethodBase original)=>ReplaceCalls(instructions,original,
        (AccessTools.DeclaredMethod(typeof(RenderPosition),"switchToObject"),nameof(SelectUnitWithoutMovingCamera)));
    private static IEnumerable<CodeInstruction> ReadPlayerSelection(IEnumerable<CodeInstruction> instructions,MethodBase original){
        var rendered=AccessTools.DeclaredMethod(typeof(RenderPosition),"getSelectedObject");
        var selected=AccessTools.DeclaredPropertyGetter(typeof(RenderPosition),"SelectedObject");
        var active=AccessTools.DeclaredMethod(typeof(ObjectsManager),"getActiveObject");
        return ReplaceCalls(instructions,original,(rendered,nameof(SelectedForPlayer)),(selected,nameof(SelectedForPlayer)),(active,nameof(ActiveForPlayer)));
    }
    private static IEnumerable<CodeInstruction> ReplaceCalls(IEnumerable<CodeInstruction> instructions,MethodBase original,params (MethodInfo Call,string Replacement)[] calls){
        bool replaced=false;
        foreach(var instruction in instructions){
            foreach(var (call,replacement) in calls){
                if(!instruction.Calls(call))continue;
                instruction.opcode=OpCodes.Call;instruction.operand=AccessTools.DeclaredMethod(typeof(CinemaCameraInput),replacement);
                replaced=true;break;
            }
            yield return instruction;
        }
        if(!replaced)throw new MissingMethodException("No camera selection call in "+original.Name);
    }
}
