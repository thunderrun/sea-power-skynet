// Player map and contact panel readouts. Never look up another plot or a target by ID.
using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;
using SeaPower;
using ObjectType = SeaPower.ObjectBase.ObjectType;

namespace SeaPowerAgentBridge
{
    internal static class ContactDisplay
    {
        // ContactBaseViewModel(Vehicle) uses the plotted vector. It can include TMA
        // corrections or a shared report. MapUnitViewModel.SpeedVectorBearing uses
        // true north at the plotted location and has no course for a stopped track.
        private static void Motion(Vehicle v, GeoPosition at, JObject row)
        {
            UnityEngine.Vector3 velocity = v.UnityVelocityVector;
            float knots = velocity.magnitude * 67.200066f * 1.94384f;
            if (float.IsNaN(knots) || float.IsInfinity(knots)) return;
            row["speedKts"] = Api.SafeNum(knots);
            if (velocity.x * velocity.x + velocity.z * velocity.z < 1e-12f) return;
            float yaw = (float)(Math.Atan2(velocity.x, velocity.z) * (180.0 / Math.PI));
            double course = Utils.UnityYawToTrueHeading(yaw, at);
            course = Math.Round((course % 360 + 360) % 360, 3) % 360;
            row["courseDeg"] = Api.SafeNum(course);
            row["headingDeg"] = row["courseDeg"];
        }

        private static void RelativeToSelection(Vehicle v, GeoPosition fix, JObject row)
        {
            if (!Singleton<RenderPosition>.InstanceExists(false)) return;
            ObjectBase own = Singleton<RenderPosition>.Instance.getSelectedObject();
            if (own == null || own == v.Object || !Api.SafeFlag(own, "mine") || own.Position == null) return;
            GeoPosition origin = own.Position.Value;
            double distance = origin.GetDistance(fix) * 0.036285132;
            row["referenceUnitId"] = own.UniqueID;
            row["rangeNm"] = Api.SafeNum(distance);
            if (distance > 0) row["bearingDeg"] = Api.SafeNum((origin.HeadingToPosition(fix) + 360.0) % 360.0);
        }

        // Map labels can use the self-reported short name. The contact panel
        // activates ObjectName when Class.HasValue and ObjectNation separately
        // when UnitTaskforce is known. Neither depends on the raw target ID.
        private static void Identity(Vehicle v, JObject row)
        {
            bool named = v.Class.HasValue;
            bool classified = v.UnitTaskforce.Value != null;
            ObjectBase obj = v.Object;
            row["hasReportedIdentity"] = v.HasReportedIdentity;
            row["identification"] = named ? "Identified" : classified ? "Classified" : "Detected";
            if (classified && obj.Nation != null) row["nation"] = obj.Nation.Value;
            string name = named && obj.Name != null ? obj.Name.Value : null;
            if (v.HasReportedIdentity)
            {
                row["reportedName"] = obj.DisplayNameShort;
                if (string.IsNullOrEmpty(name)) name = obj.DisplayNameShort;
            }
            if (!string.IsNullOrEmpty(name))
            {
                row["name"] = name;
                if (obj._type == ObjectType.Vessel || obj._type == ObjectType.Submarine)
                    row["shipName"] = name;
            }
            row["displayName"] = string.IsNullOrEmpty(name) ? "Contact " + v.Id : name;
            if (!named) return;
            // Prefer the identified class from the player's candidate catalog.
            JArray candidates = row["candidates"] as JArray;
            if (candidates != null)
                foreach (JObject candidate in candidates)
                    if ((string)candidate["classRef"] == v.Class.Value.Value)
                    {
                        row["className"] = candidate["className"];
                        if (classified) row["typeAbbreviation"] = candidate["typeAbbreviation"];
                        break;
                    }
        }

        // Match the contact panel's Y-position widget for each domain. Depth
        // below the keel is water clearance, independent of immersion depth.
        private static void Readouts(Vehicle v, GeoPosition fix, JObject row)
        {
            ObjectBase obj = v.Object;
            switch (obj._type)
            {
                case ObjectType.Vessel:
                    row["depthBelowKeelFeet"] = Api.DepthBelowKeelFeet(obj);
                    break;
                case ObjectType.Submarine:
                case ObjectType.Biologic:
                case ObjectType.Torpedo:
                    if (obj._type == ObjectType.Submarine && Api.SafeFlag(obj, "mine"))
                        row["depthBelowKeelFeet"] = Api.DepthBelowKeelFeet(obj);
                    if (obj.Altitude != null)
                    {
                        float depth = -obj.Altitude.Value;
                        row["depthFeet"] = Api.SafeNum(obj._type == ObjectType.Torpedo ? Math.Max(0f, depth) : depth);
                    }
                    break;
                case ObjectType.Aircraft:
                case ObjectType.Helicopter:
                case ObjectType.Missile:
                case ObjectType.ASROC:
                case ObjectType.RBU:
                case ObjectType.Bomb:
                    if (obj.Altitude != null)
                    {
                        row["altitudeFeet"] = Api.SafeNum(obj.Altitude.Value);
                        row["altitudeMeters"] = Api.SafeNum(obj.Altitude.Value * 0.3048);
                        if (v.Altitude.HasValue && v.Altitude.Value.Value.Estimate > 0.001f)
                            row["plottedAltitudeFeet"] = Api.SafeNum(v.Altitude.Value.Value.Estimate * 220.47266f);
                    }
                    break;
                default:
                    return;
            }
            Motion(v, fix, row);
        }

        internal static void Append(Vehicle v, JObject row, List<string> notes)
        {
            row["mapVisible"] = false;
            row["speedKts"] = JValue.CreateNull();
            row["courseDeg"] = JValue.CreateNull();
            row["headingDeg"] = JValue.CreateNull();
            row["altitudeMeters"] = JValue.CreateNull();
            row["altitudeFeet"] = JValue.CreateNull();
            row["depthFeet"] = JValue.CreateNull();
            row["depthBelowKeelFeet"] = JValue.CreateNull();
            row["name"] = JValue.CreateNull();
            row["shipName"] = JValue.CreateNull();
            row["nation"] = JValue.CreateNull();
            row["motionNote"] = "Player plot vector. Course and heading are true degrees, null when stationary or unavailable.";
            row["altitudeNote"] = "Contact panel altitude in feet and meters. Depth and keel clearance are in feet.";
            try
            {
                Taskforce player = Globals._playerTaskforce;
                if (player == null || v.ReportingSide != player || player.PlottingTable == null ||
                    v.Table != player.PlottingTable || v.Object == null || !v.IsVisible()) return;
                bool destroyed = v.Object.IsDestroyed;
                bool dormant = v.IsDormant.Value;
                row["mapVisible"] = true;
                row["destroyed"] = destroyed;
                row["dormant"] = dormant;
                row["trackStatus"] = destroyed ? "Destroyed" : dormant ? "Dormant" : "Tracking";
                row["displayPosture"] = v.CurrentRelationship().ToString();
                row["mapType"] = v.GetMapType().ToString();
                Identity(v, row);
                var estimate = v.PositionEstimate;
                if (estimate.HasValue)
                {
                    try { RelativeToSelection(v, estimate.Value.Item1, row); }
                    catch (Exception ex) { notes.Add("selected_range_unavailable:" + ex.GetType().Name); }
                }
                if (destroyed || dormant || !v.HasReactiveState) return;
                row["detectingSensors"] = v.DetectingSensors.ToString();
                row["emissions"] = v.IncomingEmissionsInfo.Value;
                if (estimate.HasValue)
                    Readouts(v, estimate.Value.Item1, row);
                if (!v.Class.HasValue && v.HasSignalInfo()) row["signal"] = v.IncomingSignalInfo();
            }
            catch (Exception ex) { notes.Add("contact_display_unavailable:" + ex.GetType().Name); }
        }
    }
}
