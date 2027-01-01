using HarmonyLib;
using SeaPower;
using UnityEngine;

namespace SeaPowerAi.PlayerBridge;

// Apply the operator's pan only while rendering the world cameras. Native Follow can track its
// pivot normally; it never reads yesterday's optical offset and counter-steers it away.
internal sealed class CinemaPan
{
    private Camera? world,particles,writing;
    private Quaternion original,written;
    private bool active;
    private readonly System.Action<Camera> rendered;
    public CinemaPan(System.Action<Camera> rendered){this.rendered=rendered;}
    private (float X,float Y,float Along,float Cant) offset;
    private Vector3 worldAimOverRange;
    private float verticalLimit=.34f;
    private Quaternion? heldView;
    private Transform? mount;private Vector3 mountPoint,oldPosition,writtenPosition;
    private Quaternion mountView;private bool writingPosition;
    private bool sample;private int misses;private float minSize;private Vector3 centre,extent,span;
    public bool Missed=>misses>=2;
    public void ResetSample(){sample=false;misses=0;}
    public void Sample(Vector3 at,Vector3 length,Vector3 width,float minimumSize){centre=at;extent=length;span=width;minSize=minimumSize;sample=true;}
    private static bool Inside(Vector3 p)=>p.z>0&&p.x>.02f&&p.x<.98f&&p.y>.02f&&p.y<.98f;
    public void Acquire(CameraManager cam){
        world=CameraManager.Main;particles=AccessTools.Field(typeof(CameraManager),"_particleCamera")?.GetValue(cam) as Camera;
        offset=default;Camera.onPreCull+=Before;Camera.onPostRender+=After;active=true;
    }
    public void Set((float X,float Y,float Along,float Cant) point,Vector3 aimOverRange=default,bool dropRelease=false){offset=point;worldAimOverRange=aimOverRange;verticalLimit=dropRelease?.62f:.34f;heldView=null;ClearTrackingView();}
    internal static void SetPivotRotation(CameraManager cam,Quaternion rotation){
        var angles=rotation.eulerAngles;
        cam.getCurrentCamera().setPivotAngles(Mathf.DeltaAngle(0,angles.x),angles.y);
    }
    public void BeginFixedView(CameraManager cam,Quaternion rotation){
        SetPivotRotation(cam,rotation);
        HoldView(rotation);
    }
    public void HoldView(Quaternion rotation){heldView=rotation;}
    public void HoldMount(Transform actor,Vector3 point,Quaternion view){mount=actor;mountPoint=point;mountView=view;}
    public void ClearTrackingView(){mount=null;}
    private void Before(Camera c){
        if((c!=world&&c!=particles)||writing!=null)return;
        if(mount!=null){var tr=c.transform;original=tr.localRotation;oldPosition=tr.localPosition;writingPosition=true;
            tr.SetPositionAndRotation(mount.TransformPoint(mountPoint),mount.rotation*mountView);
            written=tr.localRotation;writtenPosition=tr.localPosition;writing=c;}
        else if(heldView.HasValue||offset!=default||!worldAimOverRange.Equals(Vector3.zero)){
            var tr=c.transform;original=tr.localRotation;
            if(heldView is Quaternion rotation)tr.rotation=rotation;
            else{
                float tangent=Mathf.Tan(c.fieldOfView*Mathf.Deg2Rad*.5f),aspect=c.aspect;
                var aim=worldAimOverRange.Equals(Vector3.zero)?Vector3.zero:tr.InverseTransformDirection(worldAimOverRange);
                float z=Mathf.Max(.1f,1+aim.z);
                float x=Mathf.Clamp(aim.x/z-2*offset.X*aspect*tangent,-.48f*aspect*tangent,.48f*aspect*tangent);
                float y=Mathf.Clamp(aim.y/z-2*offset.Y*tangent,-verticalLimit*tangent,verticalLimit*tangent);
                tr.localRotation=tr.localRotation*Quaternion.LookRotation(new Vector3(x,y,1),Vector3.up)*Quaternion.AngleAxis(offset.Cant,Vector3.forward);}
            written=tr.localRotation;writing=c;}
        if(sample&&c==world){sample=false;var p=c.WorldToViewportPoint(centre);
            var a=c.WorldToViewportPoint(centre+extent)-p;var b=c.WorldToViewportPoint(centre+span)-p;
            var readable=Inside(p)&&Mathf.Max(Mathf.Abs(a.x),Mathf.Abs(a.y),Mathf.Abs(b.x),Mathf.Abs(b.y))>minSize;
            misses=readable?0:misses+1;}
    }
    private void After(Camera c){if(c==world)rendered(c);if(writing==c)Restore();}
    public void Restore(){var c=writing;writing=null;if(c!=null){var tr=c.transform;
        if(tr.localRotation==written)tr.localRotation=original;
        if(writingPosition&&tr.localPosition==writtenPosition)tr.localPosition=oldPosition;}
        writingPosition=false;}
    public void Release(){if(!active)return;active=false;Camera.onPreCull-=Before;Camera.onPostRender-=After;Restore();world=particles=null;Set(default);}
}
