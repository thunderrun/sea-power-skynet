using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests
{
    public static class NativeReferenceChecks
    {
        private static void Check(bool success,string label) {if(!success)throw new Exception("Resolved reference: "+label);}

        public static void Run(string? output=null)
        {
            var book=new NativeReferenceBook(typeof(SeaPower.EncyclopedicDataManager).Assembly);
            var ready=SeaPower.EncyclopedicDataManager.Fixture;
            try
            {
                SeaPower.Singleton<SeaPower.EncyclopedicDataManager>.Exists=false;
                Check((string?)book.Lookup(new ReferenceRequest {Name="Test frigate"})["status"]=="reference_unavailable","missing singleton is not created");
                SeaPower.Singleton<SeaPower.EncyclopedicDataManager>.Exists=true;
                ready.UnitsLoaded=true;
                ready.MuseumObjectEntries.Add(new SeaPower.MuseumSurfaceEntry());
                ready.WeaponMuseumEntries.Add(new SeaPower.MuseumWeaponEntry());
                ready.WeaponMuseumEntries.Add(new SeaPower.MuseumWeaponEntry {IniRef="hidden",DisplayName="Hidden fixture",HiddenInEncyclopedia=true});
                SeaPower.UnitMetadataProvider.Cache[("vessels","reference-frigate")]=new SeaPower.SimpleObjectParameters {
                    _sensorData=new {_maxRCS=8,_baseNoise=110,_hasPrairie=true},_taskForceCost=1200,
                    _loadouts=new Dictionary<string,object> {{"Default",new {Name="Default",DisplayName="Default reference fit",
                        AmmunitionAmounts=new Dictionary<string,int>{{"reference-round",4}}}}}
                };
                SeaPower.IniHandler._cache["systems/sensors.ini"]=new Dictionary<string,Dictionary<string,string>> {
                    ["Weather_Radar"]=new Dictionary<string,string> {["ViewArcs"]="-30,30|-30,30 // unmerged fallback"}
                };
                SeaPower.IniHandler._cache["virtual_sensors.ini"]=new Dictionary<string,Dictionary<string,string>> {
                    ["Weather_Radar"]=new Dictionary<string,string> {["ViewArcs"]="-60,60|-60,60 // nose cone"},
                    ["Wide_Radar"]=new Dictionary<string,string> {["ViewArcs"]="260.0"},
                    ["Aft_Radar"]=new Dictionary<string,string> {["ViewArcs"]="120,-120|-65,65"},
                    ["Optics"]=new Dictionary<string,string> {["ViewArcs"]="-90,90|-30,30"}
                };
                var request=ContractJson.Decode<ReferenceRequest>(ContractJson.Encode(new ReferenceRequest{RequestId="fixture",ReferenceId="vessels:reference-frigate"}));
                Dictionary<string,object?> PublicResult(ReferenceRequest q){var value=book.Lookup(q);value.Remove("request_id");return value;}
                var ship=PublicResult(request);var weapon=PublicResult(new ReferenceRequest {ReferenceId="ammunition:reference-round"});
                var sensors=PublicResult(new ReferenceRequest {Name="Test frigate",Section="sensors_ew"});
                var json=JsonSerializer.SerializeToElement(new {platform=ship,weapon,section_lookup=sensors});
                var shipSections=json.GetProperty("platform").GetProperty("reference").GetProperty("sections");
                var weaponSections=json.GetProperty("weapon").GetProperty("reference").GetProperty("sections");
                Check(shipSections.GetProperty("overview").GetProperty("speed").GetInt32()==24,"class speed is projected");
                Check(shipSections.GetProperty("armament").GetProperty("mounts")[0].GetProperty("ammunition_reference_ids")[0].GetString()=="ammunition:reference-round","weapon references are linked");
                var sensorSystems=shipSections.GetProperty("sensors_ew").GetProperty("systems");
                var sensorFov=shipSections.GetProperty("sensors_ew").GetProperty("field_of_view_by_system");
                Check(sensorSystems[0].GetProperty("max_range_nmi").GetInt32()==22,"native length is normalized");
                Check(sensorSystems[0].GetProperty("horizontal_fov_deg").GetDouble()==120 &&
                    sensorSystems[0].GetProperty("horizontal_view_arc_deg")[0].GetDouble()==-60 &&
                    sensorSystems[0].GetProperty("horizontal_view_arc_deg")[1].GetDouble()==60 &&
                    sensorFov.GetProperty("Weather_Radar").GetString()=="120° (-60°..60°) x 120° (-60°..60°)",
                    "radar ViewArcs from cached sensors.ini are exposed on the sensor and field_of_view_by_system");
                Check(sensorSystems[1].GetProperty("horizontal_fov_deg").GetDouble()==260 &&
                    sensorSystems[1].GetProperty("horizontal_view_arc_deg")[0].GetDouble()==-130 &&
                    sensorSystems[1].GetProperty("horizontal_view_arc_deg")[1].GetDouble()==130 &&
                    sensorFov.GetProperty("Wide_Radar").GetString()=="260°",
                    "single-width radar ViewArcs expose centered horizontal arc");
                Check(sensorSystems[2].GetProperty("horizontal_fov_deg").GetDouble()==120 &&
                    sensorSystems[2].GetProperty("horizontal_view_arc_deg")[0].GetDouble()==120 &&
                    sensorSystems[2].GetProperty("horizontal_view_arc_deg")[1].GetDouble()==-120,
                    "aft-wrapped ViewArcs preserve arc bounds and width");
                Check(sensorSystems[3].GetProperty("field_of_view").GetString()=="300° x 116°" &&
                    sensorFov.GetProperty("Optics").GetString()=="300° x 116°",
                    "unit-level SensorFieldOfViewByRef overrides sensors.ini default");
                Check(shipSections.GetProperty("armament").GetProperty("loadouts")[0].GetProperty("ammunition")[0].GetProperty("reference_rounds").GetInt32()==4,"resolved reference loadout, not live stores");
                Check(shipSections.GetProperty("cost").GetProperty("definition_cost_fields").GetProperty("task_force_cost").GetInt32()==1200,"cost comes from the cached definition");
                Check(weaponSections.GetProperty("performance").GetProperty("max_launch_range_nmi").GetInt32()==12,"weapon entry selected by ID");
                Check(json.GetProperty("section_lookup").GetProperty("reference").GetProperty("sections").GetProperty("sensors_ew").GetProperty("systems").GetArrayLength()==4,"section lookup returns one table");
                Check((string?)book.Lookup(new ReferenceRequest {ReferenceId="ammunition:hidden"})["status"]=="not_found","hidden game entry is excluded");
                Check((string?)book.Lookup(new ReferenceRequest {ReferenceId="track-1"})["status"]=="not_found","contact handles are not resolved");
                // Alias / token-prefix matching: unprefixed IniRef, weapon LongName, and multi-variant candidate lists.
                ready.MuseumObjectEntries.Add(new SeaPower.MuseumAircraftEntry {IniRef="wp_mig-25p",DisplayName="MiG-25P Foxbat",DisplayClassName="Interceptor"});
                ready.MuseumObjectEntries.Add(new SeaPower.MuseumSurfaceEntry {IniRef="wp_nanuchka_1",DisplayName="Nanuchka I",DisplayClassName="Missile Corvette"});
                ready.MuseumObjectEntries.Add(new SeaPower.MuseumSurfaceEntry {IniRef="wp_nanuchka_3",DisplayName="Nanuchka III",DisplayClassName="Missile Corvette"});
                ready.WeaponMuseumEntries.Add(new SeaPower.MuseumWeaponEntry {IniRef="wp_sa-n-4a",DisplayName="SA-N-4A",LongName="9M33 Osa-M"});
                ready.WeaponMuseumEntries.Add(new SeaPower.MuseumWeaponEntry {IniRef="wp_sa-n-4b",DisplayName="SA-N-4B",LongName="9M33M2 Osa-M"});
                var mig=book.Lookup(new ReferenceRequest {Name="MiG-25P",Kind="platform"});
                Check((string?)mig["status"]=="found" && (string?)((Dictionary<string,object?>)mig["reference"]!)["reference_id"]=="aircraft:wp_mig-25p","unprefixed IniRef resolves report class name MiG-25P");
                var nanuchka=book.Lookup(new ReferenceRequest {Name="Nanuchka",Kind="platform"});
                Check((string?)nanuchka["status"]=="ambiguous" && (int)nanuchka["candidate_count"]! ==2,"multi-variant class prefix returns ambiguous candidates");
                var san4=book.Lookup(new ReferenceRequest {Name="SA-N-4",Kind="weapon"});
                Check((string?)san4["status"]=="ambiguous" && (int)san4["candidate_count"]! ==2,"multi-variant weapon prefix returns ambiguous candidates");
                var osa=book.Lookup(new ReferenceRequest {Name="9M33M2",Kind="weapon"});
                Check((string?)osa["status"]=="found" && (string?)((Dictionary<string,object?>)osa["reference"]!)["reference_id"]=="ammunition:wp_sa-n-4b","weapon LongName token prefix resolves directly");
                Check((string?)book.Lookup(new ReferenceRequest {Name="G-25",Kind="platform"})["status"]=="not_found","mid-word substring does not false-match");
                ready.MuseumObjectEntries.RemoveRange(1,ready.MuseumObjectEntries.Count-1);
                ready.WeaponMuseumEntries.RemoveRange(2,ready.WeaponMuseumEntries.Count-2);
                var store=new SurfaceWeapon {AmmunitionCode="reference-round",WeaponId="fixture",AvailableRounds=1,WeaponType="Missile"};
                var plot=new ContactObservation {Affiliation=ContactAffiliation.Hostile,Details=new ContactDetails {Identification=ContactIdentification.Identified},
                    Classification=new ContactClassification {CatalogKey="vessels:reference-frigate",Label="Fixture class",Basis=ClassificationBasis.ControlledSidePlot}};
                var frame=new ObservationEnvelope {OwnUnits=new[]{new OwnUnitObservation {SurfaceWeapons=new SurfaceWeapons {Known=true,Entries=new[]{store}}}},Contacts=new[]{plot}};
                ready.UnitsLoaded=false;book.ProjectRanges(frame,(1,1));
                Check(store.ReferenceRangeNmi==null && plot.Classification.PossibleWeaponRanges==null,"cold catalog provides no range evidence");
                ready.UnitsLoaded=true;
                book.ProjectRanges(frame,(1,1));
                Check(store.ReferenceRangeNmi==12 && plot.Classification.PossibleWeaponRanges is {Length:2},"bubble uses owned stock and published class definition without a tool request");
                // Mid-mission INI cache revision bumps must stage re-indexing without dropping active ranges.
                for(int i=0;i<160;i++)ready.WeaponMuseumEntries.Add(new SeaPower.MuseumWeaponEntry {IniRef="filler-"+i,DisplayName="Filler "+i});
                var mid1=new SurfaceWeapon {AmmunitionCode="reference-round",WeaponId="fixture",AvailableRounds=1,WeaponType="Missile"};
                var midPlot1=new ContactObservation {Affiliation=ContactAffiliation.Hostile,Details=new ContactDetails {Identification=ContactIdentification.Identified},
                    Classification=new ContactClassification {CatalogKey="vessels:reference-frigate",Label="Fixture class",Basis=ClassificationBasis.ControlledSidePlot}};
                var midFrame1=new ObservationEnvelope {OwnUnits=new[]{new OwnUnitObservation {SurfaceWeapons=new SurfaceWeapons {Known=true,Entries=new[]{mid1}}}},Contacts=new[]{midPlot1}};
                book.ProjectRanges(midFrame1,(2,1));
                Check(mid1.ReferenceRangeNmi==12 && midPlot1.Classification.PossibleWeaponRanges is {Length:2},"mid-mission revision bump preserves ranges while staging incremental re-index");
                var mid2=new SurfaceWeapon {AmmunitionCode="reference-round",WeaponId="fixture",AvailableRounds=1,WeaponType="Missile"};
                var midPlot2=new ContactObservation {Affiliation=ContactAffiliation.Hostile,Details=new ContactDetails {Identification=ContactIdentification.Identified},
                    Classification=new ContactClassification {CatalogKey="vessels:reference-frigate",Label="Fixture class",Basis=ClassificationBasis.ControlledSidePlot}};
                var midFrame2=new ObservationEnvelope {OwnUnits=new[]{new OwnUnitObservation {SurfaceWeapons=new SurfaceWeapons {Known=true,Entries=new[]{mid2}}}},Contacts=new[]{midPlot2}};
                book.ProjectRanges(midFrame2,(2,1));
                Check(mid2.ReferenceRangeNmi==12 && midPlot2.Classification.PossibleWeaponRanges is {Length:2},"completed staged re-index keeps ranges populated without flicker");
                ready.WeaponMuseumEntries.RemoveRange(2,ready.WeaponMuseumEntries.Count-2);
                var wire=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(frame));
                Check(wire.Contacts[0].Classification?.CatalogKey==null && wire.OwnUnits[0].SurfaceWeapons!.Entries[0].AmmunitionCode==null &&
                    wire.Contacts[0].Classification!.PossibleWeaponRanges![0].RangeNmi==12,"only nominal evidence survives wire round trip");
                var hidden=new SurfaceWeapon {AmmunitionCode="hidden",AvailableRounds=1};
                var empty=new SurfaceWeapon {AmmunitionCode="reference-round",AvailableRounds=0};
                var ambiguous=new ContactClassification {Label="Fixture class",Basis=ClassificationBasis.ControlledSidePlot};
                frame.OwnUnits[0].SurfaceWeapons!.Entries=new[]{hidden,empty};plot.Classification=ambiguous;
                book.ProjectRanges(frame,(1,1));
                Check(hidden.ReferenceRangeNmi==null && empty.ReferenceRangeNmi==null && ambiguous.PossibleWeaponRanges==null,"no label guesses, hidden definitions or nominal stock fallback");
                if(output!=null){File.WriteAllText(output,JsonSerializer.Serialize(new {fixture="Authored test data, not from a running game",data=json},new JsonSerializerOptions {WriteIndented=true}));}
            }
            finally {ready.UnitsLoaded=false;ready.MuseumObjectEntries.Clear();ready.WeaponMuseumEntries.Clear();SeaPower.UnitMetadataProvider.Cache.Remove(("vessels","reference-frigate"));SeaPower.IniHandler._cache.Clear();SeaPower.Singleton<SeaPower.EncyclopedicDataManager>.Exists=true;}
            Console.WriteLine("Resolved reference fixtures passed (public catalog only; no Unity session).");
        }
    }
}

namespace SeaPower
{
    public sealed class EncyclopedicDataManager
    {
        public static readonly EncyclopedicDataManager Fixture=new EncyclopedicDataManager();
        public bool UnitsLoaded {get;set;}
        public List<object> MuseumObjectEntries {get;}=new List<object>();
        public List<MuseumWeaponEntry> WeaponMuseumEntries {get;}=new List<MuseumWeaponEntry>();
    }
    public sealed class MuseumAircraftEntry
    {
        public string IniRef {get;set;}="wp_mig-25p";
        public string DisplayName {get;set;}="MiG-25P Foxbat";
        public string DisplayClassName {get;set;}="Interceptor";
        public bool HiddenInEncyclopedia {get;set;}
    }
    public sealed class MuseumSurfaceEntry
    {
        public string IniRef {get;set;}="reference-frigate";
        public string DisplayName {get;set;}="Test frigate";
        public string DisplayClassName {get;set;}="Test class";
        public int Speed=>24;
        public bool HiddenInEncyclopedia=>false;
        public object[] WeaponSystemEntries=>new object[]{new {DisplayName="Test launcher",FireRateText="Fixture fire rate",AmmoRefs=new[]{"reference-round"}}};
        public object[] WeaponEntries=>new object[]{new MuseumWeaponEntry()};
        public object[] SensorEntries=>new object[]{
            new {IniRef="Weather_Radar",DisplayName="Test radar",TargetChannels=2,MaxRange=new {InNauticalMiles=22}},
            new {IniRef="Wide_Radar",DisplayName="Wide radar",MaxRange=new {InNauticalMiles=40}},
            new {IniRef="Aft_Radar",DisplayName="Aft radar",MaxRange=new {InNauticalMiles=15}},
            new {IniRef="Optics",DisplayName="Optics"}
        };
        public Dictionary<string,string> SensorFieldOfViewByRef=>new Dictionary<string,string> {["Optics"]="300° x 116°"};
    }
    public sealed class MuseumWeaponEntry
    {
        public string IniRef {get;set;}="reference-round";
        public string DisplayName {get;set;}="Reference round";
        public string? LongName {get;set;}
        public string GuidanceTypeText=>"Fixture Guidance";
        public string Type=>"Missile";
        public string TargetType=>"ASuW";
        public bool HasSecondaryTargetType=>true;
        public string SecondaryTargetType=>"AAW";
        public bool HiddenInEncyclopedia {get;set;}
        public object MaxLaunchRange=>new {InNauticalMiles=12};
        public object MaxVelocity=>new {InKnots=440};
    }
}
