namespace SeaPowerAi.Contracts;

public static class MovementArbitration
{
    public static NavigationAdmission Speed(MovementOwner owner)
    {
        switch (owner)
        {
            case MovementOwner.NativeRoute: return NavigationAdmission.Apply;
            case MovementOwner.NativeProsecution:
            case MovementOwner.NativeEmergency:
            case MovementOwner.NativeGuidance:
            case MovementOwner.HumanOverride: return NavigationAdmission.Defer;
            default: return NavigationAdmission.Reject;
        }
    }

    /// <summary>Pure admission policy, not a native handoff implementation. No game calls, reflection, locks or allocation.</summary>
    public static NavigationAdmission Decide(MovementOwner owner, NavigationPolicy policy, bool supportsExplicitHandoff)
    {
        if (policy != NavigationPolicy.AllowNativeTacticalDeviations && policy != NavigationPolicy.ExclusiveAssignedRoute)
            return NavigationAdmission.Reject;
        switch (owner)
        {
            case MovementOwner.NativeRoute:
                return NavigationAdmission.Apply;
            case MovementOwner.NativeProsecution:
                if (policy == NavigationPolicy.AllowNativeTacticalDeviations) return NavigationAdmission.Defer;
                return supportsExplicitHandoff ? NavigationAdmission.RequiresExplicitHandoff : NavigationAdmission.Reject;
            case MovementOwner.NativeEmergency:
            case MovementOwner.NativeGuidance:
            case MovementOwner.HumanOverride:
                return NavigationAdmission.Defer;
            default:
                return NavigationAdmission.Reject;
        }
    }
}
