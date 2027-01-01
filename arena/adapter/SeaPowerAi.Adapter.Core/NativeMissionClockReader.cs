using System;
using System.Reflection;
using SeaPowerAi.Contracts;
using static SeaPowerAi.Adapter.Core.NativePlayerObservationSource;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Read the native scenario clock without creating a singleton or inspecting any UI.</summary>
internal sealed class NativeMissionClockReader
{
    private static readonly long EpochTicks=new DateTime(1970,1,1).Ticks;
    private readonly Member environment,date,seconds,localHour,localDay;

    public NativeMissionClockReader(Assembly game)
    {
        var type=game.GetType("SeaPower.Environment",true)!;
        environment=Bind(game.GetType("SeaPower.Singleton`1",true)!.MakeGenericType(type),"_instance");
        date=Bind(type,"DateTime");seconds=Bind(type,"Seconds");
        localHour=Bind(type,"TimeZoneAdjustedHour");localDay=Bind(type,"TimeZoneAdjustedDay");
    }

    public MissionClock? Capture(double elapsed)
    {
        if (environment.Read() is not object active || seconds.Read(active) is not float second || !(second>=0 && second<60)) return null;
        DateTime zulu;
        try {zulu=(DateTime)date.Read(active)!;}
        catch (TargetInvocationException e) when (e.InnerException is ArgumentOutOfRangeException) {return null;} // Uninitialized date.
        if (zulu==default) return null;
        double now=(zulu.Ticks-EpochTicks)/(double)TimeSpan.TicksPerSecond+(second-zulu.Second);
        int hour=(int)localHour.Read(active)!,day=(int)localDay.Read(active)!,offset=hour-zulu.Hour;
        if (day!=zulu.Day) offset+=hour<zulu.Hour ? 24 : -24;
        return new MissionClock {ZuluAtZeroSeconds=(long)Math.Round(now-elapsed),
            LocalOffsetHours=hour>=0 && hour<24 && day>=1 && day<=31 && offset>=-12 && offset<=12 ? offset : (int?)null};
    }
}
