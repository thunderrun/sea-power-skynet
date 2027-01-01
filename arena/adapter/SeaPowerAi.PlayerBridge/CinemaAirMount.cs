using System;
using SeaPower;
using SeaPowerAi.Adapter.Core;
using UnityEngine;

namespace SeaPowerAi.PlayerBridge;

internal sealed class CinemaAirMount
{
    private Vector3 point;
    private Quaternion view;
    private float nextClearance;
    private bool canFollowRoll;

    private static bool InFlight(ObjectBase actor)=>actor switch{Aircraft plane=>plane._isInFlight,Helicopter helo=>helo._isInFlight,_=>false};
    private bool Eligible(ObjectBase actor,string move)=>move=="air-mount-cockpit"
        ? actor is Aircraft plane&&plane._isInFlight&&plane.CurrentOrder?.Value?.OrderType!=Order.Type.Refuel&&plane._obp?._aerialRefuelingEquipment?.CanTanker!=true
        : InFlight(actor)||canFollowRoll;
    internal bool Begin(ObjectBase actor,string move,float length,int side,int take,bool takeoff,bool broadcast=false){
        canFollowRoll=takeoff;
        if((actor._taskforce!=Globals._playerTaskforce&&(!broadcast||actor._taskforce!=Globals._enemyTaskforce))||!Eligible(actor,move))return false;
        bool centered=move=="air-mount-aft";
        int sides=centered?1:2;
        var extents=CinemaBounds.AirframeExtents(actor);
        float nearClip=CameraManager.Main!=null?CameraManager.Main.nearClipPlane:0;
        float fov=CinemaFraming.Lens.For(move).At(0);
        float spineTop=Utils.heightInMeterToUnity(extents.SpineTopM);
        float bottom=Utils.heightInMeterToUnity(extents.BottomM);
        for(int i=0;i<sides;i++){
            var pose=CinemaFraming.AirMount(move,i==0?side:-side,take);
            view=Quaternion.Euler(pose.Pitch,pose.Yaw,0);
            float baseX=pose.X*length,baseY=pose.Y*length,baseZ=pose.Z*length;
            if(nearClip>0){
                if(move=="air-mount-aft"){
                    float minY=spineTop+CinemaFraming.NearClipVerticalClearance(nearClip,fov,pose.Pitch,true);
                    if(minY>baseY){float lift=minY-baseY;baseY=minY;baseZ+=lift*.45f;}
                }else if(move=="air-mount-under"){
                    float maxY=bottom-CinemaFraming.NearClipVerticalClearance(nearClip,fov,pose.Pitch,false);
                    if(maxY<baseY)baseY=maxY;
                }else if(move=="air-mount-cockpit"||move=="air-mount-tail-fwd"){
                    float minY=spineTop+CinemaFraming.NearClipVerticalClearance(nearClip,fov,pose.Pitch,true);
                    if(minY>baseY)baseY=minY;
                }
            }
            // Find clearance without turning centered or underwing views into side views.
            int attempts=move=="air-maneuver"?1:3;
            for(int offset=0;offset<attempts;offset++){
                point=move switch{
                    "air-mount-under"=>new Vector3(baseX,baseY-length*offset*.055f,baseZ),
                    "air-mount-cockpit" or "air-mount-aft" or "air-mount-tail-fwd"=>new Vector3(baseX,baseY+length*offset*.05f,baseZ),
                    _=>new Vector3(baseX+Mathf.Sign(pose.X)*length*offset*.08f,baseY,baseZ)};
                if(!Clear(actor,centered))continue;
                nextClearance=0;return true;
            }
        }
        return false;
    }
    internal bool Hold(ObjectBase actor,string move,CinemaPan pan,float now){
        if(!Eligible(actor,move))return false;
        if(now>=nextClearance){nextClearance=now+.2f;if(!Clear(actor,move=="air-mount-aft"))return false;}
        pan.HoldMount(actor.transform,point,view);return true;
    }
    private bool Clear(ObjectBase actor,bool centered){
        var transform=actor.transform;
        var eye=transform.TransformPoint(point);
        var geo=Utils.worldPositionFromUnityToLongLat(eye,Globals._currentCenterTile);
        if(geo.IsInvalid())return false;
        var floor=TerrainUtils.GetHeightAt(geo,false,false,false);
        var clearance=Utils.heightInMeterToUnity(1);
        if(float.IsNaN(floor)||float.IsInfinity(floor)||!(eye.y>=Math.Max(0,floor)+clearance))return false;
        float radius=clearance*.65f;
        if(!centered)return !Physics.CheckSphere(eye,radius,~0,QueryTriggerInteraction.Ignore);
        // Check the lens and the first metre of its view as one probe. The tail
        // farther down the frame is part of the shot, not a clearance failure.
        var forward=transform.rotation*view*Vector3.forward;
        return !Physics.CheckCapsule(eye,eye+forward*clearance,radius,~0,QueryTriggerInteraction.Ignore);
    }
}
