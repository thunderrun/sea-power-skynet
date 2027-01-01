using System;
using System.Collections.Generic;

namespace SeaPowerAi.Contracts;

/// <summary>Constructed by the trusted adapter for the cited retained snapshot, never deserialized from a caller.</summary>
public sealed class AdmissionContext
{
    public string SessionId { get; set; } = "";
    public long SceneGeneration { get; set; }
    public long ObjectiveGeneration { get; set; }
    public string ExecutionProfileId { get; set; } = "";
    public string ActorId { get; set; } = "";
    public long SourceSnapshotSequence { get; set; }
    public bool SourceSnapshotKnown { get; set; }
    public long SourceSnapshotWallAgeMs { get; set; }
    public int MaximumSnapshotWallAgeMs { get; set; } = 10000;
    public double CurrentSimulationSeconds { get; set; }
    public double MaximumAdmissionHorizonSeconds { get; set; } = 60;
    public ICollection<string> ControlledActorIds { get;set; } = new HashSet<string>(StringComparer.Ordinal);
    // Populate only with live, safely cancellable work owned by ActorId in this session/scene.
    // Never derive this authority from a caller's task list or retained terminal observations.
    public ISet<string> ActorOwnedTaskIds { get; } = new HashSet<string>(StringComparer.Ordinal);
    // An owned route can have editable future legs while its current leg cannot be removed.
    public string? ActorOwnedRouteId {get;set;}
    public ISet<string> ActorWeaponIds {get;}=new HashSet<string>(StringComparer.Ordinal);
    public ISet<string> ActorSonobuoyIds {get;}=new HashSet<string>(StringComparer.Ordinal);
    public ICollection<string> EligibleEngagementTrackIds {get;set;}=new HashSet<string>(StringComparer.Ordinal);
    public int MaximumEngagementRounds {get;set;}=1;
    public ActionCapability EngageEstimate {get;set;}=new ActionCapability {Availability=Availability.Unavailable,Reason=CapabilityReason.BackendNotImplemented};
    public ActionCapability EngageContact {get;set;}=new ActionCapability {Availability=Availability.Unavailable,Reason=CapabilityReason.BackendNotImplemented};
    public ActionCapability RadioIdentify {get;set;}=new ActionCapability {Availability=Availability.Unavailable,Reason=CapabilityReason.BackendNotImplemented};
    public ICollection<string> CurrentPlotTrackIds {get;set;}=new HashSet<string>(StringComparer.Ordinal);
    public bool BatchRadio {get;set;}
    public ActionCapability Navigation { get; set; } = new ActionCapability();
    public int MaximumWaypoints { get; set; }
    public ActionCapability Speed { get; set; } = new ActionCapability();
    public double? ActorMaximumSpeedKnots { get; set; }
    public bool PlatformCommand {get;set;}
    public bool AircraftEngagement {get;set;}
    public ActionCapability CancelOwnTask { get; set; } = new ActionCapability();
    public MovementOwner MovementOwner { get; set; }
    public FormationControl FormationControl { get; set; }
    public ActionCapability ExclusiveNavigationHandoff { get; set; } = new ActionCapability();
}

public static class ContractValidation
{
    public const int MaximumContactSignatures = 8;
    public const int MaximumWaypoints = 8;
    public const int MaximumOwnedTasksPerUnit = 8;
    public const int MaximumCommandQueue = 64;
    public const int MaximumSurfaceSalvoRequests=8,MaximumSurfaceSalvoRounds=8,SurfaceGunWindowSeconds=30;
    public const int MaximumPlatformRequests=64,MaximumPlatformRounds=32;
    public const int MaximumIdempotencyEntries = 256;
    public const int MaximumPlayerObjectives=32,MaximumObjectiveTextChunks=16,MaximumObjectiveTextUnits=2048,MaximumTotalObjectiveTextUnits=8192;

    private static bool Finite(double value) => !double.IsNaN(value) && !double.IsInfinity(value);
    private static bool Token(string? value)
    {
        if (string.IsNullOrEmpty(value) || value!.Length > 128) return false;
        foreach (char ch in value)
            if (!((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '-' || ch == '_' || ch == '.' || ch == ':')) return false;
        return true;
    }
    private static string? Stamp(StampedMessage message)
    {
        if (message.ExtensionData != null) return "unknown_fields";
        if (message.SchemaVersion != ProtocolVersion.CandidateV1) return "unsupported_schema";
        if (!Token(message.SessionId) || !Token(message.ExecutionProfileId)) return "invalid_identity";
        if (message.SceneGeneration < 1 || message.ObjectiveGeneration < 0) return "invalid_generation";
        return null;
    }
    private static bool Point(GeoPoint? point) => point != null && point.ExtensionData == null &&
        Finite(point.LatitudeDegrees) && Finite(point.LongitudeDegrees) &&
        point.LatitudeDegrees >= -90 && point.LatitudeDegrees <= 90 && point.LongitudeDegrees >= -180 && point.LongitudeDegrees <= 180;

    private static bool RouteLeg(NativeRouteLeg? leg,string actor)
    {
        if (leg==null || leg.ExtensionData!=null || (leg.Point==null)==(leg.Relative==null) ||
            (leg.Point!=null && !Point(leg.Point)) || (leg.Relative!=null && !ValidRelativeWaypoint(leg.Relative,actor)) ||
            (leg.Speed!=null && leg.Speed is not ("stop" or "slow" or "half" or "standard" or "full" or "flank" or "reverse")) ||
            (leg.Vertical!=null && leg.Vertical is not ("surface" or "periscope" or "shallow" or "above_layer" or "below_layer" or "deep" or "very_deep" or "very_low" or "low" or "medium" or "high" or "very_high" or "cruise" or "ceiling")) ||
            (leg.AltitudeFeet is double alt && (!Finite(alt) || alt<0 || alt>100000 || leg.Relative!=null || leg.DepthFeet!=null || leg.Vertical!=null)) ||
            (leg.DepthFeet is double depth && (!Finite(depth) || depth<0 || depth>10000 || leg.Relative!=null || leg.Vertical!=null)) ||
            (leg.Posture!=null && leg.Posture is not ("hold" or "tight" or "free")) ||
            (leg.TowedDuration is double duration && (leg.TowedSonar!=true || !Finite(duration) || duration<=0 || duration>86400)) ||
            (leg.Finish!=null && leg.Finish is not ("return_to_base" or "return_to_station" or "refuel")) ||
            (leg.Finish=="refuel" ? !Token(leg.TankerId)||leg.TankerId==actor : leg.TankerId!=null) ||
            (leg.VisualTrackId!=null && !Token(leg.VisualTrackId))) return false;
        var a=leg.Attack;if (a==null) return true;
        if (leg.Point==null || a.ExtensionData!=null) return false;
        if (a.Radius is double radius) return Finite(radius) && radius>0 && radius<=200 && Point(a.Point) &&
            a.WeaponId==null && a.TrackId==null && a.Rounds==null && a.Salvo==null;
        return Token(a.WeaponId) && a.Rounds is >=1 and <=MaximumPlatformRounds &&
            (a.Salvo==null || a.Salvo is "per_launcher" or "per_target" or "total") &&
            (a.TrackId!=null ? Token(a.TrackId) && a.Point==null : Point(a.Point));
    }

    private static bool ValidQueue(QueuedWaypoint[]? queue)
    {
        if(queue==null)return true;
        var ids=new HashSet<string>(StringComparer.Ordinal);
        return queue.Length<=64&&Array.TrueForAll(queue,w=>w!=null&&w.ExtensionData==null&&Token(w.LegId)&&ids.Add(w.LegId)&&
            w.Source is ("scenario" or "native" or "commander") && w.Kind is ("navigate" or "relative" or "attack") && (w.Point==null||Point(w.Point)) &&
            (w.Speed==null || w.Speed is ("stop" or "slow" or "half" or "standard" or "full" or "flank" or "reverse")) &&
            (w.Vertical==null || w.Vertical is ("surface" or "periscope" or "shallow" or "above_layer" or "below_layer" or "deep" or "very_deep" or "very_low" or "low" or "medium" or "high" or "very_high" or "cruise" or "ceiling")) &&
            (w.AltitudeFeet is not double alt || (Finite(alt) && alt>=0 && alt<=100000 && w.DepthFeet==null && w.Vertical==null)) &&
            (w.DepthFeet is not double depth || (Finite(depth) && depth>=0 && depth<=10000 && w.AltitudeFeet==null && w.Vertical==null)) &&
            (w.Posture==null || w.Posture is ("hold" or "tight" or "free")) &&
            (w.Finish==null || w.Finish is ("return_to_base" or "return_to_station" or "refuel")) &&
            (w.AttackWeapon==null || (w.AttackWeapon.Length<=128 && DisplayText(w.AttackWeapon))) &&
            (w.AttackRounds is not int rounds || (rounds>=1 && rounds<=MaximumPlatformRounds)));
    }

    public static bool Capability(Availability availability, CapabilityReason reason)
    {
        switch (availability)
        {
            case Availability.Unknown:
                return reason == CapabilityReason.Unverified || reason == CapabilityReason.SettingUnknown;
            case Availability.Eligible:
                return reason == CapabilityReason.Supported;
            case Availability.Unavailable:
                return reason == CapabilityReason.BackendNotImplemented || reason == CapabilityReason.PlatformUnsupported ||
                    reason == CapabilityReason.RoleUnsupported || reason == CapabilityReason.TaskUnsupported ||
                    reason == CapabilityReason.SettingDisabled || reason == CapabilityReason.ActorUnavailable;
            default:
                return false;
        }
    }

    public static bool Capability(ActionCapability? capability) => capability != null && capability.ExtensionData == null &&
        Capability(capability.Availability, capability.Reason);

    private static bool Eligible(ActionCapability capability) => capability.Availability == Availability.Eligible;
    private static bool Capabilities(ActionCapability navigation, int maximumWaypoints, ActionCapability speed, double? maximumSpeed,
        ActionCapability handoff, ActionCapability cancel) =>
        Capability(navigation) && Capability(speed) && Capability(handoff) && Capability(cancel) &&
        maximumWaypoints >= 0 && maximumWaypoints <= MaximumWaypoints &&
        (Eligible(navigation) ? maximumWaypoints > 0 : maximumWaypoints == 0) &&
        (maximumSpeed == null || (Finite(maximumSpeed.Value) && maximumSpeed >= 0)) &&
        (!Eligible(speed) || maximumSpeed != null) && (!Eligible(handoff) || Eligible(navigation));

    private static string? Action(ActionCapability capability) => capability.Availability == Availability.Unknown ? "action_availability_unknown" :
        Eligible(capability) ? null : "unsupported_action";

    public static bool Classification(ContactClassification? classification)
    {
        if (classification==null || classification.ExtensionData!=null || string.IsNullOrWhiteSpace(classification.Label) ||
            classification.Label.Length>128 || classification.Basis==ClassificationBasis.Unknown ||
            !Enum.IsDefined(typeof(ClassificationBasis),classification.Basis)) return false;
        for (int i=0;i<classification.Label.Length;i++)
        {
            char value=classification.Label[i];
            if (char.IsControl(value)) return false;
            if (char.IsHighSurrogate(value))
            {
                if (++i==classification.Label.Length || !char.IsLowSurrogate(classification.Label[i])) return false;
            }
            else if (char.IsLowSurrogate(value)) return false;
        }
        if(classification.PossibleWeaponRanges is {} ranges && (ranges.Length>4 || Array.Exists(ranges,r=>r==null || r.ExtensionData!=null ||
            !DisplayText(r.WeaponName) || r.TargetRole is not ("AAW" or "ASuW" or "ASW" or "Land") || !Finite(r.RangeNmi) || r.RangeNmi<=0)))return false;
        return classification.DetailLabel==null || DisplayText(classification.DetailLabel);
    }

    public static bool DisplayText(string? value)
    {
        if (string.IsNullOrWhiteSpace(value) || value!.Length>128) return false;
        for (int i=0;i<value.Length;i++)
        {
            if (char.IsControl(value[i])) return false;
            if (char.IsHighSurrogate(value[i])) {if (++i==value.Length || !char.IsLowSurrogate(value[i])) return false;}
            else if (char.IsLowSurrogate(value[i])) return false;
        }
        return true;
    }

    public static string? Invalidation(ObservationInvalidation? invalidation)
    {
        if (invalidation==null) return "missing_invalidation";
        string? error=Stamp(invalidation);if (error!=null) return error;
        if (invalidation.LastSnapshotSequence<1 || !Token(invalidation.ReasonCode)) return "invalid_invalidation";
        return null;
    }

    public static string? Objectives(PlayerObjectives? objectives)
    {
        if (objectives==null || objectives.ExtensionData!=null || !Token(objectives.ReasonCode) || objectives.Entries==null || objectives.Entries.Length>MaximumPlayerObjectives ||
            (!objectives.Known && objectives.Entries.Length!=0)) return "invalid_player_objectives";
        var ids=new HashSet<string>(StringComparer.Ordinal);int total=0;
        foreach (var objective in objectives.Entries)
        {
            if (objective==null || objective.ExtensionData!=null || !Token(objective.ObjectiveId) || !ids.Add(objective.ObjectiveId) || objective.State==PlayerObjectiveState.Unknown ||
                !Enum.IsDefined(typeof(PlayerObjectiveState),objective.State) || objective.TextChunks==null || objective.TextChunks.Length<1 || objective.TextChunks.Length>MaximumObjectiveTextChunks)
                return "invalid_player_objective";
            int length=0;bool nonblank=false;
            foreach (string? chunk in objective.TextChunks)
            {
                if (chunk==null || chunk.Length<1 || chunk.Length>128) return "invalid_objective_text";
                length+=chunk.Length;
                for (int i=0;i<chunk.Length;i++)
                {
                    char value=chunk[i];if (char.IsControl(value) && value!='\n' && value!='\r' && value!='\t') return "invalid_objective_text";
                    if (!char.IsWhiteSpace(value)) nonblank=true;
                    if (char.IsHighSurrogate(value)) {if (++i==chunk.Length || !char.IsLowSurrogate(chunk[i])) return "invalid_objective_text";}
                    else if (char.IsLowSurrogate(value)) return "invalid_objective_text";
                }
            }
            total+=length;
            if (!nonblank || length>MaximumObjectiveTextUnits || total>MaximumTotalObjectiveTextUnits) return "objective_text_limit";
        }
        return null;
    }

    public static string? Briefing(MissionBriefing? briefing)
    {
        if (briefing==null || briefing.ExtensionData!=null || (briefing.Source!="native_side_cache" && briefing.Source!="native_start_orders" && briefing.Source!="published_scenario_description") || !Token(briefing.ReasonCode) || briefing.TextChunks==null ||
            (!briefing.Known && briefing.TextChunks.Length!=0)) return "invalid_mission_briefing";
        if (briefing.BriefingTextPanes is string[] panes)
        {
            if (panes.Length<1 || panes.Length>2) return "invalid_briefing_pane";
            foreach (var pane in panes) if (!BriefingPanePath(pane)) return "invalid_briefing_pane";
        }
        return BriefingText(briefing.TextChunks,briefing.Known) ??
            (briefing.ScenarioDescriptionChunks==null ? null : BriefingText(briefing.ScenarioDescriptionChunks,true)) ??
            (briefing.InitialOrdersChunks==null ? null : BriefingText(briefing.InitialOrdersChunks,true));
    }

    public static bool BriefingPanePath(string? path)
    {
        if (path==null || !DisplayText(path) || path.IndexOf('\\')>=0 || path.IndexOf(':')>=0 ||
            (!path.StartsWith("missions/",StringComparison.OrdinalIgnoreCase) && !path.StartsWith("campaigns/",StringComparison.OrdinalIgnoreCase)) ||
            (!path.EndsWith(".xml",StringComparison.OrdinalIgnoreCase) && !path.EndsWith(".xaml",StringComparison.OrdinalIgnoreCase))) return false;
        foreach (var part in path.Split('/')) if (part=="" || part=="." || part=="..") return false;
        return true;
    }

    private static string? BriefingText(string[] chunks,bool known)
    {
        if (chunks.Length>64) return "invalid_mission_briefing";
        int length=0;bool nonblank=false;
        foreach (string? chunk in chunks)
        {
            if (chunk==null || chunk.Length<1 || chunk.Length>128) return "invalid_briefing_text";
            length+=chunk.Length;
            for (int i=0;i<chunk.Length;i++)
            {
                char ch=chunk[i];
                if (char.IsControl(ch) && ch!='\r' && ch!='\n' && ch!='\t') return "invalid_briefing_text";
                if (!char.IsWhiteSpace(ch)) nonblank=true;
                if (char.IsHighSurrogate(ch)) {if (++i==chunk.Length || !char.IsLowSurrogate(chunk[i])) return "invalid_briefing_text";}
                else if (char.IsLowSurrogate(ch)) return "invalid_briefing_text";
            }
        }
        return length>8192 || (known && !nonblank) ? "briefing_text_limit" : null;
    }

    public static string? Areas(MissionAreas? areas)
    {
        if (areas==null || areas.ExtensionData!=null || !Token(areas.ReasonCode) || areas.Entries==null || areas.Entries.Length>16 ||
            (!areas.Known && areas.Entries.Length!=0)) return "invalid_mission_areas";
        var ids=new HashSet<string>(StringComparer.Ordinal);
        foreach (var area in areas.Entries)
            if (area==null || area.ExtensionData!=null || !Token(area.AreaId) || !ids.Add(area.AreaId) || !Point(area.Center) ||
                 (area.RadiusNauticalMiles is double radius && (!Finite(radius) || radius<0)) ||
                 (area.Label!=null && !DisplayText(area.Label))) return "invalid_mission_area";
        return null;
    }

    public static string? Annotations(MapAnnotations? annotations)
    {
        if (annotations==null || annotations.ExtensionData!=null || !Token(annotations.ReasonCode) || annotations.Entries==null ||
            annotations.Entries.Length>MapAnnotation.MaximumEntries || (!annotations.Known && annotations.Entries.Length!=0)) return "invalid_map_annotations";
        var ids=new HashSet<string>(StringComparer.Ordinal);
        foreach (var item in annotations.Entries)
        {
            if (item==null || item.ExtensionData!=null || !Token(item.AnnotationId) || !ids.Add(item.AnnotationId) ||
                item.Kind is not ("label" or "circle" or "oval" or "rectangle" or "polygon" or "line" or "point" or "patrol_zone") ||
                item.Source is not ("authored_symbol" or "authored_zone" or "map_point" or "patrol_zone")) return "invalid_map_annotation";
            if (item.Label!=null && !DisplayText(item.Label)) return "invalid_map_annotation";
            if (item.Color!=null && !Token(item.Color)) return "invalid_map_annotation";
            if (item.ZoneType!=null && !DisplayText(item.ZoneType)) return "invalid_map_annotation";
            if (item.Center!=null && !Point(item.Center)) return "invalid_map_annotation";
            if (item.RadiusNauticalMiles is double r && (!Finite(r) || r<0)) return "invalid_map_annotation";
            if (item.RadiusXNauticalMiles is double rx && (!Finite(rx) || rx<0)) return "invalid_map_annotation";
            if (item.RadiusZNauticalMiles is double rz && (!Finite(rz) || rz<0)) return "invalid_map_annotation";
            if (item.WidthNauticalMiles is double w && (!Finite(w) || w<0)) return "invalid_map_annotation";
            if (item.HeightNauticalMiles is double h && (!Finite(h) || h<0)) return "invalid_map_annotation";
            if (item.BearingDegrees is double b && !Finite(b)) return "invalid_map_annotation";
            if (item.AltitudeFeet is double alt && (!Finite(alt) || alt<0)) return "invalid_map_annotation";
            if (item.Points!=null)
            {
                if (item.Points.Length>MapAnnotation.MaximumPoints) return "invalid_map_annotation";
                foreach (var pt in item.Points) if (!Point(pt)) return "invalid_map_annotation";
            }
            if (item.Center==null && (item.Points==null || item.Points.Length==0)) return "invalid_map_annotation";
        }
        return null;
    }

    /// <returns>Null for a mechanically valid request; this does not mean applied or that a native actuator is owned.</returns>
    public static string? Command(CommandEnvelope? command, AdmissionContext context)
    {
        if (command == null) return "missing_command";
        if (context == null || !Finite(context.MaximumAdmissionHorizonSeconds) || context.MaximumAdmissionHorizonSeconds <= 0 ||
            context.MaximumSnapshotWallAgeMs <= 0 || !Finite(context.CurrentSimulationSeconds) || context.CurrentSimulationSeconds < 0 ||
            !Capabilities(context.Navigation, context.MaximumWaypoints, context.Speed, context.ActorMaximumSpeedKnots,
                  context.ExclusiveNavigationHandoff, context.CancelOwnTask) || !Capability(context.EngageEstimate) || !Capability(context.EngageContact) || !Capability(context.RadioIdentify)) return "invalid_trusted_context";
        string? error = Stamp(command);
        if (error != null) return error;
        if (!Token(command.CommandId) || !Token(command.ActorId)) return "invalid_identity";
        if (command.SessionId != context.SessionId || command.SceneGeneration != context.SceneGeneration) return "stale_session";
        if (command.ObjectiveGeneration != context.ObjectiveGeneration) return "stale_objective";
        if (command.ExecutionProfileId != context.ExecutionProfileId) return "execution_profile_changed";
        if (!context.SourceSnapshotKnown || command.SourceSnapshotSequence < 1 || command.SourceSnapshotSequence != context.SourceSnapshotSequence) return "unknown_snapshot";
        if (command.MaxSnapshotWallAgeMs <= 0 || command.MaxSnapshotWallAgeMs > context.MaximumSnapshotWallAgeMs ||
            context.SourceSnapshotWallAgeMs < 0 || context.SourceSnapshotWallAgeMs > command.MaxSnapshotWallAgeMs) return "stale_snapshot";
        if (!Finite(command.ValidUntilSimulationSeconds) || !Finite(context.CurrentSimulationSeconds) ||
            command.ValidUntilSimulationSeconds < context.CurrentSimulationSeconds ||
            command.ValidUntilSimulationSeconds-context.CurrentSimulationSeconds > context.MaximumAdmissionHorizonSeconds) return "invalid_expiry";
        if (!context.ControlledActorIds.Contains(command.ActorId)) return "foreign_actor";
        if (command.ActorId != context.ActorId) return "actor_context_mismatch";
        if (command.FormationMemberIds!=null) return "formation_settings_not_supported";
        bool combineFormation=command.Kind==CommandKind.SetPlatformSetting && command.SettingId is "join-formation" or "merge-formation";
         bool stationEdit=command.Kind==CommandKind.SetPlatformSetting && command.SettingId=="formation-station";
         bool reform=command.Kind==CommandKind.SetPlatformSetting && command.SettingId=="formation-reform";
         bool formationOrder=combineFormation || stationEdit || reform || command.Kind==CommandKind.SetPlatformSetting && command.SettingId is "formation-mode" or "detach-formation" or "disband-formation" or "formation-cease-fire";
         if (stationEdit ? !ValidStationOffset(command.FormationStation,true) : command.FormationStation!=null) return "invalid_formation_station";
         if (reform ? (command.FormationPattern==null && command.FormationSpacing==null) ||
             (command.FormationPattern!=null && !FlightFormationPattern(command.FormationPattern)) ||
             (command.FormationSpacing!=null && command.FormationSpacing is not ("parade" or "tight" or "spread" or "loose")) :
             command.FormationPattern!=null || command.FormationSpacing!=null) return "invalid_formation_reform";
        bool refuel=command.Kind==CommandKind.SetPlatformSetting && command.SettingId=="refuel-aircraft";
        bool forceRecover=command.Kind==CommandKind.SetPlatformSetting && command.SettingId=="force-recover-launch";
        bool returnToBase=command.Kind==CommandKind.SetPlatformSetting && command.SettingId=="return-to-base";
        bool validTargetActor=Token(command.TargetActorId)&&command.TargetActorId!=command.ActorId&&context.ControlledActorIds.Contains(command.TargetActorId!);
        if(command.RouteLoop&&command.RouteLegs==null || command.ReplaceActiveLeg&&command.RouteLegs==null || command.TargetFormationRoster!=null&&!combineFormation ||
            (combineFormation||refuel||forceRecover ? !validTargetActor : command.TargetActorId!=null && (!returnToBase || !validTargetActor)))return "unexpected_body";
        if (command.RouteLegs==null && command.FormationRoster!=null && !formationOrder || command.RouteLegs!=null && command.Kind!=CommandKind.Navigate) return "unexpected_body";
        if ((command.AnchorLegId!=null || command.Placement!=null) && (command.RouteLegs==null || command.RouteLegs.Length==0 || command.RouteLoop || command.ReplaceActiveLeg ||
            !Token(command.AnchorLegId) || command.Placement is not ("before" or "after" or "replace"))) return "invalid_waypoint_edit";
        if (command.FormationRoster is string[] roster)
        {
            var ids=new HashSet<string>(StringComparer.Ordinal);
            if (roster.Length<1) return "invalid_formation_roster";
            foreach (string id in roster) if (!Token(id) || !ids.Add(id) || !context.ControlledActorIds.Contains(id)) return "invalid_formation_roster";
            if (!ids.Contains(command.ActorId)) return "invalid_formation_roster";
        }
        if(combineFormation)
        {
            var ids=new HashSet<string>(StringComparer.Ordinal);
             if(command.TargetFormationRoster is not string[] other||other.Length<1)return "invalid_formation_roster";
             foreach(string id in other)if(!Token(id)||!ids.Add(id)||!context.ControlledActorIds.Contains(id))return "invalid_formation_roster";
             if(!ids.Contains(command.TargetActorId!)||ids.Contains(command.ActorId))return "invalid_formation_roster";
         }
        if (command.RelativeWaypoint!=null && command.Kind!=CommandKind.Navigate) return "unexpected_body";
        if (command.SonobuoyWeaponId!=null && command.Kind!=CommandKind.Navigate) return "unexpected_body";
        if (command.MovementScope!=MovementScope.Unit && (command.MovementScope!=MovementScope.Formation ||
            (command.Kind!=CommandKind.Navigate && command.Kind!=CommandKind.SetSpeed))) return "invalid_movement_scope";
        if (command.Kind!=CommandKind.EngageEstimate && command.Kind!=CommandKind.EngageContact && (command.WeaponId!=null || command.Rounds!=null)) return "unexpected_body";
        if (command.Kind!=CommandKind.EngageEstimate && command.Kind!=CommandKind.EngageContact && command.Kind!=CommandKind.RadioIdentify && command.Kind!=CommandKind.SetPlatformSetting && command.TrackId!=null) return "unexpected_body";
        if (command.Kind!=CommandKind.SetPlatformSetting && (command.SettingId!=null || command.SettingValue!=null)) return "unexpected_body";
        if (command.Kind!=CommandKind.RadioIdentify && command.TrackIds!=null) return "unexpected_body";
        bool launchAircraft=command.Kind==CommandKind.SetPlatformSetting && command.SettingId=="launch-aircraft";
        if (!launchAircraft && (command.AircraftId!=null || command.LoadoutId!=null || command.AircraftCount!=null)) return "unexpected_body";
        bool wireTorpedo=command.Kind==CommandKind.SetPlatformSetting && command.SettingId=="control-wire-torpedo";
        if (!wireTorpedo && (command.ShotId!=null || command.WireDepthFeet!=null || command.WireSpeedIndex!=null || command.CutWire!=null)) return "unexpected_body";
        bool setDoctrine=command.Kind==CommandKind.SetPlatformSetting && command.SettingId=="set-doctrine";
        if (!setDoctrine && (command.SprintAndDrift!=null || command.AllowAlignment!=null || command.AaSalvoSize!=null || command.FightersEngageAshm!=null)) return "unexpected_body";
        switch (command.Kind)
        {
            case CommandKind.Navigate:
                if (command.RouteLegs is NativeRouteLeg[] legs)
                {
                    if (!context.PlatformCommand || command.Waypoints!=null || command.RelativeWaypoint!=null || command.SonobuoyWeaponId!=null || command.SpeedKnots!=null ||
                        command.NavigationPolicy!=NavigationPolicy.AllowNativeTacticalDeviations || legs.Length>MaximumWaypoints ||
                        (command.TargetTaskId==null ? legs.Length==0 || command.ReplaceActiveLeg : !Token(command.TargetTaskId)) ||
                        command.ReplaceActiveLeg&&legs.Length==0 || command.RouteLoop&&legs.Length<2) return "invalid_native_route";
                    if (command.TargetTaskId==null) {error=Action(context.Navigation);if(error!=null)return error;}
                    else if (command.TargetTaskId!=context.ActorOwnedRouteId) return "foreign_task";
                    if (!MovementAllowed(command,context) && command.TargetTaskId==null) return "unsupported_formation_control";
                    if (command.MovementScope==MovementScope.Formation && command.FormationRoster==null) return "invalid_formation_roster";
                    for (int i=0;i<legs.Length;i++)
                    {
                        var leg=legs[i];if (!RouteLeg(leg,command.ActorId) || leg.Started ||
                            (leg.TankerId!=null&&!context.ControlledActorIds.Contains(leg.TankerId)) ||
                            (command.RouteLoop&&(leg.Relative!=null||leg.Attack!=null||leg.Finish!=null||leg.VisualTrackId!=null)) ||
                            (leg.Relative!=null && !context.ControlledActorIds.Contains(leg.Relative.ReferenceActorId)) ||
                            (leg.Relative?.HoldStation==true && leg.Finish!=null || i<legs.Length-1 && (leg.Relative?.HoldStation==true || leg.Finish!=null))) return "invalid_native_route_leg";
                        if (leg.VisualTrackId!=null && !context.EligibleEngagementTrackIds.Contains(leg.VisualTrackId) ||
                            leg.Attack?.TrackId is string track && !context.EligibleEngagementTrackIds.Contains(track)) return "contact_not_permitted";
                        if (leg.Attack?.WeaponId is string weapon && !context.ActorWeaponIds.Contains(weapon)) return "weapon_not_owned";
                    }
                    break;
                }
                error = Action(context.Navigation); if (error != null) return error;
                if (!MovementAllowed(command,context)) return "unsupported_formation_control";
                if (command.SonobuoyWeaponId!=null && (!context.PlatformCommand || !context.AircraftEngagement || command.MovementScope!=MovementScope.Unit ||
                    command.RelativeWaypoint!=null || command.Waypoints?.Length!=1 || !Token(command.SonobuoyWeaponId) ||
                    !context.ActorSonobuoyIds.Contains(command.SonobuoyWeaponId))) return "invalid_sonobuoy_route";
                if (command.RelativeWaypoint is RelativeWaypoint relative)
                {
                    if (!context.PlatformCommand || context.MaximumWaypoints<1 || command.Waypoints!=null || !ValidRelativeWaypoint(relative,command.ActorId) ||
                        !context.ControlledActorIds.Contains(relative.ReferenceActorId)) return "invalid_relative_waypoint";
                }
                else
                {
                    if (command.Waypoints == null || command.Waypoints.Length < 1 || command.Waypoints.Length > context.MaximumWaypoints) return "invalid_waypoints";
                    foreach (var point in command.Waypoints) if (!Point(point)) return "invalid_waypoint";
                }
                if (command.SpeedKnots != null || command.TargetTaskId != null) return "unexpected_body";
                if (MovementArbitration.Decide(context.MovementOwner, command.NavigationPolicy, Eligible(context.ExclusiveNavigationHandoff)) == NavigationAdmission.Reject) return "unsupported_navigation_policy_or_owner";
                break;
            case CommandKind.SetSpeed:
                error = Action(context.Speed); if (error != null) return error;
                if (!MovementAllowed(command,context)) return "unsupported_formation_control";
                if (command.SpeedKnots == null || !Finite(command.SpeedKnots.Value) || Math.Abs(command.SpeedKnots.Value)>float.MaxValue ||
                    (!context.PlatformCommand && (command.SpeedKnots < 0 || command.SpeedKnots > context.ActorMaximumSpeedKnots))) return "invalid_speed";
                if (command.Waypoints != null || command.TargetTaskId != null || command.NavigationPolicy != NavigationPolicy.Unspecified) return "unexpected_body";
                if (!context.PlatformCommand && MovementArbitration.Speed(context.MovementOwner) == NavigationAdmission.Reject) return "unknown_movement_owner";
                break;
            case CommandKind.CancelOwnTask:
                error = Action(context.CancelOwnTask); if (error != null) return error;
                if (!Token(command.TargetTaskId) || !context.ActorOwnedTaskIds.Contains(command.TargetTaskId!)) return "foreign_task";
                if (command.Waypoints != null || command.SpeedKnots != null || command.NavigationPolicy != NavigationPolicy.Unspecified) return "unexpected_body";
                break;
            case CommandKind.EngageEstimate:
            case CommandKind.EngageContact:
                error=Action(command.Kind==CommandKind.EngageContact ? context.EngageContact : context.EngageEstimate);if (error!=null) return error;
                bool platform=context.PlatformCommand && command.Kind==CommandKind.EngageContact;
                if (!platform && context.FormationControl!=FormationControl.Independent) return "unsupported_formation_control";
                if (command.TrackId!=null || !platform)
                    if (!Token(command.TrackId) || !context.EligibleEngagementTrackIds.Contains(command.TrackId!)) return "contact_not_permitted";
                if (command.WeaponId!=null || !platform || command.TrackId==null)
                    if (!Token(command.WeaponId) || !context.ActorWeaponIds.Contains(command.WeaponId!)) return "weapon_not_owned";
                if (command.Rounds==null || command.Rounds<1 || command.Rounds>Math.Min(context.MaximumEngagementRounds,MaximumPlatformRounds)) return "finite_round_limit";
                if (command.Waypoints!=null && (!platform || command.TrackId!=null || command.Waypoints.Length!=1 || !Point(command.Waypoints[0]))) return "unexpected_body";
                if (platform && (command.WeaponId==null || (command.TrackId==null && command.Waypoints==null)) && command.Rounds!=1) return "finite_round_limit";
                if (command.TargetTaskId!=null || command.SpeedKnots!=null || command.NavigationPolicy!=NavigationPolicy.Unspecified) return "unexpected_body";
                break;
            case CommandKind.RadioIdentify:
                error=Action(context.RadioIdentify);if (error!=null) return error;
                if (command.TrackIds!=null)
                {
                    if (!context.BatchRadio || command.TrackId!=null || command.TrackIds.Length<1 || command.TrackIds.Length>8) return "invalid_radio_batch";
                    var tracks=new HashSet<string>(StringComparer.Ordinal);
                    foreach (string track in command.TrackIds) if (!Token(track) || !tracks.Add(track)) return "invalid_radio_batch";
                }
                else if (!Token(command.TrackId) || !context.CurrentPlotTrackIds.Contains(command.TrackId!)) return "contact_not_permitted";
                if (command.Waypoints!=null || command.TargetTaskId!=null || command.SpeedKnots!=null || command.NavigationPolicy!=NavigationPolicy.Unspecified) return "unexpected_body";
                break;
            case CommandKind.SetPlatformSetting:
                if (!context.PlatformCommand) return "unsupported_action";
                if (!Token(command.SettingId) || !Token(command.SettingValue)) return "invalid_platform_setting";
                if ((formationOrder||refuel) && ((!combineFormation&&formationOrder||command.SettingId=="merge-formation")&&command.FormationRoster==null || (command.SettingId=="formation-mode" ?
                    command.SettingValue is not ("local" or "follow_leader" or "synchronized") : command.SettingValue!="start"))) return "invalid_formation_order";
                 if (command.SettingId is "return-to-station" or "cancel-rtb" or "cease-fire" or "force-recover-launch" && command.SettingValue!="start") return "invalid_platform_setting";
                 if (command.SettingId=="return-to-base" && command.SettingValue is not ("start" or "cruise")) return "invalid_platform_setting";
                 if (command.SettingId=="evade" && command.SettingValue is not ("start" or "stop")) return "invalid_platform_setting";
                 if (command.SettingId=="set-doctrine" && (command.SettingValue is not ("hold" or "tight" or "free_air" or "free_air_surface" or "update") ||
                     (command.SettingValue=="update" && command.SprintAndDrift==null && command.AllowAlignment==null && command.AaSalvoSize==null && command.FightersEngageAshm==null) ||
                     (command.AaSalvoSize!=null && command.AaSalvoSize is not ("one" or "two" or "saturation")))) return "invalid_platform_setting";
                if (command.SettingId=="sonobuoy-mode" && command.SettingValue is not ("above_layer" or "below_layer" or "intermittent")) return "invalid_platform_setting";
                if (launchAircraft && (command.SettingValue is not ("start" or "hold") || !Token(command.AircraftId) || !Token(command.LoadoutId) ||
                    command.AircraftCount is null or <1 or >16)) return "invalid_aircraft_launch";
                if (wireTorpedo && (command.SettingValue!="start" || !Token(command.ShotId) ||
                    (command.WireDepthFeet==null && command.WireSpeedIndex==null && command.CutWire!=true) ||
                    (command.WireDepthFeet!=null && (!Finite(command.WireDepthFeet.Value) || command.WireDepthFeet<0 || command.WireDepthFeet>10000)) ||
                    (command.WireSpeedIndex!=null && (command.WireSpeedIndex<0 || command.WireSpeedIndex>16)))) return "invalid_wire_torpedo_order";
                if (command.TargetTaskId!=null || command.SpeedKnots!=null || command.NavigationPolicy!=NavigationPolicy.Unspecified) return "unexpected_body";
                if (command.SettingId=="mark-contact")
                {
                    if (command.SettingValue!="friendly" && command.SettingValue!="neutral" && command.SettingValue!="hostile") return "invalid_contact_mark";
                    if (!Token(command.TrackId) || !context.CurrentPlotTrackIds.Contains(command.TrackId!) || command.Waypoints!=null) return "contact_not_permitted";
                }
                else if (command.SettingId=="visual-identify")
                {
                    if (!Token(command.TrackId) || !context.EligibleEngagementTrackIds.Contains(command.TrackId!) || command.Waypoints!=null) return "contact_not_permitted";
                }
                else if (command.SettingId=="jam-point")
                {
                    if (command.TrackId!=null || command.Waypoints==null || command.Waypoints.Length!=1 || !Point(command.Waypoints[0])) return "invalid_waypoints";
                }
                else if (command.SettingId=="jam-track")
                {
                    if (!Token(command.TrackId) || !context.EligibleEngagementTrackIds.Contains(command.TrackId!) || command.Waypoints!=null) return "contact_not_permitted";
                }
                else if (command.TrackId!=null || command.Waypoints!=null) return "unexpected_body";
                break;
            default:
                return "unsupported_action";
        }
        return null;
    }

    private static bool MovementAllowed(CommandEnvelope command,AdmissionContext context)=>command.MovementScope==MovementScope.Formation ?
        context.PlatformCommand && context.FormationControl==FormationControl.Leader :
        context.FormationControl==FormationControl.Independent || (context.PlatformCommand && context.FormationControl==FormationControl.Follower);

    public static bool ValidRelativeWaypoint(RelativeWaypoint relative,string actorId)=>relative.ExtensionData==null && Token(relative.ReferenceActorId) &&
        relative.ReferenceActorId!=actorId && Finite(relative.BearingDegrees) && relative.BearingDegrees>=0 && relative.BearingDegrees<360 &&
         Finite(relative.DistanceNauticalMiles) && relative.DistanceNauticalMiles>0 && relative.DistanceNauticalMiles<=100;

    private static bool ValidStationOffset(FormationStationOffset? station,bool order)=>station!=null && station.ExtensionData==null &&
        Finite(station.BearingDegrees) && station.BearingDegrees>=0 && station.BearingDegrees<360 &&
        Finite(station.DistanceNauticalMiles) && station.DistanceNauticalMiles>=0 &&
        (!order || station.DistanceNauticalMiles is >0 and <=100) && station.BearingFrame is "heading" or "chart";

    public static bool FlightFormationPattern(string? value)=>value is "circle" or "vic" or "echelon" or "line_abreast" or "line_astern" or "box";

    public static string? Feedback(CommandFeedback? feedback)
    {
        if (feedback == null) return "missing_feedback";
        string? error = Stamp(feedback);
        if (error != null) return error;
        if (!Token(feedback.CommandId) || !Token(feedback.ActorId) || !Token(feedback.ReasonCode)) return "invalid_identity";
        if (feedback.TaskId != null && !Token(feedback.TaskId)) return "invalid_task_identity";
         if(!ValidQueue(feedback.WaypointQueue))return "invalid_waypoint_queue";
         if(feedback.FormationRouteEffects is { } routeEffects)
         {
             if(feedback.Stage is not (FeedbackStage.Completed or FeedbackStage.Rejected))return "invalid_formation_route_effects";
             var actors=new HashSet<string>(StringComparer.Ordinal);
             foreach(var effect in routeEffects)
                 if(effect==null || effect.ExtensionData!=null || !Token(effect.ActorId) || !actors.Add(effect.ActorId) ||
                    effect.RemovedWaypoints is <1 or >64 || (effect.DisplacedRouteId!=null && !Token(effect.DisplacedRouteId)) ||
                    (effect.RemovedWaypoints==null && effect.DisplacedRouteId==null))return "invalid_formation_route_effects";
         }
        if (!Finite(feedback.SimulationSeconds) || feedback.SimulationSeconds < 0 || feedback.Stage == FeedbackStage.Unknown ||
            !Enum.IsDefined(typeof(FeedbackStage), feedback.Stage) || !Enum.IsDefined(typeof(MovementOwner), feedback.MovementOwner)) return "invalid_feedback_state";
        bool partialRouteReplacement=feedback.ReasonCode=="native_route_partially_replaced";
        if (feedback.CommandOnlyCompletion && (feedback.Stage!=FeedbackStage.Completed || feedback.TaskId!=null ||
            feedback.MovementOwner!=MovementOwner.Unknown || feedback.RadioIdentification!=null || feedback.RadioIdentifications!=null ||
            feedback.WaypointQueue!=null || partialRouteReplacement)) return "invalid_command_only_completion";
        if (feedback.RouteLandIntersection!=null || feedback.ReasonCode=="native_route_crosses_land")
        {
            var land=feedback.RouteLandIntersection;
            if (land==null || land.ExtensionData!=null || land.LegNumber<1 || land.LegNumber>MaximumWaypoints || !Point(land.Point) ||
                feedback.ReasonCode!="native_route_crosses_land" || feedback.Stage!=FeedbackStage.Rejected || feedback.TaskId!=null)
                return "invalid_route_land_intersection";
        }
        if (feedback.RouteAdmissionFailure!=null || feedback.ReasonCode=="native_route_partial_admission")
        {
            var admission=feedback.RouteAdmissionFailure;
            if (admission==null || admission.ExtensionData!=null || admission.LegNumber<1 || admission.LegNumber>MaximumWaypoints || !Token(admission.Detail) ||
                (feedback.Stage==FeedbackStage.Rejected && feedback.TaskId!=null) ||
                feedback.ReasonCode!="native_route_partial_admission" || feedback.Stage is not (FeedbackStage.Rejected or FeedbackStage.Interrupted))
                return "invalid_route_admission_failure";
        }
        static bool ValidRadioPlot(RadioIdentificationResult radio)
        {
            if (radio.Affiliation==null && radio.Identification==null && radio.Classification==null) return true;
            if (radio.Outcome!=RadioIdentificationOutcome.ReplyReceived) return false;
            if (radio.Affiliation is ContactAffiliation aff && !Enum.IsDefined(typeof(ContactAffiliation),aff)) return false;
            if (radio.Identification is ContactIdentification id && !Enum.IsDefined(typeof(ContactIdentification),id)) return false;
            if (radio.Classification!=null && (!Classification(radio.Classification) || radio.Classification.PossibleWeaponRanges!=null)) return false;
            return true;
        }
        if (feedback.RadioIdentification!=null)
        {
            var radio=feedback.RadioIdentification;
            if (radio.ExtensionData!=null || !Token(radio.TrackId) || radio.Outcome==RadioIdentificationOutcome.Unknown || !Enum.IsDefined(typeof(RadioIdentificationOutcome),radio.Outcome) ||
                !ValidRadioPlot(radio) || feedback.TaskId!=null || feedback.MovementOwner!=MovementOwner.Unknown ||
                feedback.Stage!=(radio.Outcome==RadioIdentificationOutcome.EffectsUnconfirmed ? FeedbackStage.Interrupted : FeedbackStage.Completed)) return "invalid_radio_result";
        }
        else if (feedback.RadioIdentifications!=null)
        {
            if (feedback.RadioIdentifications.Length<1 || feedback.RadioIdentifications.Length>8 || feedback.TaskId!=null ||
                feedback.MovementOwner!=MovementOwner.Unknown || feedback.Stage!=FeedbackStage.Completed) return "invalid_radio_batch_result";
            var tracks=new HashSet<string>(StringComparer.Ordinal);
            foreach (var radio in feedback.RadioIdentifications)
                if (radio==null || radio.ExtensionData!=null || !Token(radio.TrackId) || !tracks.Add(radio.TrackId) ||
                    radio.Outcome==RadioIdentificationOutcome.Unknown || !Enum.IsDefined(typeof(RadioIdentificationOutcome),radio.Outcome) ||
                    !ValidRadioPlot(radio)) return "invalid_radio_batch_result";
        }
        else if (feedback.Stage is >=FeedbackStage.TaskAdmitted and <=FeedbackStage.Cancelled && feedback.TaskId==null && !feedback.CommandOnlyCompletion)
        {
            // Stock waypoints can be removed even when the new owned route was fully rolled back.
            if (feedback.Stage!=FeedbackStage.Interrupted || feedback.MovementOwner!=MovementOwner.Unknown ||
                !partialRouteReplacement) return "missing_task_identity";
        }
        if (feedback.RadioIdentification!=null && feedback.RadioIdentifications!=null) return "invalid_radio_result";
        if (feedback.InterruptionCheck!=null && (feedback.Stage!=FeedbackStage.Interrupted || feedback.RadioIdentification!=null || feedback.RadioIdentifications!=null ||
            (feedback.ReasonCode!="native_interruption_exact_task_released" && feedback.ReasonCode!="native_interruption_cleanup_unconfirmed") ||
            (feedback.InterruptionCheck!="task_membership_unknown" && feedback.InterruptionCheck!="movement_owner_not_native_route" &&
              feedback.InterruptionCheck!="retained_route_changed" && feedback.InterruptionCheck!="running_command_position_mismatch" &&
              feedback.InterruptionCheck!="relative_anchor_unavailable"))) return "invalid_interruption_check";
        if ((feedback.Stage == FeedbackStage.ActuationApplied || feedback.Stage == FeedbackStage.ObservedEffect) && feedback.MovementOwner != MovementOwner.NativeRoute) return "conflicting_actuator_owner";
        return null;
    }

    private static bool ValidElectronicWarfare(ElectronicWarfareObservation ew,double now,bool own,bool positioned,bool identified)
    {
        bool ValidTime(double? time)=>time is double value && Finite(value) && value>=0 && value<=now;
        if(ew.ExtensionData!=null || (!identified && ew.Jammed!=null) ||
            (ew.JammingObservedSimulationSeconds!=null && (own || !ValidTime(ew.JammingObservedSimulationSeconds)))) return false;
        if(ew.JamBearingsTrueDegrees is not { } bearings) return ew.JamBearingsObservedSimulationSeconds==null;
        return ew.Jammed==true && positioned && bearings.Length is >0 and <=ElectronicWarfareObservation.MaximumBearings &&
            !Array.Exists(bearings,b=>!Finite(b)||b<0||b>=360) &&
            (own?ValidTime(ew.JamBearingsObservedSimulationSeconds):ew.JamBearingsObservedSimulationSeconds==null);
    }

    public static string? Observation(ObservationEnvelope? observation, bool forModelInput)
    {
        if (observation == null) return "missing_observation";
        string? error = Stamp(observation);
        if (error != null) return error;
        if (forModelInput && observation.Lane != ObservationLane.ControlledSideKnowledge) return "forbidden_information_lane";
        if (observation.Lane == ObservationLane.Unknown || !Enum.IsDefined(typeof(ObservationLane), observation.Lane)) return "invalid_information_lane";
        if (observation.SnapshotSequence < 1 || !Finite(observation.SimulationSeconds) || observation.SimulationSeconds < 0 ||
            !Finite(observation.SimulationRate) || observation.SimulationRate < 0) return "invalid_clock";
         if (observation.OwnUnits == null || observation.Contacts == null) return "payload_limit";
        if (observation.PlayerObjectives!=null && (observation.ObjectiveGeneration<1 || Objectives(observation.PlayerObjectives)!=null)) return "invalid_player_objectives";
        if (observation.MissionBriefing!=null && (observation.ObjectiveGeneration<1 || Briefing(observation.MissionBriefing)!=null)) return "invalid_mission_briefing";
        if (observation.MissionAreas!=null && (observation.ObjectiveGeneration<1 || Areas(observation.MissionAreas)!=null)) return "invalid_mission_areas";
        if (observation.MapAnnotationsUnchanged && observation.MapAnnotations!=null) return "invalid_map_annotations";
        if (observation.MapAnnotations!=null && Annotations(observation.MapAnnotations)!=null) return "invalid_map_annotations";
        if (observation.MissionClock is MissionClock clock && (clock.ExtensionData!=null || clock.LocalOffsetHours is < -12 or > 12)) return "invalid_mission_clock";
        var actors = new HashSet<string>(StringComparer.Ordinal);
        var ownedTasks = new HashSet<string>(StringComparer.Ordinal);
        foreach (var unit in observation.OwnUnits)
        {
            if (unit == null || unit.ExtensionData != null || !Token(unit.ActorId) || !actors.Add(unit.ActorId)) return "invalid_own_unit";
            if (unit.ElectronicWarfare is { } ownEw && !ValidElectronicWarfare(ownEw,observation.SimulationSeconds,true,unit.Position!=null,true)) return "invalid_own_electronic_warfare";
            if (unit.Identity!=null && (unit.Identity.ExtensionData!=null ||
                (unit.Identity.DisplayName!=null && !DisplayText(unit.Identity.DisplayName)) ||
                (unit.Identity.ClassLabel!=null && !DisplayText(unit.Identity.ClassLabel)))) return "invalid_own_identity";
            if (unit.EngageEstimate!=null && !Capability(unit.EngageEstimate)) return "invalid_engagement_capability";
            if (unit.EngageContact!=null && !Capability(unit.EngageContact)) return "invalid_engagement_capability";
            if (unit.RadioIdentify!=null && !Capability(unit.RadioIdentify)) return "invalid_radio_capability";
            if (unit.ResolvedAutoEngagement?.ExtensionData!=null ||
                (unit.ResolvedAutoEngagement?.AaSalvoSize is string salvoSize && (unit.Kind!=UnitKind.Surface || salvoSize is not ("one" or "two" or "saturation"))) ||
                ((unit.ResolvedAutoEngagement?.AllowAlignment!=null || unit.ResolvedAutoEngagement?.SprintAndDrift!=null) && unit.Kind!=UnitKind.Surface) ||
                (unit.ResolvedAutoEngagement?.FightersEngageAshm!=null && unit.Kind!=UnitKind.Aircraft) ||
                (unit.NativeEngagementsTruncated && unit.NativeEngagements==null) ||
                (unit.NativeEngagements!=null && (unit.NativeEngagements.Length>NativeEngagementObservation.MaximumPerUnit ||
                Array.Exists(unit.NativeEngagements,e=>e==null || e.ExtensionData!=null || !Token(e.TrackId) ||
                    (e.Phase!="queued" && e.Phase!="mount" && e.Phase!="in_flight"))))) return "invalid_native_engagements";
            if (unit.TacticalState?.ActivityReason is string activityReason &&
                (!Token(unit.TacticalState.ActivityTargetTrackId) || (activityReason!="target_too_far" && activityReason!="target_too_close"))) return "invalid_activity_reason";
            if (unit.TacticalState?.HomeBaseActorId is string homeBase &&
                (unit.Kind is not (UnitKind.Aircraft or UnitKind.Helicopter) || !Token(homeBase))) return "invalid_home_base";
            if (unit.TacticalState?.CourseTerrain is CourseTerrain terrain &&
                (unit.Kind!=UnitKind.Surface || terrain.ExtensionData!=null || (terrain.Status switch {
                    "land_ahead"=>terrain.DistanceNauticalMiles is not double distance || !Finite(distance) || distance<0 || distance>10 ||
                        !Point(terrain.Intersection) || terrain.ObservedSimulationSeconds is not double observed || !Finite(observed),
                    "clear" or "unknown"=>terrain.DistanceNauticalMiles!=null || terrain.Intersection!=null || terrain.ObservedSimulationSeconds!=null,
                    _=>true}))) return "invalid_course_terrain";
            if (unit.TacticalState?.Refuel is AerialRefuelStatus refuel &&
                (unit.Kind!=UnitKind.Aircraft || refuel.ExtensionData!=null || !Token(refuel.TankerId) ||
                    refuel.Phase is not ("active" or "queued") ||
                    (refuel.QueuePosition is int pos && pos<1) ||
                    (refuel.ActiveReceiverId is string activeReceiver && !Token(activeReceiver))))
                return "invalid_aerial_refuel_status";
            if (unit.TacticalState?.Tanker is TankerRefuelStatus tanker &&
                (unit.Kind!=UnitKind.Aircraft || tanker.ExtensionData!=null ||
                    (tanker.FuelCargoPercent is double cargo && (!Finite(cargo) || cargo is <0 or >100)) ||
                    (tanker.ActiveReceiverId is string tankerReceiver && !Token(tankerReceiver)) ||
                    (tanker.QueueActorIds is string[] refuelQueue &&
                        (refuelQueue.Length>TankerRefuelStatus.MaximumQueue || Array.Exists(refuelQueue,id=>!Token(id))))))
                return "invalid_tanker_refuel_status";
            if (unit.TacticalState?.FuelRemainingPercent is double fuelPercent &&
                (unit.Kind is not (UnitKind.Aircraft or UnitKind.Helicopter) || !Finite(fuelPercent) || fuelPercent is <0 or >100 ||
                    unit.TacticalState.FuelRange?.Basis=="unlimited")) return "invalid_aircraft_fuel_percent";
            if (unit.TacticalState?.FuelRange is AircraftFuelRange fuel &&
                (unit.Kind is not (UnitKind.Aircraft or UnitKind.Helicopter) || fuel.ExtensionData!=null || (fuel.Basis switch {
                    "unlimited"=>fuel.EstimateNauticalMiles!=null,
                    "remaining_range" or "recovery_margin"=>fuel.EstimateNauticalMiles is not double estimate || !Finite(estimate) ||
                        (fuel.Basis=="remaining_range" && estimate<0),
                    _=>true}) ||
                    (fuel.CommandMach is double mach && (unit.Kind!=UnitKind.Aircraft || fuel.Basis=="unlimited" || !Finite(mach) || mach<0))))
                return "invalid_aircraft_fuel_range";
            if (unit.TacticalState?.DamageState is string damage && damage is not ("undamaged" or "light" or "moderate" or "severe" or "critical" or "destroyed" or "unknown")) return "invalid_damage_state";
            if(unit.TacticalState?.Aircraft is { } aircraft)
                foreach(var type in aircraft){
                    if(type?.Loadouts==null)return "invalid_aircraft_loadout";
                    foreach(var fit in type.Loadouts)
                        if(fit==null || fit.MaxLaunchCount is int max && (max is <1 or >16 || max>type.Count ||
                            type.MaxLaunchCount==null || max>type.MaxLaunchCount || fit.Available!=true))return "invalid_loadout_launch_count";
                }
            if (unit.TacticalState?.FlightDeck?.PendingGroups is {} groups)
                foreach (var group in groups)
                    if (group==null || group.GroundCrew<0 || (group.Info!=null && !DisplayText(group.Info)) ||
                        (group.PreparationEtaSeconds is int eta && (eta<0 || group.Phase!="preparing" || group.GroundCrew is not >0)))
                        return "invalid_deck_preparation";
            if (unit.TacticalState?.AircraftUnchanged==true && unit.TacticalState.Aircraft!=null) return "invalid_aircraft_unchanged";
            if (unit.TacticalState?.VerticalPresetsUnchanged==true && unit.TacticalState.VerticalPresets!=null) return "invalid_vertical_presets_unchanged";
            if (unit.TacticalState?.CriticalEffects is string[] effects && (effects.Length>4 ||
                Array.Exists(effects,e=>e is not ("immobile" or "sinking" or "severe_fire" or "flight_deck_inoperable")))) return "invalid_critical_effects";
            if (unit.SurfaceWeapons!=null)
            {
                var inventory=unit.SurfaceWeapons;
                if (inventory.ExtensionData!=null || !Token(inventory.ReasonCode) || inventory.RemainingRequestBudget<0 || inventory.RemainingRequestBudget>MaximumPlatformRequests ||
                    inventory.Entries==null || inventory.Entries.Length>64 || (!inventory.Known && inventory.Entries.Length!=0)) return "invalid_surface_weapons";
                var ids=new HashSet<string>(StringComparer.Ordinal);
                foreach (var weapon in inventory.Entries)
                    if (weapon==null || weapon.ExtensionData!=null || !Token(weapon.WeaponId) || !ids.Add(weapon.WeaponId) ||
                        (weapon.Label!=null && !DisplayText(weapon.Label)) || weapon.AvailableRounds<0 ||
                        (weapon.ReferenceRangeNmi is double far && (!Finite(far)||far<=0)) ||
                        (weapon.ReferenceAaRangeNmi is double aa && (!Finite(aa)||aa<=0)) ||
                        (weapon.GunWindowSeconds!=0 && weapon.GunWindowSeconds!=SurfaceGunWindowSeconds) ||
                        (weapon.WeaponType!=null && !Token(weapon.WeaponType)) || (weapon.TargetRoles!=null && !DisplayText(weapon.TargetRoles))) return "invalid_surface_weapon";
            }
            if (unit.PlatformControls!=null)
            {
                var controls=unit.PlatformControls;
                if (controls.ExtensionData!=null || (controls.CommandSpeedKnots is double setpoint && !Finite(setpoint)) || controls.Settings==null || controls.Settings.Length>66) return "invalid_platform_controls";
                if ((controls.Activity!=null && !DisplayText(controls.Activity)) || (controls.ActiveWaypoint!=null && !Point(controls.ActiveWaypoint)) ||
                    (controls.Waypoints!=null && (controls.Waypoints.Length>64 || Array.Exists(controls.Waypoints,p=>!Point(p))))) return "invalid_platform_route";
                if (controls.JammingPoint && !controls.JammingActive) return "invalid_platform_controls";
                if (controls.JammingTrackIds!=null)
                {
                    if (!controls.JammingActive || controls.JammingTrackIds.Length is <1 or >16) return "invalid_platform_controls";
                    var jammed=new HashSet<string>(StringComparer.Ordinal);
                    foreach (var tid in controls.JammingTrackIds) if (!Token(tid) || !jammed.Add(tid)) return "invalid_platform_controls";
                }
                if (controls.VisualIdentifyTrackId!=null && (!controls.VisualIdentifyActive || !Token(controls.VisualIdentifyTrackId))) return "invalid_platform_controls";
                var ids=new HashSet<string>(StringComparer.Ordinal);
                foreach (var s in controls.Settings)
                    if (s==null || s.ExtensionData!=null || !Token(s.SettingId) || !ids.Add(s.SettingId) || !DisplayText(s.Label) || !Token(s.Value) || s.Choices==null || s.Choices.Length>8 ||
                        Array.Exists(s.Choices,v=>!Token(v)) || (s.MinimumDeployKnots is double min && (!Finite(min) || min<0)) ||
                        (s.MaximumDeployKnots is double max && (!Finite(max) || max<0)) ||
                        (s.MaximumDepthFeet is double depth && (!Finite(depth) || depth<0)) ||
                        (s.MinimumDeployKnots is double low && s.MaximumDeployKnots is double high && low>high)) return "invalid_platform_setting";
            }
            if(unit.NativeRoute is NativeRouteLeg[] route && (route.Length>MaximumWaypoints || Array.Exists(route,leg=>!RouteLeg(leg,unit.ActorId)))) return "invalid_native_route";
              if(!ValidQueue(unit.WaypointQueue))return "invalid_waypoint_queue";
              if(unit.PlatformControls is {RouteFromQueue:true} mapped &&
                  (mapped.Waypoints!=null || unit.WaypointQueue is not {Length:>0} absolute || Array.Exists(absolute,w=>w.Point==null)))
                  return "invalid_platform_route";
             if(unit.FormationDetails is FormationDetails detail &&
                 (detail.ExtensionData!=null || (detail.Station!=null && !ValidStationOffset(detail.Station,false)) ||
                  (detail.StationHeightOffsetFeet is double height && !Finite(height)) ||
                  (detail.Pattern!=null && !Token(detail.Pattern)) || (detail.SpacingNauticalMiles is double spacing && (!Finite(spacing) || spacing<0)) ||
                  (detail.CanChangeStation && (detail.Station==null || unit.FormationControl!=FormationControl.Follower || unit.Kind!=UnitKind.Surface)) ||
                  (detail.CanReform && (unit.FormationControl!=FormationControl.Leader || unit.Kind is not (UnitKind.Aircraft or UnitKind.Helicopter)))))return "invalid_formation_details";
            if (unit.EngageEstimate!=null && Eligible(unit.EngageEstimate) && (unit.SurfaceWeapons==null || !unit.SurfaceWeapons.Known || unit.SurfaceWeapons.RemainingRequestBudget==0)) return "unavailable_engagement_inventory";
            if (unit.EngageContact!=null && Eligible(unit.EngageContact) && (unit.SurfaceWeapons==null || !unit.SurfaceWeapons.Known || unit.SurfaceWeapons.RemainingRequestBudget==0)) return "unavailable_engagement_inventory";
            if (unit.Position != null && !Point(unit.Position)) return "invalid_own_position";
            if (unit.SpeedKnots != null && (!Finite(unit.SpeedKnots.Value) || unit.SpeedKnots < 0)) return "invalid_speed";
            if (!Enum.IsDefined(typeof(MovementOwner), unit.MovementOwner) || !Token(unit.MovementOwnerReasonCode) ||
                !Enum.IsDefined(typeof(FormationControl), unit.FormationControl)) return "invalid_controller";
            if (!Enum.IsDefined(typeof(UnitKind), unit.Kind)) return "invalid_unit_kind";
            if (!Capabilities(unit.Navigation, unit.MaximumWaypoints, unit.Speed, unit.MaximumSpeedKnots,
                unit.ExclusiveNavigationHandoff, unit.CancelOwnTask)) return "invalid_action_capability";
            if (unit.OwnedTasks == null || unit.OwnedTasks.Length > MaximumOwnedTasksPerUnit) return "payload_limit";
            if (!unit.OwnedTasksKnown && (unit.OwnedTasks.Length != 0 || Eligible(unit.CancelOwnTask))) return "unknown_owned_tasks";
            foreach (var task in unit.OwnedTasks)
            {
                if (task == null || task.ExtensionData != null || !Token(task.TaskId) || !ownedTasks.Add(task.TaskId) ||
                    !Token(task.ReasonCode) || (task.Kind != CommandKind.Navigate && task.Kind != CommandKind.SetSpeed && task.Kind!=CommandKind.EngageEstimate && task.Kind!=CommandKind.EngageContact) ||
                    task.State == OwnedTaskState.Unknown || !Enum.IsDefined(typeof(OwnedTaskState), task.State)) return "invalid_owned_task";
                if (task.LastUpdateSimulationSeconds != null && (!Finite(task.LastUpdateSimulationSeconds.Value) ||
                    task.LastUpdateSimulationSeconds < 0 || task.LastUpdateSimulationSeconds > observation.SimulationSeconds)) return "invalid_task_clock";
            }
        }
        var tracks = new HashSet<string>(StringComparer.Ordinal);
        foreach (var track in observation.Contacts)
        {
            if (track == null || track.ExtensionData != null || !Token(track.TrackId) || !tracks.Add(track.TrackId)) return "invalid_track";
            if (track.ElectronicWarfare is { } contactEw && (track.Details==null || track.Details.TrackState is ContactTrackState.Dormant or ContactTrackState.Lost ||
                !ValidElectronicWarfare(contactEw,observation.SimulationSeconds,false,
                    track.LocationKind==ContactLocationKind.PositionEstimate && track.Details.TrackState==ContactTrackState.Tracking,
                    track.Details.Identification==ContactIdentification.Identified))) return "invalid_contact_electronic_warfare";
            if (track.Classification!=null && !Classification(track.Classification)) return "invalid_classification";
            if (track.Classification?.PossibleWeaponRanges!=null && (track.Affiliation!=ContactAffiliation.Hostile ||
                track.Details?.Identification!=ContactIdentification.Identified)) return "unidentified_reference_ranges";
            if (track.ReportedMotion!=null)
            {
                var motion=track.ReportedMotion;
                if (motion.ExtensionData!=null || motion.Source!="local_detected_velocity" ||
                    motion.VelocityNativeXZ==null || motion.VelocityNativeXZ.Length!=2 || motion.CovarianceNative==null || motion.CovarianceNative.Length!=3 ||
                    !Finite(motion.SpeedKnots) || motion.SpeedKnots<0 || (motion.StateEpochSource!="detected_position" && motion.StateEpochSource!="estimated_position") ||
                    !Finite(motion.StateAgeSimulationSeconds) || motion.StateAgeSimulationSeconds<0 || !Finite(motion.StateMaximumAgeSimulationSeconds) ||
                    motion.StateMaximumAgeSimulationSeconds<=0 || motion.StateAgeSimulationSeconds>motion.StateMaximumAgeSimulationSeconds) return "invalid_reported_motion";
                foreach (double value in motion.VelocityNativeXZ) if (!Finite(value)) return "invalid_reported_motion";
                foreach (double value in motion.CovarianceNative) if (!Finite(value)) return "invalid_reported_motion";
            }
            if (track.SharedPositionReport is SharedPositionReport report && (track.LocationKind!=ContactLocationKind.PositionEstimate || report.ExtensionData!=null || !Point(report.PositionEstimate) ||
                !Finite(report.AgeSimulationSeconds) || report.AgeSimulationSeconds<0 || (report.PositionStdDevNative is double[] std &&
                (std.Length!=2 || !Finite(std[0]) || !Finite(std[1]) || std[0]<0 || std[1]<0)))) return "invalid_shared_position_report";
            if (track.UncertaintyEllipse!=null)
            {
                var ellipse=track.UncertaintyEllipse;
                if (ellipse.ExtensionData!=null || track.LocationKind!=ContactLocationKind.PositionEstimate || track.UncertaintyRadiusNauticalMiles!=null ||
                    !Finite(ellipse.SemiMajorNauticalMiles) || !Finite(ellipse.SemiMinorNauticalMiles) || ellipse.SemiMinorNauticalMiles<0 || ellipse.SemiMajorNauticalMiles<ellipse.SemiMinorNauticalMiles ||
                    !Finite(ellipse.MajorAxisTrueDegrees) || ellipse.MajorAxisTrueDegrees<0 || ellipse.MajorAxisTrueDegrees>=360 ||
                    (ellipse.ConfidenceProbability!=null && (!Finite(ellipse.ConfidenceProbability.Value) || ellipse.ConfidenceProbability<=0 || ellipse.ConfidenceProbability>1))) return "invalid_uncertainty_ellipse";
            }
            if (track.BearingSector!=null)
            {
                var sector=track.BearingSector;
                if (sector.ExtensionData!=null || track.LocationKind==ContactLocationKind.PositionEstimate || track.UncertaintyEllipse!=null || !Point(sector.OriginEstimate) ||
                    !Finite(sector.BearingTrueDegrees) || sector.BearingTrueDegrees<0 || sector.BearingTrueDegrees>=360 ||
                    !Finite(sector.HalfWidthDegrees) || sector.HalfWidthDegrees<=0 || sector.HalfWidthDegrees>180 ||
                    (sector.DisplayRangeNauticalMiles!=null && (!Finite(sector.DisplayRangeNauticalMiles.Value) || sector.DisplayRangeNauticalMiles<=0))) return "invalid_bearing_sector";
            }
            if (track.Details!=null)
            {
                var details=track.Details;
                if (details.ExtensionData!=null || !Enum.IsDefined(typeof(ContactTrackState),details.TrackState) ||
                    !Enum.IsDefined(typeof(ContactIdentification),details.Identification) ||
                    (details.SignalStrengthDecibels!=null && !Finite(details.SignalStrengthDecibels.Value)) ||
                    (details.EsmSignalWatts!=null && (!Finite(details.EsmSignalWatts.Value) || details.EsmSignalWatts<0)) ||
                    details.Detections==null || details.Detections.Length>8 || (!details.DetectionsKnown && (details.Detections.Length!=0 || details.DetectionsTruncated || details.DetectionsScanLimited))) return "invalid_contact_details";
                foreach (var detection in details.Detections)
                    if (detection==null || detection.ExtensionData!=null || !DisplayText(detection.SensorLabel) ||
                        (detection.Source!=null && detection.Source!="local" && detection.Source!="shared") ||
                        (detection.ObserverActorId==null && detection.ObserverLabel==null && detection.Source==null) ||
                        (detection.ObserverActorId!=null && (!Token(detection.ObserverActorId) || !actors.Contains(detection.ObserverActorId))) ||
                        (detection.ObserverLabel!=null && !DisplayText(detection.ObserverLabel)) ||
                         (detection.AgeSimulationSeconds!=null && (!Finite(detection.AgeSimulationSeconds.Value) || detection.AgeSimulationSeconds<0))) return "invalid_contact_detection";
                if (details.DetectedSignatures is ContactSignature[] signatures)
                {
                    if (signatures.Length>MaximumContactSignatures || (details.DetectedSignaturesTruncated && signatures.Length!=MaximumContactSignatures) ||
                        Array.Exists(signatures,s=>s==null || s.ExtensionData!=null || !DisplayText(s.Key) || !DisplayText(s.Category) ||
                            (s.Label!=null && !DisplayText(s.Label)))) return "invalid_contact_signatures";
                }
                else if (details.DetectedSignaturesTruncated) return "invalid_contact_signatures";
            }
            if ((track.AgeSimulationSeconds != null && (!Finite(track.AgeSimulationSeconds.Value) || track.AgeSimulationSeconds < 0)) ||
                !Enum.IsDefined(typeof(ContactAffiliation), track.Affiliation) || !Enum.IsDefined(typeof(AffiliationBasis), track.AffiliationBasis)) return "invalid_track_knowledge";
            if (track.LocationKind == ContactLocationKind.PositionEstimate)
            {
                if (!Point(track.PositionEstimate) || (track.UncertaintyRadiusNauticalMiles != null &&
                    (!Finite(track.UncertaintyRadiusNauticalMiles.Value) || track.UncertaintyRadiusNauticalMiles < 0)) || track.BearingDegrees != null || track.BearingFromActorId != null) return "invalid_position_estimate";
            }
            else if (track.LocationKind == ContactLocationKind.BearingOnly)
            {
                if (track.PositionEstimate != null || track.UncertaintyRadiusNauticalMiles != null || track.BearingDegrees == null ||
                    !Finite(track.BearingDegrees.Value) || track.BearingDegrees < 0 || track.BearingDegrees >= 360 ||
                    !Token(track.BearingFromActorId) || !actors.Contains(track.BearingFromActorId!)) return "invalid_bearing_track";
            }
            else if (track.LocationKind != ContactLocationKind.Unknown || track.PositionEstimate != null ||
                     track.UncertaintyRadiusNauticalMiles != null || track.BearingDegrees != null || track.BearingFromActorId != null) return "invalid_unknown_track";
        }
        return null;
    }

    public static string? Profile(ExecutionProfileDeclaration? profile)
    {
        if (profile == null) return "missing_profile";
        if (profile.ExtensionData != null) return "unknown_fields";
        if (profile.SchemaVersion != ProtocolVersion.CandidateV1) return "unsupported_schema";
        if (!Token(profile.ProfileId) || !Token(profile.ControlledSideId)) return "invalid_identity";
        if (profile.GameAssemblySha256 == null || profile.GameAssemblySha256.Length != 64) return "invalid_game_fingerprint";
        foreach (char ch in profile.GameAssemblySha256)
            if (!((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f'))) return "invalid_game_fingerprint";
        if (profile.Role == ControlRole.Unknown || !Enum.IsDefined(typeof(ControlRole), profile.Role) ||
            profile.Scope == ExecutionScope.Unknown || !Enum.IsDefined(typeof(ExecutionScope), profile.Scope)) return "invalid_control_scope";
        if (profile.NativeSettings == null || profile.AutomaticBehaviors == null || profile.NativeSettings.Length > 64 || profile.AutomaticBehaviors.Length > 64) return "payload_limit";
        var settings = new HashSet<string>(StringComparer.Ordinal);
        foreach (var setting in profile.NativeSettings)
        {
            if (setting == null || setting.ExtensionData != null || !Token(setting.Code) || !settings.Add(setting.Code)) return "invalid_native_setting";
            if ((setting.Known && (setting.Value == null || setting.Value.Length > 128)) || (!setting.Known && setting.Value != null)) return "invalid_native_setting_value";
        }
        var behaviors = new HashSet<string>(StringComparer.Ordinal);
        foreach (var behavior in profile.AutomaticBehaviors)
        {
            if (behavior == null || behavior.ExtensionData != null || !Token(behavior.Code) ||
                behavior.Kind == UnitKind.Unknown || !Enum.IsDefined(typeof(UnitKind), behavior.Kind) || !Capability(behavior.Availability, behavior.Reason) ||
                behavior.Source == BehaviorSource.Unknown || !Enum.IsDefined(typeof(BehaviorSource), behavior.Source) ||
                !behaviors.Add(behavior.Code + ":" + (int)behavior.Kind)) return "invalid_automatic_behavior";
        }
        return null;
    }
}
