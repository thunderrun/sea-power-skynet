using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.Serialization;
using System.Text;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests;

public static class PlayerClassificationChecks
{
    private static int assertions;
    private static void Check(bool condition,string name) {assertions++;if (!condition) throw new Exception("Player classification invariant: "+name);}
    private static NativePlayerObservationSource Source() => new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"authored-classification-session");
    private static SeaPower.Vehicle Track(SeaPower.Taskforce side) => (SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!;
    private static void Catalog(string code,string label,string folder="biologic",string nato="")
    {
        var metadata=new SeaPower.SimpleObjectParameters();metadata._variants["Default"]=new SeaPower.VariantInfo(label,nato);
        SeaPower.UnitMetadataProvider.Cache[(folder,code)]=metadata;
    }
    private static void Know(SeaPower.Vehicle track,string? code)
    {track.Identified.Value=true;track.CachedClass=code==null ? null : new SeaPower.SourcedProperty<string>(code);}
    public static void Run()
    {
        var side=PlayerObservationChecks.World();var track=Track(side);var source=Source();
        track.CachedClass=new SeaPower.SourcedProperty<string>("hidden_species_blue");Catalog("hidden_species_blue","Whale");
        var unknown=source.Capture();
        Check(unknown.Observation!.Contacts[0].Classification==null && SeaPower.Vehicle.ForbiddenReads==0 && SeaPower.UnitMetadataProvider.LookupCount==0,
            "unidentified plot never reads a cached class or probes the catalog");
        Check(unknown.ClassificationDiagnostics[0].Availability==ClassificationAvailability.NotIdentified,"private reason distinguishes identification gate without reading hidden class");
        Know(track,"hidden_species_blue");var known=source.Capture();var classification=known.Observation!.Contacts[0].Classification!;
        Check(classification.Label=="Whale" && classification.Basis==ClassificationBasis.ControlledSidePlot,"identified plot resolves UI-level generic label");
        Check(known.ClassificationDiagnostics[0].Availability==ClassificationAvailability.LabelEmitted,"positive diagnostic stays separate from model DTO");
        Check(known.Observation.Contacts[0].Affiliation==ContactAffiliation.Unknown && known.Observation.Contacts[0].AffiliationBasis==AffiliationBasis.Unknown,
            "Whale classification does not invent neutral/friendly affiliation");
        track.BearingFan=new SeaPower.FanDisplay();track.ThrowOnEstimate=true;
        var bearing=source.Capture();
        Check(bearing.Observation!.Contacts[0].LocationKind==ContactLocationKind.Unknown && bearing.Observation.Contacts[0].Classification!.Label=="Whale",
            "known display class never invents bearing geometry, range or observing actor");
        track.BearingFan=null;track.ThrowOnEstimate=false;
        string wire=Encoding.UTF8.GetString(ContractJson.Encode(known.Observation));
        Check(!wire.Contains("hidden_species_blue") && wire.Contains("Whale"),"internal species/class ID never reaches the wire");
        Check(ContractValidation.Observation(ContractJson.Decode<ObservationEnvelope>(Encoding.UTF8.GetBytes(wire)),true)==null,"classification codec/semantic round trip");
        Check(SeaPower.Vehicle.ForbiddenReads==0,"no true object, type, class, folder, variant or sensor-track fallback");
        int calls=SeaPower.UnitMetadataProvider.LookupCount;source.Capture();
        Check(SeaPower.UnitMetadataProvider.LookupCount==calls,"stable released class label uses a bounded cache");
        track.Identified.Value=false;
        Check(source.Capture().Observation!.Contacts[0].Classification==null,"loss of UI identification never reuses a known cached label");
        Know(track,null);Check(source.Capture().Observation!.Contacts[0].Classification==null,"identified without a reported class stays unknown");

        Know(track,"reported_but_wrong");Catalog("reported_but_wrong","Reported class");
        Check(source.Capture().Observation!.Contacts[0].Classification!.Label=="Reported class","report remains an assessment, not an actual-object truth query");
        Know(track,"shared_code");Catalog("shared_code","Whale");Catalog("shared_code","Something else","vessels");
        Check(source.Capture().Observation!.Contacts[0].Classification==null,"ambiguous public namespaces cannot choose the hidden object's folder");
        Catalog("shared_code","Whale","vessels");
        Check(source.Capture().Observation!.Contacts[0].Classification!.Label=="Whale","identical display labels across namespaces are safe without exporting a folder");
        Know(track,"no_default");SeaPower.UnitMetadataProvider.Cache[("biologic","no_default")]=new SeaPower.SimpleObjectParameters();
        Check(source.Capture().Observation!.Contacts[0].Classification==null,"missing Default metadata never selects the target's actual variant");
        Know(track,"not_cached");var uncached=source.Capture();
        Check(uncached.Observation!.Contacts[0].Classification==null && uncached.ClassificationDiagnostics[0].Availability==ClassificationAvailability.NoCatalogMatch,"uncached metadata is distinguishable without loading definitions from disk");

        Know(track,"display_options");Catalog("display_options","Native display","vessels","NATO display");
        var nato=source.Capture();Check(nato.Observation!.Contacts[0].Classification!.Label=="NATO display","use same display naming option as UI");
        SeaPower.OptionsManager.UseNatoNames=false;var native=source.Capture();
        Check(native.Observation!.Contacts[0].Classification!.Label=="Native display" && nato.Profile!.ProfileId!=native.Profile!.ProfileId,
            "naming option changes clear label cache and create a fresh immutable profile");
        Catalog("display_options","Updated display","vessels");SeaPower.IniHandler.CacheVersion++;
        var reloaded=source.Capture();
        Check(reloaded.Observation!.Contacts[0].Classification!.Label=="Updated display" && reloaded.Profile!.ProfileId!=native.Profile!.ProfileId,
            "metadata revision changes clear cache and invalidate the profile");
        SeaPower.Singleton<SeaPower.OptionsManager>.Exists=false;calls=SeaPower.UnitMetadataProvider.LookupCount;
        var unavailable=source.Capture();
        Check(unavailable.State==CaptureState.Snapshot && unavailable.Observation!.Contacts[0].Classification==null &&
            SeaPower.UnitMetadataProvider.LookupCount==calls && !unavailable.Profile!.NativeSettings[6].Known,
            "absent options instance stays unknown without creating/searching a singleton");

        side=PlayerObservationChecks.World();source=Source();track=Track(side);Know(track,"unicode");Catalog("unicode","Type 12M — Émeraude");
        var unicode=source.Capture();
        Check(ContractValidation.Observation(ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(unicode.Observation!)),true)==null,
            "bounded printable display text supports Unicode/spacing, not opaque asset IDs");
        foreach (string invalid in new[] {"", " ", "Whale\nHostile", new string('x',129), "\ud800"})
        {
            Catalog("bad",invalid);Know(track,"bad");SeaPower.IniHandler.CacheVersion++;
            Check(source.Capture().Observation!.Contacts[0].Classification==null,"invalid display text omitted rather than leaked/defaulted");
        }
        var assessment=new ContactClassification {Label="Whale",Basis=ClassificationBasis.ControlledSidePlot};
        Check(ContractValidation.Classification(assessment),"valid display assessment");
        assessment.Basis=ClassificationBasis.Unknown;Check(!ContractValidation.Classification(assessment),"unknown basis not invented");
        assessment.Basis=(ClassificationBasis)99;Check(!ContractValidation.Classification(assessment),"invalid basis rejected");
        assessment.Basis=ClassificationBasis.ReleasedIntelligence;Check(ContractValidation.Classification(assessment),"released intel is a distinct general contract basis");
        assessment.Basis=ClassificationBasis.OperatorDesignation;Check(ContractValidation.Classification(assessment),"operator designation is not sensor truth");
        wire=Encoding.UTF8.GetString(ContractJson.Encode(unicode.Observation!));
        string hostile=wire.Replace("\"classification\":{","\"classification\":{\"true_class_id\":\"hidden\",");
        try {ContractJson.Decode<ObservationEnvelope>(Encoding.UTF8.GetBytes(hostile));throw new Exception("Expected nested whitelist rejection");}
        catch (SerializationException) {Check(true,"classification cannot smuggle a native species/object identifier");}

        side=PlayerObservationChecks.World();source=Source();side.PlottingTable.Vehicles.Clear();
        for (int i=0;i<32;i++)
        {
            var item=new SeaPower.Vehicle {Table=side.PlottingTable,ReportingSide=side,Id=7001+i};Know(item,"known-"+i);Catalog("known-"+i,"Display-"+i);
            side.PlottingTable.Vehicles.Add(item);
        }
        var bounded=source.Capture();int count=0;foreach (var contact in bounded.Observation!.Contacts) if (contact.Classification!=null) count++;
        Check(count==16 && SeaPower.UnitMetadataProvider.LookupCount==0,"at most 16 new codes through loaded dictionary, never version-gated FindCached");
        bounded=source.Capture();count=0;foreach (var contact in bounded.Observation!.Contacts) if (contact.Classification!=null) count++;
        Check(count==32 && SeaPower.UnitMetadataProvider.LookupCount==0,"unresolved optional labels progress on next capture without a backlog");

        side=PlayerObservationChecks.World();source=Source();side.PlottingTable.Vehicles.Clear();
        for (int i=0;i<144;i++)
        {
            var item=new SeaPower.Vehicle {Table=side.PlottingTable,ReportingSide=side,Id=7001+i};Know(item,"cache-"+i);Catalog("cache-"+i,"Display-"+i);
            side.PlottingTable.Vehicles.Add(item);
        }
        for (int capture=0;capture<10;capture++) bounded=source.Capture();
        count=0;foreach (var contact in bounded.Observation!.Contacts) if (contact.Classification!=null) count++;
        Check(count==128 && SeaPower.UnitMetadataProvider.LookupCount==0,"class-label cache is capped, overflow remains unknown without FindCached");
        side=PlayerObservationChecks.World();source=Source();track=Track(side);Know(track,"revision-mismatch");Catalog("revision-mismatch","Whale");
        SeaPower.IniHandler.CacheVersion=106;SeaPower.UnitMetadataProvider.Fixture._dataCacheVersion=97;
        var mismatch=source.Capture();
        Check(mismatch.Observation!.Contacts[0].Classification!.Label=="Whale" && mismatch.Profile!.NativeSettings[8].Value=="97",
            "UI-loaded catalog remains usable after unrelated mission INI revision changes");
        var detailed=new SeaPower.SimpleObjectParameters();detailed._variants["Default"]=new SeaPower.VariantInfo("Whale",detail:"Humpback whale");
        SeaPower.UnitMetadataProvider.Cache[("biologic","revision-mismatch")]=detailed;SeaPower.IniHandler.CacheVersion++;
        track.ReportedRelation=SeaPower.RelationsState.Neutral;track._detTrackHasComponent=true;track._detTrackEpochLive=29;
        var reported=source.Capture();var knownContact=reported.Observation!.Contacts[0];
        Check(knownContact.Classification!.DetailLabel=="Humpback whale","identified public Default display detail is preserved beyond the map class caption");
        Check(knownContact.Affiliation==ContactAffiliation.Neutral && knownContact.AffiliationBasis==AffiliationBasis.ControlledSidePlot,
            "neutrality comes from the same reported relationship as UI, not biological classification");
        Check(knownContact.AgeSimulationSeconds==1,"last detection uses live-session epoch, not UI refresh or adapter first-seen time");
        SeaPower.GameTime.missionElapsedTime=5000;SeaPower.GameTime.missionSessionTime=40;
        Check(source.Capture().Observation!.Contacts[0].AgeSimulationSeconds==11,"saved mission elapsed clock is not mixed with live detection epoch");
        var contractObservation=reported.Observation;
        knownContact.Details=new ContactDetails {TrackState=ContactTrackState.Tracking,Identification=ContactIdentification.Identified,SignalStrengthDecibels=6.5,DetectionsKnown=true,
            Detections=new[] {new ContactDetection {ObserverActorId=contractObservation.OwnUnits[0].ActorId,ObserverLabel="Scamp",SensorLabel="Passive sonar",AgeSimulationSeconds=1}}};
        Check(ContractValidation.Observation(ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(contractObservation)),true)==null,
            "structured UI signal/state/identification/per-observer report ages survive bounded codec");
        knownContact.Details.Detections[0].ObserverActorId="foreign-actor";
        Check(ContractValidation.Observation(contractObservation,true)=="invalid_contact_detection","report handles cannot forge controlled observer authority");
        var invalidation=new ObservationInvalidation {SchemaVersion=1,SessionId="session",SceneGeneration=2,ObjectiveGeneration=0,ExecutionProfileId="profile",LastSnapshotSequence=1,ReasonCode="scene_invalidated"};
        Check(ContractValidation.Invalidation(ContractJson.Decode<ObservationInvalidation>(ContractJson.Encode(invalidation)))==null,"typed lifecycle invalidation codec");
        side=PlayerObservationChecks.World();track=Track(side);source=Source();
        track.ErrorEllipse=new SeaPower.EllipseDisplay {SemiMajorAxis=.2f,SemiMinorAxis=.025f,Heading=37};
        var uncertain=source.Capture();var ellipse=uncertain.Observation!.Contacts[0].UncertaintyEllipse!;
        Check(Math.Abs(ellipse.SemiMajorNauticalMiles-12)<.001 && Math.Abs(ellipse.SemiMinorNauticalMiles-1.5)<.001 && ellipse.MajorAxisTrueDegrees==37,
            "UI angular ellipse axes convert to explicit nautical-mile semi-axes without circularizing");
        Check(ellipse.ConfidenceProbability==null && uncertain.Observation.Contacts[0].UncertaintyRadiusNauticalMiles==null,
            "display ellipse is not silently assigned 95 percent confidence or exact radius");
        Check(ContractValidation.Observation(ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(uncertain.Observation)),true)==null,"elliptical uncertainty round trip");
        track.BearingFan=new SeaPower.FanDisplay {Heading=80,Width=12};track.ThrowOnEstimate=true;
        var directional=source.Capture();var sector=directional.Observation!.Contacts[0].BearingSector!;
        Check(sector.BearingTrueDegrees==80 && sector.HalfWidthDegrees==6 && sector.DisplayRangeNauticalMiles==null &&
            directional.Observation.Contacts[0].PositionEstimate==null,"UI bearing sector preserves direction/width/origin without inventing target range");
        Check(ContractValidation.Observation(ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(directional.Observation)),true)==null,"bearing sector round trip");
        side=PlayerObservationChecks.World();track=Track(side);source=Source();
        var manager=Unity.Entities.World.DefaultGameObjectInjectionWorld!.EntityManager;
        manager.Signal=new SeaPower.IncomingSignalData {_sensorType=8,_incomingSignalValue=6.456};
        track._lastIncomingSignalInfo="Old report 99.9 dB";
        var details=source.Capture().Observation!.Contacts[0].Details!;
        Check(details.SignalStrengthDecibels==6.5 && details.Identification==ContactIdentification.Detected && details.TrackState==ContactTrackState.Tracking,
            "admitted current passive-sonar signal preserves UI decimal precision and native tracking state");
        Check(!details.DetectionsKnown && details.Detections.Length==0,"unmapped observer reports are unknown, not known empty");
        manager.Signal=new SeaPower.IncomingSignalData {_sensorType=10,_incomingSignalValue=6.5};
        details=source.Capture().Observation!.Contacts[0].Details!;
        Check(details.SignalStrengthDecibels==null && details.EsmSignalWatts==6.5,"ESM watts are not mislabeled as sonar dB");
        track.IsDormant.Value=true;track.ReportedRelation=SeaPower.RelationsState.Neutral;
        details=source.Capture().Observation!.Contacts[0].Details!;
        Check(details.TrackState==ContactTrackState.Dormant && details.Identification==ContactIdentification.Classified,
            "dormant and known-side classification follow separate UI state paths");
        track.CachedClass=new SeaPower.SourcedProperty<string>("unreleased-value");track._lastIncomingSignalInfo="Noise 8 dB";
        SeaPower.SharedSensorPicture.ThrowOnRead=true;
        details=source.Capture().Observation!.Contacts[0].Details!;
        Check(details.Identification==ContactIdentification.Identified && details.SignalStrengthDecibels==null && SeaPower.Vehicle.ForbiddenReads==0,
            "details UI checks nullable class presence without reading the unreleased map class value");
        SeaPower.SharedSensorPicture.ThrowOnRead=false;
        track.CachedClass=null;track.IsDormant.Value=false;track.HasLiveTrack=false;
        Check(source.Capture().Observation!.Contacts[0].Details!.TrackState==ContactTrackState.Unknown,"missing live-state mapping does not invent tracking/lost");
        manager.Signal=new SeaPower.IncomingSignalData {_sensorType=8,_incomingSignalValue=99};
        SeaPower.SharedSensorPicture.Report=new SeaPower.SharedSensorReport {HasSignal=1,Signal=new SeaPower.SharedSensorSignal {Data=new SeaPower.IncomingSignalData {_sensorType=8,_incomingSignalValue=4.21}}};
        Check(source.Capture().Observation!.Contacts[0].Details!.SignalStrengthDecibels==4.2,"shared report signal takes priority over cached/local track data");
        SeaPower.SharedSensorPicture.Report=new SeaPower.SharedSensorReport {HasSignal=0};
        Check(source.Capture().Observation!.Contacts[0].Details!.SignalStrengthDecibels==null,"shared report without signal cannot fall back to a local/old signal");
        SeaPower.SharedSensorPicture.Report=null;manager.Signal=null;
        Check(source.Capture().Observation!.Contacts[0].Details!.SignalStrengthDecibels==null,"missing current component never reuses formatted signal cache");
        manager=PlayerReportedMotionChecks.Configure(side,track);
        var observer=(SeaPower.ObjectBase)side._taskforceUnits[0]!;observer.Entity=new Unity.Entities.Entity(20);
        manager.Buffers[(typeof(SeaPower.TrackBufferElement),track.Entity.Id)]=new Unity.Entities.DynamicBuffer<SeaPower.TrackBufferElement>(
            new SeaPower.TrackBufferElement {Track=new Unity.Entities.Entity(21)},new SeaPower.TrackBufferElement {Track=new Unity.Entities.Entity(22)});
        manager.Components[(typeof(SeaPower.TrackComponent),21)]=new SeaPower.TrackComponent {Source=observer.Entity,SensorType="SurfaceRadar",Epoch=new SeaPower.Epoch {Value=27},MaxAge=10};
        manager.Components[(typeof(SeaPower.TrackComponent),22)]=new SeaPower.TrackComponent {Source=observer.Entity,SensorType="Stale Radar",Epoch=new SeaPower.Epoch {Value=1},MaxAge=10};
        var sharedObserver=new Unity.Entities.Entity(23);
        manager.Components[(typeof(SeaPower.SPObject),23)]=new SeaPower.SPObject {Object=new SeaPower.ObjectBase {Owned=false,IdentityName=new SeaPower.StringValue {Value="Published relay"}}};
        var report=new SeaPower.SharedSensorReport {SourceObserver=sharedObserver,
            Observations=new Unity.Entities.DynamicBuffer<SeaPower.SharedSensorObservation>(new SeaPower.SharedSensorObservation {SensorType="PassiveSonar",Epoch=new SeaPower.Epoch {Value=28},MaxAge=10})};
        manager.Components[(typeof(SeaPower.SharedSensorFix),track.Entity.Id)]=new SeaPower.SharedSensorFix {HasReport=1,Report=report};
        var projected=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(source.Capture().Observation!));
        details=projected.Contacts[0].Details!;
        Check(ContractValidation.Observation(projected,true)==null && details.DetectionsKnown && details.Detections.Length==2 && !details.DetectionsTruncated &&
            details.Detections[0].ObserverActorId==projected.OwnUnits[0].ActorId && details.Detections[0].Source=="local" && details.Detections[0].AgeSimulationSeconds==3 &&
            details.Detections[1].ObserverActorId==null && details.Detections[1].ObserverLabel=="Published relay" && details.Detections[1].Source=="shared" && details.Detections[1].AgeSimulationSeconds==2,
            "admitted local and received reports preserve observer and their own epochs; stale rows are excluded");
        manager.Components.Remove((typeof(SeaPower.SPObject),23));
        details=source.Capture().Observation!.Contacts[0].Details!;
        Check(details.Detections.Length==2 && details.Detections[1].ObserverLabel==null,
            "a shared detection does not retain an observer label from an earlier capture");
        var privateSource=new Unity.Entities.Entity(24);
        manager.Components[(typeof(SeaPower.SPObject),24)]=new SeaPower.SPObject {Object=new SeaPower.ObjectBase {Owned=false,ThrowOnDisplayNameShort=true}};
        manager.Components[(typeof(SeaPower.TrackComponent),25)]=new SeaPower.TrackComponent {Source=privateSource,SensorType="Self",Epoch=new SeaPower.Epoch {Value=29},MaxAge=10};
        manager.Buffers[(typeof(SeaPower.TrackBufferElement),track.Entity.Id)]=new Unity.Entities.DynamicBuffer<SeaPower.TrackBufferElement>(
            new SeaPower.TrackBufferElement {Track=new Unity.Entities.Entity(25)},new SeaPower.TrackBufferElement {Track=new Unity.Entities.Entity(21)});
        report.SourceObserver=privateSource;
        report.Observations=new Unity.Entities.DynamicBuffer<SeaPower.SharedSensorObservation>(new SeaPower.SharedSensorObservation {SensorType="Self",Epoch=new SeaPower.Epoch {Value=29},MaxAge=10});
        manager.Components[(typeof(SeaPower.SharedSensorFix),track.Entity.Id)]=new SeaPower.SharedSensorFix {HasReport=1,Report=report};
        var withoutSelf=source.Capture();
        Check(withoutSelf.Observation?.Contacts[0].Details is ContactDetails filtered && filtered.DetectionsKnown && filtered.Detections.Length==1 &&
            filtered.Detections[0].SensorLabel=="SurfaceRadar", "local and shared Self entries are rejected before private observer name access");
        manager.Components[(typeof(SeaPower.DeleteVehicle),track.Entity.Id)]=new SeaPower.DeleteVehicle();
        var lost=source.Capture().Observation!.Contacts[0];
        Check(lost.Details!.TrackState==ContactTrackState.Lost && lost.Details.Detections.Length==0 && lost.ReportedMotion==null,
            "explicit native delete state is lost, not a lingering detection, motion estimate or destruction event");
        manager.Components.Remove((typeof(SeaPower.DeleteVehicle),track.Entity.Id));
        manager.Components.Remove((typeof(SeaPower.SharedSensorFix),track.Entity.Id));
        var bufferKey=(typeof(SeaPower.TrackBufferElement),track.Entity.Id);
        var componentKey=(typeof(SeaPower.VehicleComponent),track.Entity.Id);
        var component=(SeaPower.VehicleComponent)manager.Components[componentKey];
        var slots=new SeaPower.TrackBufferElement[50];
        manager.Buffers[bufferKey]=new Unity.Entities.DynamicBuffer<SeaPower.TrackBufferElement>(slots);
        details=source.Capture().Observation!.Contacts[0].Details!;
        Check(details.DetectionsKnown && details.Detections.Length==0 && !details.DetectionsTruncated && !details.DetectionsScanLimited,
            "native ring padding alone doesn't mean observations were omitted");
        slots[49].Track=new Unity.Entities.Entity(21);slots[0].Track=new Unity.Entities.Entity(26);
        manager.Components[(typeof(SeaPower.TrackComponent),26)]=new SeaPower.TrackComponent {Source=observer.Entity,SensorType="Visual",Epoch=new SeaPower.Epoch {Value=29},MaxAge=10};
        component.TrackBack=1;manager.Components[componentKey]=component;
        details=source.Capture().Observation!.Contacts[0].Details!;
        Check(details.Detections.Length==2 && details.Detections[0].SensorLabel=="Visual" && details.Detections[1].SensorLabel=="SurfaceRadar" &&
            !details.DetectionsTruncated && !details.DetectionsScanLimited,"newest-first traversal wraps across the physical end and includes slots beyond 31");
        for(int i=1;i<=8;i++)
        {
            slots[i].Track=new Unity.Entities.Entity(30+i);
            manager.Components[(typeof(SeaPower.TrackComponent),30+i)]=new SeaPower.TrackComponent {Source=observer.Entity,SensorType="Sensor "+i,Epoch=new SeaPower.Epoch {Value=29},MaxAge=10};
        }
        component.TrackBack=9;manager.Components[componentKey]=component;
        details=source.Capture().Observation!.Contacts[0].Details!;
        Check(details.Detections.Length==8 && details.DetectionsTruncated && !details.DetectionsScanLimited,"only omitted eligible rows trigger the report cap flag");
        manager.Buffers[bufferKey]=new Unity.Entities.DynamicBuffer<SeaPower.TrackBufferElement>(new SeaPower.TrackBufferElement[51]);
        details=source.Capture().Observation!.Contacts[0].Details!;
        Check(details.Detections.Length==0 && !details.DetectionsTruncated && details.DetectionsScanLimited,"a scan budget and the output row cap are independent");
        Unity.Entities.World.DefaultGameObjectInjectionWorld=null;
        Check(source.Capture().Observation!.Contacts[0].Details!.SignalStrengthDecibels==null,"missing ECS world remains unknown without creation or target fallback");

        foreach (Action<ContactUncertaintyEllipse> corrupt in new Action<ContactUncertaintyEllipse>[] {
            e=>e.SemiMajorNauticalMiles=-1,e=>e.SemiMinorNauticalMiles=13,e=>e.MajorAxisTrueDegrees=360,
            e=>e.ConfidenceProbability=0,e=>e.ConfidenceProbability=double.NaN})
        {
            var invalid=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(uncertain.Observation));corrupt(invalid.Contacts[0].UncertaintyEllipse!);
            Check(ContractValidation.Observation(invalid,true)=="invalid_uncertainty_ellipse","invalid ellipse rejected");
        }
        var circular=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(uncertain.Observation));circular.Contacts[0].UncertaintyRadiusNauticalMiles=1;
        Check(ContractValidation.Observation(circular,true)=="invalid_uncertainty_ellipse","ellipse cannot also claim a circular radius");
        foreach (Action<ContactBearingSector> corrupt in new Action<ContactBearingSector>[] {
            s=>s.HalfWidthDegrees=0,s=>s.HalfWidthDegrees=181,s=>s.BearingTrueDegrees=-1,
            s=>s.DisplayRangeNauticalMiles=double.PositiveInfinity,s=>s.OriginEstimate.LatitudeDegrees=91})
        {
            var invalid=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(directional.Observation));corrupt(invalid.Contacts[0].BearingSector!);
            Check(ContractValidation.Observation(invalid,true)=="invalid_bearing_sector","invalid bearing sector rejected");
        }
        var reportObservation=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(reported.Observation));
        var reportContact=reportObservation.Contacts[0];reportContact.Details!.Detections[0].ObserverActorId=reportObservation.OwnUnits[0].ActorId;
        reportContact.Details.DetectionsKnown=false;
        Check(ContractValidation.Observation(reportObservation,true)=="invalid_contact_details","unknown reports cannot carry a known report list");
        reportContact.Details.DetectionsKnown=true;reportContact.Details.Detections=new ContactDetection[9];
        Check(ContractValidation.Observation(reportObservation,true)=="invalid_contact_details","per-contact report count bounded before iteration");
        foreach (string invalid in new[] {"",new string('x',129),"Scamp\nforged","\ud800"})
        {
            reportContact.Details.Detections=new[] {new ContactDetection {ObserverLabel=invalid,SensorLabel="Passive sonar"}};
            Check(ContractValidation.Observation(reportObservation,true)=="invalid_contact_detection","invalid released observer label rejected");
        }
        Signatures();
        Console.WriteLine("Player-classification invariants passed: "+assertions+" (authored poison source; no native run/model).");
    }

    private static void Signatures()
    {
        var side=PlayerObservationChecks.World();var contact=Track(side);var manager=PlayerReportedMotionChecks.Configure(side,contact);
        var catalog=SeaPower.SensorMetadataProvider.Fixture=new SeaPower.SensorMetadataProvider();
        const string weather="Radar_Weather_Radar";
        catalog.SignatureIdMap[67]=weather;catalog.CategoryMap[weather]="ESM";
        catalog.SignatureIdMap[68]="Radar_Unobserved";catalog.CategoryMap["Radar_Unobserved"]="ESM";
        var state=(typeof(SeaPower.DetectedSignature),3);
        manager.Components[state]=new SeaPower.DetectedSignature {SetBits=new[]{67}};
        manager.Components[(state.Item1,2)]=new SeaPower.DetectedSignature {SetBits=new[]{68}};
        var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"authored-signatures",companionIdentity:new CompanionMatchIdentity());
        var observation=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(source.Capture().Observation!));
        var row=observation.Contacts[0];var signatures=row.Details!.DetectedSignatures!;
        Check(ContractValidation.Observation(observation,true)==null && signatures.Length==1 && signatures[0].Key==weather &&
            signatures[0].Label=="Airliner Weather Radar" && signatures[0].Category=="ESM" && row.Classification==null && row.Affiliation==ContactAffiliation.Unknown,
            "only the observed state bit is decoded, independent of classification and affiliation");
        signatures[0].Category="ESM\nforged";
        Check(ContractValidation.Observation(observation,true)=="invalid_contact_signatures","signature text uses the detached contract boundary");

        var bits=new int[ContractValidation.MaximumContactSignatures+1];
        for(int i=0;i<bits.Length;i++)
        {
            bits[i]=100+i;var key="Radar_Fixture"+i;catalog.SignatureIdMap[bits[i]]=key;catalog.CategoryMap[key]="ESM";
        }
        manager.Components[state]=new SeaPower.DetectedSignature {SetBits=bits};
        var capped=source.Capture().Observation!.Contacts[0].Details!;
        Check(capped.DetectedSignatures?.Length==ContractValidation.MaximumContactSignatures && capped.DetectedSignaturesTruncated,"signature output is bounded and reports truncation");
        manager.Components[state]=new SeaPower.DetectedSignature {SetBits=Array.Empty<int>()};
        Check(source.Capture().Observation!.Contacts[0].Details!.DetectedSignatures?.Length==0,"an empty observed state differs from an unavailable component");

        var componentKey=(typeof(SeaPower.VehicleComponent),contact.Entity.Id);
        var component=(SeaPower.VehicleComponent)manager.Components[componentKey];component.ReportingSide=new Unity.Entities.Entity(99);
        manager.Components[componentKey]=component;int reads=manager.SignatureReads;
        Check(source.Capture().Observation!.Contacts[0].Details!.DetectedSignatures==null && manager.SignatureReads==reads,"foreign receiver state is not read");
        component.ReportingSide=side.Entity;manager.Components[componentKey]=component;
        manager.Components[(typeof(SeaPower.SelfTrack),3)]=new SeaPower.SelfTrack();
        Check(source.Capture().Observation!.Contacts[0].Details!.DetectedSignatures==null && manager.SignatureReads==reads,"self state is not read");
        SeaPower.SensorMetadataProvider.Fixture=new SeaPower.SensorMetadataProvider();
    }
}
