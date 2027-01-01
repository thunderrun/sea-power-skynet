using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection.Emit;
using BepInEx.Logging;
using HarmonyLib;
using SeaPower;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;
using UniRx;
using Unity.Entities;

namespace SeaPowerAi.PlayerBridge;

/// <summary>Project stock jamming cues through the controlled side's published snapshot.</summary>
internal sealed class NativeJammingObservation
{
    private static readonly Harmony harmony=new Harmony("SeaPowerAi.PlayerBridge.Jamming");
    private static readonly List<NativeJammingObservation> active=new List<NativeJammingObservation>(2);
    private static bool patched;
    private readonly NativePlayerObservationSource source;
    private readonly ManualLogSource log;
    private readonly Dictionary<ObjectBase,double[]> bearings=new Dictionary<ObjectBase,double[]>(NativePlayerObservationSource.IdentityComparer.Instance);
    private readonly Dictionary<Vehicle,(double At,double Until)> detected=new Dictionary<Vehicle,(double,double)>();
    private readonly List<Vehicle> expiredDetected=new List<Vehicle>();
    private double bearingSampleTime;
    private bool projectionFault,observationFault;

    public NativeJammingObservation(NativePlayerObservationSource source,ManualLogSource log)
    {this.source=source;this.log=log;}

    public void Start()
    {
        if(active.Contains(this))return;
        active.Add(this);
        if(patched)return;
        patched=true;
        try
        {
            harmony.Patch(AccessTools.DeclaredMethod(typeof(Taskforce),nameof(Taskforce.updateTaskforceContacts)),
                postfix:new HarmonyMethod(typeof(NativeJammingObservation),nameof(CompletedSensorPass)));
            harmony.Patch(AccessTools.DeclaredMethod(typeof(ESM),nameof(ESM.createPassiveESMContacts)),
                transpiler:new HarmonyMethod(typeof(NativeJammingObservation),nameof(ObserveEsmPublication)));
        }
        catch(Exception e) when (!(e is OutOfMemoryException)) {log.LogWarning("jamming_hook_unavailable;exception="+e.GetType().Name);}
    }

    public void Stop()
    {
        active.Remove(this);
        bearings.Clear();detected.Clear();
    }

    internal static void UnpatchAll()
    {
        active.Clear();
        if(!patched)return;
        patched=false;
        harmony.UnpatchSelf();
    }

    // The panel and MCP can both subscribe to the player side. Deliver to
    // each matching observer, regardless of which transport attached first.
    private bool Observes(Taskforce side)=>!observationFault&&ReferenceEquals(source.ControlledSide,side);

    private void FailObservation(Exception error)
    {
        observationFault=true;bearings.Clear();detected.Clear();
        log.LogWarning("jamming_sensor_observation_unavailable;exception="+error.GetType().Name);
    }

    private static bool IsDirectedEmitter(SensorSystemECM? emitter)=>emitter!=null && emitter._baseObject!=null &&
        !emitter._baseObject.IsDestroyed && emitter._mountObject!=null && !emitter.IsDestroyed && emitter.IsOn.Value && !emitter.Inoperable.Value &&
        emitter._ecm?._ep?._type is ECMParameters.ECMType.Offensive or ECMParameters.ECMType.Universal;

    private static double Bearing(double heading)=>(Math.Round(heading)%360+360)%360;

    // updateTaskforceContacts runs after the staggered sensor pass; updateDataLinkStart
    // clears the native working list at the beginning of the next pass.
    private static void CompletedSensorPass(Taskforce __instance)
    {
        foreach(var observer in active)
            if(observer.Observes(__instance))RecordPass(observer,__instance);
    }

    private static void RecordPass(NativeJammingObservation observer,Taskforce __instance)
    {
        try
        {
            observer.bearings.Clear();
            observer.bearingSampleTime=GameTime.missionElapsedTime;
            foreach(var unit in __instance._taskforceUnits)
            {
                if(unit==null||unit._taskforce!=__instance||unit.IsDestroyed||unit._jamBearings.Count==0)continue;
                var headings=new SortedSet<double>();
                foreach(float grid in unit._jamBearings)
                {
                    float heading=Utils.UnityYawToTrueHeading(grid,unit._geoPosition);
                    if(!float.IsNaN(heading)&&!float.IsInfinity(heading))headings.Add(Bearing(heading));
                    if(headings.Count==ElectronicWarfareObservation.MaximumBearings)break;
                }
                if(headings.Count>0)observer.bearings.Add(unit,headings.ToArray());
            }
        }
        catch(Exception e) when (!(e is OutOfMemoryException)) {observer.FailObservation(e);}
    }

    private static IEnumerable<CodeInstruction> ObserveEsmPublication(IEnumerable<CodeInstruction> instructions)
    {
        var code=new List<CodeInstruction>(instructions);
        var subscribers=AccessTools.Field(typeof(ESM),"_subscribersImpl");
        var publish=AccessTools.DeclaredMethod(typeof(Subject<Entity>),nameof(Subject<Entity>.OnNext));
        var after=AccessTools.DeclaredMethod(typeof(NativeJammingObservation),nameof(EsmTrackPublished));
        var sites=new List<int>();
        for(int i=2;i<code.Count;i++)
            if(code[i-2].opcode==OpCodes.Ldfld && Equals(code[i-2].operand,subscribers) &&
                (code[i-1].opcode==OpCodes.Ldloc_S||code[i-1].opcode==OpCodes.Ldloc) && code[i].Calls(publish))sites.Add(i);
        if(sites.Count!=2)throw new InvalidOperationException("unexpected_esm_publication_shape");
        // Tap the two stock publications (regular ESM and the bearing-only fallback),
        // after their subscribers have received the track. RWR does not publish at either site.
        for(int i=sites.Count-1;i>=0;i--)
        {
            int site=sites[i];var track=code[site-1];
            code.InsertRange(site+1,new[]{new CodeInstruction(OpCodes.Ldarg_0),new CodeInstruction(track.opcode,track.operand),new CodeInstruction(OpCodes.Call,after)});
        }
        return code;
    }

    private static void EsmTrackPublished(ESM esm,Entity track)
    {
        var receiver=esm._homeObject;
        if(receiver==null||receiver._taskforce is not { } side||receiver._ECMSystemsTryingToJamMe.Count==0)return;
        foreach(var observer in active)
            if(observer.Observes(side))RecordEmission(observer,receiver,side,track);
    }

    private static void RecordEmission(NativeJammingObservation observer,ObjectBase receiver,Taskforce side,Entity track)
    {
        try
        {
            if(observer.source.OwnActorId(receiver)==null||receiver.PlottingTable is not { } receiverPlot||
                !ReferenceEquals(receiverPlot.Parent,side.PlottingTable))return;
            var manager=Unity.Entities.World.DefaultGameObjectInjectionWorld.EntityManager;
            if(!manager.HasComponent<TrackComponent>(track))return;
            var report=manager.GetComponentData<TrackComponent>(track);
            foreach(var emitter in receiver._ECMSystemsTryingToJamMe)
            {
                if(!IsDirectedEmitter(emitter)||emitter._baseObject._taskforce==side||emitter._baseObject.Entity!=report.DetectedObject||
                    !receiverPlot.LocalVehicles.ContainsKey(emitter._baseObject)||!side.PlottingTable.LocalVehicles.TryGetValue(emitter._baseObject,out var contact))continue;
                double now=GameTime.missionElapsedTime;
                // Land reports can inherit a near-permanent MaxAge for their location.
                // Emission evidence expires on the normal (mobile) sensor-report horizon.
                double period=Singleton<TaskforceManager>.Instance._dataLinkUpdateRate;
                double lifetime=Math.Min(report.MaxAge,period>0?4*period:10);
                if(lifetime>0)observer.detected[contact]=(now,now+lifetime);
                break;
            }
        }
        catch(Exception e) when (!(e is OutOfMemoryException)) {observer.FailObservation(e);}
    }

    public void Project(ObservationEnvelope observation)
    {
        if(projectionFault||source.ControlledSide is not Taskforce side)return;
        try { Project(observation,side); }
        catch(Exception e) when (!(e is OutOfMemoryException))
        {projectionFault=true;log.LogWarning("jamming_projection_unavailable;exception="+e.GetType().Name);}
    }

    private void Project(ObservationEnvelope observation,Taskforce side)
    {
        double now=observation.SimulationSeconds;
        if(detected.Count>0)
        {
            expiredDetected.Clear();
            foreach(var pair in detected)
                if(pair.Value.At>now||pair.Value.Until<now)expiredDetected.Add(pair.Key);
            for(int i=0;i<expiredDetected.Count;i++)detected.Remove(expiredDetected[i]);
        }
        var own=new Dictionary<string,OwnUnitObservation>(observation.OwnUnits.Length,StringComparer.Ordinal);
        for(int i=0;i<observation.OwnUnits.Length;i++)own[observation.OwnUnits[i].ActorId]=observation.OwnUnits[i];
        foreach(var unit in side._taskforceUnits)
        {
            if(unit==null||unit._taskforce!=side||source.OwnActorId(unit) is not string id||!own.TryGetValue(id,out var row))continue;
            bool jammed=false;
            var jammers=unit._ECMSystemsTryingToJamMe;
            for(int i=0;i<jammers.Count;i++)
            {
                var emitter=jammers[i];
                if(IsDirectedEmitter(emitter)&&emitter._baseObject._taskforce!=side){jammed=true;break;}
            }
            row.ElectronicWarfare=new ElectronicWarfareObservation{Jammed=jammed};
            if(jammed&&bearingSampleTime>=0&&bearingSampleTime<=now&&bearings.TryGetValue(unit,out var directions))
            {
                row.ElectronicWarfare.JamBearingsTrueDegrees=directions;
                row.ElectronicWarfare.JamBearingsObservedSimulationSeconds=bearingSampleTime;
            }
        }
        foreach(var row in observation.Contacts)
        {
            if(row.Details==null||row.Details.TrackState is ContactTrackState.Dormant or ContactTrackState.Lost||
                source.AdmittedVehicle(row.TrackId) is not Vehicle plot||
                plot.BaseObject is not { } unit||unit==null||unit.IsDestroyed||unit._taskforce==side)continue;
            var ew=detected.TryGetValue(plot,out var detection)?new ElectronicWarfareObservation{JammingObservedSimulationSeconds=detection.At}:null;
            // HasLiveTrack refers to detected positions. A fresh ESM-only contact may
            // be admitted without one, and can still carry source attribution or a badge.
            if(row.Details.Identification==ContactIdentification.Identified&&
                (row.Details.TrackState==ContactTrackState.Tracking||row.BearingSector!=null||ew!=null))
            {
                ew??=new ElectronicWarfareObservation();
                ProjectContactCoverage(row,unit,side,own,ew);
            }
            row.ElectronicWarfare=ew;
        }
    }

    private void ProjectContactCoverage(ContactObservation row,ObjectBase unit,Taskforce side,Dictionary<string,OwnUnitObservation> own,ElectronicWarfareObservation ew)
    {
        ew.Jammed=false;
        SortedSet<double>? directions=null;
        // A stale/extrapolated position can remain on the map after its live fix ages out.
        var fix=row.Details?.TrackState==ContactTrackState.Tracking?row.PositionEstimate:null;
        foreach(var emitter in unit._ECMSystemsTryingToJamMe)
        {
            if(!IsDirectedEmitter(emitter)||emitter._baseObject._taskforce!=side)continue;
            ew.Jammed=true;
            if(fix==null || source.OwnActorId(emitter._baseObject) is not string id ||
                !own.TryGetValue(id,out var jammer)||jammer.Position is not GeoPoint from||
                (from.LatitudeDegrees==fix.LatitudeDegrees&&from.LongitudeDegrees==fix.LongitudeDegrees))continue;
            var heading=new GeoPosition(fix.LatitudeDegrees,fix.LongitudeDegrees).HeadingToPosition(new GeoPosition(from.LatitudeDegrees,from.LongitudeDegrees));
            (directions??=new SortedSet<double>()).Add(Bearing(heading));
            if(directions.Count==ElectronicWarfareObservation.MaximumBearings)break;
        }
        if(directions==null)return;
        ew.JamBearingsTrueDegrees=directions.ToArray();
    }
}
