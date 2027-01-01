using SeaPower;

namespace SeaPowerAi.Skynet
{
    // Unit addresses are for the Commander player's roster. Information about other
    // sides travels as player plot contacts, never unobserved world objects.
    internal static class IntelScope
    {
        internal static bool PlayerKnows(ObjectBase unit)
        {
            if (!Core.IsMain)
                throw new ApiException(500, "off_main_thread", "Visibility requires the Unity thread.", false);
            if (unit == null) return false;
            return Api.IntelRevealEnabled() || CommanderMcp.Current().Knows(unit) ||
                (Api.SafeFlag(unit, "mine") && Api.SafeFlag(unit, "destroyed"));
        }
    }
}
