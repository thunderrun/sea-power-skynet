// Desktop and ordinary lab MCP may read only the controlled roster.
// A private campaign referee has explicit launch-time access to the world.
using System;
using Newtonsoft.Json.Linq;

namespace SeaPowerAi.Skynet
{
    public static class IntelPolicy
    {
        /// <summary>The caller owns this unit: everything the bridge knows is fair game.</summary>
        public const string Full = "full";

        /// <summary>Retain the historical label for campaign referee reports.</summary>
        public const string FullBySwitch = "full_by_operator_switch";
        public const string Redacted = "redacted";

        /// <summary>
        /// Decides how much of a unit's internal state the caller may see.
        /// Pure: same arguments, same answer, no Unity, no IO.
        /// </summary>
        /// <param name="isPlayerUnit">ObjectBase.IsPlayerUnit for the target.</param>
        /// <param name="relation">Taskforce.RelationshipTo(player) as a string - "Friendly",
        /// "Neutral", "Hostile", or null when either side has no taskforce.</param>
        /// <param name="revealEnabled">Whether this session is an explicit campaign referee.</param>
        public static string Decide(bool isPlayerUnit, string relation, bool revealEnabled)
        {
            if (isPlayerUnit) return Full;
            return revealEnabled ? FullBySwitch : Redacted;
        }

        /// <summary>True when internal state may be read. Both full modes allow it; the
        /// difference is only in the trail and in what the response says.</summary>
        public static bool AllowsDetail(string visibility)
        {
            return visibility == Full || visibility == FullBySwitch;
        }

        /// <summary>
        /// Report what the player plot withheld.
        /// </summary>
        public static JObject RedactedStub(JObject identity, string what, string visibility)
        {
            JObject o = new JObject();
            if (identity != null)
            {
                foreach (JProperty p in identity.Properties())
                {
                    // Copy identity/position keys only. Anything the identity object does not
                    // contain is, by construction, not public - do not invent it here.
                    o[p.Name] = p.Value;
                }
            }
            o["redacted"] = true;
            o["intelPolicy"] = visibility;
            o["withheld"] = what;
            o["reason"] = "this is internal state of a unit your side does not control; the game's own plot never shows it";
            o["capability"] = "object_layer_partial";
            o["availableAnyway"] = "GET /tracks gives what an observer can actually see: a track id, a classification, and a position estimate";
            o["unlock"] = "Desktop clients cannot change Commander visibility.";
            return o;
        }
    }
}
