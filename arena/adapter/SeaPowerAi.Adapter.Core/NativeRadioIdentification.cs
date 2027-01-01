using System;
using System.Collections.Generic;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>
/// Main-thread bounded radio request, with explicit current-side caller/plot, never UI selection.
/// Mirrors the native communication gates and reciprocal Comms reveals, not the CAP shortcut.
/// Target geometry/type/compliance are privileged execution inputs only; no identity/pose leaks
/// into the result. A reply is not proof that the next observation is identified or hostile.
/// </summary>
public sealed class NativeRadioIdentification
{
    public const string Mode="finite-radio-identification-v1";
    private readonly NativePlayerObservationSource source;
    private readonly Type vessel,submarine,biologic,aircraft,helicopter;
    private readonly Member controllable,hasControl,destroyed,aircraftInFlight,helicopterInFlight,target,altitude,ai,compliance,transform,position,los;
    private readonly MethodInfo isUnit,submerged,lineOfSight,commPosition,horizon,terrainAltitude,distance,reveal;
    private int issued;
    private readonly HashSet<object> attempted=new HashSet<object>(NativePlayerObservationSource.IdentityComparer.Instance);
    public int RequestsIssued=>issued;
    public bool BatchMode=>source.SurfaceEngagementMode==NativeSurfaceEngagement.PlatformMode;
    public NativeRadioIdentification(Assembly game,NativePlayerObservationSource source)
    {
        this.source=source;
        Type actor=game.GetType("SeaPower.ObjectBase",true)!,utils=game.GetType("SeaPower.Utils",true)!,radar=game.GetType("SeaPower.RadarCalculator",true)!;
        vessel=game.GetType("SeaPower.Vessel",true)!;submarine=game.GetType("SeaPower.Submarine",true)!;biologic=game.GetType("SeaPower.Biologic",true)!;
        aircraft=game.GetType("SeaPower.Aircraft",true)!;helicopter=game.GetType("SeaPower.Helicopter",true)!;
        controllable=Bind(actor,"IsControllable");hasControl=Bind(actor,"HasControl");destroyed=Bind(actor,"IsDestroyed");
        aircraftInFlight=Bind(aircraft,"_isInFlight");helicopterInFlight=Bind(helicopter,"_isInFlight");
        target=Bind(game.GetType("SeaPower.Vehicle",true)!,"Object");
        altitude=Bind(actor,"VisibleAltitude");ai=Bind(actor,"_ai");compliance=Bind(ai.ValueType,"CurrentCompliance");
        transform=Bind(actor,"transform");position=Bind(transform.ValueType,"position");
        isUnit=Method(actor,"isUnit",false);submerged=Method(actor,"isSubmerged",false);
        lineOfSight=Method(game.GetType("SeaPower.TerrainUtils",true)!,"IsLineOfSightBetween",true,actor,actor,typeof(float));los=Bind(lineOfSight.ReturnType,"_los");
        commPosition=Method(radar,"GetCommPosition",true,actor);horizon=Method(radar,"getRadarHorizon",true,typeof(float),typeof(float),typeof(bool),typeof(float));
        terrainAltitude=Method(utils,"TerrainAltForHorizon",true,actor,actor);
        distance=Method(position.ValueType,"Distance",true,position.ValueType,position.ValueType);
        reveal=Method(utils,"RevealContactToObject",true,actor,actor,typeof(string),typeof(int));
    }
    private static Member Bind(Type type,string name)=>NativePlayerObservationSource.Bind(type,name);
    private static MethodInfo Method(Type type,string name,bool isStatic,params Type[] args)=>
        type.GetMethod(name,BindingFlags.Public|BindingFlags.NonPublic|(isStatic ? BindingFlags.Static : BindingFlags.Instance),null,args,null)
            ?? throw new MissingMethodException("radio_"+name);
    private bool AirborneOrNotAir(object actor)=>helicopter.IsInstanceOfType(actor) ? (bool)helicopterInFlight.Read(actor)! :
        aircraft.IsInstanceOfType(actor) ? (bool)aircraftInFlight.Read(actor)! : true;
    private object? Caller(long scene,string actorId)
    {
        if (!source.RadioIdentificationEnabled || !source.CommandsSurfaceActor(scene,actorId)) return null;
        object? actor=source.ResolveControlledActor(scene,actorId);
        if (actor==null || (bool)destroyed.Read(actor)! || !(bool)controllable.Read(actor)! || !(bool)hasControl.Read(actor)! || !(bool)isUnit.Invoke(actor,null)!) return null;
        if (!BatchMode) return vessel.IsInstanceOfType(actor) && !submarine.IsInstanceOfType(actor) ? actor : null;
        return AirborneOrNotAir(actor) && !(bool)submerged.Invoke(actor,null)! ? actor : null;
    }
    public bool CanRequest(long scene,string actorId)=>(BatchMode || issued==0) && Caller(scene,actorId)!=null;
    public void ProjectCapabilities(ObservationEnvelope observation)
    {
        if (!source.RadioIdentificationEnabled) return;
        foreach (var actor in observation.OwnUnits)
            if ((BatchMode ? actor.Kind!=UnitKind.Unknown : actor.Kind==UnitKind.Surface) && source.CommandsSurfaceActor(observation.SceneGeneration,actor.ActorId))
            {
                bool eligible=CanRequest(observation.SceneGeneration,actor.ActorId);
                actor.RadioIdentify=new ActionCapability {Availability=eligible ? Availability.Eligible : Availability.Unavailable,
                    Reason=eligible ? CapabilityReason.Supported : CapabilityReason.ActorUnavailable};
            }
        if (BatchMode && attempted.Count>0)
            foreach (var contact in observation.Contacts)
                if (contact.Details!=null && source.AdmittedVehicle(contact.TrackId) is object plot && target.Read(plot) is object recipient)
                    contact.Details.HailAttempted=attempted.Contains(recipient);
    }

    public RadioIdentificationResult[]? RequestBatch(long scene,string actorId,string[] tracks)
    {
        if (!BatchMode || Caller(scene,actorId)==null) return null;
        var results=new RadioIdentificationResult[tracks.Length];
        for (int i=0;i<tracks.Length;i++)
        {
            bool processed=TryRequestResult(scene,actorId,tracks[i],out var item,out _);
            results[i]=processed && item!=null ? item : new RadioIdentificationResult {TrackId=tracks[i],Outcome=RadioIdentificationOutcome.Unavailable};
        }
        return results;
    }
    public bool TryRequest(long scene,string actorId,string trackId,out RadioIdentificationOutcome outcome,out string reason)
    {
        bool ok=TryRequestResult(scene,actorId,trackId,out RadioIdentificationResult? result,out reason);
        outcome=result?.Outcome ?? RadioIdentificationOutcome.Unknown;
        return ok;
    }
    public bool RefreshPlotIdentity(long scene,RadioIdentificationResult item)
    {
        if (item.Outcome!=RadioIdentificationOutcome.ReplyReceived) return true;
        if (!source.TryResolveCurrentReportedVehicle(scene,item.TrackId,out object? plot) || plot==null) return true;
        source.ReadReportedPlotIdentity(plot,out var aff,out var id,out var cls,out _,beginCapture:true);
        if (aff!=ContactAffiliation.Unknown || id!=ContactIdentification.Detected || cls!=null)
        {
            item.Affiliation=aff;item.Identification=id;
            item.Classification=cls==null ? null : new ContactClassification {Label=cls.Label,Basis=cls.Basis,DetailLabel=cls.DetailLabel};
        }
        return id==ContactIdentification.Identified;
    }
    public bool TryRequestResult(long scene,string actorId,string trackId,out RadioIdentificationResult? result,out string reason)
    {
        result=null;
        var outcome=RadioIdentificationOutcome.Unknown;reason="radio_identification_unarmed_or_foreign_caller";
        object? caller=Caller(scene,actorId);if (caller==null) return false;
        if (!BatchMode && issued!=0) {reason="radio_request_budget_exhausted";return false;}
        if (!source.TryResolveCurrentReportedVehicle(scene,trackId,out object? vehicle)) {reason="current_side_contact_required";return false;}
        try
        {
            object? recipient=target.Read(vehicle);
            if (BatchMode && recipient!=null && attempted.Contains(recipient))
            {result=new RadioIdentificationResult {TrackId=trackId,Outcome=RadioIdentificationOutcome.AlreadyAttempted};reason="radio_identification_completed";return true;}
            if (!BatchMode) issued++;
            if (recipient==null || ReferenceEquals(recipient,caller) || (bool)submerged.Invoke(caller,null)! || (bool)submerged.Invoke(recipient,null)!)
                outcome=RadioIdentificationOutcome.Unavailable; // Do not expose a hidden recipient-state reason.
            else if (!(bool)los.Read(lineOfSight.Invoke(null,new[] {caller,recipient,altitude.Read(caller)}))!) outcome=RadioIdentificationOutcome.CommunicationFailed;
            else
            {
                float range=1.2f*(float)horizon.Invoke(null,new[] {commPosition.Invoke(null,new[] {caller}),commPosition.Invoke(null,new[] {recipient}),false,terrainAltitude.Invoke(null,new[] {caller,recipient})})!;
                float separation=(float)distance.Invoke(null,new[] {position.Read(transform.Read(caller)),position.Read(transform.Read(recipient))})!;
                if (float.IsNaN(range) || float.IsInfinity(range) || range<0 || float.IsNaN(separation) || float.IsInfinity(separation) || separation>range)
                    outcome=RadioIdentificationOutcome.CommunicationFailed;
                else
                {
                    // Record the attempt only once the hail actually reaches the target (in LOS and horizon range).
                    if (BatchMode) {attempted.Add(recipient);issued++;}
                    // Same native ordering: the caller may be disclosed before any reply.
                    if ((bool)isUnit.Invoke(recipient,null)!) reveal.Invoke(null,new[] {recipient,caller,"Comms",3});
                    object? controller=biologic.IsInstanceOfType(recipient) ? null : ai.Read(recipient);
                    int response=controller==null ? 1 : Convert.ToInt32(compliance.Read(controller));
                    outcome=response==2 ? RadioIdentificationOutcome.Refused : RadioIdentificationOutcome.NoResponse;
                    if (response==3)
                    {
                        reveal.Invoke(null,new[] {caller,recipient,"Comms",3});
                        outcome=RadioIdentificationOutcome.ReplyReceived;
                    }
                }
            }
            reason="radio_identification_completed";
        }
        catch (Exception exception) when (!(exception is OutOfMemoryException))
        {outcome=RadioIdentificationOutcome.EffectsUnconfirmed;reason="radio_native_effects_unconfirmed";}
        result=new RadioIdentificationResult {TrackId=trackId,Outcome=outcome};
        if (outcome==RadioIdentificationOutcome.ReplyReceived)
        {
            try {RefreshPlotIdentity(scene,result);}
            catch (Exception exception) when (!(exception is OutOfMemoryException)) {result.Affiliation=null;result.Identification=null;result.Classification=null;}
        }
        return true;
    }
}
