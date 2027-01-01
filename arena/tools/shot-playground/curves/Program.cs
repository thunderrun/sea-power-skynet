using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using SeaPowerAi.Adapter.Core;

// Bake the pure production functions at build time. No copy of the lens/pivot curves in JS.
var moves="wide wake bow tracking trail orbit push waterline pair ship-formation ship-line flight-quarter refuel-quarter refuel-aft sub-silhouette sub-launch sub-bow sub-stern sub-quarter backlit wreck pass launch-wide launch-quarter launch-close firing-quarter release-oblique bomb-glide outcome-wide weapon-profile weapon-lookback helo-lift sail-by fly-by hull-close deck-rake overhead underside bow-escort carrier-bow carrier-stern wingman weapon-chase weapon-chase-tele weapon-chase-reveal weapon-ride torpedo-chase torpedo-profile weapon-pass departure-right departure-quarter approach-left landing-deck air-portrait air-release air-drop-release air-impact-target air-impact-flyby air-landing air-evasion air-mount-under air-mount-aft air-mount-tail-fwd air-profile air-launch-wide air-wide air-maneuver air-mount-cockpit aftermath".Split(' ');
var tracking=moves.Where(CinemaFraming.IsFollowComposition);
float[] Sample(Func<float,float> f)=>Enumerable.Range(0,151).Select(i=>MathF.Round(f(i*.2f),4)).ToArray();
var lenses=moves.ToDictionary(m=>m,m=>Sample(CinemaFraming.Lens.For(m).At));
var poses=tracking.ToDictionary(m=>m,m=>Enumerable.Range(0,CinemaFraming.MotionVariants).Select(take=>
    Enumerable.Range(0,5*(CinemaFraming.MotionLead+CinemaFraming.MotionPeriod)+1).Select(i=>{
        var p=CinemaFraming.Tracking(m,i*.2f,1,take);return new[]{MathF.Round(p.Yaw,4),MathF.Round(p.Pitch,4),MathF.Round(p.Distance,5)};}).ToArray()).ToArray());
var details=new[]{"hull-close","deck-rake"}.ToDictionary(m=>m,m=>{bool deck=m=="deck-rake";var p=CinemaFraming.ShipDetail(deck,0,1);
    return new {p.Ahead,p.Across,p.Height,p.LookHeight,aim=Sample(t=>CinemaFraming.ShipDetail(deck,t,1).LookAhead)};});
var launchDetails=moves.Where(CinemaFraming.IsLaunchDetail).ToDictionary(m=>m,m=>Enumerable.Range(0,CinemaFraming.MotionVariants).Select(take=>{
    bool quarter=m=="launch-quarter";var p=CinemaFraming.LaunchDetail(quarter,0,take);
    return new {p.Across,p.Ahead,p.Rise,headroom=Sample(t=>CinemaFraming.LaunchDetail(quarter,t,take).Headroom),mix=Sample(t=>CinemaFraming.LaunchDetail(quarter,t,take).HullMix)};}).ToArray());
var passes=new Dictionary<string,object>();
var pans=moves.Where(m=>m is not ("aftermath" or "fly-by" or "air-impact-flyby")).ToDictionary(m=>m,m=>Enumerable.Range(0,CinemaFraming.MotionVariants).Select(take=>
    new[]{1,-1}.Select(side=>Enumerable.Range(0,5*(m=="weapon-chase"?CinemaFraming.MotionPeriod:18)+1).Select(i=>{var p=CinemaFraming.ScreenPan(m,i*.2f,side,take);
        return new[]{MathF.Round(p.X,5),MathF.Round(p.Y,5),MathF.Round(p.Along,5),MathF.Round(p.Cant,4)};}).ToArray()).ToArray()).ToArray());
foreach(bool air in new[]{false,true}){
    var placement=new SortedDictionary<int,float[]>();
    // Use the length of the playground aircraft proxy (metres) where the live bridge uses its native airframe length.
    for(int k=1;k<=2000;k++)if(CinemaFraming.Pass(air,k,1,1,out var p,air?15:0))placement[k]=new[]{p.Ahead,p.Across,p.LookAhead};
    string m=air?"fly-by":"sail-by";
    passes[m]=new {placement,lenses=Enumerable.Range(0,41).Select(i=>Sample(CinemaFraming.Lens.For(m,i*.5f).At)).ToArray()};
}
Directory.CreateDirectory(Path.GetDirectoryName(args[0])!);
var actionChase=new {maxLengths=CinemaFraming.ActionMaxLengths,x=CinemaFraming.ActionPanX,y=CinemaFraming.ActionPanY,waterClearance=CinemaFraming.ChaseWaterClearanceM};
var waterView=new {underwaterClearance=CinemaFraming.UnderwaterEyeClearanceM,subMaxRange=CinemaFraming.SubmergedMaxRangeM,subRangeLengths=CinemaFraming.SubmergedRangeLengths,
    subDepthScale=Enumerable.Range(0,31).Select(i=>MathF.Round(CinemaFraming.SubmergedDepthScale(-i*10f),4)).ToArray()};
var brake=new {seconds=CinemaFraming.BrakeSeconds,maxMetres=CinemaFraming.BrakeMaxMetres,travel=Enumerable.Range(0,101).Select(i=>CinemaFraming.BrakeTravel(i/100f,1))};
var bombGuide=new {yawLead=CinemaFraming.BombYawLead,pitchLimit=CinemaFraming.BombPitchLimit};
var firingKey=new {yawLimit=CinemaFraming.FiringYawLimit,pitchLimit=CinemaFraming.FiringPitchLimit,weight=Sample(CinemaFraming.FiringKeyWeight)};
var flightSway=Enumerable.Range(0,CinemaFraming.MotionVariants).Select(take=>
    Enumerable.Range(0,5*(CinemaFraming.MotionLead+CinemaFraming.MotionPeriod)+1).Select(i=>{
        var sway=CinemaFraming.FlightQuarterSway(i*.2f,take);return new[]{MathF.Round(sway.Yaw,5),MathF.Round(sway.Pitch,5)};}).ToArray()).ToArray();
var airMounts=moves.Where(CinemaFraming.UsesAirframePose).ToDictionary(m=>m,m=>Enumerable.Range(0,CinemaFraming.MotionVariants).Select(take=>{
    var p=CinemaFraming.AirMount(m,1,take);return new[]{p.X,p.Y,p.Z,p.Yaw,p.Pitch};}).ToArray());
var wide=CinemaFraming.WideEye(1);var wideEye=new[]{wide.Yaw,wide.Pitch,wide.Distance};
var subWide=CinemaFraming.SubWideEye(1);var subWideEye=new[]{subWide.Yaw,subWide.Pitch,subWide.Distance};
var subLaunch=Enumerable.Range(0,CinemaFraming.MotionVariants).Select(take=>{var p=CinemaFraming.SubLaunch(0,1,take);
    return new {p.Ahead,p.Across,p.Height,p.LookHeight,aim=Sample(t=>CinemaFraming.SubLaunch(t,1,take).LookAhead)};}).ToArray();
File.WriteAllText(args[0],JsonSerializer.Serialize(new {step=.2,poses,pans,actionChase,waterView,brake,bombGuide,firingKey,launchDetails,flightSway,airMounts,wideEye,subWideEye,subLaunch,runwayChases=moves.Where(CinemaFraming.IsRunwayChase),evasionLead=Sample(CinemaFraming.EvasionLead),torpedoLead=CinemaFraming.TorpedoLead,holdBearing=moves.Where(CinemaFraming.HoldsBearing),cantLimit=moves.ToDictionary(m=>m,CinemaFraming.CantLimit),motionLead=CinemaFraming.MotionLead,motionPeriod=CinemaFraming.MotionPeriod,pairReach=CinemaFraming.PairReach,pairStandoff=CinemaFraming.PairStandoff,lenses,passes,details,lengthScaled=moves.Where(CinemaFraming.UsesSubjectLength),detailTravel=CinemaFraming.DetailTravelPerSecond,detailClearance=CinemaFraming.DetailClearance}));
