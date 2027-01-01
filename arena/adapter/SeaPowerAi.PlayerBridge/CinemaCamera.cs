using System;
using System.Collections.Generic;
using HarmonyLib;
using SeaPower;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;
using UnityEngine;
using Mode=SeaPower.CameraManager.Mode;

namespace SeaPowerAi.PlayerBridge;

internal sealed class CinemaCamera
{
    private readonly CinemaLink link;private readonly NativePlayerObservationSource source;private readonly NativeBattlefieldTelemetry telemetry;private readonly CinemaCameraInput input;
    private readonly Func<(NativePlayerObservationSource Source,NativeBattlefieldTelemetry Telemetry,long Scene)?>? opponentProvider;
    private readonly CinemaNativeCues native;
    private int epoch=-1,consumed=-1,yielded=-1;private bool held,broadcast;private bool? reportedHide3d;private ObjectBase? saved,subject;private Mode savedMode;private bool savedAttached;
    private int acquired;private bool reportedLost;
    private GeoPosition savedPosition;private float savedDistance,savedPitch,savedYaw,cut,baseDistance,nextCheck;private int direction;private string move="",target="";
    private bool lockShot,wingPair,lostAirView;private float wingBearing,aftermathFov;private string airEyeSubject="";private Vector3 airMark;private Quaternion freeView;
    private readonly CinemaLens lens=new CinemaLens();private float passLead,passSeconds,shotTime,hullMetres,panLength,cutHeading;
    private readonly CinemaPan pan;
    private static readonly AccessTools.FieldRef<RenderPosition,bool> moving=AccessTools.FieldRefAccess<RenderPosition,bool>("_isMovingToTarget");
    private static readonly AccessTools.FieldRef<WeaponBase,GeoPosition> launchFix=AccessTools.FieldRefAccess<WeaponBase,GeoPosition>("_launchPosition");
    private static readonly AccessTools.FieldRef<FlybyCamera,float> flybyVerticalMotion=AccessTools.FieldRefAccess<FlybyCamera,float>("_upDownMovement");
    private readonly Dictionary<string,(WeaponBase Shot,ObjectBase Launcher,Vector3 Local,Vector3 LocalDirection,float At,double Sim)> departures=new Dictionary<string,(WeaponBase,ObjectBase,Vector3,Vector3,float,double)>();
    private Vector3 mountOffset,cutFocus;private float bombTilt,lookbackPitch,pairSpan;private string backlitFallback="wide";
    private readonly CinemaFormationCamera groupCamera=new CinemaFormationCamera();
    private ContactObservation[] contactPicture=Array.Empty<ContactObservation>();
    private long contactScene=-1;
    private readonly CinemaAirMount airMount=new CinemaAirMount();private string mountFallback="air-portrait";
    private bool flybyPassed;private float refuelRange,lightBearing,nextBacklight,nextSubSilhouette;private long sceneId=-1;
    private readonly Dictionary<string,Vessel> wrecks=new Dictionary<string,Vessel>();
    private float nextListCheck;private readonly HashSet<string> listed=new HashSet<string>();private readonly List<string> goneHulls=new List<string>();
    private readonly CinemaEyeMotion eyeMotion=new CinemaEyeMotion();private CinemaBrake brake;
    private readonly CinemaOutcomeCamera outcome;private readonly Action<string,string,string> outcomeCue;private readonly Action<bool> witnessReceipt;
    private readonly Dictionary<ObjectBase,(Vector3 Local,float At)> firing=new Dictionary<ObjectBase,(Vector3,float)>();
    private int deferredId;private float deferredAge;
    private (float Yaw,float Pitch) firingAim;
    private CinemaLink.Keys keys=new CinemaLink.Keys();private float motionClock;
    private CameraManager? framingOwner;private bool savedSmooth,savedLock,pausedSelectionSent;
    private (BattlefieldEvent Event,bool Opposing)? cue;
    private readonly Queue<(string Reason,string Subject,string Other,double At,float Wall)> detail=new Queue<(string,string,string,double,float)>();
    private readonly Dictionary<string,float> recentDetail=new Dictionary<string,float>();
    private Dictionary<string,(bool Surface,bool Mast)> subs=new Dictionary<string,(bool,bool)>(),opponentSubs=new Dictionary<string,(bool,bool)>();
    public CinemaCamera(CinemaLink link,NativePlayerObservationSource source,NativeBattlefieldTelemetry telemetry,
        Func<(NativePlayerObservationSource Source,NativeBattlefieldTelemetry Telemetry,long Scene)?>? opponentProvider=null){
        this.link=link;this.source=source;this.telemetry=telemetry;this.opponentProvider=opponentProvider;
        native=new CinemaNativeCues(source,this);input=new CinemaCameraInput(()=>Release(true),lens,SkipFlybyPlacement);outcome=new CinemaOutcomeCamera(eyeMotion);pan=new CinemaPan(Rendered);outcomeCue=Detail;witnessReceipt=ReportWitness;
    }
    internal bool Broadcast=>broadcast;
    internal bool AdmittedTaskforce(Taskforce? tf)=>tf!=null&&(ReferenceEquals(tf,Globals._playerTaskforce)||broadcast&&ReferenceEquals(tf,Globals._enemyTaskforce));
    internal string? ResolveActorId(ObjectBase? actor){
        if(actor==null)return null;
        if(source.CinemaActorId(actor) is string own)return own;
        if(broadcast&&opponentProvider?.Invoke() is {} opp&&opp.Source.CinemaActorId(actor) is string enemy)return "opp:"+enemy;
        return null;
    }
    internal bool MatchesActorId(ObjectBase? actor,string id){
        if(actor==null)return false;
        if(id.StartsWith("opp:",StringComparison.Ordinal))
            return broadcast&&opponentProvider?.Invoke() is {} opp&&opp.Source.CinemaActorId(actor) is string enemy&&
                id.Length==enemy.Length+4&&string.CompareOrdinal(id,4,enemy,0,enemy.Length)==0;
        return source.CinemaActorId(actor)==id;
    }
    private object? ResolveSubject(long scene,string id)=>id.StartsWith("opp:",StringComparison.Ordinal)
        ?(broadcast&&opponentProvider?.Invoke() is {} opp?opp.Source.CameraSubject(opp.Scene,id.Substring(4)):null)
        :source.CameraSubject(scene,id);
    private object? ResolveWeapon(string id)=>telemetry.CinemaWeapon(id)??(broadcast&&opponentProvider?.Invoke() is {} opp?opp.Telemetry.CinemaWeapon(id):null);
    private void Rendered(Camera camera){
        if(!held||reportedLost||subject==null||outcome.Shooting||GameTime.IsPaused()||framingOwner?.IsRenderingPaused==true||
            Globals._mainGameViewModel?.RollingReplayActive==true||!eyeMotion.Observe(camera))return;
        if(subject is Aircraft){airEyeSubject=target;airMark=subject.getUnityPosition();}
    }
    private void ResetEye(){eyeMotion.Reset();brake=default;airEyeSubject="";lostAirView=false;}
    private bool SkipFlybyPlacement(){
        if(!held||reportedLost)return false;
        if(move is "fly-by" or "air-impact-flyby")return true; // Keep the composed eye through the departure or intercept.
        if(move!="pass")return false;
        // Activation places the native eye under DirectorWrite. Suppress later resets
        // throughout the runway roll without mistaking them for a completed pass.
        if(shotTime<1.5f||subject is Aircraft plane&&!plane._isInFlight)return true;
        flybyPassed=true;return true;
    }
    public bool AcceptsDetails=>held&&link.Latest?.On==true;
    public string RecordDeparture(WeaponBase shot,ObjectBase launcher,string actor,string kind){
        outcome.Released(shot);
        var id="shot-"+shot.GetInstanceID().ToString(System.Globalization.CultureInfo.InvariantCulture);
        if(!departures.ContainsKey(id)&&departures.Count>=128){string? oldest=null;float at=float.PositiveInfinity;
            foreach(var item in departures)if(item.Value.At<at){at=item.Value.At;oldest=item.Key;}if(oldest!=null)departures.Remove(oldest);}
        var local=launcher.transform.InverseTransformPoint(launchFix(shot).ToUnity());
        var localDirection=kind=="rocket"?launcher.transform.InverseTransformDirection(shot.transform.forward):Vector3.zero;
        string cueReason=kind=="missile"&&launcher is (Aircraft or Helicopter)&&CinemaNativeCues.IsDropMissile(shot)?"drop-missile-release":kind+"-release";
        departures[id]=(shot,launcher,local,localDirection,Time.unscaledTime,GameTime.missionElapsedTime);Detail(cueReason,actor,id);
        if(AdmittedTaskforce(launcher._taskforce))RememberApproach(shot,id,actor);
        return id;
    }
    public void RememberApproach(WeaponBase shot,string id,string launcher){if(shot is Missile or Torpedo or Bomb)outcome.Remember(shot,id,launcher,false);}
    public void WeaponEnding(WeaponBase w){if(framingOwner!=null)outcome.Ending(w,framingOwner);}
    public void FiringDirection(ObjectBase actor,Vector3 dir){if(actor is not (Aircraft or Helicopter)||dir.sqrMagnitude<.0001f)return;
        if(firing.Count>=64&&!firing.ContainsKey(actor))firing.Clear();firing[actor]=(actor.transform.InverseTransformDirection(dir.normalized),Time.unscaledTime);}
    public void Detail(string reason,string actor,string other=""){
        if(!AcceptsDetails||detail.Count>=16)return;var key=reason+":"+actor+":"+other;float now=Time.unscaledTime;
        bool repeated=recentDetail.TryGetValue(key,out float last)&&now-last<(reason=="gunfire"?2.5f:reason=="refuel"?12:4);
        if(repeated)return;if(recentDetail.Count>=256)recentDetail.Clear();recentDetail[key]=now;detail.Enqueue((reason,actor,other,GameTime.missionElapsedTime,now));
    }
    public void DetailOpponent(string reason,string actor,string other=""){
        if(!AcceptsDetails||!broadcast)return;
        Detail(reason,"opp:"+actor,other.Length>0?"opp:"+other:"");
    }
    public void Observe(ObservationEnvelope snapshot){
        contactPicture=snapshot.Contacts;contactScene=snapshot.SceneGeneration;
        ObserveSubmarines(snapshot,source,ref subs,"");
    }
    public void ObserveOpponent(ObservationEnvelope snapshot){
        if(!AcceptsDetails||!broadcast||opponentProvider?.Invoke() is not {} opp){opponentSubs.Clear();return;}
        ObserveSubmarines(snapshot,opp.Source,ref opponentSubs,"opp:");
    }
    private void ObserveSubmarines(ObservationEnvelope snapshot,NativePlayerObservationSource obsSource,ref Dictionary<string,(bool Surface,bool Mast)> state,string prefix){
        if(!AcceptsDetails){state.Clear();return;}
        Dictionary<string,(bool,bool)>? next=null;
        try{foreach(var unit in snapshot.OwnUnits){if(unit.Kind!=UnitKind.Submarine||obsSource.CameraSubject(snapshot.SceneGeneration,unit.ActorId) is not Submarine s||s==null||s.IsDestroyed)continue;
            bool surface=s.IsFullySurfaced&&unit.TacticalState?.HeightMetres is double h&&h>-10;
            bool mast=(s.isSnorkelMastOut()||s.isPeriscopeMastOut()||s.isRadarMastOut()||s.isESMMastOut())&&unit.TacticalState?.HeightMetres is double depth&&depth>-22;
            string actorId=prefix+unit.ActorId;
            if(state.TryGetValue(actorId,out var prior)){if(surface&&!prior.Surface)Detail("surface",actorId);else if(mast&&!prior.Mast&&!surface)Detail("mast",actorId);}(next??=new Dictionary<string,(bool,bool)>())[actorId]=(surface,mast);
        }}catch(Exception e) when(!(e is OutOfMemoryException)){}
        if(next!=null)state=next;else if(state.Count>0)state.Clear();
    }
    private static int Rank(string kind)=>kind switch{"own_unit_destroyed"=>8,"own_unit_hit"=>7,"own_unit_under_fire"=>6,"own_unit_missile_inbound" or "own_unit_sam_inbound"=>6,"weapon_launched"=>5,
        "own_aircraft_took_off"=>4,"sonobuoy_deployed"=>3,"fuel_tank_jettisoned" or "countermeasure_released"=>2,_=>0};
    // Called on the game thread. No native calls or selection from inside the event producer.
    public void Offer(BattlefieldEvent e){if(held&&Rank(e.Kind)>0&&(cue==null||Rank(cue.Value.Event.Kind)<Rank(e.Kind)))cue=(e,false);}
    public void OfferOpponent(BattlefieldEvent e){if(held&&broadcast&&Rank(e.Kind)>0&&(cue==null||Rank(cue.Value.Event.Kind)<Rank(e.Kind)))cue=(e,true);}
    public void Stop(bool restore){
        try{Release(restore);}catch(Exception e) when(!(e is OutOfMemoryException)){}
        try{input.Stop();}catch(Exception e) when(!(e is OutOfMemoryException)){}
        try{native.Stop();}catch(Exception e) when(!(e is OutOfMemoryException)){}link.Close();
    }
    private static bool TogglePressed(){
        if(!Input.GetKeyDown(KeyCode.F6))return false;
        if(Input.GetKey(KeyCode.LeftControl)||Input.GetKey(KeyCode.RightControl)||
           Input.GetKey(KeyCode.LeftAlt)||Input.GetKey(KeyCode.RightAlt)||Input.GetKey(KeyCode.AltGr)||
           Input.GetKey(KeyCode.LeftShift)||Input.GetKey(KeyCode.RightShift)||
           Input.GetKey(KeyCode.LeftCommand)||Input.GetKey(KeyCode.RightCommand))return false;
        if(Globals._mainGameViewModel?.RollingReplayActive==true)return false;
        if(InputHandler.InstanceExists(false)){
            var ih=InputHandler.Instance;
            if(ih.menuOpen||ih.consoleOpen||ih.typingActive||ih.RebindMode?.Value==true)return false;
        }
        return true;
    }
    public void Tick(long scene,bool playerAi){
        try{CinemaCameraInput.DirectorWrite=true;if(held)pan.Restore();Update(scene);}catch(Exception e) when(!(e is OutOfMemoryException)){
            yielded=epoch;Release(false);link.Report("shot",epoch,"Camera unavailable: "+e.GetType().Name);return;
        }finally{CinemaCameraInput.DirectorWrite=false;}
        if(held&&playerAi&&!reportedLost&&move!="wreck"&&!outcome.Shooting&&subject!=null&&!subject.IsDestroyed&&!subject.IsDespawned&&
           Globals._mainGameViewModel is {} ui&&!ui.RollingReplayActive)
            input.FollowSelection(ui,subject,source,scene,target);
    }
    private void Update(long scene){var state=link.Latest;
        if(scene!=sceneId){wrecks.Clear();listed.Clear();departures.Clear();outcome.Reset();ResetEye();firing.Clear();nextBacklight=nextSubSilhouette=0;sceneId=scene;}
        if(state==null){Release(true);epoch=-1;reportedHide3d=null;return;}
        if(state.Epoch!=epoch){Release(true);epoch=state.Epoch;consumed=-1;yielded=-1;reportedHide3d=null;}
        bool hide3d=OptionsManager.InstanceExists(false)&&OptionsManager.Instance.HideUnidentifiedIn3D;
        if(reportedHide3d!=hide3d){reportedHide3d=hide3d;link.Report("visibility",epoch,reason:hide3d?"hidden":"visible");}
        if(TogglePressed()){link.Report("toggle",epoch);if(state.On){Release(true);yielded=epoch;}return;}
        if(!state.On||yielded==epoch){Release(false);return;}
        broadcast=state.Broadcast&&!hide3d;
        var ui=Globals._mainGameViewModel;if(ui==null||!CameraManager.InstanceExists(false)||!RenderPosition.InstanceExists(false)){Release(false);return;}
        if(ui.RollingReplayActive){input.BroadcastActive=false;pan.ClearTrackingView();ResetEye();return;}
        var cam=CameraManager.Instance;var rp=RenderPosition.Instance;
        if(!held){
            if(cam.IsOpticalViewActive)cam.UpdateOpticalViewRequest(false);
            framingOwner=cam;saved=rp.getSelectedObject();savedMode=cam.CurrentMode;savedAttached=rp.IsCameraAttachedToTarget;savedPosition=rp.CurrentGeoPosition;savedDistance=cam.getDistanceToPivot();savedPitch=-cam.getCurrentCamera().getCameraPitch();savedYaw=cam.getCameraHeading();
            savedSmooth=cam.FollowCamSmoothRotate;savedLock=cam.FollowCamRotationLock;lens.Capture(cam);input.Acquire(ui);held=true;pan.Acquire(cam);native.ResetLocks();native.Start();cut=-100;
            // The director supplies the pivot angles. Stock smoothing and rotation lock can overwrite them.
            if(savedLock)cam.ToggleFollowCamRotationLock();
            if(savedSmooth)cam.SetFollowCamSmoothRotation(false);}
        input.BroadcastActive=held&&broadcast;
        if(input.TryConsumeSelection(Time.unscaledTime,out var picked,out bool formation))ReportPlayerSelection(scene,picked,formation);
        if(cam.IsRenderingPaused||GameTime.IsPaused()){cue=null;return;}
        if(pausedSelectionSent){pausedSelectionSent=false;input.ExtendSelectionIdle();}
        var now=Time.unscaledTime;
        native.PublishLocks(link,epoch,now);if(now>=nextListCheck){nextListCheck=now+1;ObserveWrecks();}
        while(detail.Count>0){var d=detail.Dequeue();if(now-d.Wall<=2||d.Reason is "sinking" or "hull-loss")link.Report("detail",epoch,subject:d.Subject,reason:d.Reason,at:d.At,other:d.Other);}
        var pendingCue=cue;cue=null;
        if(pendingCue is {} entry){var ev=entry.Event;var rawId=ev.ActorId??ev.LauncherId;var reason=ev.Kind switch{"own_unit_destroyed"=>"loss","own_unit_hit"=>"impact","own_unit_under_fire"=>"under-fire","own_unit_missile_inbound" or "own_unit_sam_inbound"=>"warning",
            "own_aircraft_took_off"=>"takeoff","sonobuoy_deployed"=>"buoy","fuel_tank_jettisoned" or "countermeasure_released"=>"jettison",_=>"launch"};
            if(rawId!=null){var id=entry.Opposing?"opp:"+rawId:rawId;
                var other=ev.ShotId??(ev.DeckActorId!=null?(entry.Opposing?"opp:"+ev.DeckActorId:ev.DeckActorId):"");
                link.Report("beat",epoch,subject:id,reason:reason,sequence:ev.Sequence,at:ev.SimulationSeconds,other:other);}}
        outcome.Review(Time.unscaledDeltaTime,cam,outcomeCue);
        if(outcome.Shooting&&state.Shot is CinemaLink.Shot interrupt&&interrupt.Id!=consumed&&
            (interrupt.Focus||interrupt.Reason=="focus"||!outcome.ShootingAntiSurface&&CanInterruptCrossing(interrupt,now)))outcome.Leave();
        if(outcome.Shooting){if(target.StartsWith("track-",StringComparison.Ordinal)&&now>=nextCheck){nextCheck=now+.25f;if(source.CameraSubject(scene,target)==null)outcome.LostAdmission();}
            var pending=state.Shot;if(pending?.Id!=deferredId){deferredId=pending?.Id??0;deferredAge=0;}else deferredAge+=Time.unscaledDeltaTime;
            pan.Set(default);outcome.Render(cam,rp,lens,pan,Time.unscaledDeltaTime,witnessReceipt);
            if(!outcome.Shooting&&pending!=null&&pending.Id!=consumed&&deferredAge>1.5f&&pending.Reason is not ("loss" or "sinking" or "damage")){
                consumed=pending.Id;link.Report("shot",epoch,"Cut window passed",subject:pending.Subject,reason:"expired",id:pending.Id,at:GameTime.missionElapsedTime);}
            return;}
        // Network/Unity stalls may compress host proposals into adjacent frames. Hold from the actual native cut.
        if(state.Shot is CinemaLink.Shot shot&&shot.Id!=consumed&&(now-cut>=1.25f||shot.Reason=="bomb-drop"||shot.Focus||shot.Reason=="focus"||shot.Reason=="loss"&&shot.Subject==target)){consumed=shot.Id;
            // The editor is the single cut authority; acknowledge only the view actually acquired.
            if(!Frame(scene,shot,now))link.Report("shot",epoch,"Subject unavailable",subject:shot.Subject,reason:"unavailable",id:shot.Id,at:GameTime.missionElapsedTime);}
        if(outcome.Shooting){pan.Set(default);outcome.Render(cam,rp,lens,pan,0,witnessReceipt);return;}
        var t=shotTime;shotTime=CinemaFraming.MotionTime(t+Time.unscaledDeltaTime);
        float motionT=motionClock;motionClock=CinemaFraming.MotionTime(motionClock+Time.unscaledDeltaTime*keys.Pace);
        if(reportedLost){if(lostAirView)brake.Advance(rp,Time.unscaledDeltaTime);return;}
        pan.Set(default);
        if(move=="aftermath"){
            brake.Advance(rp,Time.unscaledDeltaTime);
            if(aftermathFov>0){lens.Set(cam,aftermathFov);pan.HoldView(freeView);}else lens.Apply(cam,t);
            return;}
        if(move=="wreck"){if(!VisibleHull(subject as Vessel)){SubjectLost();return;}lens.Apply(cam,t);Aim(cam,WreckAim(subject!),Mathf.Min(.1f,Time.unscaledDeltaTime),18);return;}
        if(subject==null||subject.IsDestroyed||subject.IsDespawned||rp.getSelectedObject()!=subject){SubjectLost();return;}
        bool check=now>=nextCheck;
        if(check){nextCheck=now+.35f;
            if(target.StartsWith("track-",StringComparison.Ordinal)&&!MatchesPartner(target,subject)){rp.deselectObjectAndDetachCamera();SubjectLost();return;}
            if(target.StartsWith("shot-",StringComparison.Ordinal)&&ResolveWeapon(target)==null){SubjectLost();return;}}
        if(CinemaFraming.UsesAirframePose(move)){
            if(airMount.Hold(subject,move,pan,now)){lens.Apply(cam,t);return;}
            Repair(cam,subject,mountFallback,"Airframe mount clearance");return;}
        if(CinemaFraming.IsFormationShot(move)){
            if(groupCamera.Tick(cam,rp,pan,subject,t,motionT,keys.Path)){lens.Apply(cam,t);return;}
            Repair(cam,subject,move=="flight-quarter"?"air-wide":"bow-escort","Formation camera clearance or attachment");return;}
        if(flybyPassed&&move=="pass"){Repair(cam,subject,subject is Aircraft?"wingman":"bow","Pass complete");t=motionT=0;}
        if(check){
            if((subject is Aircraft or Helicopter)&&(move=="wide"&&t>1||move=="pass"&&t>2&&!(subject is Aircraft rolling&&!rolling._isInFlight)||move=="fly-by"&&t>passSeconds+2.5f&&!flybyPassed)){
                if(pan.Missed){
                    if(move=="fly-by"){flybyPassed=true;link.Report("shot",epoch,"Fly-by complete",subject:target,reason:"expired",id:acquired,at:GameTime.missionElapsedTime);}
                    else{Repair(cam,subject,subject is Helicopter?"air-profile":"wingman","Recover subject");t=motionT=0;}
                }
                else pan.Sample(subject.getUnityPosition(),subject.transform.forward*panLength,subject.transform.right*panLength*.8f,move=="fly-by"?.055f:.09f);}
            bool unsafeEye=(move=="underside"||move=="sub-silhouette")&&!CanShootUnder(subject,motionT,cam.getDistanceToPivot());
            bool lostLight=CinemaFraming.IsLightShot(move)&&!TryLight(subject,move=="sub-silhouette",out _);
            if(unsafeEye||lostLight){if(move=="backlit")RestoreBacklit(cam,subject,"Light changed");else Repair(cam,subject,ElevationFallback(subject),unsafeEye?"Eye clearance":"Light changed");t=motionT=0;}}
        lens.Apply(cam,t);var ease=Mathf.SmoothStep(0,1,t/1.4f)*(1-Mathf.SmoothStep(0,1,(t-14)/4));var dt=Mathf.Min(Time.unscaledDeltaTime,.1f);
        bool planting=move=="wide"&&subject is not (Vessel or Submarine)&&cam.CurrentMode==Mode.Follow&&t>.12f;
        if(planting){
            var eye=eyeMotion.Sampled?eyeMotion.Fix:Utils.worldPositionFromUnityToLongLat(cam.getCameraUnityPosition(),Globals._currentCenterTile);
            freeView=eyeMotion.Sampled?eyeMotion.Rotation:CameraManager.Main.transform.rotation;
            brake=eyeMotion.Brake(eye,subject.getGeoPosition());
            if(eye.IsInvalid())cam.setCurrentMode(Mode.Free,true,false);else CinemaEyeMotion.PlaceFree(cam,rp,eye);
            pan.BeginFixedView(cam,freeView);}
        if(CinemaFraming.IsLaunchDetail(move)&&cam.CurrentMode==Mode.Free){
            var near=subject.getUnityPosition()-cam.getCameraUnityPosition();near.y=0;
            if(near.magnitude<panLength*.48f){Repair(cam,subject,"launch-wide","Hull clearance");t=motionT=0;}
            else Aim(cam,LaunchAim(subject,t),dt,32);}
        else if(move=="wide"&&cam.CurrentMode==Mode.Free){
            if(planting||brake.Active){brake.Advance(rp,Time.unscaledDeltaTime);pan.HoldView(freeView);return;}
            var c=cam.getCurrentCamera();var drift=Mathf.SmoothStep(0,1,(t-.12f-CinemaFraming.BrakeSeconds)/1.4f);
            if(subject is not Submarine)rp.moveInDirection(Vector3.right*(direction*.18f*ease*drift),true);
            var aim=subject.getUnityPosition()+Vector3.up*subject.getCameraPivotHeight()+(subject is Submarine?subject.transform.forward*(panLength*.14f):Vector3.zero)-cam.getCameraUnityPosition();
            if(aim.sqrMagnitude>.000001f){var rotation=Quaternion.LookRotation(aim).eulerAngles;var pitch=Mathf.DeltaAngle(0,rotation.x);var yaw=rotation.y+(subject is Submarine?0:direction*3);
                c.rotateXY(Mathf.Clamp(Mathf.DeltaAngle(-c.getCameraPitch(),pitch),-8*dt,8*dt),Mathf.Clamp(Mathf.DeltaAngle(c.getCameraHeading(),yaw),-12*dt,12*dt));}}
        else if(move=="sub-launch"&&cam.CurrentMode==Mode.Free){
            var look=SubLaunchAim(subject,t);var delta=subject.getUnityPosition()-cam.getCameraUnityPosition();delta.y=0;
            if(delta.sqrMagnitude<Mathf.Pow(Utils.heightInMeterToUnity(hullMetres*.45f),2)){
                Repair(cam,subject,"sub-bow","Hull clearance");t=motionT=0;
            }else Aim(cam,look,dt,26);
        }
        else if(IsShipDetail(move)&&cam.CurrentMode==Mode.Free){
            var look=DetailAim(subject,t);var delta=subject.getUnityPosition()-cam.getCameraUnityPosition();delta.y=0;
            if(delta.sqrMagnitude<Mathf.Pow(Utils.heightInMeterToUnity(hullMetres*CinemaFraming.DetailClearance),2)){
                move="bow";ResetEye();cam.setCurrentMode(Mode.Follow,true,false);SetTracking(cam,subject,0);lens.Cut(move);shotTime=motionClock=motionT=0;
                ReportCurrentShot("reframed","Bow · close camera clearance",move);
            }else Aim(cam,look,dt,32);
        }
        else if(move=="sail-by"&&cam.CurrentMode==Mode.Free){
            // Pan from a planted camera, carrying a little lead room; the unit supplies most of the motion across frame.
            var origin=subject.getGeoPosition();var point=origin.GeoOffsetByDistanceOnHeading(passLead,Utils.UnityYawToTrueHeading(TravelYaw(subject),origin));
            var look=point.ToUnity()+Vector3.up*subject.getCameraPivotHeight();
            Aim(cam,look,dt,14);
        }
        else if(CinemaFraming.IsFollowComposition(move)&&!CinemaFraming.IsDeckFollow(move)&&cam.CurrentMode==Mode.Follow){
            var pose=FollowingPose(motionT);var heading=TrackingBearing(subject);var c=cam.getCurrentCamera();
            var eye=TrackingEye(cam,subject,pose.Pitch,TrackingDistance(pose.Distance));
            if(move=="backlit"&&eye.Pitch>7){RestoreBacklit(cam,subject,"Horizon clearance");t=motionT=0;}
            else{
                if(CinemaFraming.IsWeaponChase(move)||move=="weapon-lookback"||move=="backlit"||move=="weapon-profile"&&subject is Missile)c.setPivotAngles(eye.Pitch,heading+pose.Yaw);
                else c.rotateXY(CinemaFraming.PanStep(Mathf.DeltaAngle(-c.getCameraPitch(),eye.Pitch),dt,.25f,6),CinemaFraming.PanStep(Mathf.DeltaAngle(c.getCameraHeading(),heading+pose.Yaw),dt,.22f,24));
                ((FollowCamera)c).setWantedDistanceToPivot(eye.Range);
            }
        }
        ApplyPan(cam,subject,t,motionT);
    }
    private void ApplyPan(CameraManager cam,ObjectBase actor,float t,float motionT){
        var offset=PanAt(motionT);
        if(lockShot&&OptionsManager.Instance.CameraShakeEnabled){var shake=CinemaFraming.LockBuffet(move,t);offset.X+=shake.X;offset.Y+=shake.Y;}
        var limit=CinemaFraming.CantLimit(move);offset.Cant=Mathf.Clamp(offset.Cant*keys.Cant,-limit,limit);
        // A screen-space pan alone needs neither the native pivot nor the subject's orientation.
        if(offset.Along==0&&cutFocus.Equals(Vector3.zero)){pan.Set(offset,dropRelease:move=="air-drop-release");return;}
        var rangeToSubject=Vector3.Distance(actor.getUnityPosition()+Vector3.up*actor.getCameraPivotHeight(),cam.getCameraUnityPosition());
        var forwardOverRange=Vector3.zero;
        if(offset.Along!=0){
            var forward=CinemaFraming.HoldsBearing(move)?Quaternion.Euler(0,cutHeading,0)*Vector3.forward:actor.transform.forward;
            forwardOverRange=forward*(panLength/Mathf.Max(.001f,rangeToSubject));
        }
        var pairFocus=move=="torpedo-chase"?cutFocus:move=="air-evasion"?cutFocus*CinemaFraming.EvasionLead(t):cutFocus/Mathf.Max(.00001f,rangeToSubject);
        pan.Set(offset,forwardOverRange*offset.Along+pairFocus,move=="air-drop-release");
    }
    private (float X,float Y,float Along,float Cant) PanAt(float t){
        if(move=="wide"&&subject is Submarine)return default;
        var p=CinemaFraming.ScreenPan(move,t,direction,keys.Path);
        p.X*=p.X<0?keys.Left:keys.Right;p.Along*=p.Along<0?keys.Left:keys.Right;p.Y*=keys.Headroom;return p;}
    private static bool IsShipDetail(string recipe)=>recipe is "hull-close" or "deck-rake";
    private float TrackingDistance(float multiplier){
        if(CinemaFraming.IsRefuel(move))return refuelRange;
        if(move=="tracking"&&wingPair)return panLength*3.5f;
        if(move=="pair")return CinemaFraming.PairDistance(baseDistance,pairSpan,multiplier);
        float distance=(CinemaFraming.UsesSubjectLength(move)?panLength:baseDistance)*multiplier;
        if(subject is Torpedo&&move is "torpedo-chase" or "torpedo-profile")
            distance*=CinemaFraming.TorpedoDepthScale(Utils.unityHeightToMeter(subject.getUnityPosition().y));
        if(subject is Submarine sub&&!sub.IsFullySurfaced&&move!="waterline"){
            float maxRangeM=CinemaFraming.SubmergedMaxRangeM*CinemaFraming.SubmergedDepthScale(Utils.unityHeightToMeter(subject.getUnityPosition().y));
            return Math.Min(distance,Math.Min(panLength*CinemaFraming.SubmergedRangeLengths,Utils.heightInMeterToUnity(maxRangeM)));
        }
        return move=="weapon-chase"?Math.Min(distance,CinemaFraming.ActionMaxLengths*panLength*keys.Range):distance;}
    private (float Yaw,float Pitch,float Distance) FollowingPose(float t){var pose=CinemaFraming.Tracking(move,t,direction,keys.Path);if(!CinemaFraming.IsRunwayChase(move))pose.Pitch+=keys.Lift;pose.Distance*=keys.Range;
        if(wingPair&&move=="tracking")return (wingBearing,3f,1f);
        if(move=="firing-quarter"&&subject!=null){float weight=CinemaFraming.FiringKeyWeight(t);
            pose.Yaw+=firingAim.Yaw*weight;
            pose.Pitch-=Mathf.Lerp(Climb(subject)*.55f,firingAim.Pitch,weight);}
        if(move=="bomb-glide")pose.Pitch=Math.Max(pose.Pitch,bombTilt);
        if(move=="weapon-lookback")pose.Pitch=Mathf.Clamp(lookbackPitch+keys.Lift,-84,84);
        else if((lockShot||move=="torpedo-profile")&&subject!=null){float climb=Climb(subject);
            if(move=="weapon-chase"){var p=PanAt(t);(pose.Yaw,pose.Pitch)=CinemaFraming.ChaseEye(p.X,p.Y,CameraManager.Main.aspect,climb);}
            else pose.Pitch=CinemaFraming.WeaponPitch(pose.Pitch,climb);}
        return pose;}
    private float TrackingBearing(ObjectBase actor){
        if(move is "weapon-lookback" or "helo-lift")return cutHeading;
        return CinemaFraming.IsLightShot(move)?lightBearing:CinemaFraming.Bearing(move,cutHeading,TravelYaw(actor));}
    private static float Climb(ObjectBase actor)=>Mathf.Asin(Mathf.Clamp(actor.transform.forward.y,-1,1))*Mathf.Rad2Deg;
    private Vector3 DischargeRay(ObjectBase actor)=>firing.TryGetValue(actor,out var bore)&&Time.unscaledTime-bore.At<3?actor.transform.TransformDirection(bore.Local):actor.transform.forward;
    private static float WaveFloor(){
        var waves=Constants.WAVE_HEIGHTS;int state=SeaPower.Environment.InstanceExists(false)?SeaPower.Environment.Instance.SeaState:0;
        return waves[Mathf.Clamp(state,0,waves.Length-1)]+Utils.heightInMeterToUnity(CinemaFraming.ChaseWaterClearanceM);}
    private (float Pitch,float Range) TrackingEye(CameraManager cam,ObjectBase actor,float pitch,float range){
        if(actor is Submarine||actor is Torpedo&&move is "torpedo-chase" or "torpedo-profile"||actor is Missile&&actor.getUnityPosition().y<0){
            float height=actor.getUnityPosition().y,pivot=height+actor.getCameraPivotHeight();
            bool above=height>=0||actor is Submarine sub&&(move=="waterline"||sub.IsFullySurfaced);
            float clearance=Utils.heightInMeterToUnity(CinemaFraming.UnderwaterEyeClearanceM);
            float bottom=actor.TerrainHeightInMeters;
            float floor=above?WaveFloor():bottom< -2*CinemaFraming.UnderwaterEyeClearanceM&&bottom> -10000
                ?Utils.heightInMeterToUnity(bottom)+clearance:float.NegativeInfinity;
            float ceiling=above?float.PositiveInfinity:-clearance;
            return (CinemaFraming.WaterEyePitch(pitch,cam.getDistanceToPivot(),range,pivot,floor,ceiling),range);
        }
        if(move!="backlit"&&move!="firing-quarter"&&(actor is not Missile||!CinemaFraming.IsWeaponChase(move)&&move!="weapon-lookback"&&move!="weapon-profile"))return (pitch,range);
        float rise=WaveFloor()-(actor.getUnityPosition().y+actor.getCameraPivotHeight()),nativeRange=cam.getDistanceToPivot();
        if(move=="backlit"){bool fits=CinemaFraming.BacklitEye(pitch,Math.Min(nativeRange,range),rise,out float safe);return (fits?safe:90,range);}
        if(rise<=-Math.Max(range,nativeRange))return (pitch,range);
        float lowPitch=move=="weapon-chase"?CinemaFraming.ActionLowPitch(CameraManager.Main.aspect,Climb(actor)):pitch;
        return CinemaFraming.ClearMissileEye(pitch,lowPitch,range,nativeRange,rise);
    }
    private void SetTracking(CameraManager cam,ObjectBase actor,float t){var pose=FollowingPose(t);float range=TrackingDistance(pose.Distance);
        cam.setDistanceToPivot(range); // read back this subject's native zoom limit, not the outgoing shot's arm
        var eye=TrackingEye(cam,actor,pose.Pitch,range);if(move=="backlit"&&eye.Pitch>7){BeginPlanned(cam,actor,backlitFallback);return;}if(eye.Range>range)cam.setDistanceToPivot(eye.Range);
        cam.getCurrentCamera().setPivotAngles(eye.Pitch,TrackingBearing(actor)+pose.Yaw);}
    private static string ElevationFallback(ObjectBase actor)=>actor is Aircraft?"air-profile":actor is Submarine?"sub-bow":actor is Vessel?"bow":"orbit";
    private void Repair(CameraManager cam,ObjectBase actor,string replacement,string why){
        move=replacement;ResetEye();wingPair=flybyPassed=false;cutFocus=Vector3.zero;pan.ResetSample();BeginFollow(cam,actor);lens.Cut(move);lens.Apply(cam,0);shotTime=motionClock=0;
        ReportCurrentShot("reframed",why+" · "+move,move);
    }
    private static bool Filmable(ObjectBase? actor)=>actor!=null&&!actor.IsDestroyed&&!actor.IsDespawned;
    private ObjectBase? FilmTarget(WeaponBase weapon){var actor=weapon.CurrentIntendedTargetObject;
        if(actor==null||actor.IsDestroyed||actor.IsDespawned)return null;
        var id=ResolveActorId(actor)??source.CinemaTrackId(actor.GetMapVehicle(Globals._playerTaskforce));
        return MatchesPartner(id,actor)?actor:null;}
    private void ComposeBomb(Bomb bomb){
        var plane=bomb._launchPlatform;
        var length=plane!=null?CinemaBounds.EffectiveAirLengthM(plane):17f;
        panLength=Utils.heightInMeterToUnity(Mathf.Clamp(length,10,55));
        if(plane!=null&&!plane.IsDespawned)cutHeading=TravelYaw(plane);
        bombTilt=0;
        var recipient=FilmTarget(bomb);
        if(recipient==null)return;
        var ray=recipient.getUnityPosition()-bomb.getUnityPosition();
        var across=Mathf.Sqrt(ray.x*ray.x+ray.z*ray.z);
        var delta=Mathf.DeltaAngle(cutHeading,Mathf.Atan2(ray.x,ray.z)*Mathf.Rad2Deg);
        // Establish one look down the attack line instead of steering with the bomb's tumble.
        if(across>panLength&&Math.Abs(delta)<90)cutHeading+=Mathf.Clamp(delta,-CinemaFraming.BombYawLead,CinemaFraming.BombYawLead);
        bombTilt=Mathf.Clamp(-Mathf.Atan2(ray.y,across)*Mathf.Rad2Deg*.8f,0,CinemaFraming.BombPitchLimit);
    }
    private bool MatchesPartner(string? id,ObjectBase? actor){if(actor==null||id==null)return false;var admitted=ResolveSubject(sceneId,id);
        return ReferenceEquals(admitted,actor)||admitted is Vehicle track&&ReferenceEquals(track,actor.GetMapVehicle(Globals._playerTaskforce));}
    private void RestoreBacklit(CameraManager cam,ObjectBase actor,string why){ResetEye();BeginPlanned(cam,actor,backlitFallback);lens.Cut(move,passSeconds);lens.Apply(cam,0);shotTime=motionClock=0;
        ReportCurrentShot("reframed",why+" · "+move,move);}
    private void ComposeRefuel(ObjectBase tanker,ObjectBase? receiver){
        if(!Filmable(receiver)){move="tracking";return;}
        var delta=receiver!.getUnityPosition()-tanker.getUnityPosition();
        if(delta.magnitude>=panLength*5){move="tracking";return;}
        cutFocus=delta*.38f;
        var heading=Quaternion.Euler(0,TravelYaw(tanker),0);float lateral=Vector3.Dot(heading*Vector3.right,delta);
        if(Mathf.Abs(lateral)>panLength*.12f)direction=lateral>0?-1:1; // Watch from the receiver's side.
        var pose=FollowingPose(0);var view=Quaternion.Euler(pose.Pitch,TravelYaw(tanker)+pose.Yaw,0);
        var projected=Quaternion.Inverse(view)*delta;
        float tangent=Mathf.Tan(CinemaFraming.Lens.For(move).At(0)*Mathf.Deg2Rad*.5f);
        float width=(.7f*Mathf.Abs(projected.x)+panLength*.6f)/(Mathf.Max(1,CameraManager.Main.aspect)*tangent);
        float height=(.7f*Mathf.Abs(projected.y)+panLength*.24f)/tangent;
        refuelRange=Mathf.Max(panLength*pose.Distance,Mathf.Max(width,height)+Mathf.Abs(projected.z)*.6f);
    }
    private static bool TryLight(ObjectBase actor,bool sub,out float bearing){
        bearing=0;if(!DynamicSky.InstanceExists(false)||!SeaPower.Environment.InstanceExists(false))return false;
        var env=SeaPower.Environment.Instance;if(env.IsFog||env.IsLightning||string.Equals(env.CloudsCoverage,"overcast",StringComparison.OrdinalIgnoreCase))return false;
        var sky=DynamicSky.Instance;bool day=sky.IsDayTime();var toLight=-sky.GetMainLightDir();
        var elevation=Mathf.Asin(Mathf.Clamp(toLight.y,-1,1))*Mathf.Rad2Deg;
        var brightness=day?sky.getSunlightIntensity():sky.getMoonlightIntensityVisualModifier();
        if(!(brightness>(day?.025f:.009f))||!(elevation>0)||(!sub&&(!day||elevation>12)))return false;
        if(sub){var height=Utils.unityHeightToMeter(actor.getUnityPosition().y);if(height>=0||height<(day?-60:-25)||elevation<5)return false;}
        bearing=Mathf.Atan2(toLight.x,toLight.z)*Mathf.Rad2Deg;return true;
    }
    private bool CanShootUnder(ObjectBase actor,float t,float distance){
        bool sub=actor is Submarine;if(!sub&&!(actor is Aircraft plane&&plane._isInFlight))return false;
        var pose=FollowingPose(t);var centre=actor.getUnityPosition();
        var eye=centre+Vector3.up*actor.getCameraPivotHeight()-Quaternion.Euler(pose.Pitch,TrackingBearing(actor)+pose.Yaw,0)*Vector3.forward*distance;
        var geo=Utils.worldPositionFromUnityToLongLat(eye,Globals._currentCenterTile);if(geo.IsInvalid())return false;
        var floor=TerrainUtils.GetHeightAt(geo,false,false,false); // native missing-terrain sentinel, in Unity units
        return floor!=-10000f&&CinemaFraming.UnderClear(sub,Utils.unityHeightToMeter(centre.y),Utils.unityHeightToMeter(eye.y),Utils.unityHeightToMeter(floor));
    }
    private void BeginFollow(CameraManager cam,ObjectBase actor){
        var rp=RenderPosition.Instance;
        if(CinemaFraming.IsDeckFollow(move))direction=-1;
        if(!rp.IsCameraAttachedToTarget&&rp.getSelectedObject()==actor){CinemaEyeMotion.SelectDirectorSubject(cam,rp,actor);moving(rp)=false;rp.setGlobalPosition(actor.getGeoPosition(),true);}
        CinemaEyeMotion.SetDirectorMode(cam,Mode.Follow);
        if(actor is Aircraft&&!wingPair&&(move is "trail" or "tracking"))move="air-wide";
        if(actor is Helicopter&&(move is "wide" or "trail" or "tracking"))move="air-profile";
        if(CinemaFraming.IsStablePlatform(move)){
            bool suitable=move=="wingman"?actor is Aircraft plane&&plane._isInFlight:actor is Vessel&&actor is not Submarine;
            if(!suitable)move=ElevationFallback(actor);
            if(CinemaFraming.IsCarrierView(move))cutFocus=Vector3.up*(.07f*panLength-actor.getCameraPivotHeight());
        }
        if(move=="overhead"&&!(actor is Aircraft||actor is Vessel&&actor is not Submarine))move=ElevationFallback(actor);
        if(move=="underside"&&actor is Submarine)move="sub-bow";
        if(move=="underside"||move=="sub-silhouette"){
            cam.setDistanceToPivot(TrackingDistance(FollowingPose(0).Distance));
            if(!CanShootUnder(actor,0,cam.getDistanceToPivot()))move=ElevationFallback(actor);
        }
        if(CinemaFraming.IsFollowComposition(move))SetTracking(cam,actor,0);
        else{var pose=move=="wide"?CinemaFraming.WideEye(direction):(Yaw:direction*62f,Pitch:9f,Distance:1.25f);
            cam.setDistanceToPivot(baseDistance*pose.Distance);
            cam.getCurrentCamera().setPivotAngles(pose.Pitch,TravelYaw(actor)+pose.Yaw);}
        if(move=="pass")cam.setCurrentMode(Mode.Flyby,true,false);
    }
    private void BeginPlanned(CameraManager cam,ObjectBase actor,string recipe){
        move=recipe;var rp=RenderPosition.Instance;
        if(move is "sail-by" or "fly-by"){if(PlantPass(cam,rp,actor,move=="fly-by"))return;move=move=="fly-by"?"wingman":actor is Submarine?"sub-quarter":"wide";}
        if(move=="sub-launch"){if(PlantSubLaunch(cam,rp,actor))return;move="sub-bow";}
        if(IsShipDetail(move)){if(PlantDetail(cam,rp,actor))return;move="bow";}
        if(move=="wide"&&actor is Vessel or Submarine){
            if(PlantShipWide(cam,rp,actor))return;
            if(actor is Submarine)move="sub-quarter";
        }
        if((CinemaFraming.IsDeckFollow(move)||CinemaFraming.IsRunwayChase(move)||move=="approach-left")&&actor is not Aircraft)move="tracking";
        BeginFollow(cam,actor);
    }
    private void ReportPlayerSelection(long scene,SeapowerUI.ISelectableObject? picked,bool formation){
        string? id=null;
        if(picked is ObjectBase actor){
            if(actor.IsDestroyed||actor.IsDespawned)return;
            id=ResolveActorId(actor);
            if(id==null&&actor is WeaponBase weapon){
                var shotId="shot-"+weapon.GetInstanceID().ToString(System.Globalization.CultureInfo.InvariantCulture);
                if(ResolveWeapon(shotId)!=null)id=shotId;
            }
            if(id==null&&actor.GetMapVehicle(Globals._playerTaskforce) is Vehicle mapped&&mapped.Side.HasValue&&mapped.Class.HasValue){
                var trackId=source.CinemaTrackId(mapped);
                if(trackId!=null&&ReferenceEquals(source.CameraSubject(scene,trackId),mapped))id=trackId;
            }
        }else if(picked is Vehicle plot){
            if(plot.BaseObject is ObjectBase own&&!own.IsDestroyed&&!own.IsDespawned){
                if(ReferenceEquals(own._taskforce,Globals._playerTaskforce)||(plot.Side.HasValue&&plot.Class.HasValue))id=ResolveActorId(own);
                if(id==null&&own is WeaponBase weapon&&(ReferenceEquals(own._taskforce,Globals._playerTaskforce)||(plot.Side.HasValue&&plot.Class.HasValue))){
                    var shotId="shot-"+weapon.GetInstanceID().ToString(System.Globalization.CultureInfo.InvariantCulture);
                    if(ResolveWeapon(shotId)!=null)id=shotId;
                }
            }
            if(id==null&&plot.Side.HasValue&&plot.Class.HasValue){
                var trackId=source.CinemaTrackId(plot);
                if(trackId!=null&&ReferenceEquals(source.CameraSubject(scene,trackId),plot))id=trackId;
            }
        }
        if(id!=null){
            if(GameTime.IsPaused())pausedSelectionSent=true;
            link.Report("select",epoch,subject:id,reason:formation?"formation":"",at:GameTime.missionElapsedTime);
        }
    }
    // A release can precede the first weapon list. Use the same exact, fresh departure for
    // interrupting a defensive crossing and for acquiring the bomb on this frame.
    private Bomb? FreshBomb(CinemaLink.Shot shot,float now)=>
        shot.Move=="bomb-glide"&&departures.TryGetValue(shot.Subject,out var release)&&release.Shot is Bomb bomb&&Filmable(bomb)&&
        now-release.At<=1.2f&&GameTime.missionElapsedTime-release.Sim<=1.5&&shot.Other!=null&&MatchesActorId(release.Launcher,shot.Other)?bomb:null;
    private bool CanInterruptCrossing(CinemaLink.Shot shot,float now){
        if(shot.Reason=="bomb-drop")return FreshBomb(shot,now)!=null;
        if(now-cut<1.25f||shot.Reason is not ("weapon-terminal" or "weapon-outcome"))return false;
        var id=shot.Subject.StartsWith("shot-",StringComparison.Ordinal)?shot.Subject:shot.Secondary??shot.Subject;
        if(ResolveWeapon(id) is not WeaponBase weapon||!CanFilmRound(weapon,shot.Other))return false;
        return shot.Reason=="weapon-outcome"?weapon is Bomb&&CinemaOutcomeCamera.StillNear(weapon,source.CurrentSimulationRate):
            CinemaOutcomeCamera.IsAntiSurface(weapon,weapon.CurrentIntendedTargetObject);
    }
    private bool Frame(long scene,CinemaLink.Shot shot,float now){var id=shot.Subject;var recipe=shot.Move;
        bool locked=shot.Reason=="weapon-lock",terminal=shot.Reason=="weapon-terminal",drop=shot.Reason=="bomb-drop",focus=shot.Reason=="focus";
        bool targetTerminal=terminal&&recipe is "air-impact-target" or "air-mount-aft" or "air-mount-tail-fwd" or "air-impact-flyby";
        bool filmRound=drop||shot.Reason is "weapon-follow" or "weapon-outcome"||(terminal&&!targetTerminal);
        bool weaponId=locked||(filmRound||focus)&&id.StartsWith("shot-",StringComparison.Ordinal);
        var s=drop?FreshBomb(shot,now):weaponId?ResolveWeapon(id):ResolveSubject(scene,id);
        var rp=RenderPosition.Instance;var cam=CameraManager.Instance;
        if(recipe=="wreck")return FrameWreck(shot,now);
        if(locked&&(s is not WeaponBase w||w==null||!CinemaNativeCues.Locked(w,broadcast)||ResolveActorId(w._launchPlatform)!=shot.Other))return false;
        if(filmRound&&s is not Vehicle&&(s is not WeaponBase projectile||projectile==null||!CanFilmRound(projectile,shot.Other)))return false;
        WeaponBase? incoming=null;
        if(targetTerminal){
            if(string.IsNullOrEmpty(shot.Secondary))return false;
            var wObj=shot.Secondary!.StartsWith("shot-",StringComparison.Ordinal)?ResolveWeapon(shot.Secondary):ResolveSubject(scene,shot.Secondary);
            if(wObj is Vehicle wv&&wv.Side.HasValue&&wv.Class.HasValue)wObj=wv.BaseObject;
            incoming=wObj as WeaponBase;
            if(incoming is not Missile||!Filmable(incoming)||!CanFilmRound(incoming,shot.Other))return false;
        }
        // A snapshot can ready the ending before the frame-level detach cue. Acknowledge
        // the new editorial ID without reselecting, reframing or resetting the native chase.
        if(recipe=="outcome-wide"&&!reportedLost&&target==id&&subject is WeaponBase chased&&chased!=null&&outcome.Following(chased)&&
            rp.getSelectedObject()==chased&&(ReferenceEquals(s,chased)||s is Vehicle track&&ReferenceEquals(track,chased.GetMapVehicle(Globals._playerTaskforce)))&&CanFilmRound(chased,shot.Other)){
            acquired=shot.Id;ReportCurrentShot("applied","Continue flight into crossing",move);return true;}
        if(recipe=="outcome-wide"&&s is WeaponBase returning&&!CinemaOutcomeCamera.StillNear(returning,source.CurrentSimulationRate))return false;
        // If a platform view already contains the crossing, keep that picture. No round
        // selection (and thus no incidental native camera jump) is necessary for this hold.
        if(recipe=="outcome-wide"&&s is WeaponBase visible&&subject!=null&&!reportedLost&&outcome.TryKeepView(visible)){
            outcome.Leave();outcome.Remember(visible,id,shot.Other!,true);outcome.PlantReturn(cam,true,shot.Direction);
            if(outcome.Shooting){acquired=shot.Id;target=id;cut=now;move=recipe;ReportCurrentShot("applied","Hold visible crossing",move);return true;}}
        if(shot.Reason=="loss"&&(s is not ObjectBase survivor||survivor==null||survivor.IsDestroyed||survivor.IsDespawned))return Aftermath(shot);
        // Resolve only the admitted, side- and class-identified plot handle, as stock 3D selection does.
        var actor=s as ObjectBase;
        if(s is Vehicle v&&v.Side.HasValue&&v.Class.HasValue){
            actor=v.BaseObject;
            if(actor==null||!ReferenceEquals(actor.GetMapVehicle(Globals._playerTaskforce),v))return false;
            if(filmRound&&(actor is not WeaponBase contactWeapon||!CanFilmRound(contactWeapon,shot.Other)||recipe=="outcome-wide"&&!CinemaOutcomeCamera.StillNear(contactWeapon,source.CurrentSimulationRate)))return false;
        }
        if(actor==null||actor.IsDestroyed||actor.IsDespawned)return false;
        // The broadcast plot can place several flight members at the same fix. Verify the
        // proposed anchor once, before selecting it, and never chase a later reassignment.
        if(targetTerminal&&(actor is not (Aircraft or Helicopter)||!ReferenceEquals(incoming!.CurrentIntendedTargetObject,actor)))return false;
        if(terminal&&!targetTerminal&&(recipe=="torpedo-chase"?actor is not Torpedo:recipe is not ("weapon-chase" or "weapon-chase-reveal" or "weapon-ride")||actor is not Missile))return false;
        if(terminal&&recipe=="weapon-chase-reveal"&&actor is Missile missile&&!outcome.CanReveal(missile,broadcast))recipe="weapon-chase";
        if(targetTerminal&&incoming!=null&&recipe is "air-mount-aft" or "air-mount-tail-fwd"){
            var toIncoming=(incoming.getUnityPosition()-actor.getUnityPosition()).normalized;
            float aspect=Vector3.Dot(actor.transform.forward,toIncoming);
            if(aspect<=-.42f)recipe="air-mount-aft";
            else if(aspect>=.42f)recipe="air-mount-tail-fwd";
            else recipe="air-impact-target";
        }
        CinemaEyeMotion.SelectDirectorSubject(cam,rp,actor);
        var actual=rp.getSelectedObject();if(actual!=actor)return false;
        // switchToObject changes SelectedObject immediately but normally leaves the pivot's
        // move pending for OnUpdate. Finish just that camera move before composing this cut.
        moving(rp)=false;rp.setGlobalPosition(actual.getGeoPosition(),true);
        subject=actual;target=id;acquired=shot.Id;reportedLost=false;cut=now;lockShot=locked||(terminal&&!targetTerminal);direction=recipe=="approach-left"?1:CinemaFraming.IsDeckFollow(recipe)?-1:shot.Direction<0?-1:1;move=recipe;baseDistance=Mathf.Max(actual.getDefaultCameraDistanceToTarget(),.002f);
        wingPair=false;cutFocus=Vector3.zero;pairSpan=0;ResetEye();pan.ResetSample();
        if(recipe=="tracking"&&actual is Aircraft&&shot.Secondary is string wing&&ResolveSubject(scene,wing) is Aircraft peer&&Filmable(peer)){
            var delta=peer.getUnityPosition()-actual.getUnityPosition();var span=Utils.unityHeightToMeter(delta.magnitude);
            if(span>=15&&span<=650){wingPair=true;wingBearing=Mathf.DeltaAngle(TravelYaw(actual),Mathf.Atan2(delta.x,delta.z)*Mathf.Rad2Deg)+direction*12;}}
        cutHeading=TravelYaw(actual);var length=actual._obp?._length??0;
        // Some projectile models supply only an authored camera distance, not a body length.
        panLength=length>0&&length<=550?Utils.heightInMeterToUnity(length):CinemaFraming.IsWeaponChase(move)||move is "weapon-lookback" or "bomb-glide"?baseDistance*.24f:baseDistance;
        keys=shot.Motion is {Valid:true} k?k:new CinemaLink.Keys{Path=shot.Id&3};motionClock=0;
        if(actual is Aircraft or Helicopter)panLength=Utils.heightInMeterToUnity(CinemaBounds.EffectiveAirLengthM(actual));
        if(move=="air-evasion")ComposeEvasion(actual,scene,shot.Secondary);
        if(targetTerminal&&incoming!=null){
            var ray=incoming.getUnityPosition()-actual.getUnityPosition();
            if(ray.x*ray.x+ray.z*ray.z>.0001f)cutHeading=Mathf.Atan2(ray.x,ray.z)*Mathf.Rad2Deg;
        }
        if(move=="bomb-glide"&&actual is Bomb bomb)ComposeBomb(bomb);
        if(move=="torpedo-chase"&&actual is Torpedo torpedo&&FilmTarget(torpedo) is {} recipient)
            cutFocus=(recipient.getUnityPosition()-actual.getUnityPosition()).normalized*CinemaFraming.TorpedoLead;
        // Secondary subjects are inputs to this cut only; the update loop retains just geometry.
        var partner=(move is "pair" or "helo-lift"||CinemaFraming.IsRefuel(move))&&shot.Other is string other?ResolveSubject(scene,other) as ObjectBase:null;
        if(move=="pair"&&Filmable(partner))pairSpan=(partner!.getUnityPosition()-actual.getUnityPosition()).magnitude;
        if(CinemaFraming.IsRefuel(move))ComposeRefuel(actual,partner);
        if(move=="weapon-lookback"){
            if(actual is WeaponBase filmed&&filmed._launchPlatform is {} launcher&&Filmable(launcher)&&MatchesPartner(shot.Other,launcher)){
                var ray=launcher.getUnityPosition()-actual.getUnityPosition();
                float across=Mathf.Sqrt(ray.x*ray.x+ray.z*ray.z);
                cutHeading=across>panLength?Mathf.Atan2(ray.x,ray.z)*Mathf.Rad2Deg:cutHeading+180;
                lookbackPitch=Mathf.Clamp(-Mathf.Atan2(ray.y+launcher.getCameraPivotHeight(),across)*Mathf.Rad2Deg,-58f,65f);
                if(actual is Missile&&actual.getUnityPosition().y<0)lookbackPitch=Mathf.Clamp(lookbackPitch,6f,45f);
            }else move="weapon-profile";}
        if(move=="helo-lift"){
            if(actual is Helicopter&&partner is Vessel deck&&Filmable(deck)&&
               Vector3.Distance(actual.getUnityPosition(),deck.getUnityPosition())<=Utils.heightInMeterToUnity(Mathf.Max(40,deck._obp?._length??0)))cutHeading=TravelYaw(deck);
            else move="tracking";}
        flybyPassed=false;float closingLead=incoming!=null?outcome.ClosingSeconds(incoming):float.NaN;outcome.Leave();WeaponBase? rocket=null;var rocketDirection=Vector3.zero;
        if(shot.Reason=="launch"&&shot.Other!=null&&departures.TryGetValue(shot.Other,out var released)&&ReferenceEquals(released.Launcher,actual)&&released.Shot!=null){
            if(CinemaNativeCues.Store(released.Shot)=="rocket"){rocket=released.Shot;rocketDirection=released.LocalDirection;}
            if(move=="release-oblique"&&Filmable(released.Shot))
                cutFocus=Vector3.ClampMagnitude((released.Shot.getUnityPosition()-actual.getUnityPosition())*.32f,panLength*.8f);
            if(AdmittedTaskforce(actual._taskforce)&&rocket==null)outcome.Remember(released.Shot,shot.Other,id,false);}
        if(move=="firing-quarter"||move=="air-maneuver"&&(shot.Reason=="gunfire"||rocket!=null))
            ComposeFiringAim(actual,scene,shot.Reason=="gunfire"?shot.Other:null,rocket,rocketDirection);
        if(targetTerminal&&incoming!=null)outcome.Remember(incoming,shot.Secondary!,shot.Other!,true,true,false,actual);
        else if((locked||filmRound)&&actual is WeaponBase onAir)outcome.Remember(onAir,id,shot.Other!,move!="weapon-lookback",terminal,move=="weapon-ride");
        if(move=="sub-silhouette"){if(actual is not Submarine||now<nextSubSilhouette||!TryLight(actual,true,out lightBearing))move=ElevationFallback(actual);}
        else if(!CinemaFraming.IsCarrierView(move)&&!CinemaFraming.IsFormationShot(move)&&now>=nextBacklight&&keys.Path==1&&(shot.Reason is "opening" or "roster" or "arrival")&&shot.Secondary==null&&
            (actual is Aircraft||actual is Vessel&&actual is not Submarine)&&TryLight(actual,false,out lightBearing)){backlitFallback=recipe;move="backlit";}
        if(CinemaFraming.UsesAirframePose(move)){
            mountFallback=shot.Reason switch{"approach"=>"air-landing","takeoff"=>"departure-quarter","launch" when rocket!=null=>"firing-quarter",
                "launch"=>"air-release","gunfire"=>"firing-quarter","warning"=>"air-evasion","weapon-terminal"=>"air-impact-target",_=>"air-profile"};
            if(shot.Reason!="refuel"&&(s is Aircraft||s is Helicopter&&move=="air-maneuver")&&airMount.Begin(actual,move,panLength,direction,keys.Path,shot.Reason is "takeoff" or "approach",broadcast))CinemaEyeMotion.SetDirectorMode(cam,Mode.Follow);
            else{if(mountFallback=="air-evasion")ComposeEvasion(actual,scene,shot.Secondary);BeginPlanned(cam,actual,mountFallback);}}
        else if(move=="air-impact-flyby"){if(incoming==null||!PlantImpactFlyby(cam,rp,actual,incoming,closingLead))BeginPlanned(cam,actual,"air-impact-target");}
        else if(CinemaFraming.IsFormationShot(move)){
            var group=shot.Formation;
            bool framed=false;
            if(group is {Length:1 or 2}&&!string.IsNullOrEmpty(group[0])){
                string? second=group.Length==2&&!string.IsNullOrEmpty(group[1])?group[1]:null;
                if(s is Vehicle&&move!="flight-quarter")
                    framed=groupCamera.BeginContacts(cam,rp,actual,SurfacePlot(scene,id),SurfacePlot(scene,group[0]),second==null?null:SurfacePlot(scene,second),move,direction,keys.Path);
                else framed=groupCamera.Begin(cam,rp,actual,ResolveSubject(scene,group[0]) as ObjectBase,
                    second==null?null:ResolveSubject(scene,second) as ObjectBase,move,direction,keys.Path);
            }
            if(!framed)
                BeginPlanned(cam,actual,move=="flight-quarter"?"air-wide":"bow-escort");}
        else if(CinemaFraming.IsLaunchDetail(move)){if(!PlantLaunch(cam,rp,actual,shot.Other,now))BeginPlanned(cam,actual,"launch-wide");}
        else BeginPlanned(cam,actual,move);
        shotTime=0;lens.Cut(move,passSeconds);
        if(move=="outcome-wide"){lens.Apply(cam,0);outcome.PlantReturn(cam,false,direction);}
        if(move=="sub-silhouette")nextSubSilhouette=now+45;else if(move=="backlit")nextBacklight=now+120;
        ReportCurrentShot("applied",(s is Vehicle?"Identified contact":actual.Name.Value)+" · "+(move=="trail"?"rear-quarter chase":move),move);return true;
    }
    private void ComposeEvasion(ObjectBase plane,long scene,string? missile){
        if(missile==null)return;
        Missile? round=null;
        if(missile.StartsWith("shot-",StringComparison.Ordinal))round=ResolveWeapon(missile) as Missile;
        else if(source.CameraSubject(scene,missile) is Vehicle plot&&plot.BaseObject is Missile plotted&&ReferenceEquals(plotted.GetMapVehicle(Globals._playerTaskforce),plot))round=plotted;
        if(round==null||!Filmable(round))return;
        var ray=round.getUnityPosition()-plane.getUnityPosition();
        var right=Quaternion.Euler(0,TravelYaw(plane),0)*Vector3.right;var across=Vector3.Dot(ray,right);
        if(Math.Abs(across)>panLength)direction=across>0?-1:1;
        cutFocus=ray.normalized;
    }
    private void ComposeFiringAim(ObjectBase actor,long scene,string? targetId,WeaponBase? rocket,Vector3 rocketDirection){
        var recipient=rocket!=null?FilmTarget(rocket):null;
        if(recipient==null&&targetId!=null){var admitted=ResolveSubject(scene,targetId);
            recipient=admitted as ObjectBase;
            if(admitted is Vehicle plot&&Filmable(plot.BaseObject)&&ReferenceEquals(plot.BaseObject.GetMapVehicle(Globals._playerTaskforce),plot))recipient=plot.BaseObject;}
        var ray=Filmable(recipient)?recipient!.getUnityPosition()-actor.getUnityPosition():Vector3.zero;
        var forward=Quaternion.Euler(0,TravelYaw(actor),0)*Vector3.forward;
        if(Vector3.Dot(ray,forward)<panLength*.5f)
            ray=rocketDirection.sqrMagnitude>.0001f?actor.transform.TransformDirection(rocketDirection):DischargeRay(actor);
        var heading=Mathf.Atan2(ray.x,ray.z)*Mathf.Rad2Deg;
        var pitch=Mathf.Atan2(ray.y,Mathf.Sqrt(ray.x*ray.x+ray.z*ray.z))*Mathf.Rad2Deg;
        firingAim=(Mathf.Clamp(Mathf.DeltaAngle(TravelYaw(actor),heading),-CinemaFraming.FiringYawLimit,CinemaFraming.FiringYawLimit),
            Mathf.Clamp(pitch,-CinemaFraming.FiringPitchLimit,CinemaFraming.FiringPitchLimit));
    }
    private Vector3 DetailAim(ObjectBase actor,float t){var frame=CinemaFraming.ShipDetail(move=="deck-rake",t,direction);
        var forward=Quaternion.Euler(0,actor.getHeading(),0)*Vector3.forward;
        return actor.getUnityPosition()+Utils.heightInMeterToUnity(hullMetres)*(frame.LookAhead*forward+frame.LookHeight*Vector3.up);}
    private Vector3 LaunchAim(ObjectBase hull,float t){var frame=CinemaFraming.LaunchDetail(move=="launch-quarter",t,keys.Path);
        var mount=hull.transform.TransformPoint(mountOffset);
        return Vector3.Lerp(mount,hull.getUnityPosition(),frame.HullMix)+Vector3.up*panLength*frame.Headroom;}
    private Vector3 SubLaunchAim(ObjectBase actor,float t){var frame=CinemaFraming.SubLaunch(t,direction,keys.Path);
        var forward=Quaternion.Euler(0,actor.getHeading(),0)*Vector3.forward;
        return actor.getUnityPosition()+Utils.heightInMeterToUnity(hullMetres)*(frame.LookAhead*forward+frame.LookHeight*Vector3.up);}
    private bool PlantSubLaunch(CameraManager cam,RenderPosition rp,ObjectBase actor){
        if(actor is not Submarine sub)return false;
        float length=actor._obp?._length??0;hullMetres=Mathf.Clamp(length>0?length:80,25,220);
        if(!CinemaFraming.CanPlantDetail(hullMetres,(float)(actor.getVelocityInKnots()*source.CurrentSimulationRate)))return false;
        bool submerged=!sub.IsFullySurfaced&&actor.getUnityPosition().y<0;
        float scaleM=submerged?Mathf.Min(hullMetres,CinemaFraming.SubmergedMaxRangeM*CinemaFraming.SubmergedDepthScale(Utils.unityHeightToMeter(actor.getUnityPosition().y))/.88f):hullMetres;
        var frame=CinemaFraming.SubLaunch(0,direction,keys.Path);var point=actor.getGeoPosition();var heading=Utils.UnityYawToTrueHeading(actor.getHeading(),point);
        if(scaleM*Mathf.Sqrt(frame.Ahead*frame.Ahead+frame.Across*frame.Across)<hullMetres*.45f)return false;
        var nm=scaleM/1852;var vantage=point.GeoOffsetByDistanceOnHeading(frame.Ahead*nm,heading).GeoOffsetByDistanceOnHeading(Math.Abs(frame.Across)*nm,heading+(frame.Across<0?-90:90));
        if(vantage.IsInvalid())return false;var terrain=TerrainUtils.GetHeightAt(vantage,false,false,false);
        if(float.IsNaN(terrain)||float.IsInfinity(terrain))return false;
        if(submerged){
            float clearance=Utils.heightInMeterToUnity(CinemaFraming.UnderwaterEyeClearanceM);
            if(terrain==-10000f||!CinemaFraming.TryUnderwaterHeight(point.y+Utils.heightInMeterToUnity(frame.Height*scaleM),terrain,clearance,out float height))return false;
            vantage.SetHeightUnity(height);
        }else{
            if(terrain>point.y+Utils.heightInMeterToUnity(scaleM*.2f))return false;
            vantage.SetHeightUnity(Mathf.Max(WaveFloor(),Mathf.Max(0,terrain)+Utils.heightInMeterToUnity(4),point.y+Utils.heightInMeterToUnity(Mathf.Max(.06f,frame.Height)*scaleM)));
        }
        CinemaEyeMotion.PlaceFree(cam,rp,vantage,true);AimAt(cam,SubLaunchAim(actor,0));return true;
    }
    private bool PlantShipWide(CameraManager cam,RenderPosition rp,ObjectBase hull){
        bool submerged=hull is Submarine sub&&!sub.IsFullySurfaced&&hull.getUnityPosition().y<0;
        var pose=hull is Submarine?CinemaFraming.SubWideEye(direction):CinemaFraming.WideEye(direction);float yaw=TravelYaw(hull)+pose.Yaw;
        var pivot=hull.getUnityPosition()+Vector3.up*hull.getCameraPivotHeight();
        float dist=hull is Submarine?panLength*pose.Distance:baseDistance*pose.Distance;
        if(submerged)dist=Mathf.Min(dist,Utils.heightInMeterToUnity(CinemaFraming.SubmergedMaxRangeM*CinemaFraming.SubmergedDepthScale(Utils.unityHeightToMeter(hull.getUnityPosition().y))));
        var station=pivot-Quaternion.Euler(pose.Pitch,yaw,0)*Vector3.forward*dist;
        var geo=Utils.worldPositionFromUnityToLongLat(station,Globals._currentCenterTile);if(geo.IsInvalid())return false;
        var floor=TerrainUtils.GetHeightAt(geo,false,false,false);
        if(float.IsNaN(floor)||float.IsInfinity(floor)||floor==-10000f)return false;
        if(submerged){
            float clearance=Utils.heightInMeterToUnity(CinemaFraming.UnderwaterEyeClearanceM);
            if(!CinemaFraming.TryUnderwaterHeight(station.y,floor,clearance,out float height))return false;
            geo.SetHeightUnity(height);
            CinemaEyeMotion.PlaceFree(cam,rp,geo,true);AimAt(cam,pivot+hull.transform.forward*(panLength*.14f));return true;
        }
        if(station.y<Mathf.Max(WaveFloor(),floor+Utils.heightInMeterToUnity(4)))return false;
        // Establish the requested wide eye before a frame can show the temporary Follow position.
        CinemaEyeMotion.PlaceFree(cam,rp,geo,true);
        cam.getCurrentCamera().setPivotAngles(pose.Pitch,yaw);return true;
    }
    private bool PlantLaunch(CameraManager cam,RenderPosition rp,ObjectBase hull,string? id,float now){
        if(hull is not Vessel||id==null||!departures.TryGetValue(id,out var release)||now-release.At>3||GameTime.missionElapsedTime-release.Sim>4||release.Shot is not Missile||
            !ReferenceEquals(release.Launcher,hull)||hull._obp==null||!CinemaFraming.CanPlantDetail(hull._obp._length,(float)(hull.getVelocityInKnots()*source.CurrentSimulationRate)))return false;
        mountOffset=release.Local;var mount=hull.transform.TransformPoint(mountOffset);if((mount-hull.getUnityPosition()).magnitude>panLength)return false;
        var frame=CinemaFraming.LaunchDetail(move=="launch-quarter",0,keys.Path);var rotation=Quaternion.Euler(0,TravelYaw(hull),0);
        var eye=mount+(rotation*(Vector3.right*(direction*frame.Across)+Vector3.forward*(frame.Ahead*keys.Left))+Vector3.up*frame.Rise)*panLength;
        var outside=eye-hull.getUnityPosition();outside.y=0;if(outside.magnitude<panLength*.48f)return false;
        var geo=Utils.worldPositionFromUnityToLongLat(eye,Globals._currentCenterTile);if(geo.IsInvalid())return false;
        var floor=TerrainUtils.GetHeightAt(geo,false,false,false);if(float.IsNaN(floor)||float.IsInfinity(floor))return false;
        geo.SetHeightUnity(Mathf.Max(WaveFloor(),Mathf.Max(eye.y-panLength*.02f,floor+Utils.heightInMeterToUnity(3))));
        CinemaEyeMotion.PlaceFree(cam,rp,geo,true);AimAt(cam,LaunchAim(hull,0));return true;
    }
    private bool PlantDetail(CameraManager cam,RenderPosition rp,ObjectBase actor){
        if(actor is not Vessel||actor is Submarine||actor._obp==null)return false;
        hullMetres=actor._obp._length;if(!CinemaFraming.CanPlantDetail(hullMetres,(float)(actor.getVelocityInKnots()*source.CurrentSimulationRate)))return false;
        var frame=CinemaFraming.ShipDetail(move=="deck-rake",0,direction);var point=actor.getGeoPosition();var heading=Utils.UnityYawToTrueHeading(actor.getHeading(),point);
        var nm=hullMetres/1852;var vantage=point.GeoOffsetByDistanceOnHeading(frame.Ahead*nm,heading).GeoOffsetByDistanceOnHeading(Math.Abs(frame.Across)*nm,heading+(frame.Across<0?-90:90));
        if(vantage.IsInvalid())return false;var terrain=TerrainUtils.GetHeightAt(vantage,false,false,false);
        if(float.IsNaN(terrain)||float.IsInfinity(terrain)||terrain>point.y+Utils.heightInMeterToUnity(hullMetres*.2f))return false;
        vantage.SetHeightUnity(Math.Max(Math.Max(0,terrain)+Utils.heightInMeterToUnity(4),point.y+Utils.heightInMeterToUnity(frame.Height*hullMetres)));
        CinemaEyeMotion.PlaceFree(cam,rp,vantage,true);AimAt(cam,DetailAim(actor,0));return true;
    }
    private ContactObservation? SurfacePlot(long scene,string id){
        if(contactScene!=scene||source.CameraSubject(scene,id) is not Vehicle)return null;
        return Array.Find(contactPicture,c=>c.TrackId==id&&c.Affiliation==ContactAffiliation.Hostile&&
            c.Details is {ReportedType:"surface",Identification:ContactIdentification.Identified,TrackState:ContactTrackState.Tracking}&&c.PositionEstimate!=null);
    }
    private bool PlantImpactFlyby(CameraManager cam,RenderPosition rp,ObjectBase actor,WeaponBase incoming,float closingLead){
        float knots=actor.getVelocityInKnots();double rate=source.CurrentSimulationRate;
        if(rate>2)return false;
        if(float.IsNaN(closingLead)||closingLead<=0){
            float gapM=Utils.unityHeightToMeter(Vector3.Distance(incoming.getUnityPosition(),actor.getUnityPosition()));
            float approxClosing=(float)(Math.Abs(incoming.getVelocityInKnots())*.514444*Math.Max(1,rate));
            closingLead=approxClosing>10?gapM/approxClosing:3f;
        }
        var ray=incoming.getUnityPosition()-actor.getUnityPosition();
        var right=Quaternion.Euler(0,TravelYaw(actor),0)*Vector3.right;
        int missileSide=Vector3.Dot(ray,right)>=0?1:-1;
        if(!CinemaFraming.ImpactFlyby(knots,rate,closingLead,missileSide,out var frame,CinemaBounds.EffectiveAirLengthM(actor)))return false;
        var point=actor.getGeoPosition();float heading=Utils.UnityYawToTrueHeading(TravelYaw(actor),point);
        var vantage=point.GeoOffsetByDistanceOnHeading(frame.Ahead,heading).GeoOffsetByDistanceOnHeading(Math.Abs(frame.Across),heading+(frame.Across<0?-90:90));
        if(vantage.IsInvalid())return false;
        float terrain=TerrainUtils.GetHeightAt(vantage,false,false,false);
        if(float.IsNaN(terrain)||float.IsInfinity(terrain)||(terrain==-10000f&&Globals._isTerrainEnabled))return false;
        float floor=Math.Max(0,terrain)+Utils.heightInFeetToUnity(150f);
        float sideHeight=point.y+Utils.heightInFeetToUnity(-55f);
        vantage.SetHeightUnity(Math.Max(floor,sideHeight));
        passLead=0;passSeconds=closingLead;
        CinemaEyeMotion.PlaceFree(cam,rp,vantage,true);
        try{
            cam.setFlybyCamPosition();
            cam.setCurrentMode(Mode.Flyby,true,false);
        }finally{cam.HasSetFlybyCamPosition=false;}
        flybyVerticalMotion((FlybyCamera)cam.getCurrentCamera())=0;
        return true;
    }
    private bool PlantPass(CameraManager cam,RenderPosition rp,ObjectBase actor,bool air){
        float knots=actor.getVelocityInKnots();double rate=source.CurrentSimulationRate;
        if(!CinemaFraming.Pass(air,knots,rate,-direction,out var frame,air?CinemaBounds.EffectiveAirLengthM(actor):0))return false;
        var point=actor.getGeoPosition();float heading=Utils.UnityYawToTrueHeading(TravelYaw(actor),point);
        bool submerged=!air&&actor is Submarine sub&&!sub.IsFullySurfaced&&point.y<0;
        if(submerged){
            float maxM=80f*CinemaFraming.SubmergedDepthScale(Utils.unityHeightToMeter(point.y));
            float rangeNm=Mathf.Sqrt(frame.Ahead*frame.Ahead+frame.Across*frame.Across),capNm=maxM/1852f;
            if(rangeNm>capNm&&rangeNm>0){float k=capNm/rangeNm;frame=(frame.Ahead*k,frame.Across*k,frame.LookAhead*k);}
            float minAcrossNm=Mathf.Max(36f,(actor._obp?._length??80f)*.42f)/1852f;
            if(Mathf.Abs(frame.Across)<minAcrossNm)frame=(frame.Ahead,(frame.Across<0?-1:1)*minAcrossNm,frame.LookAhead);
        }
        var vantage=point.GeoOffsetByDistanceOnHeading(frame.Ahead,heading).GeoOffsetByDistanceOnHeading(Math.Abs(frame.Across),heading+(frame.Across<0?-90:90));
        if(vantage.IsInvalid())return false;
        // Native Flyby won't correct its height if terrain data is missing when we plant it.
        float terrain=TerrainUtils.GetHeightAt(vantage,false,false,false);
        if(float.IsNaN(terrain)||float.IsInfinity(terrain)||(air&&terrain==-10000f&&Globals._isTerrainEnabled))return false;
        if(submerged){
            float clearance=Utils.heightInMeterToUnity(CinemaFraming.UnderwaterEyeClearanceM);
            if(terrain==-10000f||!CinemaFraming.TryUnderwaterHeight(point.y,terrain,clearance,out float height))return false;
            vantage.SetHeightUnity(height);
        }else{
            float floor=Math.Max(0,terrain)+Utils.heightInFeetToUnity(air?150f:28f);
            float sideHeight=air?point.y-Utils.heightInFeetToUnity(65):point.y+Utils.heightInFeetToUnity(27);
            vantage.SetHeightUnity(Math.Max(floor,sideHeight));
        }
        passLead=frame.LookAhead;passSeconds=(float)(3600*frame.Ahead/(Math.Abs(knots)*rate));
        CinemaEyeMotion.PlaceFree(cam,rp,vantage,true);
        if(air){
            // Stock Flyby consumes a marked Free-camera position during activation.
            try{
                cam.setFlybyCamPosition();
                cam.setCurrentMode(Mode.Flyby,true,false);
            }
            finally{cam.HasSetFlybyCamPosition=false;}
            flybyVerticalMotion((FlybyCamera)cam.getCurrentCamera())=0; // Discard residual vertical pan from manual Flyby.
        }else AimAt(cam,point.GeoOffsetByDistanceOnHeading(passLead,heading).ToUnity()+Vector3.up*actor.getCameraPivotHeight());
        return true;
    }
    private static float TravelYaw(ObjectBase actor)=>actor.getHeading()+(actor.getVelocityInKnots()< -1?180:0);
    private static void Aim(CameraManager cam,Vector3 position,float dt,float yawSpeed){var look=position-cam.getCameraUnityPosition();if(look.sqrMagnitude<.000001f)return;
        var e=Quaternion.LookRotation(look).eulerAngles;var c=cam.getCurrentCamera();float response=yawSpeed>20?.09f:.28f;
        c.rotateXY(CinemaFraming.PanStep(Mathf.DeltaAngle(-c.getCameraPitch(),e.x),dt,response,16),CinemaFraming.PanStep(Mathf.DeltaAngle(c.getCameraHeading(),e.y),dt,response,yawSpeed));}
    private static void AimAt(CameraManager cam,Vector3 position){
        var look=position-cam.getCameraUnityPosition();if(look.sqrMagnitude<.000001f)return;
        CinemaPan.SetPivotRotation(cam,Quaternion.LookRotation(look));
    }
    // Only register a hull while still owned or identified. After loss, the Free camera
    // can film the physical wreck without resurrecting its map track or selecting it.
    internal void HullEvent(Vessel hull,string reason){
        if(!AcceptsDetails||hull==null||hull.IsDespawned)return;
        string? id=null;foreach(var item in wrecks)if(ReferenceEquals(item.Value,hull)){id=item.Key;break;}
        if(id==null){id=ResolveActorId(hull);if(id==null){var v=hull.GetMapVehicle(Globals._playerTaskforce);id=source.CinemaTrackId(v);
                if(id==null||!ReferenceEquals(source.CameraSubject(sceneId,id),v))return;}
            if(wrecks.Count>=64){string? oldest=null;foreach(var key in wrecks.Keys){oldest=key;break;}if(oldest!=null){wrecks.Remove(oldest);listed.Remove(oldest);}}wrecks[id]=hull;}
        Detail(reason,id);
    }
    private void ObserveWrecks(){
        foreach(var item in wrecks){var hull=item.Value;if(!VisibleHull(hull)){goneHulls.Add(item.Key);continue;}
            // Offer one later development when the ship has visibly heeled, not on each damage tick.
            if(hull.IsDestroyed&&Vector3.Angle(hull.transform.up,Vector3.up)>20&&listed.Add(item.Key))Detail("sinking",item.Key);}
        foreach(var id in goneHulls){wrecks.Remove(id);listed.Remove(id);}goneHulls.Clear();
    }
    private static bool VisibleHull(Vessel? hull)=>hull!=null&&!hull.IsDespawned&&hull.gameObject.activeInHierarchy&&
        hull.getUnityPosition().y> -Utils.heightInMeterToUnity(Mathf.Max(5,(hull._obp?._length??40)*.10f));
    private Vector3 WreckAim(ObjectBase hull)=>hull.getUnityPosition()+Vector3.up*(panLength*.045f);
    private bool FrameWreck(CinemaLink.Shot shot,float now){
        if(!wrecks.TryGetValue(shot.Subject,out var hull)){
            if(shot.Reason!="sinking"||ResolveSubject(sceneId,shot.Subject) is not Vessel liveHull)return false;
            hull=liveHull;
        }
        if(!VisibleHull(hull))return false;
        var cam=CameraManager.Instance;var rp=RenderPosition.Instance;var at=hull.getGeoPosition();float len=Mathf.Clamp(hull._obp?._length??90,12,550);
        keys=shot.Motion??new CinemaLink.Keys();var side=shot.Direction<0?-1:1;
        var eye=at.GeoOffsetByDistanceOnHeading(len*(1.55f+.15f*keys.Path)*keys.Range/1852,Utils.UnityYawToTrueHeading(hull.getHeading()+side*(62+7*keys.Path),at));
        if(eye.IsInvalid())return false;eye.SetHeightUnity(Mathf.Max(0,TerrainUtils.GetHeightAt(eye,false,false,false))+Utils.heightInMeterToUnity(5+len*(.06f+.025f*keys.Path)));
        rp.deselectObjectAndDetachCamera();CinemaEyeMotion.PlaceFree(cam,rp,eye);panLength=Utils.heightInMeterToUnity(len);AimAt(cam,WreckAim(hull));
        subject=hull;target=shot.Subject;acquired=shot.Id;cut=now;move="wreck";shotTime=motionClock=0;lockShot=wingPair=flybyPassed=reportedLost=false;
        ResetEye();pan.ResetSample();lens.Cut(move);outcome.Leave();ReportCurrentShot("applied","Ship aftermath · wreck",move);return true;
    }
    // The render subject may already have despawned on the hit frame. Establish its last player-plot location, not an arbitrary surviving unit.
    private bool Aftermath(CinemaLink.Shot shot){var fix=shot.LossFix;
        if(fix==null||!(Math.Abs(fix.Lat)<=90&&Math.Abs(fix.Lon)<=180&&Math.Abs(fix.HeightM)<=100000)||fix.HeightM<-20)return false;
        var point=new GeoPosition(fix.Lat,fix.Lon,Utils.heightInFeetToUnity((float)Math.Max(0,fix.HeightM)*3.28084f));
        var rp=RenderPosition.Instance;var cam=CameraManager.Instance;
        bool continuing=airEyeSubject==shot.Subject&&eyeMotion.Sampled;
        if(!continuing||!lostAirView&&!ContinueAirEye(cam,rp,point)){
            // Land reports can have a position but no altitude. Keep both the aim and eye above native terrain.
            var terrain=TerrainUtils.GetHeightAt(point,false,false,false);
            if(!float.IsNaN(terrain)&&!float.IsInfinity(terrain)&&terrain>point.y)point.SetHeightUnity(terrain);
            var vantage=point.GeoOffsetByDistanceOnHeading(.3f,135);
            if(vantage.IsInvalid())return false;
            var ground=TerrainUtils.GetHeightAt(vantage,false,false,false);
            float floor=!float.IsNaN(ground)&&!float.IsInfinity(ground)?Mathf.Max(point.y,ground):point.y;
            vantage.SetHeightUnity(floor+Utils.heightInFeetToUnity(260));
            brake=default;aftermathFov=0;rp.deselectObjectAndDetachCamera();CinemaEyeMotion.PlaceFree(cam,rp,vantage);AimAt(cam,point.ToUnity());}
        eyeMotion.Reset();airEyeSubject="";lostAirView=false;
        outcome.Leave();subject=null;target=shot.Subject;acquired=shot.Id;reportedLost=false;lockShot=false;move="aftermath";shotTime=0;lens.Cut(move);cut=Time.unscaledTime;ReportCurrentShot("last_position",fix.Label+" · last position");return true;
    }
    private bool CanFilmRound(WeaponBase w,string? launcher)=>CinemaNativeCues.Store(w) is "bomb" or "missile" or "torpedo"&&MatchesPartner(launcher,w._launchPlatform);
    private void ReportCurrentShot(string reason,string text,string? actualMove=null)=>
        link.Report("shot",epoch,text,subject:target,reason:reason,id:acquired,at:GameTime.missionElapsedTime,actualMove:actualMove);
    private void ReportWitness(bool finished){var flightMove=move;if(finished){reportedLost=true;subject=null;move="";}else{deferredId=acquired;deferredAge=0;}
        ReportCurrentShot(finished?"witness-end":"witness",finished?"Crossing complete":outcome.Description,flightMove);}
    private void SubjectLost(){
        if(acquired==0||reportedLost)return;
        pan.Set(default);
        if(airEyeSubject==target&&eyeMotion.Sampled&&framingOwner!=null){
            var rp=RenderPosition.Instance;
            lostAirView=ContinueAirEye(framingOwner,rp,eyeMotion.AtRender(airMark));
            if(lostAirView)brake.Advance(rp,Time.unscaledDeltaTime);}
        outcome.Leave();reportedLost=true;subject=null;move="";
        ReportCurrentShot("subject_lost","Subject lost · reframing");
    }
    private bool ContinueAirEye(CameraManager cam,RenderPosition rp,GeoPosition stopShortOf){
        var eye=eyeMotion.Fix;if(eye.IsInvalid())return false;
        brake=eyeMotion.Brake(eye,stopShortOf);aftermathFov=eyeMotion.Fov;freeView=eyeMotion.Rotation;
        rp.deselectObjectAndDetachCamera();CinemaEyeMotion.PlaceFree(cam,rp,eye);
        pan.BeginFixedView(cam,freeView);
        lens.Set(cam,aftermathFov);return true;
    }
    private void Release(bool restore){
        // An acquisition can fail before held is set. Only skip cleanup once ownership is fully released.
        if(framingOwner is null)return;
        bool wasDirectorWrite=CinemaCameraInput.DirectorWrite;CinemaCameraInput.DirectorWrite=true;
        try{
            outcome.Reset();ResetEye();firing.Clear();pan.Release();consumed=-1;acquired=0;reportedLost=false;if(!held)return;
            lockShot=wingPair=flybyPassed=false;native.ResetLocks();cue=null;detail.Clear();recentDetail.Clear();subs.Clear();opponentSubs.Clear();wrecks.Clear();listed.Clear();departures.Clear();cutFocus=Vector3.zero;move="";
            var cam=framingOwner;
            if(cam==null||!CameraManager.InstanceExists(false)||CameraManager.Instance!=cam)return;
            // Restore the camera before releasing the guard so the handoff does not select a unit on the plot.
            if(restore&&RenderPosition.InstanceExists(false)){var rp=RenderPosition.Instance;
                if(saved!=null&&!saved.IsDestroyed&&!saved.IsDespawned)CinemaEyeMotion.SelectDirectorSubject(cam,rp,saved);else rp.deselectObjectAndDetachCamera();
                CinemaEyeMotion.SetDirectorMode(cam,savedMode);if(!savedAttached){rp.detachCameraFromTarget();rp.setGlobalPosition(savedPosition,false);}
                if(savedDistance>0)cam.setDistanceToPivot(savedDistance);cam.getCurrentCamera().setPivotAngles(savedPitch,savedYaw);
            }
            if(savedSmooth)cam.SetFollowCamSmoothRotation(true);
            if(savedLock!=cam.FollowCamRotationLock)cam.ToggleFollowCamRotationLock();
        }finally{held=false;broadcast=false;pausedSelectionSent=false;input.Release();CinemaCameraInput.DirectorWrite=wasDirectorWrite;framingOwner=null;subject=null;saved=null;lens.Release();}
    }
}
