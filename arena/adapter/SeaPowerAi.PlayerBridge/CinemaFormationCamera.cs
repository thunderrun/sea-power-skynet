using System;
using SeaPower;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;
using UnityEngine;
using Groups=SeaPowerAi.Adapter.Core.CinemaGroupFraming;

namespace SeaPowerAi.PlayerBridge;

internal sealed class CinemaFormationCamera
{
    private readonly Groups.Hull[] hulls=new Groups.Hull[3];
    private Groups.Station station;
    private Quaternion anchoredView;
    private float nextCheck;
    private Groups.Style style;

    private bool Member(ObjectBase? actor,ObjectBase leader)=>actor!=null&&!actor.IsDestroyed&&!actor.IsDespawned&&
        leader.Formation!=null&&ReferenceEquals(actor.Formation,leader.Formation)&&actor._taskforce==leader._taskforce&&
        (style==Groups.Style.Flight?actor is Aircraft plane&&plane._isInFlight:actor is Vessel);

    private static Groups.Hull Hull(ObjectBase actor,Vector3 origin){
        var d=actor.getUnityPosition()-origin;float scale=Utils.unityHeightToMeter(1);bool air=actor is Aircraft;
        if(air){var dims=CinemaBounds.Airframe(actor);
            return new Groups.Hull(new Groups.Point(d.x*scale,d.y*scale,d.z*scale),actor.getHeading(),dims.LengthM,true,dims.SpanM);}
        var length=actor._obp?._length??0;if(!(length>0))length=126;
        return new Groups.Hull(new Groups.Point(d.x*scale,d.y*scale,d.z*scale),actor.getHeading(),Mathf.Clamp(length,30,550),false);
    }
    private static Vector3 Unity(Groups.Point p)=>new Vector3(p.X,p.Y,p.Z)*Utils.heightInMeterToUnity(1);
    private bool SafeEye(Vector3 eye){
        var fix=Utils.worldPositionFromUnityToLongLat(eye,Globals._currentCenterTile);
        if(fix.IsInvalid())return false;
        var floor=TerrainUtils.GetHeightAt(fix,false,false,false);
        return !float.IsNaN(floor)&&!float.IsInfinity(floor)&&eye.y>=Math.Max(0,floor)+Utils.heightInMeterToUnity(style==Groups.Style.Flight?12:4);
    }

    internal bool Begin(CameraManager cam,RenderPosition rp,ObjectBase leader,ObjectBase? first,ObjectBase? second,string move,int direction,int take){
        style=move=="flight-quarter"?Groups.Style.Flight:move=="ship-line"?Groups.Style.ShipLine:Groups.Style.Ships;
        if((style!=Groups.Style.Flight&&!leader.IsFormationLeader)||!Member(leader,leader)||!rp.IsCameraAttachedToTarget)return false;
        var origin=leader.getUnityPosition();hulls[0]=Hull(leader,origin);int count=1;
        if(first!=null&&first!=leader&&Member(first,leader))hulls[count++]=Hull(first,origin);
        if(second!=null&&second!=leader&&second!=first&&Member(second,leader))hulls[count++]=Hull(second,origin);
        return PlaceGroup(cam,leader,origin,count,direction,take);
    }

    internal bool BeginContacts(CameraManager cam,RenderPosition rp,ObjectBase leader,ContactObservation? anchor,
        ContactObservation? first,ContactObservation? second,string move,int direction,int take){
        if(leader is not Vessel||!rp.IsCameraAttachedToTarget||anchor?.PositionEstimate==null)return false;
        style=move=="ship-line"?Groups.Style.ShipLine:Groups.Style.Ships;
        static Vector3 PlotPosition(GeoPoint p)=>new GeoPosition(p.LatitudeDegrees,p.LongitudeDegrees).ToUnity();
        var origin=PlotPosition(anchor.PositionEstimate);int count=0;
        void Add(ContactObservation row){
            var delta=(PlotPosition(row.PositionEstimate!)-origin)*Utils.unityHeightToMeter(1);
            var v=row.ReportedMotion?.VelocityNativeXZ;
            bool course=v is {Length:2}&&(v[0]!=0||v[1]!=0);
            float heading=course?(float)(Math.Atan2(v![0],v[1])*180/Math.PI):0;
            // The camera follows the admitted lead model. Compose the other hulls from the
            // side's relative plot fixes, using a square proxy if no course was reported.
            hulls[count++]=new Groups.Hull(new Groups.Point(delta.x,0,delta.z),heading,126,beam:course?0:126);
        }
        Add(anchor);
        if(first!=null&&first.TrackId!=anchor.TrackId)Add(first);
        if(second!=null&&second.TrackId!=anchor.TrackId&&second.TrackId!=first?.TrackId)Add(second);
        return PlaceGroup(cam,leader,leader.getUnityPosition(),count,direction,take);
    }

    private bool PlaceGroup(CameraManager cam,ObjectBase leader,Vector3 origin,int count,int direction,int take){
        var aspect=CameraManager.Main.aspect;
        float minEyeY=float.NegativeInfinity,maxLeaderRangeM=float.PositiveInfinity;
        if(style==Groups.Style.Flight){
            var fix=leader.getGeoPosition();
            float floor=fix.IsInvalid()?0:TerrainUtils.GetHeightAt(fix,false,false,false);
            float baseM=!float.IsNaN(floor)&&!float.IsInfinity(floor)&&floor!=-10000f?Math.Max(0,Utils.unityHeightToMeter(floor)):0;
            minEyeY=baseM+12f-Utils.unityHeightToMeter(origin.y);
        }else{
            // Probe this leader's native Follow max zoom arm so TryFrame skips unreachable far-side stations.
            CinemaEyeMotion.SetDirectorMode(cam,CameraManager.Mode.Follow);
            float probe=Utils.heightInMeterToUnity(12000f);
            cam.setDistanceToPivot(probe);
            float clamped=cam.getDistanceToPivot();
            if(clamped>0&&clamped<probe*.99f)maxLeaderRangeM=Utils.unityHeightToMeter(clamped)*.98f;
        }
        bool Place(int n){
            for(int mirror=0;mirror<2;mirror++){
                int side=mirror==0?direction:-direction;
                if(!Groups.TryFrame(hulls,n,style,aspect,side,take,out station,minEyeY,maxLeaderRangeM)||
                   !SafeEye(origin+Unity(station.Eye)))continue;
                // Native Follow updates in the game's camera pass. Set the arm and off-axis
                // aim once; do not retain or sample other members while the shot is on air.
                var arm=Vector3.up*leader.getCameraPivotHeight()-Unity(station.Eye);
                float range=arm.magnitude;
                CinemaEyeMotion.SetDirectorMode(cam,CameraManager.Mode.Follow);
                cam.setDistanceToPivot(range);
                if(Math.Abs(cam.getDistanceToPivot()-range)>range*.01f)continue;
                cam.getCurrentCamera().getCameraTransform().localRotation=Quaternion.identity;
                CinemaPan.SetPivotRotation(cam,Quaternion.LookRotation(arm));anchoredView=Quaternion.LookRotation(Unity(station.Aim-station.Eye));
                nextCheck=.9f;return true;
            }
            return false;
        }
        for(int n=style==Groups.Style.ShipLine?Math.Min(count,2):count;n>=2;n--)if(Place(n))return true;
        if(style==Groups.Style.Flight&&count==3){
            // The nearest wingmate can occlude the lead or fall outside the best station.
            hulls[1]=hulls[2];return Place(2);}
        return false;
    }

    internal bool Tick(CameraManager cam,RenderPosition rp,CinemaPan pan,ObjectBase leader,float seconds,float motionSeconds,int take){
        if(cam.CurrentMode!=CameraManager.Mode.Follow||!rp.IsCameraAttachedToTarget)return false;
        if(seconds>=nextCheck){nextCheck=seconds+.65f;
            if(!SafeEye(leader.getUnityPosition()+Unity(station.Eye)))return false;}
        if(style==Groups.Style.Flight){var sway=CinemaFraming.FlightQuarterSway(motionSeconds,take);
            pan.HoldView(anchoredView*Quaternion.Euler(sway.Pitch,sway.Yaw,0));}
        else pan.HoldView(anchoredView);
        return true;
    }
}
