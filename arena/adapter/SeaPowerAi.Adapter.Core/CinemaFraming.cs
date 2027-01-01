using System;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Presentation geometry only. Distances are nautical miles and shot time is spectator wall time.</summary>
public static class CinemaFraming
{
    private static float Clamp(float v,float min,float max)=>Math.Max(min,Math.Min(max,v));
    private static float Ease(float t){t=Clamp(t,0,1);return t*t*(3-2*t);}

    public const float TelephotoFov=10;
    public static bool Pass(bool air,float knots,double rate,int side,out (float Ahead,float Across,float LookAhead) frame,float aircraftLengthM=0)
    {
        frame=default;
        var speed=Math.Abs(knots)*rate;
        // A planted camera is useful only if it can frame at least a few wall seconds of travel.
        if(!(speed>=(air?40:4)&&speed<=(air?1800:260)))return false;
        float travel=(float)(speed/3600);
        var ahead=Clamp(travel*(air?3.5f:6f),air?.14f:.018f,air?1.6f:.40f);
        var across=air?Clamp(travel*1.3f,.12f,.72f):Clamp(travel*1.75f,.065f,.22f);
        // Back the tripod away for larger airframes. Native Flyby aims at the aircraft itself.
        if(air&&aircraftLengthM>0&&aircraftLengthM<=150)across=Math.Max(across,10*aircraftLengthM/1852);
        var lead=air?0:Math.Min(across*.18f,travel*.65f);
        frame=(ahead,(side<0?-1:1)*across,lead);return true;
    }

    public static bool ImpactFlyby(float knots,double rate,float leadSeconds,int side,out (float Ahead,float Across,float LookAhead) frame,float aircraftLengthM=0)
    {
        frame=default;
        var speed=Math.Abs(knots)*rate;
        if(!(speed>=40&&speed<=1800&&leadSeconds>=1.4f&&leadSeconds<=4.8f))return false;
        float travel=(float)(speed/3600);
        float lead=Clamp(leadSeconds,1.5f,4.5f);
        var ahead=Clamp(travel*lead,.08f,.85f);
        var across=Clamp(Math.Max(105f,aircraftLengthM*5.2f)/1852f,.055f,.095f);
        frame=(ahead,(side<0?-1:1)*across,0);return true;
    }

    public static (float Yaw,float Pitch,float Distance) Chase(float seconds,int side)
    {
        // Ease outward from the aft quarter rather than pinning the camera to the flight axis.
        float drift=Ease(seconds/11);
        return ((side<0?-1:1)*(32+16*drift),9+4*drift,1.52f+.42f*drift);
    }
    public static (float Yaw,float Pitch,float Distance) WideEye(int side)=>((side<0?-1:1)*105f,17f,2.8f);
    public static (float Yaw,float Pitch,float Distance) SubWideEye(int side)=>((side<0?-1:1)*135f,4f,1.05f);

    // Ship-local offsets in hull lengths, camera planted once; only the point of interest moves.
    // Positive direction means looking to starboard (observer on the port side), like Follow yaw.
    public static (float Ahead,float Across,float Height,float LookAhead,float LookHeight) ShipDetail(bool deck,float t,int side){
        var e=Ease(t/9);return deck?(.27f,-side*.63f,.19f,.24f-.42f*e,.075f):(.31f,-side*.83f,.045f,.17f-.14f*e,.06f);
    }
    // Submarine-local offsets in hull lengths for a planted front-quarter bow launch camera.
    public static (float Ahead,float Across,float Height,float LookAhead,float LookHeight) SubLaunch(float t,int side,int take){
        var e=Ease(t/5);float s=side<0?-1:1,trim=(take&3)*.03f;
        return (.64f+trim,-s*(.54f+trim*.5f),-.03f+.02f*(take&3),.26f+.10f*e,.03f);
    }
    public const float DetailMinLength=12, DetailMaxLength=550, DetailTravelPerSecond=.19f, DetailClearance=.54f;
    public static bool CanPlantDetail(float lengthM,float wallKnots)=>lengthM>=DetailMinLength&&lengthM<=DetailMaxLength&&Math.Abs(wallKnots)*.514444f<=lengthM*DetailTravelPerSecond;

    public static bool IsCarrierView(string move)=>move is "carrier-bow" or "carrier-stern";
    public static bool IsStablePlatform(string move)=>move is "bow-escort" or "wingman"||IsCarrierView(move);
    public static bool IsFormationShot(string move)=>move is "ship-formation" or "ship-line" or "flight-quarter";
    public static bool IsAirMount(string move)=>move is "air-mount-under" or "air-mount-aft" or "air-mount-tail-fwd" or "air-mount-cockpit";
    public static bool UsesAirframePose(string move)=>IsAirMount(move)||move=="air-maneuver";
    public static bool IsAirFollow(string move)=>move is "air-profile" or "air-launch-wide" or "air-wide" or "air-portrait" or "air-release" or "air-drop-release" or "air-impact-target" or "air-landing" or "air-evasion";
    // Positions are in airframe lengths. Put the eye outside the model; a visible wing
    // edge sells the mount without requiring a pylon or a cockpit attachment point.
    public static (float X,float Y,float Z,float Yaw,float Pitch) AirMount(string move,int side,int take){
        float s=side<0?-1:1,trim=(take&3)*.016f;
        // The rear chase carries the aircraft's attitude, with the aircraft framed off-centre.
        if(move=="air-maneuver")return (s*(.55f+trim),.34f,-2.36f,-s*6f,4.5f);
        // High and ahead of the nose, looking back over the canopy and wing roots.
        if(move=="air-mount-cockpit")return (s*(.14f+trim*.5f),.54f,.66f,180+s*8f,54);
        // Perched high near the tail looking forward over the spine, canopy and nose for head-on intercepts.
        if(move=="air-mount-tail-fwd")return (s*(.08f+trim*.5f),.42f+trim*.5f,-.56f,-s*4f,14);
        // Centered above the spine looking straight aft over the tail toward the deck or runway.
        if(move=="air-mount-aft")return (0,.38f+trim*.5f,.28f,180,13);
        // Look forward from below and aft so more of the underside frames the top edge.
        return (s*(.05f+trim*.5f),-.275f,-.64f,-s*16f,15);
    }
    // Minimum vertical offset from a horizontal airframe surface so the nearest
    // visible frustum intersection with that surface stays beyond the camera near clip plane.
    public static float NearClipVerticalClearance(float nearClip,float verticalFovDeg,float pitchDeg,bool aboveSurface,float margin=1.25f){
        if(!(nearClip>0)||!(verticalFovDeg>0&&verticalFovDeg<179))return 0;
        double halfV=verticalFovDeg*Math.PI/360,pitch=pitchDeg*Math.PI/180;
        double sinP=Math.Sin(pitch),cosP=Math.Cos(pitch),tanV=Math.Tan(halfV);
        double slope=aboveSurface?sinP+cosP*tanV:cosP*tanV-sinP;
        return slope>0?(float)(nearClip*margin*slope):0;
    }
    // Pull deep underwater torpedo chases closer so murky deep-water fog doesn't swallow the silhouette.
    public static float TorpedoDepthScale(float heightM)=>heightM>=-40?1f:Clamp(1f-(Math.Min(160,-heightM)-40f)/120f*.32f,.68f,1f);
    // Keep shallow submarines far enough to frame the full hull while gently tightening in deep murky water.
    public static float SubmergedDepthScale(float heightM)=>heightM>=-40?1f:Clamp(1f-(Math.Min(220,-heightM)-40f)/180f*.18f,.82f,1f);
    public static float EvasionLead(float seconds)=>.28f*(1-Ease(seconds/2.5f));
    public const float ShipFormationFov=18,ShipLineFov=6,FlightQuarterFov=7;
    public static bool IsLaunchDetail(string move)=>move is "launch-quarter" or "launch-close";
    public static (float Across,float Ahead,float Rise,float Headroom,float HullMix) LaunchDetail(bool quarter,float t,int take){
        float plume=Ease(t/3),settle=Ease((t-4)/4);
        return quarter?(.86f+.04f*(take&3),.20f,.22f,(.09f+.07f*plume)*(1-.55f*settle),.24f+.20f*settle):
            (.56f+.04f*(take&3),.12f,0,(.06f+.06f*plume)*(1-.55f*settle),.18f*settle);
    }
    public static bool IsDeckFollow(string move)=>move is "departure-right" or "departure-quarter" or "landing-deck";
    public static bool IsRunwayChase(string move)=>move is "departure-right" or "air-landing";
    public static bool IsSubFollow(string move)=>move is "sub-bow" or "sub-stern" or "sub-quarter" or "sub-silhouette";
    public static bool IsWeaponChase(string move)=>move is "weapon-chase" or "weapon-chase-tele" or "weapon-chase-reveal" or "weapon-ride" or "torpedo-chase";
    public static bool UsesSubjectLength(string move)=>IsStablePlatform(move)||IsDeckFollow(move)||IsAirFollow(move)||IsSubFollow(move)||move is "weapon-chase-tele" or "weapon-chase-reveal" or "weapon-ride" or "torpedo-chase" or "torpedo-profile" or "weapon-lookback" or "helo-lift" or "firing-quarter" or "release-oblique" or "bomb-glide";
    public static bool HoldsBearing(string move)=>IsDeckFollow(move)||move is "overhead" or "underside" or "bomb-glide" or "air-impact-target";
    public static float Bearing(string move,float atCut,float current)=>HoldsBearing(move)?atCut:current;
    public static float CantLimit(string move)=>HoldsBearing(move)?0:move is "wingman" or "tracking" or "trail"?.60f:.25f;
    public static bool IsRefuel(string move)=>move is "refuel-quarter" or "refuel-aft";
    public static bool IsLightShot(string move)=>move is "sub-silhouette" or "backlit";
    public static bool IsFollowComposition(string move)=>UsesSubjectLength(move)||IsRefuel(move)||IsLightShot(move)||move is "trail" or "wake" or "bow" or "tracking" or "weapon-profile" or "weapon-chase" or "weapon-pass" or "approach-left" or "launch-wide" or "overhead" or "underside" or "orbit" or "push" or "waterline" or "pair";
    // About three simulation seconds of travel before wheels-down. Require positive clearance:
    // a parked aircraft at the recovery point is not a short-final cue.
    public static bool ShortFinal(float horizontalM,float clearanceM,float knots,bool vertical=false){
        var lead=Clamp(Math.Abs(knots)*.514444f*3,vertical?2:60,vertical?12:260);
        return clearanceM>0&&clearanceM<=(vertical?lead:24)&&horizontalM>=0&&horizontalM<=lead;
    }
    public static float WeaponPitch(float pitch,float climb)=>Clamp(pitch-climb,-70,70);
    public static (float X,float Y) LockBuffet(string move,float t){if(move!="weapon-chase-tele"&&move!="weapon-pass")return default;
        float w=Ease(t/.45f)*(move=="weapon-pass"?(float)Math.Exp(-Math.Pow((t-3.7f)/1.35,2))*.0035f:.0016f);
        return (w*(float)Math.Sin(15*t),w*(float)(.7*Math.Sin(19*t)+.3*Math.Sin(26*t)));}
    // X/Y place the pivot in the frame. Along moves the point of interest in subject lengths
    // (+ = bow/nose). The wide chase keeps circling for the lifetime of the shot.
    public static (float X,float Y,float Along,float Cant) ScreenPan(string move,float t,int side,int take){
        if(!IsFollowComposition(move)&&move is not ("wide" or "sail-by" or "pass" or "hull-close" or "deck-rake"))return default;
        int path=take&3;float sweep=2*Ease(t/(12+2*path))-1,sign=side<0?-1:1;
        if(move=="weapon-chase"){
            double phase=(path+.5)*Math.PI/2+((path&2)==0?1:-1)*(t%MotionPeriod)*(2*Math.PI/MotionPeriod);
            return (sign*ActionPanX*(float)Math.Cos(phase),ActionPanY*(float)Math.Sin(phase),0,0);}
        if(move is "weapon-chase-tele" or "weapon-chase-reveal")return (sign*.025f,-.045f,0,0);
        if(move=="weapon-ride")return (sign*.045f,-.035f,0,0);
        if(move=="air-impact-target")return (sign*.13f,-.03f,0,0);
        if(move=="torpedo-chase")return (sign*.055f,-.035f,0,0);
        if(move=="torpedo-profile")return (sign*.05f,0,0,0);
        if(move=="weapon-lookback")return (sign*.09f,-.075f,0,0);
        if(move=="helo-lift")return (sign*.04f,.075f,0,0);
        if(IsCarrierView(move))return default;
        if(move=="firing-quarter")return (sign*.12f,-.065f,.22f,0);
        if(move=="release-oblique")return (sign*.10f,.11f,0,0);
        if(move=="bomb-glide")return (-sign*.055f,.065f,0,0);
        if(move=="air-release")return (sign*.11f,.125f,.13f,0);
        if(move=="air-drop-release"){
            float drop=Ease(t/3.5f);
            return path switch{
                1=>(sign*(.09f-.02f*drop),.13f+.16f*drop,0,0),
                2=>(sign*(.10f-.02f*drop),.13f+.16f*drop,.10f*(1-drop),0),
                3=>(-sign*(.11f-.02f*drop),.13f+.16f*drop,0,0),
                _=>(sign*(.11f-.02f*drop),.13f+.16f*drop,.08f*(1-drop),0)
            };
        }
        if(move=="air-profile")return (sign*(.055f+.025f*sweep),.04f,.04f,0);
        if(move=="air-launch-wide")return (sign*.16f,.09f,.48f,0);
        if(move=="air-wide")return (sign*(.09f+.03f*sweep),-.04f,.10f,0);
        if(IsRunwayChase(move))return (sign*.035f,.055f,0,0);
        if(move=="air-evasion")return (sign*.11f,-.035f,.12f,0);
        if(move=="air-portrait")return (sign*(path==0?.015f+.01f*sweep:.063f+.023f*sweep),-.03f+.018f*(1-sweep*sweep),path==0?0:.04f,0);
        if(IsRefuel(move))return (sign*.02f*sweep,-.018f,0,0);
        // Underwater submarine shots stay centered vertically instead of using surface-horizon sky headroom.
        if(move=="sub-bow")return (sign*(.03f+.025f*sweep),.01f,.08f,sign*.22f*(.7f+.3f*sweep));
        if(move=="sub-stern")return (sign*(.035f+.02f*sweep),.005f,-.10f,sign*.22f*(.7f+.3f*sweep));
        if(move=="sub-quarter")return (sign*(.04f*sweep),0,0,sign*.20f*(.7f+.3f*sweep));
        if(move=="sub-silhouette")return (sign*(.03f+.015f*sweep),0,0,0);
        if(move=="backlit")return (sign*.055f,-.025f,0,0);
        float scale=move switch{"weapon-pass"=>.27f,"approach-left"=>.45f,"overhead" or "underside"=>.15f,"pair"=>.28f,"pass"=>.20f,"hull-close" or "deck-rake"=>.31f,"sail-by" or "wide"=>.42f,"bow-escort" or "wingman"=>.53f,"waterline" or "push"=>.70f,_=>1f};
        // Keep a little headroom even while crossing screen centre. Tilt the track diagonally
        // and give the horizon a small, slowly changing cant (degrees), not a roll oscillation.
        float arc=1-sweep*sweep; // Secondary axis bows through the interior of the sweep.
        if(move=="approach-left")return (.11f+.03f*sweep,-.07f+.018f*arc,0,0); // leave the landing surface visible beside the aircraft
        if(move=="departure-quarter")return (.035f+.025f*sweep,.025f+.02f*arc,0,0);
        if(move=="landing-deck")return (-.045f+.02f*sweep,-.055f+.012f*arc,0,0);
        float y=scale*(-.048f+sign*.031f*sweep+.017f*arc);
        float cant=sign*CantLimit(move)*scale*(.70f+.30f*sweep);
        return path<2?((path==0?-1:1)*.19f*scale*sweep,y,0,cant):
            (sign*(.063f+.040f*sweep+.024f*arc)*scale,y,(path==2?-1:1)*.42f*scale*sweep,cant);
    }
    // One lateral correction; height continues slowly even when there is no next subject.
    // The two harmonics meet seamlessly after 48 spectator seconds. Never roll the horizon.
    public const int MotionPeriod=48, MotionLead=30, MotionVariants=4;
    public const float ActionChaseFov=32,ActionMaxLengths=2;
    public const float ActionPanX=.17f,ActionPanY=.11f;
    public const float ChaseWaterClearanceM=2;
    public const float UnderwaterEyeClearanceM=.45f;
    public const float SubmergedMaxRangeM=95,SubmergedRangeLengths=1.10f;
    public const float TorpedoLead=.22f;
    public static bool TryUnderwaterHeight(float desired,float seabed,float clearance,out float height){
        height=desired;
        if(!(seabed+clearance< -clearance))return false;
        height=Clamp(desired,seabed+clearance,-clearance);return true;
    }
    // Keep an eye on the correct side of the waterline while native Follow changes its arm.
    public static float WaterEyePitch(float pitch,float currentRange,float wantedRange,float pivot,float floor,float ceiling){
        float shortArm=Math.Max(.000001f,Math.Min(currentRange,wantedRange)),longArm=Math.Max(shortArm,Math.Max(currentRange,wantedRange));
        float lower=floor-pivot,upper=ceiling-pivot;
        static float Angle(float rise,float arm)=>(float)(Math.Asin(Clamp(rise/arm,-1,1))*180/Math.PI);
        float low=Angle(lower,lower>0?shortArm:longArm),high=Angle(upper,upper<0?shortArm:longArm);
        if(low>high){ // The entire zoom transition cannot fit; keep the current eye clear.
            float arm=Math.Max(.000001f,currentRange);
            low=Angle(lower,arm);high=Angle(upper,arm);
        }
        return Clamp(pitch,low,high);
    }
    public const float BombYawLead=24,BombPitchLimit=30;
    public const float FiringYawLimit=16,FiringPitchLimit=45;
    public static float FiringKeyWeight(float t)=>1-Ease((t-.75f)/4.5f);
    public const float BrakeSeconds=.65f,BrakeMaxMetres=280;
    // Integrate an eased fall from the outgoing velocity to rest.
    public static float BrakeTravel(float elapsed,float duration){
        if(!(duration>0))return 0;
        float u=Clamp(elapsed/duration,0,1);
        return duration*u*(1-u*u*(1-.5f*u));
    }
    public static bool InsideHeldView(float x,float y,float depth,float fov,float aspect){
        if(!(depth>0&&fov>0&&fov<180&&aspect>0))return false;
        var height=.82*depth*Math.Tan(fov*Math.PI/360); // Leave nine percent at each edge.
        return Math.Abs(x)<height*aspect&&Math.Abs(y)<height;
    }
    // Keep the horizon well within the fixed 29-degree lens. A short native zoom arm
    // may not clear a crest within that composition; use the planned establishing shot then.
    public static bool BacklitEye(float pitch,float range,float rise,out float clear){
        clear=pitch;if(!(range>0))return false;
        if(rise>range*Math.Sin(7*Math.PI/180))return false;
        clear=Math.Max(pitch,(float)(Math.Asin(Clamp(rise/range,-1,1))*180/Math.PI));return true;
    }
    // A lower bound across the whole ellipse, including the maximum allowed per-shot trims.
    // Lifting the whole loop by the same angle keeps the low half moving over the waves.
    public static float ActionLowPitch(float aspect,float climb)=>
        ChaseEye(climb>0?ActionPanX*1.13f:0,0,aspect,climb).Pitch-(float)(Math.Atan(2*Math.Tan(ActionChaseFov*Math.PI/360)*ActionPanY*1.13)*180/Math.PI);
    // All distances in the same units. Keep the Follow eye above the floor even when
    // native zoom holds it farther out than requested. Trade range for height only if needed.
    public static (float Pitch,float Range) ClearMissileEye(float pitch,float lowPitch,float range,float nativeRange,float rise){
        range=Math.Max(range,rise*1.414214f); // enough room to clear a wave at 45 degrees
        float arm=rise<0?Math.Max(nativeRange,range):range;
        float minPitch=(float)(Math.Asin(Clamp(rise/Math.Max(.000001f,arm),-1,1))*180/Math.PI);
        return (Math.Min(70,pitch+Math.Max(0,minPitch-Math.Min(pitch,lowPitch))),range);
    }
    // Invert CinemaPan's local (-x,-y,1) viewing ray: slide the Follow eye so the
    // rendered lens still points along the course while the projectile crosses the frame.
    public static (float Yaw,float Pitch) ChaseEye(float screenX,float screenY,float aspect,float climb){
        const double rad=Math.PI/180;double scale=2*Math.Tan(ActionChaseFov*.5*rad);
        double x=screenX*aspect*scale,y=screenY*scale,vertical=Math.Sqrt(1+y*y);
        double a=Math.Asin(Math.Max(-1,Math.Min(1,Math.Sin(Clamp(climb,-70,70)*rad)*Math.Sqrt(vertical*vertical+x*x)/vertical)));
        return ((float)(Math.Atan2(x,vertical*Math.Cos(a))/rad),Clamp((float)((-a-Math.Atan(y))/rad),-70,70));
    }
    public static float MotionTime(float t)=>t<MotionLead?t:MotionLead+(t-MotionLead)%MotionPeriod;
    // At 7° a fraction of a degree is enough. Two slow rhythms make small optical
    // corrections without translating the eye or reacting to formation members.
    public static (float Yaw,float Pitch) FlightQuarterSway(float t,int take){
        double phase=(t%MotionPeriod)*2*Math.PI/MotionPeriod,offset=(take&3)*1.7;
        float fade=Ease(t/1.6f);
        return (fade*(float)(.16*Math.Sin(3*phase+offset)+.06*Math.Sin(2*phase-.7*offset)),
            fade*(float)(.085*Math.Sin(4*phase+.5*offset+.8)+.035*Math.Sin(2*phase+offset)));
    }
    public const float PairReach=12, PairStandoff=2.6f;
    public static float PairDistance(float baseline,float span,float multiplier)=>Math.Max(baseline*multiplier,span<baseline*PairReach?PairStandoff*span:0);
    private static double Swell(float t,int take,bool ship){
        double phase=(t%MotionPeriod)*2*Math.PI/MotionPeriod,offset=(take&3)*1.7;
        return ship?.70*Math.Sin(4*phase+offset)+.30*Math.Sin(3*phase-offset):.74*Math.Sin(2*phase+offset)+.26*Math.Sin(phase-offset);
    }
    private static (float Yaw,float Pitch,float Distance) Platform(bool ship,float t,int sign,int take){
        float ahead=ship?2.45f:-2.12f,up=(ship?.035f:.14f)+(float)Swell(t,take,ship)*(ship?.006f:.045f);
        float slide=Ease(t/(14+2*(take&3)));if((take&2)!=0)slide=1-slide;
        float across=(ship?1.1f:.94f)+(ship?.9f:.43f)*slide;
        var horizontal=Math.Sqrt(ahead*ahead+across*across);
        return (sign*(float)(Math.Atan2(across,-ahead)*180/Math.PI),(float)(Math.Atan2(up,horizontal)*180/Math.PI),(float)Math.Sqrt(horizontal*horizontal+up*up));
    }

    // Follow yaw is the direction of the lens: zero looks up the wake, 180 looks at the bow.
    public static (float Yaw,float Pitch,float Distance) Tracking(string move,float seconds,int side,int take=0)
    {
        // A little elevation keeps the close rear eye above the jet's pivot on the roll.
        if(IsRunwayChase(move)){
            int cut=take&3;float s=side<0?-1:1;
            return (s*(4f+cut*1.25f),move=="departure-right"?4f:3.5f,2.25f+cut*.06f);}
        if(move=="departure-quarter")return ((side<0?-1:1)*20f,5f,9f);
        if(move=="landing-deck")return ((side<0?-1:1)*145f,4f,9f);
        if(move is "weapon-chase-tele" or "weapon-chase-reveal")return ((side<0?-1:1)*(18f+6f*Ease(seconds/9)),4f,3.6f);
        if(move=="weapon-ride")return ((side<0?-1:1)*(12f+3f*(take&3)+3f*Ease(seconds/7)),3.5f+.6f*(take&3),2.35f+.10f*(take&3));
        if(move=="weapon-chase")return (0,0,1.35f); // ChaseEye sets angles from the actual viewport and take.
        if(move=="torpedo-chase")return ((side<0?-1:1)*12f,3f,1.65f);
        if(move=="torpedo-profile"){
            int cut=take&3;float s=side<0?-1:1,ease=Ease(seconds/9);
            return (s*(68+4*cut+14*ease),-2f+2f*cut,2.1f+.12f*cut);}
        if(IsCarrierView(move)){
            float slide=Ease(seconds/16),trim=(take&3)*.2f;
            if(move=="carrier-stern")return (side*(9f+trim+12f*slide),9f+trim+3f*slide,1.95f+.16f*slide);
            return (side*(176.5f-trim+3.25f*slide),3f+trim+1.15f*slide,2.05f-.08f*slide);}
        if(IsStablePlatform(move))return Platform(move=="bow-escort",seconds,side<0?-1:1,take);
        if(IsRefuel(move)){bool aft=move=="refuel-aft";float slide=Ease(seconds/15);
            return (side*((aft?25:78)+4*(take&3)+5*slide),(aft?12:8)+2*(take&3)+slide,aft?2.7f:2.1f);}
        if(IsSubFollow(move)){
            int cut=take&3;float s=side<0?-1:1,ease=Ease(seconds/18);
            (float yaw,float pitch,float dist) subPose=move switch{
                "sub-silhouette"=>(s*(12+3*cut+14*ease),-18f,1.02f),
                "sub-bow"=>(s*(152-4*cut-18*ease),-9f+2f*cut,.95f),
                "sub-stern"=>(s*(18+3*cut+10*ease),-4f+2.5f*cut,.90f),
                _=>cut switch{ // sub-quarter: four distinct full-hull and diving perspectives
                    0=>(s*(138-18*ease),22+4*ease,1.05f),
                    1=>(s*(48+20*ease),18+4*ease,1.08f),
                    2=>(s*(118+22*ease),-11+2*ease,1.02f),
                    _=>(s*(148-16*ease),28-4*ease,1.04f)
                }
            };
            var subOffset=FollowOffset(move,seconds,side,take);
            return (subPose.yaw+subOffset.Yaw,subPose.pitch+subOffset.Pitch,subPose.dist*subOffset.Range);
        }
        if(move=="backlit")return (side*(27+6*(take&3)),2.3f+.5f*(take&3),2.4f);
        if(move=="weapon-lookback")return (side*(9+2*(take&3)+2*Ease(seconds/4)),0,2.6f+.18f*(take&3));
        if(move=="helo-lift")return (side*(165-4*(take&3)-3*Ease(seconds/6)),8+1.2f*(take&3),3.25f+.12f*(take&3));
        if(move=="firing-quarter"){
            int cut=take&3;float s=side<0?-1:1,settle=Ease(seconds/1.3f);
            double phase=(seconds%MotionPeriod)*2*Math.PI/MotionPeriod,takePhase=cut*1.6;
            return (s*(8+2*cut+settle*(float)(1.6*Math.Sin(6*phase+takePhase)+.5*Math.Sin(3*phase-takePhase))),
                3.5f+.7f*cut+settle*(float)(.9*Math.Sin(5*phase+takePhase)),
                3.28f+.10f*cut+settle*(float)(.065*Math.Sin(4*phase-takePhase)));}
        if(move=="release-oblique")return (side*(48+8*(take&3)),46+2*(take&3)+3*Ease(seconds/5),4.3f);
        if(move=="bomb-glide")return (side*(10+4*(take&3)),15+2*(take&3),2.35f+.17f*(take&3));
        if(IsAirFollow(move)){
            int cut=take&3;float ease=Ease(seconds/12),drop=Ease(seconds/3.5f),s=side<0?-1:1;
            return move switch{
                "air-profile"=>(s*(80+cut*6+4*ease),3+cut*1.5f+ease,2.95f+.09f*cut),
                "air-launch-wide"=>(s*(73+cut*7+4*ease),5+cut*1.5f,3.55f+.12f*cut),
                "air-wide"=>cut switch{
                    0=>(s*(42f+8*ease),11f+2*ease,7.2f), // wide rear-quarter action chase
                    1=>(s*(78f-8*ease),9f+2*ease,7.6f), // wide beam/broadside
                    2=>(s*(26f+10*ease),14f+2*ease,7.5f), // elevated aft quarter looking ahead
                    _=>(s*(118f+8*ease),13f+2*ease,7.9f) // wide front quarter
                },
                "air-portrait"=>cut switch{
                    0=>(s*(4f+3*ease),2.1f+ease,2.12f), // nearly centered, low astern
                    1=>(s*(86f-6*ease),3f+2*ease,2.32f), // shallow broadside
                    2=>(s*(33f+8*ease),7f+2*ease,2.18f), // rear quarter
                    _=>(s*(135f+6*ease),17f+4*ease,2.30f) // higher front quarter
                },
                "air-release"=>(s*(54+cut*5+4*ease),8+cut*2,2.25f+.08f*cut),
                "air-drop-release"=>cut switch{
                    1=>(s*(38f+8*drop),18f+14*drop,2.45f+.65f*drop), // high rear-quarter over wing
                    2=>(s*(76f-6*drop),17f+14*drop,2.75f+.65f*drop), // high beam drop-reveal
                    3=>(s*(120f-8*drop),18f+14*drop,2.65f+.65f*drop), // high front-quarter drop-reveal
                    _=>(s*(62f+6*drop),16f+14*drop,2.65f+.65f*drop) // high side-quarter drop-reveal
                },
                "air-impact-target"=>(s*(26f+4f*cut+5f*Ease(seconds/6)),7f+1.5f*cut,3.35f+.15f*cut),
                _=>(s*(56+cut*12+8*ease),10+cut*1.8f,5.4f+.28f*cut)
            };}
        var drift=Ease(seconds/(move switch{"wake"=>14,"overhead"=>12,"tracking"=>10,"weapon-profile"=>6,_=>9}));var sign=side<0?-1:1;
        // Exact integral of the old orbit's ease-in, cruise and ease-out rates.
        float Sweep(){float u=Clamp(seconds/1.4f,0,1),v=Clamp((seconds-14)/4,0,1);return 1.4f*u*u*u*(1-.5f*u)+Clamp(seconds-1.4f,0,12.6f)+4*(v-v*v*v*(1-.5f*v));}
        (float yaw,float pitch,float dist) pose=move switch {
            "trail"=>Chase(seconds,side), "orbit"=>(sign*(62+3.5f*Sweep()),9f,1.25f),
            "waterline"=>(sign*(62+1.5f*Sweep()),3f,1.25f), "push"=>(sign*62f,9f,1.55f), "pair"=>(sign*90f,9f,2.15f),
            "overhead"=>(sign*32,75+2*drift,2.05f),
            "underside"=>(sign*36,-74-2*drift,1.55f),
            "wake"=>(sign*(139-8*drift),43+4*drift,2.9f),
            "bow"=>(sign*(154-9*drift),3.5f,1.85f),
            "tracking"=>(sign*(114-42*drift),5+3*drift,1.65f),
            "weapon-profile"=>(sign*(72+10*drift),12f,2.9f),
            // A moving pass: the subject overtakes the observation point; finish in a trailing station.
            "weapon-pass"=>(sign*(128-114*Ease(seconds/7)),5+2*drift,2.45f-.65f*(float)Math.Sin(Math.PI*Ease(seconds/7))),
            "approach-left"=>(17+4*drift,5.5f+drift,3.8f),
            "launch-wide"=>(sign*99f,7f,2.2f),
            _=>throw new ArgumentOutOfRangeException(nameof(move))
        };
        var offset=FollowOffset(move,seconds,side,take);
        return (pose.yaw+(HoldsBearing(move)?0:offset.Yaw),pose.pitch+offset.Pitch,pose.dist*offset.Range);
    }

    // Translation through the native Follow pivot, not an additive rotation on the lens.
    // Air can gently change station; sea-level, steep, and two-subject views need less travel.
    public static (float Yaw,float Pitch,float Range) FollowOffset(string move,float t,int side,int take){
        bool sea=move is "waterline" or "bow" or "wake" or "launch-wide";
        float scale=move switch{"waterline"=>.31f,"pair"=>.38f,"underside"=>.48f,"overhead"=>.62f,"weapon-profile"=>.50f,_=>1f};
        float fade=Ease(t/2.5f)*scale;double phase=(t%MotionPeriod)*2*Math.PI/MotionPeriod,k=(take&3)*1.7;
        return ((side<0?-1:1)*fade*(float)(1.1*Math.Sin(phase+k)+.35*Math.Sin(2*phase-k)),
            fade*(sea?.40f:.85f)*(float)Swell(t,take,sea),1+fade*.014f*(float)Math.Sin(phase-k+.8));
    }

    // All heights in the same vertical datum. Check the intended camera footprint, not
    // just the water depth or the height of the aircraft above sea level.
    public static bool UnderClear(bool submarine,float subjectM,float cameraM,float terrainM)=>
        !float.IsInfinity(terrainM)&&!float.IsInfinity(cameraM)&&cameraM<subjectM&&
        (submarine?subjectM<0&&cameraM>=terrainM+5:cameraM>=Math.Max(terrainM,0)+5);

    // Vertical angles, eased in focal length (proportional to cotangent of half FOV).
    // One optical move, then hold. Constant lenses let the subject supply the change in scale.
    public readonly struct Lens
    {
        private readonly float start,end,delay,duration;
        private readonly double from,to;
        public bool Stabilized {get;}
        private Lens(float start,float end,float delay=0,float duration=0,bool stabilized=false){this.start=start;this.end=end;this.delay=delay;this.duration=duration;Stabilized=stabilized;
            from=1/Math.Tan(start*Math.PI/360);to=1/Math.Tan(end*Math.PI/360);}
        public static Lens For(string move,float passSeconds=4)=>move switch {
            "bow-escort" or "carrier-bow"=>new Lens(10,10,stabilized:true), "wingman"=>new Lens(26,26,stabilized:true),
            "carrier-stern"=>new Lens(17,17,stabilized:true),
            "ship-formation"=>new Lens(ShipFormationFov,ShipFormationFov,stabilized:true),
            "ship-line"=>new Lens(ShipLineFov,ShipLineFov,stabilized:true),
            "flight-quarter"=>new Lens(FlightQuarterFov,FlightQuarterFov,stabilized:true),
            "air-portrait"=>new Lens(27,27,stabilized:true), "air-release"=>new Lens(32,32,stabilized:true),
            "air-drop-release"=>new Lens(34,50,.35f,2.8f,stabilized:true),
            "air-profile"=>new Lens(30,30,stabilized:true), "air-launch-wide" or "air-wide"=>new Lens(46,46,stabilized:true),
            "air-maneuver"=>new Lens(34,34,stabilized:true),
            "air-landing"=>new Lens(30,30,stabilized:true), "air-evasion"=>new Lens(44,44,stabilized:true),
            "air-impact-target"=>new Lens(42,42,stabilized:true), "air-impact-flyby"=>new Lens(16,16,stabilized:true),
            "air-mount-under"=>new Lens(82,82,stabilized:true), "air-mount-aft" or "air-mount-tail-fwd" or "air-mount-cockpit"=>new Lens(78,78,stabilized:true),
            "overhead"=>new Lens(40,44,2,7), "underside"=>new Lens(36,36),
            "hull-close"=>new Lens(42,25,.8f,5), "deck-rake"=>new Lens(28,28),
            "wake"=>new Lens(46,66,1,8), "wide"=>new Lens(60,60), "pair"=>new Lens(58,58),
            "refuel-quarter"=>new Lens(32,32,stabilized:true),"refuel-aft"=>new Lens(39,39,stabilized:true),
            "backlit"=>new Lens(29,29),"sub-silhouette"=>new Lens(48,48),"sub-launch"=>new Lens(42,42),
            "sub-bow"=>new Lens(44,44),"sub-stern"=>new Lens(42,42),"sub-quarter"=>new Lens(52,52),"wreck"=>new Lens(38,38),
            "launch-close"=>new Lens(44,44),"launch-quarter"=>new Lens(39,39),"weapon-lookback"=>new Lens(37,37,stabilized:true),"helo-lift"=>new Lens(22,22,stabilized:true),
            "firing-quarter"=>new Lens(22,22,stabilized:true),"release-oblique"=>new Lens(32,32),"bomb-glide"=>new Lens(46,46,stabilized:true),"outcome-wide"=>new Lens(46,46),
            "bow"=>new Lens(50,35,1,7),
            "fly-by"=>new Lens(TelephotoFov,TelephotoFov,stabilized:true), "pass"=>new Lens(TelephotoFov,TelephotoFov),
            "sail-by"=>new Lens(48,58,.5f,Clamp(passSeconds-.5f,2,16)),
            "tracking"=>new Lens(34,34), "trail"=>new Lens(38,46,2,7), "weapon-profile"=>new Lens(36,36),
            "weapon-chase-tele"=>new Lens(TelephotoFov,TelephotoFov,stabilized:true), "weapon-chase"=>new Lens(ActionChaseFov,ActionChaseFov,stabilized:true), "weapon-ride"=>new Lens(34,34,stabilized:true), "weapon-pass"=>new Lens(42,32,2,5),
            "weapon-chase-reveal"=>new Lens(TelephotoFov,ActionChaseFov,.8f,2,stabilized:true),
            "torpedo-chase"=>new Lens(46,46,stabilized:true),"torpedo-profile"=>new Lens(40,40,stabilized:true),
            "departure-right"=>new Lens(28,28,stabilized:true), "departure-quarter" or "landing-deck"=>new Lens(TelephotoFov,TelephotoFov,stabilized:true), "approach-left"=>new Lens(18,18,stabilized:true),
            "launch-wide"=>new Lens(53,61,.5f,4), "push"=>new Lens(52,34,1,7),
            "aftermath"=>new Lens(48,58,2,7), "waterline"=>new Lens(42,42), _=>new Lens(46,46)
        };
        public float At(float t){if(t<=delay||start==end)return start;if(t>=delay+duration)return end;
            return (float)(Math.Atan(1/(from+(to-from)*Ease((t-delay)/duration)))*360/Math.PI);}
    }

    public static float PanStep(float errorDegrees,float dt,float response,float speed){
        float step=errorDegrees*(1-(float)Math.Exp(-dt/response));return Clamp(step,-speed*dt,speed*dt);
    }

    // Keep apparent shake near its 40-degree screen displacement as the lens zooms in.
    public static float ShakeGain(float verticalFov)=>verticalFov>=40?1f:
        (float)(Math.Tan(Math.Max(0,verticalFov)*Math.PI/360)/Math.Tan(40*Math.PI/360));

}
