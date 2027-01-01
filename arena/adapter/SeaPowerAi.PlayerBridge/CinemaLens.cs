using SeaPower;
using SeaPowerAi.Adapter.Core;

namespace SeaPowerAi.PlayerBridge;

// The native override applies to both the scene and particles (including spray and smoke).
// Keep the operator's original lens across cuts; release it even when a saved subject is gone.
internal sealed class CinemaLens
{
    private CameraManager? owner;
    private bool savedOverride,written;
    private float savedFov,last;
    private CinemaFraming.Lens profile;
    private float shakeGain=1;
    public float ShakeGain=>profile.Stabilized?0:shakeGain;
    public void Capture(CameraManager cam){
        if(owner==cam)return;
        owner=cam;savedOverride=cam.OverrideFOV;savedFov=cam.CameraFOV;written=false;
    }
    public void Cut(string move,float passSeconds=4)=>profile=CinemaFraming.Lens.For(move,passSeconds);
    public void Apply(CameraManager cam,float t)=>Set(cam,profile.At(t));
    public void Set(CameraManager cam,float fov){
        Capture(cam);
        if(written&&last==fov&&cam.OverrideFOV)return;
        written=true;cam.OverrideFOV=true;cam.CameraFOV=fov;last=fov;shakeGain=CinemaFraming.ShakeGain(fov);
    }
    public void Release(){
        var cam=owner;owner=null;profile=default;shakeGain=1;
        if(written&&cam!=null&&CameraManager.InstanceExists(false)&&CameraManager.Instance==cam){
            cam.OverrideFOV=true;cam.CameraFOV=savedFov;cam.OverrideFOV=savedOverride;}
        written=false;
    }
}
