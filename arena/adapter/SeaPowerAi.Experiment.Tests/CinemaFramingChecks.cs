using System;
using SeaPowerAi.Adapter.Core;

namespace SeaPowerAi.Experiment.Tests;

internal static class CinemaFramingChecks
{
    internal static void Run()
    {
        static void Check(bool test,string reason){if(!test)throw new Exception(reason);}
        var selection=new CinemaSelectionIdle();
        Check(selection.CanFollow(100),"The panel can follow the first shot without a manual selection");
        selection.RecordSelection(100);
        Check(!selection.CanFollow(129.999)&&selection.CanFollow(130),"A player's selection overrides the panel for 30 wall seconds");
        selection.RecordSelection(128);
        Check(!selection.CanFollow(130)&&selection.CanFollow(158),"Reselecting extends the override from the last input");
        selection.Reset();
        Check(selection.CanFollow(131),"A new camera session does not inherit the selection override");
        var slots=new string?[64];
        int Pick(int next,string? following=null,string? planted=null,bool strike=false)=>CinemaOutcomeHold.StandbySlot(slots,next,following,planted,
            static id=>id!="spent",static id=>id.StartsWith("torpedo",StringComparison.Ordinal),strike);
        slots[Pick(62,strike:true)]="torpedo-1";slots[Pick(63,strike:true)]="torpedo-2";slots[Pick(0)]="missile";
        Check(slots[62]=="torpedo-1"&&slots[63]=="torpedo-2"&&slots[0]=="missile","A later launch preserves both long-running torpedoes across ring wrap");
        Array.Fill(slots,"torpedo");slots[0]="following";slots[1]="planted";
        Check(Pick(0,slots[0],slots[1])==-1&&Pick(0,slots[0],slots[1],true)==2,"A full ring protects the camera slots and reserves live strikes against defensive launches");
        slots[4]="missile";slots[5]="spent";
        Check(Pick(2)==5,"Reuse an expired slot before evicting a live missile");
        slots[5]="torpedo";Check(Pick(2,strike:true)==4,"Evict a defensive missile before a strike when the ring is full");
        var tail=new CinemaOutcomeHold();tail.Start(120,false);Check(tail.Advance(.4f,30)&&tail.Advance(.3f,45),"Witness the crossing, including a round that passes without a hit");
        Check(tail.Advance(3f,80)&&!tail.Advance(.3f,120),"Hold more than three spectator seconds after the pass");
        tail.Start(150,false);tail.Advance(.9f,100);tail.End();tail.End();Check(tail.Advance(3,0)&&!tail.Advance(.3f,0),"Destruction starts one aftermath, not a timer from detachment");
        tail.Start(150,false);Check(!tail.Advance(3,149),"An encounter that doesn't develop cannot pin the camera");
        Check(CinemaOutcomeHold.Near(93,20,.8f)&&!CinemaOutcomeHold.ClosingWithin(93,20,.8f)&&!CinemaOutcomeHold.ClosingWithin(93,20,2.4f),"The old floor would plant a slow torpedo more than four seconds too early");
        Check(CinemaOutcomeHold.ClosingWithin(93,20,7.5f)&&CinemaOutcomeHold.ClosingWithin(15,20,.8f)&&!CinemaOutcomeHold.ClosingWithin(15,-20,.8f),"Acquire on final approach, then plant only when the exact round is still closing");
        Check(!CinemaOutcomeHold.Near(480,380,.8f)&&CinemaOutcomeHold.GroundCrossingWithin(480,246,350,.8f)&&
            !CinemaOutcomeHold.GroundCrossingWithin(480,300,350,.8f)&&!CinemaOutcomeHold.GroundCrossingWithin(3000,246,350,.8f)&&
            !CinemaOutcomeHold.GroundCrossingWithin(480,246,-350,.8f)&&!CinemaOutcomeHold.GroundCrossingWithin(480,float.NaN,350,.8f),
            "A diving ground strike brakes for the terrain crossing even when the object centre is farther away; a far, climbing or unknown strike does not");
        Check(CinemaOutcomeHold.Passed(85,70)&&!CinemaOutcomeHold.Passed(72,70),"A miss outside the planting window can still end the chase once the round pulls away");
        foreach(var (requested,pivot,floor,ceiling) in new[]{(13f,-2f,-90f,-.45f),(-24f,-48f,-50f,-.45f),(3f,-8f,2f,float.PositiveInfinity)}){
            float pitch=CinemaFraming.WaterEyePitch(requested,42,61,pivot,floor,ceiling);
            foreach(float arm in new[]{42f,50f,61f}){
                double eye=pivot+arm*Math.Sin(pitch*Math.PI/180);
                Check(eye>=floor-.00001&&eye<=ceiling+.00001,"Submarine and torpedo eyes stay on the selected side of the waterline as native Follow changes range");}
        }
        Check(CinemaFraming.TryUnderwaterHeight(.1f,-2,.45f,out float torpedoEye)&&torpedoEye==-.45f&&
            !CinemaFraming.TryUnderwaterHeight(.1f,-.5f,.45f,out _),"A shallow torpedo outcome stays below water or declines a station with no usable water column");
        var torpedo=CinemaFraming.Lens.For("torpedo-chase");
        Check(torpedo.At(0)==46&&torpedo.At(12)==46,"The underwater chase holds its wide lens through the ending");
        var reveal=CinemaFraming.Lens.For("weapon-chase-reveal");
        Check(reveal.At(.8f)==10&&reveal.At(1.8f)>10&&reveal.At(1.8f)<32&&reveal.At(2.8f)==32&&reveal.At(12)==32,"Open the locked missile's lens once, before the impact hold");
        foreach(float duration in new[]{CinemaFraming.BrakeSeconds,.08f}){
            float Travel(float fraction)=>CinemaFraming.BrakeTravel(fraction*duration,duration);
            Check(Travel(0)==0&&Math.Abs(Travel(.01f)/(.01f*duration)-1)<.001f,"Detachment starts at the outgoing camera velocity");
            Check(Travel(1)==duration*.5f&&Travel(2)==Travel(1)&&Travel(1)-Travel(.99f)<.00001f,"The camera comes to rest without overshoot, including a shortened coast");
        }
        Check(CinemaFraming.InsideHeldView(34,20,100,32,16/9f)&&!CinemaFraming.InsideHeldView(34,20,100,10,16/9f),"Check both subjects against the rendered lens before holding the picture");
        Check(!CinemaFraming.InsideHeldView(42,0,100,32,16/9f)&&!CinemaFraming.InsideHeldView(0,0,-1,32,16/9f),"Reject subjects at the edge or behind the held camera");
        Check(CinemaFraming.Pass(false,20,1,1,out var ship)&&ship.Ahead>0&&ship.Across>0&&ship.LookAhead>0,"A ship sails past a camera placed ahead on one side, with room in the direction of travel");
        Check(CinemaFraming.Pass(true,350,1,1,out var air)&&air.Ahead>ship.Ahead&&air.Across>ship.Across&&air.LookAhead==0,"Place the aircraft tripod farther out and let native Flyby center the aircraft");
        Check(CinemaFraming.Pass(true,350,1,-1,out var port)&&port.Across==-air.Across&&port.Ahead==air.Ahead,"Mirrored passes preserve their timing");
        Check(CinemaFraming.Pass(false,20,5,1,out var compressed)&&compressed.Ahead>ship.Ahead,"Scale placement by wall-clock travel, not just simulation velocity");
        Check(!CinemaFraming.Pass(false,1,1,1,out _)&&!CinemaFraming.Pass(true,750,50,1,out _)&&!CinemaFraming.Pass(true,float.NaN,1,1,out _),"Reject slow, unframeable and invalid passes");
        var cut=CinemaFraming.Chase(0,1);var end=CinemaFraming.Chase(11,1);var other=CinemaFraming.Chase(4,-1);
        Check(cut.Yaw>20&&end.Yaw>cut.Yaw&&end.Distance>cut.Distance&&end.Pitch>cut.Pitch&&other.Yaw<0,"Chase moves out from the rear quarter and mirrors side");
        Check(CinemaFraming.Chase(-1,1)==cut&&CinemaFraming.Chase(30,1)==end,"Time is clamped at both ends of a chase");
        var bow=CinemaFraming.Tracking("bow",10,1);var wake=CinemaFraming.Tracking("wake",10,-1);
        foreach(float t in new[]{0f,4f,12f,30f}){
            var high=CinemaFraming.Tracking("overhead",t,1);var low=CinemaFraming.Tracking("underside",t,-1);
            Check(high.Pitch>=70&&high.Pitch<80&&low.Pitch<=-70&&low.Pitch>-80,"Steep tracking frames remain off the vertical singularity and within stock pitch limits");
        }
        foreach(var move in new[]{"overhead","underside"})foreach(var side in new[]{-1,1})for(int take=0;take<4;take++){
            const float entry=224.05f;var cutYaw=entry+CinemaFraming.Tracking(move,0,side,take).Yaw;
            for(int i=0;i<1200;i++){float t=i/20f,current=(entry+5*t)%360;var pose=CinemaFraming.Tracking(move,CinemaFraming.MotionTime(t),side,take);
                var yaw=CinemaFraming.Bearing(move,entry,current)+pose.Yaw;var pan=CinemaFraming.ScreenPan(move,t,side,take);
                Check(yaw==cutYaw&&pan.Cant==0&&Math.Abs(pan.X)<.03&&Math.Abs(pan.Along)<.065,"Steep shots retain their cut bearing and only a small optical pan through a turn and heading wrap");}}
        Check(CinemaFraming.Bearing("trail",224,119)==119,"Rear-quarter chase still tracks the live course");
        Check(CinemaFraming.UnderClear(false,150,80,50)&&!CinemaFraming.UnderClear(false,150,52,50)&&!CinemaFraming.UnderClear(false,20,-2,-500),"Aircraft underside needs both terrain and sea clearance at the eye");
        Check(CinemaFraming.UnderClear(true,-25,-150,-700)&&!CinemaFraming.UnderClear(true,-25,-150,-145)&&!CinemaFraming.UnderClear(true,-25,-150,float.NaN),"Accept deep water, not a shallow or unknown seabed");
        var hull=CinemaFraming.ShipDetail(false,0,1);var deck=CinemaFraming.ShipDetail(true,0,-1);var finish=CinemaFraming.ShipDetail(true,20,-1);
        Check(hull.Across<-.54f&&deck.Across>.54f&&deck.Height>3*hull.Height,"Plant outside the hull on the requested side at distinct elevations");
        Check(deck.Across==finish.Across&&deck.Ahead==finish.Ahead&&deck.LookAhead>0&&finish.LookAhead<0,"The deck camera stays put as its aim travels from fore to aft");
        var subStart=CinemaFraming.SubLaunch(0,1,0);var subEnd=CinemaFraming.SubLaunch(6,1,0);var subMirror=CinemaFraming.SubLaunch(0,-1,0);
        Check(subStart.Ahead>.5f&&subStart.Across<-.5f&&subMirror.Across==-subStart.Across&&subStart.LookAhead>.2f&&subEnd.LookAhead>subStart.LookAhead&&
            CinemaFraming.Lens.For("sub-launch").At(0)==42&&CinemaFraming.Lens.For("sub-launch").At(10)==42,
            "Submarine bow launch plants a front-quarter Free camera ahead of the bow with forward lead");
        var subWide=CinemaFraming.SubWideEye(1);var subWideMirror=CinemaFraming.SubWideEye(-1);
        Check(subWide.Yaw>110&&subWideMirror.Yaw==-subWide.Yaw&&subWide.Distance<=CinemaFraming.SubmergedRangeLengths,
            "Submarine wide eye frames the front quarter within underwater range");
        Check(CinemaFraming.CanPlantDetail(126,20)&&CinemaFraming.CanPlantDetail(40,0)&&!CinemaFraming.CanPlantDetail(40,100)&&!CinemaFraming.CanPlantDetail(float.NaN,4),"Allow a stationary close-up, reject unknown hull dimensions and unframeable travel");
        var closeLaunch=CinemaFraming.LaunchDetail(false,0,1);var quarterLaunch=CinemaFraming.LaunchDetail(true,0,1);
        Check(quarterLaunch.Across>closeLaunch.Across&&quarterLaunch.HullMix>closeLaunch.HullMix&&quarterLaunch.Rise>closeLaunch.Rise,"A medium launcher view makes room for the hull and the plume");
        var bombStart=CinemaFraming.Tracking("bomb-glide",0,1);var bombEnd=CinemaFraming.Tracking("bomb-glide",40,1);
        Check(bombStart==bombEnd&&bombStart.Distance>2&&CinemaFraming.HoldsBearing("bomb-glide")&&CinemaFraming.Lens.For("bomb-glide").At(40)==46,"Follow one bomb at a fixed, aircraft-sized stand-off without chasing its tumble");
        foreach(var move in new[]{"air-portrait","air-release"}){
            var pose=CinemaFraming.Tracking(move,0,1,1);var lens=CinemaFraming.Lens.For(move);
            Check(CinemaFraming.UsesSubjectLength(move)&&pose.Distance<3&&pose.Pitch>0&&lens.At(0)==lens.At(12)&&lens.Stabilized,"A stabilized close aircraft shot is scaled to its airframe and keeps one lens");}
        foreach(var move in new[]{"air-evasion","air-wide"}){
            var lens=CinemaFraming.Lens.For(move);
            for(int take=0;take<CinemaFraming.MotionVariants;take++){
                var pose=CinemaFraming.Tracking(move,0,1,take);
                double width=2*pose.Distance*Math.Tan(lens.At(0)*Math.PI/360)*16/9;
                Check(CinemaFraming.UsesSubjectLength(move)&&pose.Distance>=5&&pose.Pitch>=9&&width>=7.5&&lens.At(0)==lens.At(12)&&lens.Stabilized,
                    "Wider air combat views keep a fixed lens above the subject with room for surrounding action");}}
        for(int take=0;take<CinemaFraming.MotionVariants;take++){
            var under=CinemaFraming.AirMount("air-mount-under",1,take);var mirror=CinemaFraming.AirMount("air-mount-under",-1,take);
            var underLens=CinemaFraming.Lens.For("air-mount-under");
            Check(under.X==-mirror.X&&under.Y==mirror.Y&&under.Y<-.26f&&under.Z<-.5f&&under.X<.10f&&under.Pitch>=14&&
                under.Yaw<0&&under.Yaw==-mirror.Yaw&&underLens.Stabilized&&underLens.At(0)==82&&underLens.At(12)==82,
                "The mirrored underwing view keeps its fixed wide lens below and behind the aircraft");
            var aft=CinemaFraming.AirMount("air-mount-aft",1,take);var aftLens=CinemaFraming.Lens.For("air-mount-aft");
            Check(aft==CinemaFraming.AirMount("air-mount-aft",-1,take)&&aft.X==0&&aft.Y>=.36f&&aft.Z>.2f&&aft.Yaw==180&&
                aft.Pitch>=10&&aft.Pitch<=16&&aftLens.Stabilized&&aftLens.At(0)==78&&aftLens.At(12)==78,
                "The look-back keeps a centered dorsal station and a fixed 78-degree lens");
        }
        foreach(int take in new[]{0,1,2,3}){
            var cockpit=CinemaFraming.AirMount("air-mount-cockpit",1,take);var mirror=CinemaFraming.AirMount("air-mount-cockpit",-1,take);
            var lens=CinemaFraming.Lens.For("air-mount-cockpit");
            Check(CinemaFraming.IsAirMount("air-mount-cockpit")&&cockpit.Y>.5f&&cockpit.Z>.6f&&cockpit.X==-mirror.X&&cockpit.Yaw+mirror.Yaw==360&&
                cockpit.Pitch>=45&&cockpit.Pitch<55&&lens.Stabilized&&lens.At(0)==78&&lens.At(7)==78,"Cockpit insert uses a wide fixed look back from ahead of and above the nose");}
        foreach(var move in new[]{"departure-right","air-landing"})for(int take=0;take<CinemaFraming.MotionVariants;take++)foreach(int side in new[]{-1,1}){
            var pose=CinemaFraming.Tracking(move,0,side,take);var pan=CinemaFraming.ScreenPan(move,0,side,take);var lens=CinemaFraming.Lens.For(move);
            var tangent=Math.Tan(lens.At(0)*Math.PI/360);
            double horizon=.5+Math.Tan(pose.Pitch*Math.PI/180+Math.Atan(2*pan.Y*tangent))/(2*tangent);
            double rise=pose.Distance*Math.Sin(pose.Pitch*Math.PI/180);
            Check(pose.Yaw*side>0&&Math.Abs(pose.Yaw)<8&&pose.Distance<2.5&&pan.Cant==0&&pan.Along==0&&lens.Stabilized&&lens.At(0)==lens.At(10),
                "Takeoff and landing are close aft views with a fixed, level lens");
            Check(rise>.13&&rise<.18&&horizon>.55&&horizon<.72&&pose==CinemaFraming.Tracking(move,10,side,take),
                "A fixed eye slightly above the pivot keeps the horizon in frame through takeoff and landing");}
        var centred=CinemaFraming.Tracking("air-portrait",0,1,0);var broadside=CinemaFraming.Tracking("air-portrait",0,1,1);
        var portraitRear=CinemaFraming.Tracking("air-portrait",0,1,2);var front=CinemaFraming.Tracking("air-portrait",0,1,3);
        Check(centred.Yaw<8&&centred.Pitch<4&&broadside.Yaw>75&&broadside.Yaw<95&&broadside.Pitch<5&&portraitRear.Yaw>25&&portraitRear.Yaw<55&&portraitRear.Pitch>centred.Pitch&&front.Yaw>115&&front.Pitch>15,
            "Close portraits alternate between low centered, shallow side, rear quarter and higher front quarter");
        foreach(int take in new[]{0,1,2,3}){
            var start=CinemaFraming.Tracking("firing-quarter",0,1,take);var mid=CinemaFraming.Tracking("firing-quarter",2,1,take);
            var lens=CinemaFraming.Lens.For("firing-quarter");double frameWidth=2*start.Distance*Math.Tan(lens.At(0)*Math.PI/360)*16/9;
            Check(1/frameWidth>.40&&lens.At(0)==lens.At(7)&&lens.Stabilized&&start!=mid&&Math.Abs(mid.Yaw-start.Yaw)<2.2&&Math.Abs(mid.Pitch-start.Pitch)<=.91,
                "Firing Quarter keeps a larger silhouette and a fixed lens while the rear station sways gently");}
        Check(CinemaFraming.FiringKeyWeight(.75f)==1&&CinemaFraming.FiringKeyWeight(2)>CinemaFraming.FiringKeyWeight(4)&&CinemaFraming.FiringKeyWeight(5.25f)==0,
            "The opening firing key holds briefly, then settles without a target reframe");
        foreach(int take in new[]{0,1,2,3}){
            var medium=CinemaFraming.Tracking("air-profile",0,1,take);var wideRelease=CinemaFraming.Tracking("air-launch-wide",0,1,take);
            double Width(string move,float distance)=>2*distance*Math.Tan(CinemaFraming.Lens.For(move).At(0)*Math.PI/360)*16/9;
            Check(medium.Yaw>=80&&medium.Yaw<=98&&1/Width("air-launch-wide",wideRelease.Distance)>.16&&1/Width("air-profile",medium.Distance)>.30&&Width("air-launch-wide",wideRelease.Distance)>Width("air-profile",medium.Distance)*1.7,
                "A shallow broadside keeps the whole aircraft readable; the wide release leaves substantially more room");
            var chase=CinemaFraming.AirMount("air-maneuver",1,take);var mirrored=CinemaFraming.AirMount("air-maneuver",-1,take);
            double offAxis=Math.Atan2(chase.X,-chase.Z)+chase.Yaw*Math.PI/180;
            Check(CinemaFraming.UsesAirframePose("air-maneuver")&&!CinemaFraming.IsAirMount("air-maneuver")&&chase.X==-mirrored.X&&chase.Yaw==-mirrored.Yaw&&offAxis>.11&&offAxis<.17,
                "The attitude-locked chase holds one mirrored rear station with the nose visibly off centre");}
        Check(CinemaFraming.EvasionLead(0)>0&&CinemaFraming.EvasionLead(2.5f)==0,"An initial observed threat bias eases out instead of chasing the threat");
        CinemaGroupFraming.Hull Ship(float x,float z,float length=126)=>new CinemaGroupFraming.Hull(new CinemaGroupFraming.Point(x,0,z),0,length);
        var trio=new[]{Ship(0,0,156),Ship(-275,-350),Ship(310,-380)};
        Check(CinemaGroupFraming.TryFrame(trio,3,CinemaGroupFraming.Style.Ships,16/9f,1,3,out var groupShot)&&groupShot.Count==3&&groupShot.Eye.Y>30,"A close formation can fit three readable silhouettes at an elevated quarter");
        foreach(var member in trio)Check(CinemaGroupFraming.StillFramed(member,groupShot.Eye,groupShot.Aim,CinemaGroupFraming.Style.Ships,16/9f),"Each selected hull stays inside the formation frame");
        var column=new[]{Ship(0,0,250),Ship(90,-2943),Ship(150,-5750)};
        Check(CinemaGroupFraming.TryFrame(column,3,CinemaGroupFraming.Style.ShipLine,16/9f,1,1,out var lineShot)&&lineShot.Count==2&&lineShot.Eye.Y<groupShot.Eye.Y&&lineShot.Eye.Z>0,"The long lens looks from the leader's end of an aligned column");
        var convoy=new[]{Ship(0,0),Ship(-70,-2946)};
        foreach(int side in new[]{-1,1})for(int take=0;take<4;take++){
            Check(CinemaGroupFraming.TryFrame(convoy,2,CinemaGroupFraming.Style.ShipLine,16/9f,side,take,out var view)&&
                view.Eye.Z>0&&view.Eye.Y>=8&&view.Eye.Z<4*convoy[0].Length,
                "A long column keeps the lead bow close above the waterline");
            foreach(var member in convoy)Check(CinemaGroupFraming.StillFramed(member,view.Eye,view.Aim,CinemaGroupFraming.Style.ShipLine,16/9f),"Column silhouettes fit at acquisition");
            var nose=CinemaFraming.Tracking("carrier-bow",16,side,take);var stern=CinemaFraming.Tracking("carrier-stern",16,side,take);
            Check(side*nose.Yaw>178&&side*stern.Yaw<25&&stern.Pitch>nose.Pitch&&nose.Pitch>0&&
                CinemaFraming.UsesSubjectLength("carrier-bow")&&CinemaFraming.UsesSubjectLength("carrier-stern")&&
                CinemaFraming.Lens.For("carrier-bow").At(16)<CinemaFraming.Lens.For("carrier-stern").At(16),
                "Carrier portraits alternate a low head-on lens and a wider elevated aft quarter");
        }
        Check(CinemaGroupFraming.TryFrame(new[]{Ship(0,0),Ship(400,-1500)},2,CinemaGroupFraming.Style.Ships,16/9f,1,2,out var diagonal)&&
            CinemaGroupFraming.Point.Distance(diagonal.Eye,default)<400,"A diagonal pair composes in depth instead of opposite corners");
        Check(!CinemaGroupFraming.TryFrame(new[]{Ship(0,0),Ship(8000,-9000)},2,CinemaGroupFraming.Style.Ships,16/9f,1,0,out _),"Do not widen to fit scattered ships that would turn into specks");
        CinemaGroupFraming.Hull Jet(float x,float y,float z)=>new CinemaGroupFraming.Hull(new CinemaGroupFraming.Point(x,y,z),0,17,true);
        var echelon=new[]{Jet(0,0,0),Jet(186,-5,-92),Jet(371,-10,-187)};
        Check(CinemaGroupFraming.TryFrame(echelon,3,CinemaGroupFraming.Style.Flight,16/9f,1,1,out var flightShot)&&flightShot.Count==3&&flightShot.Eye.X<0,"Use a distant lead-quarter station for a readable loose echelon");
        foreach(var jet in echelon)Check(CinemaGroupFraming.StillFramed(jet,flightShot.Eye,flightShot.Aim,CinemaGroupFraming.Style.Flight,16/9f),"The telephoto frame contains every chosen aircraft");
        var seaSkim=new[]{Jet(0,0,0),Jet(186,0,-92),Jet(371,0,-187)};
        Check(CinemaGroupFraming.TryFrame(seaSkim,3,CinemaGroupFraming.Style.Flight,16/9f,1,0,out var lowFlight,-3f)&&lowFlight.Count==3&&lowFlight.Eye.Y>=-3f,"A sea-skimming flight selects an elevated station above the water floor instead of failing");
        var bombers=new[]{new CinemaGroupFraming.Hull(new CinemaGroupFraming.Point(0,0,0),0,48.5f,true,56.4f),new CinemaGroupFraming.Hull(new CinemaGroupFraming.Point(320,-12,-280),0,48.5f,true,56.4f)};
        var fighterProxy=new[]{Jet(0,0,0),Jet(320,-12,-280)};
        Check(CinemaGroupFraming.TryFrame(fighterProxy,2,CinemaGroupFraming.Style.Flight,16/9f,1,1,out var smallShot),"Fighter-sized proxy frames closer");
        Check(CinemaGroupFraming.TryFrame(bombers,2,CinemaGroupFraming.Style.Flight,16/9f,1,1,out var bomberShot)&&bomberShot.Count==2&&
            CinemaGroupFraming.Point.Distance(bomberShot.Eye,bomberShot.Aim)>CinemaGroupFraming.Point.Distance(smallShot.Eye,smallShot.Aim)*1.4f,
            "Heavy wide-span bombers back out substantially farther than a 17m fighter proxy");
        foreach(var bomber in bombers)Check(CinemaGroupFraming.StillFramed(bomber,bomberShot.Eye,bomberShot.Aim,CinemaGroupFraming.Style.Flight,16/9f),"Both heavy bombers stay inside the telephoto frame without nose, tail or wingtip clipping");
        for(int take=0;take<4;take++){
            var start=CinemaFraming.FlightQuarterSway(0,take);
            Check(start==(0f,0f),"The optical sway eases in from the composed frame");
            var before=CinemaFraming.FlightQuarterSway(77.99f,take);
            var after=CinemaFraming.FlightQuarterSway(CinemaFraming.MotionTime(78),take);
            Check(Math.Abs(before.Yaw-after.Yaw)<.002f&&Math.Abs(before.Pitch-after.Pitch)<.002f,"The flight-quarter sway does not snap across the motion clock wrap");
            float minYaw=0,maxYaw=0,minPitch=0,maxPitch=0;
            for(int i=0;i<480;i++){
                var sample=CinemaFraming.FlightQuarterSway(i*.1f,take);
                minYaw=Math.Min(minYaw,sample.Yaw);maxYaw=Math.Max(maxYaw,sample.Yaw);
                minPitch=Math.Min(minPitch,sample.Pitch);maxPitch=Math.Max(maxPitch,sample.Pitch);}
            Check(minYaw<-.08f&&maxYaw>.08f&&minYaw>=-.221f&&maxYaw<=.221f&&minPitch<-.05f&&maxPitch>.05f&&minPitch>=-.121f&&maxPitch<=.121f,
                "Both axes reverse within a subtle sub-degree range");
        }
        Check(bow.Pitch<5&&wake.Pitch>35&&bow.Distance<wake.Distance,"Bow and wake show different elevations and scales");
        for(int take=0;take<4;take++){
            var sun=CinemaFraming.Tracking("backlit",0,1,take);Check(sun.Yaw>=25&&sun.Yaw<=50&&sun.Pitch>0,"Frame across the low sun with the horizon visible");
            Check(CinemaFraming.BacklitEye(sun.Pitch,100,9,out var pitch)&&100*Math.Sin(pitch*Math.PI/180)>=8.9999&&pitch<=7,"Raise the native camera eye above the crest");
            Check(!CinemaFraming.BacklitEye(sun.Pitch,40,9,out _),"Fall back instead of tilting the horizon out of shot at short native arm lengths");
            var deckLift=CinemaFraming.Tracking("helo-lift",0,1,take);Check(deckLift.Yaw>145&&deckLift.Pitch>0&&deckLift.Distance>3,"Keep rotor span and the deck in an aft-facing flight-deck shot");
        }
        var profile=CinemaFraming.Tracking("weapon-profile",5,-1);Check(Math.Abs(profile.Yaw)>65&&profile.Distance>end.Distance,"See the weapon from the side with space behind it");
        var passIn=CinemaFraming.Tracking("weapon-pass",0,1);var passOut=CinemaFraming.Tracking("weapon-pass",10,1);
        Check(passIn.Yaw>90&&passOut.Yaw<20&&passOut.Distance>0,"Locked subject stays framed through a moving pass that finishes astern");
        Check(CinemaFraming.WeaponPitch(5,40)<0&&CinemaFraming.WeaponPitch(5,-40)>40,"Chase tracks climb and descent rather than the horizontal heading alone");
        foreach(var m in new[]{"weapon-chase-tele","weapon-pass"}){var vibration=CinemaFraming.LockBuffet(m,3.7f);Check(vibration!=default&&Math.Abs(vibration.X)<.004&&Math.Abs(vibration.Y)<.004,"Lock shot vibration is nonzero and bounded in screen space");}
        foreach(int side in new[]{-1,1})for(int i=0;i<=90;i++){var rear=CinemaFraming.Tracking("weapon-chase-tele",i/5f,side);
            double projectedBody=Math.Sin(Math.Abs(rear.Yaw)*Math.PI/180)/(2*rear.Distance*Math.Tan(5*Math.PI/180));
            Check(side*rear.Yaw>=15&&side*rear.Yaw<30&&projectedBody>.45&&projectedBody<.80,"Telephoto holds one rear quarter and shows a readable lengthwise silhouette at 10 degrees");}
        Check(CinemaFraming.Tracking("weapon-chase",0,1).Distance<1.5f,"Tighten the wide shot's pivot distance without changing its lens");
        var actionLens=CinemaFraming.Lens.For("weapon-chase");
        for(int take=0;take<4;take++)foreach(int side in new[]{-1,1})foreach(float aspect in new[]{4/3f,16/9f,21/9f})foreach(float climb in new[]{-40f,0f,50f}){
            var start=CinemaFraming.ScreenPan("weapon-chase",0,side,take);var previous=start;double winding=0;
            for(int i=1;i<=2*CinemaFraming.MotionPeriod*20;i++){float t=CinemaFraming.MotionTime(i/20f);var p=CinemaFraming.ScreenPan("weapon-chase",t,side,take);
                double turn=previous.X*p.Y-previous.Y*p.X,step=Math.Sqrt(Math.Pow(p.X-previous.X,2)+Math.Pow(p.Y-previous.Y,2));
                Check(step>.0005&&step<.0015&&(winding==0||turn*winding>0),"The slow loop never stops, retraces or jumps, even at the bridge clock wrap");
                winding+=Math.Atan2(turn,previous.X*p.X+previous.Y*p.Y);previous=p;
                float sx=p.X*1.12f,sy=p.Y*1.12f;var eye=CinemaFraming.ChaseEye(sx,sy,aspect,climb);
                const double rad=Math.PI/180;double scale=2*Math.Tan(actionLens.At(t)*rad/2),x=-sx*aspect*scale,y=-sy*scale,tilt=eye.Pitch*rad,yaw=eye.Yaw*rad;
                double z=y*Math.Sin(tilt)+Math.Cos(tilt),forward=z*Math.Cos(yaw)-x*Math.Sin(yaw),right=z*Math.Sin(yaw)+x*Math.Cos(yaw),up=y*Math.Cos(tilt)-Math.Sin(tilt);
                Check(Math.Abs(right)<.00001&&forward>0&&Math.Abs(Math.Atan2(up,forward)/rad-climb)<.001&&Math.Abs(sx)<.24&&Math.Abs(sy)<.17,"Wide chase pan preserves course and climb inside the render pan limits");
                Check(actionLens.Stabilized&&actionLens.At(t)==32&&CinemaFraming.LockBuffet("weapon-chase",t)==default&&CinemaFraming.Lens.For("weapon-chase-tele").At(t)==10,"Two fixed lenses; no native or synthetic shake on the action shot");
                // Check the eye itself, at both requested and stock-clamped ranges. Give the
                // full loop enough lift over a wave and leave its motion intact near sea level.
                float low=CinemaFraming.ActionLowPitch(aspect,climb);
                foreach(float rise in new[]{-3f,1f,8f}){var clear=CinemaFraming.ClearMissileEye(eye.Pitch,low,4,7,rise);
                    Check(Math.Min(clear.Range*Math.Sin(clear.Pitch*rad),Math.Max(7,clear.Range)*Math.Sin(clear.Pitch*rad))>=rise-.00001,"Low missile camera clears the water throughout the loop");}
                var high=CinemaFraming.ClearMissileEye(eye.Pitch,low,4,7,-100);Check(high==(eye.Pitch,4f),"Water clearance leaves a high-altitude chase alone");
            }
            Check(Math.Abs(Math.Abs(winding)-4*Math.PI)<.001,"Every take makes two complete orbits");
        }
        foreach(var move in new[]{"departure-quarter","landing-deck"}){
            var start=CinemaFraming.Tracking(move,0,-1);var lens=CinemaFraming.Lens.For(move);
            Check(CinemaFraming.IsFollowComposition(move)&&CinemaFraming.UsesSubjectLength(move)&&start==
                (move=="departure-quarter"?(-20f,5f,9f):(-145f,4f,9f)),"The telephoto deck views use distinct starboard rear and bow quarters");
            foreach(var t in new[]{0,2,5,30,90}){
                var p=CinemaFraming.Tracking(move,t,-1);var pan=CinemaFraming.ScreenPan(move,t,-1,0);
                Check(lens.Stabilized&&lens.At(t)==CinemaFraming.TelephotoFov&&p==start&&CinemaFraming.Bearing(move,350,12)==350&&pan.Cant==0,"A heading wrap or long hold must not drive the deck-style lens, pivot or horizon");
                // Nearest edge of a 4:3 frame in airframe lengths, including the largest per-shot pan/range trims.
                Check(p.Distance*.975*Math.Tan(lens.At(t)*Math.PI/360)*4/3*(1-2*Math.Abs(pan.X)*1.12)>.75,"Leave room for a span of 1.5 airframe lengths at the fixed zoom");
            }
        }
        Check(CinemaFraming.Tracking("approach-left",7,1).Yaw>0&&CinemaFraming.Lens.For("approach-left").Stabilized,"The separate left-rear arrival remains available");
        var close=CinemaFraming.Lens.For("bow");var wide=CinemaFraming.Lens.For("wake");
        Check(close.At(0)>close.At(4)&&close.At(4)>close.At(10)&&close.At(10)==close.At(90),"Close on the bow once, then hold");
        Check(wide.At(0)<wide.At(4)&&wide.At(4)<wide.At(10)&&wide.At(10)==wide.At(90),"Let the wake open out and settle");
        Check(CinemaFraming.Lens.For("tracking").At(0)==CinemaFraming.Lens.For("tracking").At(9),"Tracking scale comes from the camera position");
        foreach(var move in new[]{"bow-escort","wingman"}){
            var lens=CinemaFraming.Lens.For(move);Check(lens.Stabilized&&lens.At(0)==(move=="bow-escort"?10:26)&&lens.At(0)==lens.At(30),"Riding platform holds its lens with all native shake suppressed");
            static (double Ahead,double Across,double Up) Eye((float Yaw,float Pitch,float Distance) p){double yaw=p.Yaw*Math.PI/180,pitch=p.Pitch*Math.PI/180,r=p.Distance*Math.Cos(pitch);
                return (-r*Math.Cos(yaw),-r*Math.Sin(yaw),p.Distance*Math.Sin(pitch));}
            var start=Eye(CinemaFraming.Tracking(move,0,1));var mid=Eye(CinemaFraming.Tracking(move,8,1));var endEye=Eye(CinemaFraming.Tracking(move,16,1));var mirror=Eye(CinemaFraming.Tracking(move,16,-1));
            Check((move=="bow-escort"?start.Ahead>2:start.Ahead< -2&&start.Ahead> -2.5)&&start.Across<0,"Forward bow and close aft wingman stations both start off-axis");
            Check(Math.Abs(start.Ahead-endEye.Ahead)<.00001&&endEye.Across<mid.Across&&mid.Across<start.Across&&start.Across-endEye.Across>(move=="bow-escort"?.8:.4),"Lateral parallax preserves fore/aft spacing");
            if(move=="wingman"){
                double frameWidth=2*CinemaFraming.Tracking(move,16,1).Distance*Math.Tan(lens.At(0)*Math.PI/360)*16/9;
                Check(.75/frameWidth>.34,"A full-span jet remains readable in the close rear-quarter chase at 16:9");}
            Check(Math.Abs(endEye.Across+mirror.Across)<.00001,"Slide is mirrored");
            for(int take=0;take<CinemaFraming.MotionVariants;take++){
                double lo=10,hi=-10,prev=0;var atSea=move=="bow-escort";
                for(int frame=0;frame<=90*30;frame++){float seconds=frame/30f;var eye=Eye(CinemaFraming.Tracking(move,CinemaFraming.MotionTime(seconds),1,take));
                    if(seconds>=30){lo=Math.Min(lo,eye.Up);hi=Math.Max(hi,eye.Up);}
                     Check(eye.Up>0&&(frame==0||Math.Abs(eye.Up-prev)*30<(atSea?.004:.014)),"Vertical travel is slow, including at the long-hold wrap");prev=eye.Up;}
                 Check(hi-lo>(atSea?.008:.055)&&hi-lo<=(atSea?.0121:.091),"Gentle heave continues on a long hold, measured in subject lengths");
            }
        }
        Check(CinemaFraming.Lens.For("fly-by").Stabilized&&!CinemaFraming.Lens.For("pass").Stabilized&&!CinemaFraming.Lens.For("tracking").Stabilized,
            "The planted tripod has no shake; stock passes and generic tracking are unchanged");
        foreach(string move in new[]{"trail","overhead","underside","waterline","pair","wake","tracking","bow","push","orbit","launch-wide","weapon-profile"}){
            var a=CinemaFraming.Tracking(move,30,1,1);var b=CinemaFraming.Tracking(move,38,1,1);var alternate=CinemaFraming.Tracking(move,38,1,3);
            Check(a.Pitch!=b.Pitch&&a.Distance!=b.Distance&&alternate!=b,"Following shots continue gently in elevation and position with deterministic take variation");}
        foreach(string move in new[]{"wingman","bow-escort","tracking","trail","pair","waterline","overhead","weapon-profile","wide","pass","sail-by","deck-rake"})for(int take=0;take<4;take++){
            var first=CinemaFraming.ScreenPan(move,0,1,take);var panEnd=CinemaFraming.ScreenPan(move,22,1,take);
            float last=0;for(int i=0;i<=84*20;i++){var t=CinemaFraming.MotionTime(i/20f);var p=CinemaFraming.ScreenPan(move,t,1,take);float v=take<2?p.X:p.Along;
                Check(Math.Abs(p.X)<=.20&&p.Y<0&&p.Y>-.09&&Math.Abs(p.Cant)<=CinemaFraming.CantLimit(move),"Keep a little headroom and restrained cant at all points of the pan");
                Check(i==0||(take%2==0?v<=last+.00001:v>=last-.00001),"Pan traverses monotonically, without retracing");last=v;}
            var middle=CinemaFraming.ScreenPan(move,6+take,1,take);
            Check((take<2?first.X*panEnd.X:first.Along*panEnd.Along)<0&&Math.Abs(middle.Y-(first.Y+panEnd.Y)/2)>.002&&(CinemaFraming.HoldsBearing(move)||first.Cant!=panEnd.Cant)&&panEnd==CinemaFraming.ScreenPan(move,65,1,take),"Pan goes end to end on a shallow arc and holds the destination");}
        Check(CinemaFraming.PairDistance(1,4,2.15f)*Math.Sin(29*Math.PI/180)>4.5,"Paired shot includes a nearby partner and margin in the 58-degree vertical view cone");
        foreach(var move in new[]{"pass","fly-by"})foreach(var crossing in new[]{.5f,9f}){
            var lens=CinemaFraming.Lens.For(move,crossing);foreach(var t in new[]{0f,.2f,crossing,30f})
                Check(lens.At(t)==10,"Stock and planted flybys hold maximum telephoto from acquisition through departure");}
        Check(!CinemaFraming.ShortFinal(400,18,125)&&!CinemaFraming.ShortFinal(120,40,125)&&CinemaFraming.ShortFinal(160,11,125)&&!CinemaFraming.ShortFinal(0,0,125),"Trigger low on the last leg, not high, far away, or on the ground");
        Check(!CinemaFraming.ShortFinal(1,25,5,true)&&CinemaFraming.ShortFinal(2,6,5,true),"A vertical arrival waits for the final metres of descent");
        var gain=CinemaFraming.ShakeGain(10);Check(gain>.23f&&gain<.25f&&CinemaFraming.ShakeGain(66)==1,"Telephoto dampens shake; wide coverage does not amplify it");
        for(int take=0;take<4;take++)foreach(float t in new[]{0,2,5,12,30})
            Check(CinemaFraming.ScreenPan("fly-by",t,1,take)==default,"Leave the planted flyby's aim entirely to native tracking");
        // The widest apparent span is at closest approach on a level, straight run.
        foreach(var knots in new[]{40,350,750,900})foreach(var rate in new[]{1,2})foreach(var lengthM in new[]{15,60}){
            Check(CinemaFraming.Pass(true,knots,rate,1,out var pass,lengthM),"Admit a frameable test pass");
            var halfSpan=Math.Max(.009,lengthM*.5/1852);
            var visibleHalfWidth=pass.Across*(4/3.0)*Math.Tan(CinemaFraming.TelephotoFov*Math.PI/360);
            Check(halfSpan<visibleHalfWidth,$"The centered aircraft fits at closest approach on a 4:3 display ({knots} kn, {rate}x, length {lengthM}m)");
        }
        // Ship formations respect leader native Follow max zoom across all path takes (e.g. Nimitz + escort at 2.4 km).
        var carrierPair=new[]{Ship(0,0,333),Ship(540,2330,133)};
        Check(CinemaGroupFraming.TryFrame(carrierPair,2,CinemaGroupFraming.Style.Ships,16/9f,1,2,out var unbounded)&&
            CinemaGroupFraming.Point.Distance(unbounded.Eye,carrierPair[0].Centre)<1000f&&
            !CinemaGroupFraming.TryFrame(carrierPair,2,CinemaGroupFraming.Style.Ships,16/9f,1,2,out _,maxLeaderRange:300f),
            "A carrier stays prominent even with unrestricted zoom, and rejects an unreachable eye");
        foreach(int take in new[]{0,1,2,3}){
            Check(CinemaGroupFraming.TryFrame(carrierPair,2,CinemaGroupFraming.Style.Ships,16/9f,1,take,out var bounded,maxLeaderRange:3600f)&&
                CinemaGroupFraming.Point.Distance(bounded.Eye,carrierPair[0].Centre)<=3600.01f,
                $"Ship formation take {take} must pick a station within native Follow max range instead of failing");
        }
        // Mounted lookback near-clip clearance keeps dorsal spine and belly strictly beyond Camera.nearClipPlane.
        float aftClear=CinemaFraming.NearClipVerticalClearance(3.5f,78f,13f,true);
        float underClear=CinemaFraming.NearClipVerticalClearance(3.5f,82f,15f,false);
        Check(aftClear>3.5f&&aftClear<5.5f&&underClear>2.0f&&underClear<3.5f&&CinemaFraming.NearClipVerticalClearance(0,78f,13f,true)==0,
            "Near-clip vertical clearance scales with nearClip, lens FOV, and pitch for dorsal and underwing mounts");
        // Deep underwater torpedo chase pulls closer in murky water while shallow torpedoes stay unscaled.
        Check(CinemaFraming.Tracking("torpedo-chase",0,1).Distance<=1.7f&&CinemaFraming.TorpedoDepthScale(-20f)==1f&&
            CinemaFraming.TorpedoDepthScale(-140f)<.8f&&CinemaFraming.TorpedoDepthScale(-250f)>=.68f,
            "Torpedo chase stays close and tightens smoothly at deep underwater depths");
        // Submarine repertoire stays length-scaled, vertically centered underwater, continuously drifting, and depth-clamped.
        Check(CinemaFraming.SubmergedDepthScale(-30f)==1f&&CinemaFraming.SubmergedDepthScale(-150f)<.95f&&CinemaFraming.SubmergedDepthScale(-260f)==.82f,
            "Submarine underwater range eases gently in deep water without collapsing shallow framing");
        foreach(var move in new[]{"sub-bow","sub-stern","sub-quarter","sub-silhouette","torpedo-profile"}){
            Check(CinemaFraming.UsesSubjectLength(move)&&CinemaFraming.IsFollowComposition(move),$"{move} uses subject-length Follow framing");
            for(int take=0;take<CinemaFraming.MotionVariants;take++){
                var start=CinemaFraming.Tracking(move,0,1,take);var mid=CinemaFraming.Tracking(move,12,1,take);var late=CinemaFraming.Tracking(move,18,1,take);
                var pan=CinemaFraming.ScreenPan(move,8,1,take);
                Check(Math.Abs(pan.Y)<=.02f&&Math.Abs(pan.X)<=.09f,$"{move} stays vertically centered instead of dropping into bottom-edge sky headroom");
                if(move!="torpedo-profile")Check(mid.Yaw!=late.Yaw,$"{move} continues gently past 10s instead of freezing mid-hold");
            }
        }
        Check(CinemaFraming.Tracking("sub-bow",0,1,0).Yaw>130&&CinemaFraming.Tracking("sub-bow",0,1,0).Pitch<0&&
            CinemaFraming.Tracking("sub-stern",0,1,0).Yaw<30&&
            CinemaFraming.Tracking("sub-quarter",0,1,0).Pitch>15&&CinemaFraming.Tracking("sub-quarter",0,1,2).Pitch<0&&
            CinemaFraming.Lens.For("sub-quarter").At(0)>=50&&CinemaFraming.Lens.For("torpedo-profile").Stabilized,
            "Submarine angles span looming low bow, tight astern propeller, elevated/low full-hull quarters, and stabilized torpedo wake profile");
        // Single-shot air drop-release opens smoothly from a tight pylon view to an elevated upper-third frame that holds drop-and-ignite stores.
        var dropLens=CinemaFraming.Lens.For("air-drop-release");
        Check(CinemaFraming.IsAirFollow("air-drop-release")&&CinemaFraming.UsesSubjectLength("air-drop-release")&&
            dropLens.Stabilized&&dropLens.At(0)==34&&dropLens.At(3.5f)==50&&dropLens.At(12)==50,
            "Air drop-release eases once from a tight 34-degree release lens to 50 degrees and holds stabilized");
        for(int take=0;take<CinemaFraming.MotionVariants;take++){
            var start=CinemaFraming.Tracking("air-drop-release",0,1,take);var settled=CinemaFraming.Tracking("air-drop-release",3.5f,1,take);
            var panStart=CinemaFraming.ScreenPan("air-drop-release",0,1,take);var panEnd=CinemaFraming.ScreenPan("air-drop-release",3.5f,1,take);
            double widthEnd=2*settled.Distance*Math.Tan(dropLens.At(3.5f)*Math.PI/360)*16/9;
            Check(start.Pitch>=16&&settled.Pitch>=30&&settled.Pitch-start.Pitch<=15&&settled.Distance>start.Distance&&
                panStart.Y>=.12f&&panEnd.Y>=.28f&&2*panEnd.Y<=.62f&&1/widthEnd>.15,
                $"Air drop-release take {take} elevates and opens to frame dropping stores while keeping the aircraft readable");
        }
        // Air-target impact varieties: close air detach, ride-in, target quarter, forward tail GoPro, and planted wide impact flyby.
        Check(CinemaOutcomeHold.AirNear(220,1200,.22f)&&!CinemaOutcomeHold.AirNear(400,1200,.22f)&&CinemaOutcomeHold.AirNear(85,200,.22f),
            "Air-target missile crossings detach close (90-260 m) instead of a kilometre away");
        Check(CinemaFraming.IsWeaponChase("weapon-ride")&&CinemaFraming.UsesSubjectLength("weapon-ride")&&CinemaFraming.Lens.For("weapon-ride").At(0)==34,
            "Missile ride-in stays close and stabilized on the missile");
        Check(CinemaFraming.IsAirFollow("air-impact-target")&&CinemaFraming.HoldsBearing("air-impact-target")&&CinemaFraming.Lens.For("air-impact-target").At(0)==42,
            "Target-anchored impact view holds the initial threat corridor bearing on a stabilized 42-degree lens");
        var tailFwd=CinemaFraming.AirMount("air-mount-tail-fwd",1,0);var tailFwdMirror=CinemaFraming.AirMount("air-mount-tail-fwd",-1,0);
        Check(CinemaFraming.IsAirMount("air-mount-tail-fwd")&&tailFwd.Y>.38f&&tailFwd.Z<-.4f&&tailFwd.X==-tailFwdMirror.X&&tailFwd.Yaw==-tailFwdMirror.Yaw&&CinemaFraming.Lens.For("air-mount-tail-fwd").At(0)==78,
            "Forward tail GoPro perches above the aft spine looking forward with a mirrored wide lens");
        Check(CinemaFraming.ImpactFlyby(450,1,3.0f,1,out var impFly,17)&&impFly.Ahead>.2f&&impFly.Across>=.055f&&impFly.Across<=.095f&&
            CinemaFraming.Lens.For("air-impact-flyby").At(0)==16&&!CinemaFraming.ImpactFlyby(450,1,6.0f,1,out _,17),
            "Planted impact flyby uses a close abeam tripod inside the 1.4-4.8 s lead window");
        Console.WriteLine("Cinema framing checks passed: pass geometry and projected framing, bounded shake, lens pulls and subject-specific tracking (offline).");
    }
}
