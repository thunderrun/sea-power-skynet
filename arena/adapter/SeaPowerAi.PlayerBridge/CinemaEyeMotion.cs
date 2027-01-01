using System;
using SeaPower;
using SeaPowerAi.Adapter.Core;
using UnityEngine;

namespace SeaPowerAi.PlayerBridge;

// Render samples include stock camera damping and are never carried across an edit.
internal sealed class CinemaEyeMotion
{
    private const float FreshSeconds=.2f;
    private int frame=-1;
    private float at=float.NegativeInfinity;
    private Vector2 tile;
    private Vector3 velocity;
    private Vector3 Position {get;set;}
    internal Quaternion Rotation {get;private set;}
    internal float Fov {get;private set;}
    internal bool Sampled=>frame>=0;
    internal GeoPosition Fix=>AtRender(Position);
    internal GeoPosition AtRender(Vector3 point)=>Utils.worldPositionFromUnityToLongLat(point,tile);

    internal bool Observe(Camera camera){
        if(frame==Time.frameCount)return false;
        var transform=camera.transform;var next=transform.position;var nextTile=Globals._currentCenterTile;
        var now=Time.unscaledTime;float dt=now-at;velocity=Vector3.zero;
        if(dt>=.001f&&dt<=FreshSeconds){
            if(tile==nextTile)velocity=(next-Position)/dt;
            else{var previous=Fix;if(!previous.IsInvalid())velocity=(next-previous.ToUnity())/dt;}}
        frame=Time.frameCount;at=now;Position=next;tile=nextTile;Rotation=transform.rotation;Fov=camera.fieldOfView;
        return true;
    }

    internal void Reset(){frame=-1;at=float.NegativeInfinity;velocity=Vector3.zero;}

    internal static void SetDirectorMode(CameraManager cam,CameraManager.Mode mode,bool force=false){
        var previous=cam.CurrentMode;
        cam.setCurrentMode(mode,true,force);
        ResetFlybyRotation(cam,previous);
    }

    internal static void SelectDirectorSubject(CameraManager cam,RenderPosition rp,ObjectBase actor){
        var previous=cam.CurrentMode;
        rp.switchToObject(actor,false,false,false); // Stock selection can also switch to Follow.
        ResetFlybyRotation(cam,previous);
    }

    private static void ResetFlybyRotation(CameraManager cam,CameraManager.Mode previous){
        // Stock Flyby writes a LookAt to the shared camera transform. The next
        // pivot-based shot must not inherit that local rotation, even on a fallback.
        if(previous==CameraManager.Mode.Flyby&&cam.CurrentMode!=CameraManager.Mode.Flyby)
            cam.getCurrentCamera().getCameraTransform().localRotation=Quaternion.identity;
    }

    internal static void PlaceFree(CameraManager cam,RenderPosition rp,GeoPosition eye,bool force=false){
        SetDirectorMode(cam,CameraManager.Mode.Free,force);
        rp._freeCamVelocity=Vector3.zero; // Do not mix residual stock input with the brake.
        rp.setGlobalPosition(eye,true);
    }

    internal CinemaBrake Brake(GeoPosition eye,GeoPosition? stopShortOf=null,float velocityScale=1f){
        if(eye.IsInvalid()||Time.unscaledTime-at>FreshSeconds)return default;
        var v=velocity*velocityScale;
        var speed=v.magnitude;
        if(!(speed>Utils.heightInMeterToUnity(.1f))||float.IsInfinity(speed))return default;
        var from=eye.ToUnity();var direction=v/speed;
        var distance=Math.Min(Utils.heightInMeterToUnity(CinemaFraming.BrakeMaxMetres),speed*CinemaFraming.BrakeSeconds*.5f);
        if(stopShortOf is GeoPosition mark&&!mark.IsInvalid()){
            var toMark=mark.ToUnity()-from;var ahead=Vector3.Dot(toMark,direction);
            distance=Math.Min(distance,.8f*(ahead>0?ahead:toMark.magnitude));}
        if(from.y*direction.y<0)distance=Math.Min(distance,-.85f*from.y/direction.y);
        var end=from+distance*direction;
        var fix=Utils.worldPositionFromUnityToLongLat(end,Globals._currentCenterTile);
        if(fix.IsInvalid())return default;
        var floor=TerrainUtils.GetHeightAt(fix,false,false,false);
        if(!float.IsNaN(floor)&&!float.IsInfinity(floor)&&floor!=-10000f&&end.y<floor){
            if(from.y<=floor||direction.y>=0)return default;
            distance=Math.Min(distance,.85f*(floor-from.y)/direction.y);}
        return new CinemaBrake(v,2*distance/speed);
    }
}

// Incremental travel lets a Free view run its own drift at the same time.
internal struct CinemaBrake
{
    private readonly Vector3 velocity;
    private readonly float duration;
    private float elapsed;
    internal CinemaBrake(Vector3 velocity,float duration){this.velocity=velocity;this.duration=duration;elapsed=0;}
    internal bool Active=>elapsed<duration;
    internal void Advance(RenderPosition rp,float dt){
        if(!Active||!(dt>0))return;
        var next=Math.Min(duration,elapsed+dt);
        var travel=CinemaFraming.BrakeTravel(next,duration)-CinemaFraming.BrakeTravel(elapsed,duration);
        elapsed=next;
        var eye=rp.CurrentGeoPosition.ToUnity()+velocity*travel;
        var fix=Utils.worldPositionFromUnityToLongLat(eye,Globals._currentCenterTile);
        if(!fix.IsInvalid())rp.setGlobalPosition(fix,true);
    }
}
