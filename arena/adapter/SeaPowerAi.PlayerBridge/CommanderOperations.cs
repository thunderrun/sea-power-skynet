#nullable disable
using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using SeaPower;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Skynet;

public static partial class Api
{
    // Unit APIs never enumerate foreign objects. Resolve an old integer target
    // id only when the exact identified contact was released on our own plot.
    internal static ObjectBase FindOrderTarget(int id)
    {
        if (IntelRevealEnabled()) return FindKnownUnit(id);
        var session=CommanderMcp.Current();
        foreach (var own in session.Fleet()) if (own.UniqueID==id) return own;
        var plot=Globals._playerTaskforce?.PlottingTable;
        if (plot?.Vehicles!=null)
            foreach (object row in plot.Vehicles)
                if (row is Vehicle contact && session.Reports(contact) && contact.IsClassified && Truthy(contact.Identified) &&
                    contact.Object is ObjectBase known && known.UniqueID==id) return known;
        throw new ApiException(404,"unit_not_found","Unit is outside the Commander player picture.",false);
    }

    private static JObject Setting(string name, string value) => new JObject
        { ["kind"]=(int)CommandKind.SetPlatformSetting, ["setting_id"]=name, ["setting_value"]=value };

    private static JObject Point(double lat, double lon) => new JObject
        { ["latitude_deg"]=lat, ["longitude_deg"]=lon };

    private static JObject DryRun(JObject req)
    {
        var dry=(JObject)req.DeepClone();
        dry["validate_only"]=true;
        return dry;
    }

    private static JObject Result(ObjectBase unit, string action, JObject receipt, JObject detail=null)
    {
        var result=detail ?? new JObject();
        result["id"]=unit.UniqueID;
        result["action"]=action;
        result["commander"]=receipt;
        result["ok"]=(bool)receipt["ok"];
        if (!(bool)receipt["ok"])
        {
            result["refused"]=true;
            if (result["error"]==null) result["error"]=receipt["reason_code"];
        }
        return result;
    }

    private static JObject LocalOrder(CommanderMcp session, ObjectBase unit, string action, Func<JToken> execute)
    {
        // Only this caller can supply the implementation. The wire API cannot
        // name a method, reach a delegate or register an extension of its own.
        JObject detail=null;
        ApiException failure=null;
        JObject receipt=session.Issue(session.Actor(unit),Setting("skynet-extension",action),() =>
        {
            try
            {
                detail=execute() as JObject ?? throw new InvalidOperationException("Missing operation result");
                return BusinessOk(detail);
            }
            catch (ApiException e) { failure=e; return false; }
        });
        if (failure!=null) throw failure;
        return Result(unit,action,receipt,detail);
    }

    private static JArray Roster(CommanderMcp session, OwnUnitObservation actor)
    {
        string id=actor.TacticalState?.FormationId;
        if (id==null) return null;
        return new JArray(session.Row.OwnUnits.Where(a=>a.TacticalState?.FormationId==id).Select(a=>a.ActorId));
    }

    private static JObject RouteOrder(CommanderMcp session, OwnUnitObservation actor, IEnumerable<JObject> points, bool replace)
    {
        var order=new JObject { ["kind"]=(int)CommandKind.Navigate,
            ["navigation_policy"]=(int)NavigationPolicy.AllowNativeTacticalDeviations,
            ["route_legs"]=new JArray(points.Select(point=>new JObject { ["point"]=point })) };
        if (actor.FormationControl==FormationControl.Leader) order["movement_scope"]=(int)MovementScope.Formation;
        var members=Roster(session,actor);
        if (members!=null) order["formation_roster"]=members;
        var task=actor.OwnedTasks.FirstOrDefault(t=>t.Kind==CommandKind.Navigate &&
            t.State is not (OwnedTaskState.Cancelled or OwnedTaskState.Completed));
        if (task!=null)
        {
            order["target_task_id"]=task.TaskId;
            if (replace && order["route_legs"].HasValues) order["replace_active_leg"]=true;
        }
        else if (!replace && actor.WaypointQueue?.Length>0)
        {
            // Preserve an existing scenario/human route when the MCP caller
            // explicitly requested append. Commander cannot edit an unowned route.
            return null;
        }
        else if (!order["route_legs"].HasValues) return null;
        return order;
    }

    private static JObject CommanderPlot(JObject req, bool clear)
    {
        var check=clear ? MapPlot.Clear(DryRun(req)) : MapPlot.Course(DryRun(req));
        if (!BusinessOk(check) || ReqBool(req,"validate_only",false)) return check;
        var unit=FindKnownUnit(ReqInt(req,"unit",-1));
        var session=CommanderMcp.Current();
        var actor=session.Actor(unit);
        string action=clear?"plot-clear":"plot-course";
        JObject order=null;
        if (clear) order=RouteOrder(session,actor,Array.Empty<JObject>(),true);
        else if (req["height_state"]==null && req["points"] is JArray points &&
            points.All(p=>p is JObject && p["lat"]!=null && p["lon"]!=null))
            order=RouteOrder(session,actor,points.Select(p=>Point((double)p["lat"],(double)p["lon"])),ReqBool(req,"replace",true));
        if (order==null) return LocalOrder(session,unit,action,()=>clear ? MapPlot.Clear(req) : MapPlot.Course(req));
        return Result(unit,action,session.Issue(actor,order),new JObject { ["unit"]=unit.UniqueID,
            ["pointsRequested"]=clear?0:((JArray)req["points"]).Count });
    }

    private static JObject CommanderFormation(JObject req)
    {
        JObject check=Extensions.FormationEdit(DryRun(req));
        if (!BusinessOk(check) || ReqBool(req,"validate_only",false)) return check;
        var session=CommanderMcp.Current();
        ObjectBase unit;
        if (req["unit_id"]!=null) unit=FindKnownUnit(ReqInt(req,"unit_id",-1));
        else
        {
            var formationIndex=ReqInt(req,"formation_index",-1);
            var formations=Globals._playerTaskforce?.Formations;
            if (formations==null || formationIndex<0 || formationIndex>=formations.Count)
                throw new ApiException(404,"formation_not_found","Unknown player formation.",false);
            unit=session.Fleet().FirstOrDefault(u=>u.Formation==formations[formationIndex] && u.IsFormationLeader);
            if (unit==null) throw new ApiException(409,"formation_changed","No current player formation leader.",false);
        }
        var actor=session.Actor(unit);
        string action=ReqStr(req,"action","").ToLowerInvariant();
        if (action=="rejoin")
            return Result(unit,action,session.Issue(actor,Setting("return-to-station","start")));
        return LocalOrder(session,unit,action,()=>Extensions.FormationEdit(req));
    }

    private static JObject CommanderUnitCommand(ObjectBase unit, string op, JObject req)
    {
        var session=CommanderMcp.Current();
        var actor=session.Actor(unit);
        // Queries and previews must never call Submit, including during operator HOLD.
        if (ReqBool(req,"validate_only",false))
            return (JObject)SkynetOperation(unit,op,req);
        JObject Local()=>LocalOrder(session,unit,op,()=>SkynetOperation(unit,op,req));
        JObject Send(JObject command,JObject detail=null)
        {
            var receipt=session.Issue(actor,command);
            var response=Result(unit,op,receipt,detail);
            if ((bool)receipt["ok"])
            {
                // A successful admission isn't proof of arrival, takeoff, or a hit.
                try { response["state"]=UnitJson(unit); }
                catch (Exception) { response["stateAvailable"]=false; }
            }
            return response;
        }
        string Switch(string field)=>ReqBool(req,field,true)?"on":"off";
        bool formation=ReqBool(req,"formation",false);
        if (op=="detach")
        {
            var group=unit.Formation;
            var detail=new JObject { ["wasInFormation"]=group!=null,["wasFollowingFormation"]=unit.FollowingFormation,
                ["wasWingman"]=unit.IsFormationWingman,["formationName"]=group?.Name };
            if (group==null)
            {
                detail["id"]=unit.UniqueID;
                detail["action"]=op;
                detail["executed"]=detail["detached"]=detail["inFormationAfter"]=detail["followingFormationAfter"]=false;
                return detail;
            }
            var command=Setting("detach-formation","start");
            command["formation_roster"]=Roster(session,actor)
                ?? throw new ApiException(409,"formation_changed","Refresh the player formation roster.",true);
            var result=Send(command,detail);
            result["inFormationAfter"]=unit.Formation!=null;
            result["followingFormationAfter"]=unit.FollowingFormation;
            result["executed"]=result["detached"]=(bool)result["ok"] && unit.Formation==null;
            return result;
        }
        if (op is "move" or "course" or "speed" or "waypointClear")
        {
            string reason=LandUnits.RefuseMoveReason(unit);
            if (reason!=null) throw new ApiException(409,"wrong_unit_type","Land unit cannot move: "+reason,false);
        }
        if (op=="speed")
        {
            float knots=ReqFloat(req,"knots",0f);
            if (SafeFlag(unit,"air") ? knots<0 : knots>80)
                throw new ApiException(400,"out_of_range","Speed outside this unit type's range.",false);
            // Commander speed commands are nonnegative. An explicit reverse
            // telegraph is a separate Skynet operation on supported hulls.
            if (knots<0) return Local();
            var command=new JObject { ["kind"]=(int)CommandKind.SetSpeed, ["speed_knots"]=knots };
            if (actor.FormationControl==FormationControl.Leader) command["movement_scope"]=(int)MovementScope.Formation;
            if (ReqBool(req,"detach",false) && actor.FormationControl==FormationControl.Follower) return Local();
            return Send(command,new JObject { ["knots"]=knots, ["detached"]=false });
        }
        if (op is "move" or "course")
        {
            if (req["height_state"]!=null || ReqBool(req,"detach",false)) return Local();
            bool clear=ReqBool(req,"clear",false);
            var detail=new JObject { ["cleared"]=clear, ["detached"]=false };
            JObject destination;
            if (op=="course")
            {
                float degrees=ReqFloat(req,"degrees",0f), nm=ReqFloat(req,"nm",60f);
                var dest=GetGeo(unit).GeoOffsetByDistanceOnHeading(nm,degrees);
                destination=Point(dest.Latitude,dest.Longitude);
                detail["degrees"]=degrees;detail["nm"]=nm;detail["dest"]=dest.Latitude+","+dest.Longitude;
            }
            else
            {
                destination=Point((double)req["lat"],(double)req["lon"]);
                detail["lat"]=req["lat"];detail["lon"]=req["lon"];
            }
            var route=RouteOrder(session,actor,new[]{destination},clear);
            return route==null ? Local() : Send(route,detail);
        }
        if (op=="waypointClear")
        {
            var route=RouteOrder(session,actor,Array.Empty<JObject>(),true);
            return route==null ? Local() : Send(route);
        }
        if (op=="emcon" || op=="sonar")
            return Send(Setting(op=="emcon"?"emcon":"sensor-group-active-sonar",Switch("on")),
                new JObject { ["on"]=ReqBool(req,"on",true) });
        if (op=="radars" && !formation && req["sync_flag"]==null &&
            (string)req["role"] is "air" or "surface" && (string)req["state"] is "on" or "off")
            return Send(Setting("radar-"+(string)req["role"]+"-search",(string)req["state"]));
        if (op=="weapon_status" && !formation)
        {
            string status=ReqStr(req,"status","").Trim().ToLowerInvariant();
            return Send(Setting("weapons",status),new JObject { ["status"]=status });
        }
        if (op=="cavitation") return Send(Setting("silent-running",Switch("forbid")));
        if (op=="masts" && req["snorkel"]!=null && req.Properties().All(k=>k.Name is "snorkel" or "validate_only"))
            return Send(Setting("snorkel",Switch("snorkel")));
        if (op=="rtb" && string.IsNullOrEmpty(ReqStr(req,"recovery_point",null)))
            return Send(Setting("return-to-base","start"));
        if (op=="ceasefire" && req.Count==0) return Send(Setting("cease-fire","start"));
        if (op=="vertical" && ReqStr(req,"mode","")=="periscope") return Send(Setting("depth-preset","periscope"));
        if (op=="vertical" && (string)req["mode"] is "preset_depth" or "preset_height" && ReqBool(req,"update_waypoints",false))
        {
            var index=ReqInt(req,"preset",-1);
            var presets=actor.TacticalState?.VerticalPresets;
            if (presets==null || index<0 || index>=presets.Length)
                throw new ApiException(400,"invalid_preset","Unknown vertical preset for this actor.",false);
            return Send(Setting((string)req["mode"]=="preset_depth"?"depth-preset":"height-preset",presets[index].PresetId));
        }
        if (op=="launch" && req["aircraft"]!=null && req["squadron"]==null &&
            string.Equals(ReqStr(req,"mission","None"),"None",StringComparison.OrdinalIgnoreCase))
        {
            string name=ReqStr(req,"aircraft",""), loadout=ReqStr(req,"loadout","");
            if (string.IsNullOrWhiteSpace(loadout))
                throw new ApiException(400,"loadout_required","Select a loadout from the current flight deck.",false);
            bool Match(string value,string requested)=>string.Equals(value,requested,StringComparison.OrdinalIgnoreCase);
            var types=actor.TacticalState?.Aircraft?.Where(a=>Match(a.AircraftId,name)||Match(a.Name,name)).ToArray();
            if (types?.Length!=1) throw new ApiException(409,"aircraft_unavailable","Select one aircraft from the current Commander inventory.",false);
            var type=types[0];
            var fit=type.Loadouts.FirstOrDefault(l=>Match(l.LoadoutId,loadout)||Match(l.Name,loadout));
            if (fit==null && !ReqBool(req,"require_exact_loadout",false))
                fit=type.Loadouts.FirstOrDefault(l=>l.Available==true && Match(l.Name,"Default"));
            if (fit==null) throw new ApiException(409,"loadout_unavailable","No matching Commander loadout.",false);
            int count=Math.Max(1,ReqInt(req,"launch_count",1));
            var command=Setting("launch-aircraft","start");
            command["aircraft_id"]=type.AircraftId;command["loadout_id"]=fit.LoadoutId;command["aircraft_count"]=count;
            var detail=Send(command,new JObject { ["aircraftRequested"]=name, ["loadoutRequested"]=loadout,
                ["aircraftResolved"]=type.AircraftId, ["loadoutResolved"]=fit.Name, ["launchCount"]=count,
                ["airborneBefore"]=CountAirborne(unit), ["selectionPath"]="Commander flight deck", ["mission"]="None" });
            detail["airborneAfter"]=CountAirborne(unit);
            detail["pendingLaunchTasks"]=CountPendingLaunchTasks(unit);
            detail["accepted"]=detail["ok"];
            detail["confirmation"]=(bool)detail["ok"] ? "submitted" : "refused";
            return detail;
        }
        if (op is "attack" or "engage" or "identify" or "fire")
        {
            // Preserve pre-existing friendly-fire and ammo preflights before broker admission.
            var check=(JObject)SkynetOperation(unit,op,DryRun(req));
            if (!BusinessOk(check)) return check;
            int track=(int?)check["targetTrackId"] ?? (int?)check["trackId"] ?? -1;
            if (op!="fire" && (track<1 || !Array.Exists(session.Row.Contacts,c=>c.TrackId=="track-"+track)))
                throw new ApiException(404,"track_not_found","No current Commander track for that contact.",false);
            if (formation || ReqBool(req,"append",false) || ReqBool(req,"simple",false) || req["priority"]!=null || req["ammo_type"]!=null)
                return Local();
            if (op=="identify")
            {
                var identify=Setting("visual-identify","start");
                identify["track_id"]="track-"+track;
                return Send(identify);
            }
            string ammo=(string)check["wouldFire"] ?? (string)check["ammo"] ?? (string)req["ammo"];
            var command=new JObject { ["kind"]=(int)CommandKind.EngageContact,
                ["rounds"]=ReqInt(req,op=="engage"?"salvo":"shots",1) };
            if (op=="fire") command["waypoints"]=new JArray(Point((double)req["lat"],(double)req["lon"]));
            else command["track_id"]="track-"+track;
            if (!string.IsNullOrEmpty(ammo))
            {
                var weapon=actor.SurfaceWeapons?.Entries.FirstOrDefault(w=>w.WeaponId==ammo ||
                    string.Equals(w.AmmunitionCode,ammo,StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(w.Label,ammo,StringComparison.OrdinalIgnoreCase));
                if (weapon==null) throw new ApiException(409,"weapon_unavailable","Weapon is outside this actor's Commander inventory.",false);
                command["weapon_id"]=weapon.WeaponId;
            }
            int before=string.IsNullOrEmpty(ammo)? -1 : AmmoCount(unit,ammo);
            var result=Send(command,new JObject { ["ammo"]=ammo, ["shots"]=command["rounds"],
                ["targetTrackId"]=op=="fire"?(int?)null:track, ["validated"]=true });
            result["executed"]=result["ok"];
            int after=before<0 ? -1 : AmmoCount(unit,ammo);
            if (before>=0) result["ammoBefore"]=before;
            if (after>=0) result["ammoAfter"]=after;
            result["confirmation"]=!(bool)result["ok"] ? "refused" : after<0 ? "unavailable" :
                after<before ? "fired" : "unverified";
            return result;
        }
        // Only schema-validated Skynet options without a wire equivalent arrive here.
        // A native rejection above always goes back to the client unchanged.
        return Local();
    }
}
