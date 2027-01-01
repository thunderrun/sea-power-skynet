using System.Runtime.CompilerServices;
using SeaPower;
using UnityEngine;

namespace SeaPowerAi.PlayerBridge;

// Sea Power aircraft configs often omit _obp._length. Measure visual mesh extents once per
// spawned airframe so mounts, runway chases, flybys and formation framing scale honestly.
internal static class CinemaBounds
{
    private sealed class Entry { internal float LengthM,SpanM,SpineTopM,BottomM,NoseM,RetryAt; internal bool Measured; }
    private static readonly ConditionalWeakTable<ObjectBase,Entry> cache=new ConditionalWeakTable<ObjectBase,Entry>();

    internal static (float LengthM,float SpanM) Airframe(ObjectBase actor)
    {
        var e=AirframeExtents(actor);
        return (e.LengthM,e.SpanM);
    }

    internal static (float LengthM,float SpanM,float SpineTopM,float BottomM,float NoseM) AirframeExtents(ObjectBase actor)
    {
        float now=Time.unscaledTime;
        if(cache.TryGetValue(actor,out var hit)&&(hit.Measured||now<hit.RetryAt))
            return (hit.LengthM,hit.SpanM,hit.SpineTopM,hit.BottomM,hit.NoseM);
        float length=actor._obp?._length??0,span=0;
        bool measured=TryMeasure(actor,out float measuredLength,out float measuredSpan,out float spineTopM,out float bottomM,out float noseM);
        if(measured){
            if(measuredLength>length)length=measuredLength;
            span=measuredSpan;
        }
        length=Mathf.Clamp(length>0?length:17f,8f,90f);
        span=Mathf.Clamp(span>0?span:length*.8f,6f,95f);
        if(!measured){spineTopM=length*.14f;bottomM=-length*.10f;noseM=length*.5f;}
        // A selected airframe may not have an active visual model until a later cut;
        // back off briefly on misses instead of re-scanning renderers every cut check.
        var entry=hit??new Entry();
        entry.LengthM=length;entry.SpanM=span;entry.SpineTopM=spineTopM;entry.BottomM=bottomM;entry.NoseM=noseM;
        entry.Measured=measured;entry.RetryAt=measured?float.PositiveInfinity:now+3f;
        if(hit==null)cache.Add(actor,entry);
        return (length,span,spineTopM,bottomM,noseM);
    }

    internal static float EffectiveAirLengthM(ObjectBase actor)
    {
        var (length,span)=Airframe(actor);
        return Mathf.Clamp(Mathf.Max(length,span*.85f),8f,90f);
    }

    private static bool TryMeasure(ObjectBase actor,out float lengthM,out float spanM,out float spineTopM,out float bottomM,out float noseM)
    {
        lengthM=spanM=spineTopM=bottomM=noseM=0;
        var tr=actor.transform;if(tr==null)return false;
        var origin=tr.position;var right=tr.right;var up=tr.up;var forward=tr.forward;
        float minX=float.PositiveInfinity,maxX=float.NegativeInfinity;
        float minY=float.PositiveInfinity,maxY=float.NegativeInfinity,fwdMaxY=float.NegativeInfinity;
        float minZ=float.PositiveInfinity,maxZ=float.NegativeInfinity;
        bool found=false;
        foreach(var r in actor.GetComponentsInChildren<Renderer>(false)){
            if(r==null||!r.enabled||!r.gameObject.activeInHierarchy)continue;
            Bounds local;
            if(r is MeshRenderer){
                var mf=r.GetComponent<MeshFilter>();if(mf==null||mf.sharedMesh==null)continue;
                local=mf.sharedMesh.bounds;
            }else if(r is SkinnedMeshRenderer smr){
                if(smr.sharedMesh==null)continue;
                local=smr.localBounds;
            }else continue;
            if(local.size.sqrMagnitude<=1e-6f)continue;
            var rtr=r.transform;var c=local.center;var e=local.extents;
            float rMinX=float.PositiveInfinity,rMaxX=float.NegativeInfinity;
            float rMinY=float.PositiveInfinity,rMaxY=float.NegativeInfinity;
            float rMinZ=float.PositiveInfinity,rMaxZ=float.NegativeInfinity;
            for(int i=0;i<8;i++){
                var p=new Vector3(c.x+((i&1)==0?-e.x:e.x),c.y+((i&2)==0?-e.y:e.y),c.z+((i&4)==0?-e.z:e.z));
                var d=rtr.TransformPoint(p)-origin;
                float x=Vector3.Dot(d,right),y=Vector3.Dot(d,up),z=Vector3.Dot(d,forward);
                if(x<rMinX)rMinX=x;if(x>rMaxX)rMaxX=x;
                if(y<rMinY)rMinY=y;if(y>rMaxY)rMaxY=y;
                if(z<rMinZ)rMinZ=z;if(z>rMaxZ)rMaxZ=z;
            }
            if(Utils.unityHeightToMeter(Mathf.Max(rMaxX-rMinX,rMaxZ-rMinZ))>150f)continue;
            if(rMinX<minX)minX=rMinX;if(rMaxX>maxX)maxX=rMaxX;
            if(rMinY<minY)minY=rMinY;if(rMaxY>maxY)maxY=rMaxY;
            if(rMaxZ>0&&rMaxY>fwdMaxY)fwdMaxY=rMaxY;
            if(rMinZ<minZ)minZ=rMinZ;if(rMaxZ>maxZ)maxZ=rMaxZ;
            found=true;
        }
        if(!found)return false;
        spanM=Utils.unityHeightToMeter(maxX-minX);
        lengthM=Utils.unityHeightToMeter(maxZ-minZ);
        float minYM=Utils.unityHeightToMeter(minY),maxYM=Utils.unityHeightToMeter(maxY);
        float fwdTopM=float.IsNegativeInfinity(fwdMaxY)?maxYM:Utils.unityHeightToMeter(fwdMaxY);
        // Cap spine height below a single-mesh vertical tail fin while preserving high-wing/canopy hulls.
        spineTopM=Mathf.Clamp(Mathf.Min(fwdTopM,minYM+(maxYM-minYM)*.62f),minYM+.5f,maxYM);
        bottomM=minYM;
        noseM=Utils.unityHeightToMeter(maxZ);
        return lengthM is >2f and <=150f && spanM is >2f and <=150f;
    }
}
