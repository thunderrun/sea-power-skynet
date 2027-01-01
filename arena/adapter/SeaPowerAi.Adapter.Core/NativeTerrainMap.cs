using System;
using System.Collections.Generic;
using System.Diagnostics;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Adapter.Core;

/// <summary>One read-only, fixed-size chart, sampled one row per main-thread update.</summary>
public sealed class NativeTerrainMap
{
    private const int Size=15;
    private readonly bool valid;
    private readonly Func<bool> available;
    private readonly Func<double,double,char> sample;
    private readonly Func<double> clock;
    private readonly double north,west,dLat,dLon;
    private readonly Dictionary<string,object?> result;
    private readonly string[] rows=new string[Size];
    private int row;

    internal NativeTerrainMap(ReferenceRequest request,Func<bool> available,Func<double,double,char> sample,Func<double> clock)
    {
        this.available=available;this.sample=sample;this.clock=clock;
        result=new Dictionary<string,object?> {{"request_id",request.RequestId},{"status","invalid_terrain_request"}};
        if (request.TerrainCenter is not GeoPoint center || request.TerrainSpacingNmi is not double spacing || !(spacing>=.25&&spacing<=5) ||
            !(Math.Abs(center.LongitudeDegrees)<=180) || !(Math.Abs(center.LatitudeDegrees)+7*spacing/60<89.5) || request.SceneGeneration==null ||
            request.ReferenceId!=null || request.Name!=null || request.Kind!=null || request.Section!=null) return;
        dLat=spacing/60;dLon=dLat/Math.Cos(center.LatitudeDegrees*Math.PI/180);
        north=center.LatitudeDegrees+7*dLat;west=Wrap(center.LongitudeDegrees-7*dLon);valid=true;
        result["scene_generation"]=request.SceneGeneration;
        result["spacing_nmi"]=spacing;
    }

    private static double Wrap(double lon)=>(lon+540)%360-180;

    public Dictionary<string,object?>? ReadStep()=>ReadStep(0);

    /// <summary>Samples at least one row, continuing up to the soft main-thread budget so low-FPS frames do not stall.</summary>
    public Dictionary<string,object?>? ReadStep(double budgetMilliseconds)
    {
        try
        {
            long startTick=budgetMilliseconds>0?Stopwatch.GetTimestamp():0;
            double tickLimit=budgetMilliseconds>0?budgetMilliseconds*(Stopwatch.Frequency/1000.0):0;
            do
            {
                var completed=ReadRow();
                if(completed!=null)return completed;
            }
            while(tickLimit>0 && (Stopwatch.GetTimestamp()-startTick)<tickLimit);
            return null;
        }
        catch(Exception error) when(error is not OutOfMemoryException){result["status"]="terrain_unavailable";return result;}
    }

    private Dictionary<string,object?>? ReadRow()
    {
        if(!valid)return result;
        if(!available()){result["status"]="terrain_unavailable";return result;}
        if(row==0)result["observed_simulation_s"]=clock();
        var cells=new char[Size];
        for(int col=0;col<Size;col++)cells[col]=sample(north-row*dLat,Wrap(west+col*dLon));
        rows[row++]=new string(cells);
        if(row<Size)return null;
        result["status"]="ok";result["north_latitude_deg"]=north;result["west_longitude_deg"]=west;
        result["latitude_step_deg"]=dLat;result["longitude_step_deg"]=dLon;result["rows"]=rows;
        return result;
    }
}
