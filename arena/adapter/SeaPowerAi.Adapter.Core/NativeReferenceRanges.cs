using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Adapter.Core;

public sealed partial class NativeReferenceBook
{
    // Per live link. Index only public Default entries. Amortize cold catalog work
    // across captures; never revisit the whole museum for a new unit or plot ID.
    private object? rangeCatalog;
    private (int,int?) rangeRevision;
    private IEnumerator<object>? indexing;
    private Dictionary<string,object?> definitions=new(StringComparer.OrdinalIgnoreCase);
    private Dictionary<string,object?>? stagingDefinitions;
    private readonly Dictionary<string,(double? Max,double? Air)> ownRanges=new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string,ReferenceReach[]?> possibleRanges=new(StringComparer.OrdinalIgnoreCase);
    private bool rangesReady;
    private IEnumerable<object> DefaultEntries(object catalog)
    {
        foreach(var book in new[]{weapons,platforms})
            if(book.GetValue(catalog) is IEnumerable rows)
                foreach(object entry in rows)yield return entry;
    }
    private bool IndexRanges((int,int?) revision)
    {
        var catalog=Existing(exists,instance);
        if(catalog!=null && loaded.GetValue(catalog) is not true)catalog=null;
        if(catalog==null){
            indexing?.Dispose();indexing=null;stagingDefinitions=null;rangeCatalog=null;rangeRevision=revision;rangesReady=false;
            definitions.Clear();ownRanges.Clear();possibleRanges.Clear();
            return false;
        }
        bool catalogChanged=!ReferenceEquals(catalog,rangeCatalog);
        if(catalogChanged||revision!=rangeRevision){
            indexing?.Dispose();indexing=null;rangeCatalog=catalog;rangeRevision=revision;
            if(catalogChanged){rangesReady=false;definitions.Clear();ownRanges.Clear();possibleRanges.Clear();}
            stagingDefinitions=new Dictionary<string,object?>(StringComparer.OrdinalIgnoreCase);
            indexing=DefaultEntries(catalog).GetEnumerator();
        }
        if(indexing==null)return rangesReady;
        var target=stagingDefinitions!;
        for(int i=0;i<128;i++){
            if(!indexing.MoveNext()){
                indexing.Dispose();indexing=null;
                bool changed=!rangesReady||target.Count!=definitions.Count;
                if(!changed){
                    foreach(var kv in target)
                        if(!definitions.TryGetValue(kv.Key,out var prev)||!ReferenceEquals(prev,kv.Value)){changed=true;break;}
                }
                if(changed){definitions=target;ownRanges.Clear();possibleRanges.Clear();}
                stagingDefinitions=null;rangesReady=true;
                return true;
            }
            var entry=indexing.Current;
            if(entry==null || Read(entry,"VariantIndex") is int v&&v>0 || Read(entry,"IsLoadoutUnit") is true ||
                Read(entry,"HiddenInEncyclopedia") is not false || Read(entry,"IsGroupNode") is true || Id(entry) is not string key)continue;
            if(target.ContainsKey(key))target[key]=null; // No guessed variant on ambiguity.
            else target.Add(key,entry);
        }
        return rangesReady;
    }
    private double? Range(object entry,string field)
    {
        var value=Read(Read(entry,field),"InNauticalMiles");
        if(value is not (double or float or int))return null;
        double nmi=Convert.ToDouble(value);return nmi>0&&!double.IsInfinity(nmi)?nmi:(double?)null;
    }
    private bool IsRangedStore(object entry) => Read(entry,"IsContainer") is not true &&
        Read(entry,"Type")?.ToString() is "Missile" or "Torpedo" or "Projectile" or "ASROC" or "Bomb" or "AerialRocket" or "RBU";
    private ReferenceReach[]? Possible(string key)
    {
        if(!definitions.TryGetValue(key,out var entry)||entry==null||Folder(entry)=="ammunition")return null;
        var longest=new Dictionary<string,ReferenceReach>();
        foreach(var w in Values(Read(entry,"WeaponEntries"))){
            if(!Published(w)||Folder(w)!="ammunition"||!IsRangedStore(w)||Read(w,"DisplayName") is not string name||!ContractValidation.DisplayText(name))continue;
            var type=Read(w,"Type")?.ToString();
            var max=Range(w,"MaxLaunchRange");
            void Keep(string? role){
                if(role is not ("AAW" or "ASuW" or "ASW" or "Land"))return;
                var radius=role=="AAW"&&type=="Projectile"?Range(w,"GunAaRange")??max:max;
                if(radius is double nmi && (!longest.TryGetValue(role,out var old)||old.RangeNmi<nmi))
                    longest[role]=new ReferenceReach {WeaponName=name,TargetRole=role,RangeNmi=nmi};
            }
            Keep(Read(w,"TargetType")?.ToString());
            if(Read(w,"HasSecondaryTargetType") is true)Keep(Read(w,"SecondaryTargetType")?.ToString());
        }
        return longest.Count==0?null:longest.Values.ToArray();
    }
    public void ProjectRanges(ObservationEnvelope observation,(int,int?) revision)
    {
        if(!IndexRanges(revision))return;
        // Cached definitions are always available. Spread newly encountered class
        // armament lists (which can include several reference fits) over captures.
        int newClasses=4;
        foreach(var u in observation.OwnUnits){
            if(u.SurfaceWeapons is not {Known:true} inventory)continue;
            foreach(var w in inventory.Entries){
                if(!(w.AvailableRounds>0)||w.WeaponType is "Chaff" or "Noisemaker" or "Sonobuoy" || w.AmmunitionCode is not string code)continue;
                if(!ownRanges.TryGetValue(code,out var ranges)){
                    ranges=definitions.TryGetValue("ammunition:"+code,out var entry)&&entry!=null&&IsRangedStore(entry)
                        ?(Range(entry,"MaxLaunchRange"),Range(entry,"GunAaRange")):(null,null);
                    ownRanges.Add(code,ranges);
                }
                w.ReferenceRangeNmi=ranges.Max;w.ReferenceAaRangeNmi=ranges.Air;
            }
        }
        foreach(var contact in observation.Contacts){
            if(contact.Affiliation!=ContactAffiliation.Hostile || contact.Classification?.CatalogKey is not string key || contact.Details?.Identification!=ContactIdentification.Identified)continue;
            if(!possibleRanges.TryGetValue(key,out var ranges)){
                if(newClasses==0)continue;
                newClasses--;
                try{ranges=Possible(key);}catch(ReferenceLimit){ranges=null;}
                possibleRanges.Add(key,ranges);
            }
            contact.Classification.PossibleWeaponRanges=ranges;
        }
    }
}
