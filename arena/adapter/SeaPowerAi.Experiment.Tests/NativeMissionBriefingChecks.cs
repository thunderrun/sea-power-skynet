using System;
using System.IO;
using System.Reflection;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests
{
    public static class NativeMissionBriefingChecks
    {
        private static void Check(bool value,string name) {if (!value) throw new Exception("Native briefing: "+name);}
        public static void Run()
        {
            SeaPower.Singleton<SeaPower.EventLog>.Exists=true;
            SeaPower.EventLog.Fixture=new SeaPower.EventLog();
            string text=new string('x',127)+"\U0001f6a2\nNative side orders.";
            SeaPower.EventLog.Fixture.MissionBriefing.Value=text;
            var reader=new NativeMissionBriefingReader(Assembly.GetExecutingAssembly());
            var first=reader.Capture();long revision=reader.Revision;
            Check(first.Known && string.Concat(first.TextChunks)==text && first.TextChunks[0].Length==127,"cached side text captured without UI, preserving Unicode");
            reader.Capture();Check(reader.Revision==revision,"unchanged cache does not invalidate decisions");
            Check(ContractValidation.Briefing(ContractJson.Decode<MissionBriefing>(ContractJson.Encode(first)))==null,"text crosses existing bounded DTO codec");
            SeaPower.Singleton<SeaPower.EventLog>.Exists=false;
            Check(!reader.Capture().Known,"missing cache is unknown, never auto-created or replaced with prior text");
            SeaPower.Singleton<SeaPower.EventLog>.Exists=true;
            SeaPower.EventLog.Fixture.MissionBriefing.Value=new string('x',8193);
            Check(!reader.Capture().Known,"oversized native text is not silently truncated into different orders");

            var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();var ship=new SeaPower.Vessel();side._taskforceUnits.Add(ship);
            SeaPower.EventLog.Fixture.MissionBriefing.Value="Initial mission assignment.";
            var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"authored-headless-intent",allowSurfaceCommands:true,captureMissionBriefing:true);
            var snapshot=source.Capture().Observation!;
            var executor=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source,requireExplicitSelection:true);
            executor.TrySelectActor(snapshot.SceneGeneration,snapshot.OwnUnits[0].ActorId,out _);
            var capture=source.Capture();snapshot=capture.Observation!;executor.ProjectCapabilities(snapshot);
            var broker=new SurfaceCommandBroker(executor);broker.Retain(snapshot,1000);
            Check(snapshot.PlayerObjectives==null && snapshot.MissionBriefing!.Known && snapshot.ObjectiveGeneration==1,"briefing-only feature supplies intent without UI/objective opt-in");
            Check(broker.Submit(ContractJson.Encode(SurfaceCommandBrokerChecks.Command(snapshot)),1001).Stage==FeedbackStage.Queued,"current intent can authorize an ordinary task");
            SeaPower.EventLog.Fixture.MissionBriefing.Value="Assignment changed during planning.";
            broker.ApplyNext(1002);
            Check(broker.TryTakeFeedback(out var result) && result!.Stage==FeedbackStage.Rejected && ship._userRoot.AddCalls==0,"changed native orders invalidate queued work at the existing application boundary");
            var updated=source.Capture().Observation!;
            Check(updated.ObjectiveGeneration==2 && updated.SceneGeneration==snapshot.SceneGeneration && updated.ExecutionProfileId==snapshot.ExecutionProfileId,"intent revision preserves actor/scene/profile lifetime");
            source.Invalidate();SeaPower.EventLog.Fixture.MissionBriefing.Value="";
            Check(!source.Capture().Observation!.MissionBriefing!.Known,"new scene never restores an old briefing from adapter memory");
            SeaPower.SceneCreator.Fixture.PlayerSideName="Taskforce2";
            SeaPower.SceneCreator.Fixture.MissionIni.Values[("Language_en","Taskforce2StartMessage")]="Initial orders for the controlled side.";
            SeaPower.SceneCreator.Fixture.MissionIni.Values[("Language_en","Taskforce1StartMessage")]="Another side's private orders.";
            SeaPower.LanguageResourceHandler.Fixture.Language="fr";
            var initialOrders=reader.Capture();
            Check(initialOrders.Known && initialOrders.Source=="native_start_orders" && string.Concat(initialOrders.TextChunks)=="Initial orders for the controlled side.",
                 "empty legacy cache falls back to actual side initial orders in loaded mission memory, including language fallback");
            SeaPower.SceneCreator.Fixture.MissionIni.Values.Remove(("Language_en","Taskforce2StartMessage"));
            SeaPower.SceneCreator.Fixture.MissionIni.Values[("Language_en","Description")]="Opening scenario description.";
            Check(reader.Capture().Source=="published_scenario_description", "falls back to the published description without opening a scenario pane");
            var ini=SeaPower.SceneCreator.Fixture.MissionIni;
            ini.Values[("Language_en","Taskforce2StartMessage")]="Initial orders for the controlled side.";
            ini.Values[("Language_fr","MissionBriefingLeftPane")]=@"missions\_briefing\Orders_fr.xml";
            SeaPower.Globals.currentMissionFilePath=@"Z:\Sea Power\Sea Power_Data\StreamingAssets\original\missions\Example\Mission.ini";
            SeaPower.EventLog.Fixture.MissionBriefing.Value="Distinct legacy briefing.";
            var opening=ContractJson.Decode<MissionBriefing>(ContractJson.Encode(reader.Capture()));
            Check(ContractValidation.Briefing(opening)==null && opening.Source=="native_side_cache" &&
                string.Concat(opening.ScenarioDescriptionChunks!)=="Opening scenario description." &&
                string.Concat(opening.InitialOrdersChunks!)=="Initial orders for the controlled side.","legacy cache does not hide the other opening sources");
            Check(opening.BriefingTextPanes?.Length==2 && opening.BriefingTextPanes[0]=="missions/Example/Mission_briefing/Orders_fr.xml" &&
                opening.BriefingTextPanes[1]=="missions/Example/Mission_briefing/BriefingText_en.xml","localized pane override and default English path are stock-relative");
            SeaPower.Globals.currentMissionFilePath="";
            SeaPower.EventLog.Fixture.MissionBriefing.Value="";
            SeaPower.EventLog.Fixture.Intelligence.Add(new SeaPower.PublishedIntelFixture {IntelligenceText="Released intelligence."});
            Check(reader.ReleasedIntelligence().Length==1 && reader.ReleasedIntelligence()[0].TextChunks[0]=="Released intelligence.", "reads published reports only");
            SeaPower.SceneCreator.Fixture.MissionIni.Values.Clear();SeaPower.LanguageResourceHandler.Fixture.Language="en";
            var manager=SeaPower.MissionManager.Fixture;manager.OnMapAreas.Clear();
            var exit=new SeapowerUI.OnMapAreaViewModel {Label="Exit area",Position=new SeaPower.GeoPosition(31,41),Radius=3.5f*27.559496f};
            manager.OnMapAreas.Add(exit);manager.OnMapAreas.Add(new SeapowerUI.OnMapAreaViewModel {VisibleForCurrentSide=false,PoisonPosition=true});
            var areasReader=new NativeMissionAreasReader(Assembly.GetExecutingAssembly());var regions=areasReader.Capture();
            Check(regions.Known && regions.Entries.Length==1 && regions.Entries[0].Center.LatitudeDegrees==31 &&
                regions.Entries[0].RadiusNauticalMiles==3.5 && ContractValidation.Areas(regions)==null,
                "native side-area cache supplies center and radius in nmi without UI/trigger/anchor-object traversal");
            exit.PositionAnchor=new object();areasReader.Capture();long areaRevision=areasReader.Revision;exit.Position=new SeaPower.GeoPosition(31.001,41);
            Check(areasReader.Capture().Entries[0].Center.LatitudeDegrees==31.001 && areasReader.Revision==areaRevision,"moving center stays fresh without invalidating the mission every snapshot");
            exit.Radius=4*27.559496f;Check(areasReader.Capture().Entries[0].RadiusNauticalMiles==4 && areasReader.Revision>areaRevision,"radius changes revise a moving area too");
            areaRevision=areasReader.Revision;exit.IsEnabled=false;Check(areasReader.Capture().Entries.Length==0 && areasReader.Revision>areaRevision,"native activation changes revise available mission areas");
            var popup=new NativeMissionPopup(Assembly.GetExecutingAssembly());
            var data=new SeaPower.MissionPopupData {MessageRole="Intro",Header="New orders",Body="Proceed on the published route."};
            var report=popup.ReadReport(data);
            Check(report?.Kind=="briefing" && string.Concat(report.TextChunks)==data.Header+"\n\n"+data.Body,"captures the popup text before acknowledging it");
            var command=new SeapowerUI.PopupCommand();
            popup.Acknowledge(new SeapowerUI.Modal {ActionCommand=command});
            Check(command.Acknowledgements==1,"native primary command works on a modal with no Window close method");
            data.PopupStyle="Outro";
            Check(popup.ReadReport(data)==null,"outro is not an informational popup");
            var readTime=new MissionBriefingPolicy();var a=new object();var b=new object();
            readTime.Pausing(true,true,false);Check(!readTime.OwnsPause,"a loaded popup cannot inherit a player's pre-existing pause");
            readTime.Pausing(true,false,false);readTime.Pausing(true,true,true);Check(readTime.OwnsPause,"stacked native message pauses retain ownership");
            readTime.Pausing(false,true,true);Check(!readTime.OwnsPause,"a subsequent menu, replay or player pause revokes permission despite the message flag");
            Check(!readTime.Elapsed(a,0)&&!readTime.Elapsed(a,29.9),"give the player the full reading interval");
            Check(!readTime.Elapsed(b,30)&&!readTime.Elapsed(b,59),"a replaced dialog never inherits its predecessor's timeout");
            readTime.Reset();Check(!readTime.Elapsed(b,65)&&readTime.Elapsed(b,95)&&!readTime.Elapsed(b,130),"re-enable starts a new interval and the native action runs only once");
            CheckAutoExit();
            CheckInlineImageStaging();
            CheckMapAnnotationsAndOpposingAreas();
            Console.WriteLine("Native mission briefing checks passed (authored native cache; no UI/game/model).");
        }

        private static void CheckAutoExit()
        {
            var exit=new MissionAutoExitPolicy();var timer=new MissionBriefingPolicy();var outro=new object();
            Check(!exit.ExitDue(100,false,false) && !MissionBriefingPolicy.CanAcknowledge(playerAi:true,outro:true,exit.Continuing),
                "player AI alone leaves Continue to the player");
            Check(!exit.ExitDue(120,true,false) && MissionBriefingPolicy.CanAcknowledge(playerAi:false,outro:true,exit.Continuing) &&
                timer.Elapsed(outro,10,exit.Continuing) && !timer.Elapsed(outro,11,exit.Continuing),"auto-exit continues a scored outro once without player AI");
            Check(!exit.ExitDue(120,true,false) && MissionBriefingPolicy.CanAcknowledge(playerAi:false,outro:false,exit.Continuing) &&
                timer.Elapsed(new object(),700,exit.Continuing),"a long message pause spends no mission time and follow-up messages are acknowledged");
            Check(!exit.ExitDue(719.9,true,false) && exit.ExitDue(720,true,false),"exit ten mission minutes after the first score");
            exit.Clear();
            Check(!exit.Continuing && !exit.ExitDue(800,true,false),"disabling auto-exit or unloading cancels the old deadline");
            Check(!exit.ExitDue(1400,true,true) && exit.Continuing && !exit.ExitDue(1410,false,true) && exit.Continuing,
                "a native end timer keeps running through messages and opens its own debrief even when the score is pending");
        }

        private static void CheckMapAnnotationsAndOpposingAreas()
        {
            var ini=SeaPower.SceneCreator.Fixture.MissionIni;ini.Values.Clear();
            SeaPower.SceneCreator.Fixture.PlayerSideName="Taskforce1";
            SeaPower.SceneCreator.Fixture.EnemySideName="Taskforce2";
            SeaPower.LanguageResourceHandler.Fixture.Language="en";
            ini.Values[("MapSymbols","NumberOfSymbols")]="4";
            ini.Values[("MapSymbols","Symbol1")]="MapSymbol_Airfield";
            ini.Values[("MapSymbols","Symbol2")]="MapSymbol_BriefingOnly";
            ini.Values[("MapSymbols","Symbol3")]="MapSymbol_Route";
            ini.Values[("MapSymbols","Symbol4")]="MapSymbol_ObjCircle";
            ini.Values[("MapSymbol_Airfield","Kind")]="Label";
            ini.Values[("MapSymbol_Airfield","LabelKey")]="AirfieldLabel";
            ini.Values[("MapSymbol_Airfield","GeoPoint")]="-51.6859,-57.77827";
            ini.Values[("MapSymbol_Airfield","VisibleIn")]="CampaignMap,BriefingMap,Mission";
            ini.Values[("Language_en","AirfieldLabel")]="Stanley Airfield";
            ini.Values[("MapSymbol_BriefingOnly","Kind")]="UnitIcon";
            ini.Values[("MapSymbol_BriefingOnly","GeoPoint")]="-51.7,-57.8";
            ini.Values[("MapSymbol_BriefingOnly","VisibleIn")]="CampaignMap,BriefingMap";
            ini.Values[("MapSymbol_Route","Kind")]="Line";
            ini.Values[("MapSymbol_Route","Color")]="Blue";
            ini.Values[("MapSymbol_Route","NumberOfGeoPoints")]="2";
            ini.Values[("MapSymbol_Route","GeoPoint1")]="-9,-15.5";
            ini.Values[("MapSymbol_Route","GeoPoint2")]="-51.68,-57.77";
            ini.Values[("MapSymbol_Route","VisibleIn")]="BriefingMap,Mission";
            ini.Values[("MapSymbol_ObjCircle","Kind")]="Circle";
            ini.Values[("MapSymbol_ObjCircle","LabelKey")]="ObjCircleLabel";
            ini.Values[("MapSymbol_ObjCircle","GeoPoint")]="-51.65,-57.73";
            ini.Values[("MapSymbol_ObjCircle","RadiusNm")]="12.5";
            ini.Values[("MapSymbol_ObjCircle","VisibleIn")]="Mission";
            ini.Values[("Language_en","ObjCircleLabel_en")]="Landing Zone";
            ini.Values[("Zones","NumberOfZones")]="2";
            ini.Values[("Zones","Zone1")]="Zone_Player";
            ini.Values[("Zones","Zone2")]="Zone_Opponent";
            ini.Values[("Zone_Player","Type")]="Deployment";
            ini.Values[("Zone_Player","Shape")]="Rectangle";
            ini.Values[("Zone_Player","Side")]="Taskforce1";
            ini.Values[("Zone_Player","GeoPoint")]="-51.5,-57.5";
            ini.Values[("Zone_Player","WidthNm")]="10";
            ini.Values[("Zone_Player","HeightNm")]="20";
            ini.Values[("Zone_Player","VisibleIn")]="CampaignMap,BriefingMap,Mission";
            ini.Values[("Zone_Opponent","Type")]="Patrol";
            ini.Values[("Zone_Opponent","Shape")]="Circle";
            ini.Values[("Zone_Opponent","Side")]="Taskforce2";
            ini.Values[("Zone_Opponent","GeoPoint")]="-52.0,-58.0";
            ini.Values[("Zone_Opponent","RadiusNm")]="15";
            ini.Values[("Zone_Opponent","VisibleIn")]="Mission";

            var manager=SeaPower.MissionManager.Fixture;
            manager.OnMapPoints.Clear();
            manager.OnMapPoints.Add(new SeapowerUI.OnMapPointViewModel {Label="Datum A",Position=new SeaPower.GeoPosition(32.5,42.5),Visible=true});
            manager.OnMapPoints.Add(new SeapowerUI.OnMapPointViewModel {Label="Hidden",Position=new SeaPower.GeoPosition(33,43),Visible=false});

            var playerTf=new SeaPower.Taskforce();
            playerTf._patrolZones.Add(new SeaPower.PatrolZone {
                _zoneID="CAP_1",_zoneName="North CAP",_zoneType=SeaPower.PatrolZone.ZoneType.CAP,
                CenterPosition=new SeaPower.GeoPosition(-51.5,-57.6),_patrolAltitudeFeet=15000f,IsAttachedToUnit=true,
                Points=new System.Collections.Generic.List<SeaPower.GeoPosition>{new(-51.4,-57.5),new(-51.6,-57.5),new(-51.5,-57.7)},
            });
            var oppTf=new SeaPower.Taskforce();
            oppTf._patrolZones.Add(new SeaPower.PatrolZone {
                _zoneID="CAP_Red",_zoneName="Red CAP",_zoneType=SeaPower.PatrolZone.ZoneType.CAP,
                CenterPosition=new SeaPower.GeoPosition(-52.5,-58.5),
                Points=new System.Collections.Generic.List<SeaPower.GeoPosition>{new(-52.4,-58.4),new(-52.6,-58.6)},
            });

            var playerAnnReader=new NativeMapAnnotationsReader(Assembly.GetExecutingAssembly(),opposing:false);
            var playerAnns=playerAnnReader.Capture(playerTf);
            Check(playerAnns.Known && ContractValidation.Annotations(playerAnns)==null,"player map annotations validate cleanly");
            Check(ContractValidation.Annotations(ContractJson.Decode<MapAnnotations>(ContractJson.Encode(playerAnns)))==null,"map annotations round-trip through ContractJson");
            Check(Array.Exists(playerAnns.Entries,e=>e.Kind=="label" && e.Label=="Stanley Airfield"),"captures Mission-visible authored label");
            Check(!Array.Exists(playerAnns.Entries,e=>e.AnnotationId.Contains("BriefingOnly")),"excludes briefing-only map symbols");
            Check(Array.Exists(playerAnns.Entries,e=>e.Kind=="line" && e.Points?.Length==2),"captures Mission-visible authored line");
            Check(Array.Exists(playerAnns.Entries,e=>e.Kind=="circle" && e.Label=="Landing Zone" && e.RadiusNauticalMiles==12.5),"captures localized suffixed label and circle radius");
            Check(Array.Exists(playerAnns.Entries,e=>e.Source=="authored_zone" && e.Kind=="rectangle" && e.WidthNauticalMiles==10),"captures controlled-side authored zone");
            Check(!Array.Exists(playerAnns.Entries,e=>e.AnnotationId.Contains("Zone_Opponent")),"never leaks opposing side authored zone to player");
            Check(Array.Exists(playerAnns.Entries,e=>e.Source=="map_point" && e.Label=="Datum A"),"captures visible OnMapPoints");
            Check(!Array.Exists(playerAnns.Entries,e=>e.Label=="Hidden"),"skips invisible OnMapPoints");
            Check(Array.Exists(playerAnns.Entries,e=>e.Source=="patrol_zone" && e.Label=="North CAP" && e.ZoneType=="CAP" && e.AltitudeFeet==15000 && e.Moving),"captures own patrol zones");
            Check(!Array.Exists(playerAnns.Entries,e=>e.Label=="Red CAP"),"never leaks opponent patrol zone to player");

            var oppAnnReader=new NativeMapAnnotationsReader(Assembly.GetExecutingAssembly(),opposing:true);
            var oppAnns=oppAnnReader.Capture(oppTf);
            Check(oppAnns.Known && ContractValidation.Annotations(oppAnns)==null,"opposing map annotations validate cleanly");
            Check(Array.Exists(oppAnns.Entries,e=>e.AnnotationId.Contains("Zone_Opponent")),"opposing side sees its own authored zone");
            Check(!Array.Exists(oppAnns.Entries,e=>e.AnnotationId.Contains("Zone_Player")),"opposing side never sees player authored zone");
            Check(Array.Exists(oppAnns.Entries,e=>e.Source=="patrol_zone" && e.Label=="Red CAP"),"opposing side sees its own patrol zone");
            Check(!Array.Exists(oppAnns.Entries,e=>e.Source=="map_point"),"opposing side does not read player OnMapPoints");

            // Opposing-side mission areas strictly honor AreaDisplaySide, including runtime unkeyed conditions
            // (SceneCreator.ReadCondition does not populate Condition._key during gameplay) and nested conditions.
            manager.OnMapAreas.Clear();
            var trigBoth=new SeaPower.Trigger();trigBoth.Conditions.Add(new SeaPower.Condition {_key="C1",_conditionAreaDisplaySide="Both"});
            var trigBlue=new SeaPower.Trigger();trigBlue.Conditions.Add(new SeaPower.Condition {_key="C2",_conditionAreaDisplaySide="Blue"});
            var trigRed=new SeaPower.Trigger();trigRed.Conditions.Add(new SeaPower.Condition {_key="C3",_conditionAreaDisplaySide="Red"});
            var trigRuntime=new SeaPower.Trigger();
            trigRuntime.Conditions.Add(new SeaPower.Condition {
                _key="",_conditionAreaDisplaySide="Both",_conditionAreaLabel="Sirte SAM Battery",
                _conditionAreaRadius=110.23798f,_conditionPosition=(true,new SeaPower.GeoPosition(31.1559,16.8558))});
            var nestedParent=new SeaPower.Condition {_key=""};
            nestedParent.Conditions.Add(new SeaPower.Condition {
                _key="",_conditionAreaDisplaySide="Red",_conditionAreaLabel="Nested Red Area",
                _conditionAreaRadius=27.559496f,_conditionPosition=(true,new SeaPower.GeoPosition(32.5,17.5))});
            nestedParent.Conditions.Add(new SeaPower.Condition {
                _key="",_conditionAreaDisplaySide="Blue",_conditionAreaLabel="Nested Blue Area",
                _conditionAreaRadius=27.559496f,_conditionPosition=(true,new SeaPower.GeoPosition(32.6,17.6))});
            trigRuntime.Conditions.Add(nestedParent);
            var trigConflict=new SeaPower.Trigger();
            trigConflict.Conditions.Add(new SeaPower.Condition {
                _key="",_conditionAreaDisplaySide="Both",_conditionAreaLabel="Ambiguous",
                _conditionAreaRadius=27.559496f,_conditionPosition=(true,new SeaPower.GeoPosition(34,19))});
            trigConflict.Conditions.Add(new SeaPower.Condition {
                _key="",_conditionAreaDisplaySide="Blue",_conditionAreaLabel="Ambiguous",
                _conditionAreaRadius=27.559496f,_conditionPosition=(true,new SeaPower.GeoPosition(34,19))});

            manager.OnMapAreas.Add(new SeapowerUI.OnMapAreaViewModel {Label="Shared Zone",Position=new SeaPower.GeoPosition(30,40),Radius=27.559496f,_key="C1",OpposingTrigger=trigBoth});
            manager.OnMapAreas.Add(new SeapowerUI.OnMapAreaViewModel {Label="Player Only",Position=new SeaPower.GeoPosition(31,41),Radius=27.559496f,_key="C2",OpposingTrigger=trigBlue});
            manager.OnMapAreas.Add(new SeapowerUI.OnMapAreaViewModel {Label="Red Objective",Position=new SeaPower.GeoPosition(32,42),Radius=55.118992f,_key="C3",OpposingTrigger=trigRed});
            manager.OnMapAreas.Add(new SeapowerUI.OnMapAreaViewModel {Label="Unkeyed Area",Position=new SeaPower.GeoPosition(33,43),Radius=27.559496f,_key="",OpposingTrigger=trigBoth});
            manager.OnMapAreas.Add(new SeapowerUI.OnMapAreaViewModel {Label="Sirte SAM Battery",Position=new SeaPower.GeoPosition(31.1559,16.8558),Radius=110.23798f,_key="",OpposingTrigger=trigRuntime});
            manager.OnMapAreas.Add(new SeapowerUI.OnMapAreaViewModel {Label="Nested Red Area",Position=new SeaPower.GeoPosition(32.5,17.5),Radius=27.559496f,_key="",OpposingTrigger=trigRuntime});
            manager.OnMapAreas.Add(new SeapowerUI.OnMapAreaViewModel {Label="Nested Blue Area",Position=new SeaPower.GeoPosition(32.6,17.6),Radius=27.559496f,_key="",OpposingTrigger=trigRuntime});
            manager.OnMapAreas.Add(new SeapowerUI.OnMapAreaViewModel {Label="Ambiguous",Position=new SeaPower.GeoPosition(34,19),Radius=27.559496f,_key="",OpposingTrigger=trigConflict});
            var oppAreas=new NativeMissionAreasReader(Assembly.GetExecutingAssembly(),includeRadius:true,opposing:true,strictBindings:true).Capture();
            Check(oppAreas.Known && oppAreas.Entries.Length==4 &&
                Array.Exists(oppAreas.Entries,e=>e.Label=="Shared Zone") &&
                Array.Exists(oppAreas.Entries,e=>e.Label=="Red Objective") &&
                Array.Exists(oppAreas.Entries,e=>e.Label=="Sirte SAM Battery") &&
                Array.Exists(oppAreas.Entries,e=>e.Label=="Nested Red Area") &&
                !Array.Exists(oppAreas.Entries,e=>e.Label=="Player Only") &&
                !Array.Exists(oppAreas.Entries,e=>e.Label=="Nested Blue Area") &&
                !Array.Exists(oppAreas.Entries,e=>e.Label=="Ambiguous") &&
                !Array.Exists(oppAreas.Entries,e=>e.Label=="Unkeyed Area"),
                "opposing mission areas include keyed and runtime unkeyed Both/Red areas while failing closed on Blue, unmatched, and conflicting areas");

            manager.OnMapPoints.Clear();manager.OnMapAreas.Clear();ini.Values.Clear();
        }

        private static void CheckInlineImageStaging()
        {
            string xml="""
                <Border>
                  <Grid>
                    <Grid.OpacityMask><ImageBrush ImageSource="{Binding Assets[briefing_print_grain]}" Stretch="Fill"/></Grid.OpacityMask>
                    <Image Source="{Binding Assets[ts_banner]}" Width="250"/>
                    <Image Source="{Binding Assets[ts_banner_de]}" Width="250"/>
                    <Image Source="{Binding Assets[paper_overlay]}" IsHitTestVisible="False"/>
                    <Image Source="{Binding Assets[faint_mark]}" Opacity="0.2"/>
                    <Image Source="{Binding Assets[hidden_diagram]}" Visibility="Collapsed"/>
                    <!-- <Image Source="{Binding Assets[Commented_Out]}"/> -->
                    <Image Source="{Binding Assets[../escape]}"/>
                    <Image Source="{Binding Assets[Attachment_A_Tanker_Plan]}" Stretch="Uniform"/>
                    <Image Source="{Binding Assets[Attachment_A_Tanker_Plan]}" Stretch="Uniform"/>
                    <Image Source="{Binding Assets[Diagram_B]}" Stretch="Uniform"/>
                  </Grid>
                </Border>
                """;
            var keys=BriefingInlineImages.ExtractKeys(xml);
            Check(keys.Count==2 && keys[0]=="Attachment_A_Tanker_Plan" && keys[1]=="Diagram_B","extracts only substantive deduplicated inline image keys");
            string root=Path.Combine(Path.GetTempPath(),"spai-inline-images-"+Guid.NewGuid().ToString("N"));
            try
            {
                string assets=Path.Combine(root,"source"),stage=Path.Combine(root,"stage");
                Directory.CreateDirectory(assets);Directory.CreateDirectory(stage);
                byte[] png={0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A,0x00,0x00,0x00,0x0D};
                File.WriteAllBytes(Path.Combine(assets,"Attachment_A_Tanker_Plan.png"),png);
                File.WriteAllBytes(Path.Combine(assets,"Diagram_B.png"),new byte[]{0x00,0x01,0x02,0x03}); // bogus magic bytes
                BriefingInlineImages.Stage(stage,xml,new[]{assets});
                string manifestPath=Path.Combine(stage,BriefingInlineImages.ManifestFileName);
                Check(File.Exists(manifestPath),"writes briefing-images manifest for valid inline images");
                string[] lines=File.ReadAllLines(manifestPath);
                Check(lines.Length==1 && lines[0]=="Attachment_A_Tanker_Plan\t00-Attachment_A_Tanker_Plan.png\timage/png","stages only validated images with expected manifest entry");
                Check(File.Exists(Path.Combine(stage,BriefingInlineImages.AssetsDirectoryName,"00-Attachment_A_Tanker_Plan.png")),"stages image bytes in briefing-assets");
                BriefingInlineImages.Stage(stage,"<StackPanel><TextBlock Text=\"Plain text only\"/></StackPanel>",new[]{assets});
                Check(!File.Exists(manifestPath) && !Directory.Exists(Path.Combine(stage,BriefingInlineImages.AssetsDirectoryName)),"clears staged manifest and directory when next mission has no inline images");
            }
            finally{if(Directory.Exists(root))Directory.Delete(root,true);}
        }
    }
}
namespace SeapowerUI
{
    public sealed class Modal {public PopupCommand? ActionCommand {get;set;}}
    public sealed class PopupCommand
    {
        public int Acknowledgements {get;private set;}
        public void Execute(object? parameter) {if (parameter!=null) throw new Exception("unexpected button parameter");Acknowledgements++;}
    }
    public sealed class OnMapAreaViewModel
    {
        public bool VisibleForCurrentSide {get;set;}=true;
        public bool IsEnabled {get;set;}=true;
        public string Label {get;set;}="";
        private SeaPower.GeoPosition position;
        public bool PoisonPosition;
        public SeaPower.GeoPosition Position {get=>PoisonPosition ? throw new Exception("other side area position") : position;set=>position=value;}
        public float Radius {get;set;}
        public object? PositionAnchor {get;set;}
        public bool Completed {get;set;}
        public string _key="";
        public object? OpposingTrigger;
        public object ParentTrigger=>OpposingTrigger ?? throw new Exception("trigger rules are not area references");
    }
    public sealed class OnMapPointViewModel
    {
        public SeaPower.GeoPosition Position {get;set;}
        public string Label {get;set;}="";
        public bool Visible {get;set;}=true;
    }
}
namespace SeaPower
{
    public sealed partial class Condition
    {
        public string _key="";
        public string _conditionAreaDisplaySide="";
        public (bool,GeoPosition) _conditionPosition;
        public object? _conditionPositionAnchorObject;
        public float _conditionAreaRadius;
        public string _conditionAreaLabel="";
        public System.Collections.ArrayList Conditions {get;}=new System.Collections.ArrayList();
    }
    public sealed class Trigger
    {
        public System.Collections.ArrayList Conditions {get;}=new System.Collections.ArrayList();
    }
    public sealed class PatrolZone
    {
        public enum ZoneType { Default=0, CAP=1, CAS=2, ASW_Air=3, ASW_Surface=4, MPA=5, ASuW=6, SAR=7 }
        public string _zoneID="";
        public string _zoneName="";
        public ZoneType _zoneType=ZoneType.Default;
        public GeoPosition CenterPosition {get;set;}
        public float? _patrolAltitudeFeet;
        public bool IsAttachedToUnit {get;set;}
        public System.Collections.Generic.List<GeoPosition> Points=new System.Collections.Generic.List<GeoPosition>();
        public System.Collections.Generic.List<GeoPosition> GetAbsoluteAreaPoints()=>Points;
    }
    public sealed class MissionPopupData
    {
        public string MessageRole {get;set;}="Regular";
        public string PopupStyle {get;set;}="Default";
        public string Header {get;set;}="";
        public string Body {get;set;}="";
    }
    public static class RichMissionMessages
    {
        public static SeapowerUI.Modal CreateMissionPopupModal(MissionPopupData data)=>throw new Exception("probe must not create a modal");
    }
    public sealed class SceneCreator
    {
        public static SceneCreator Fixture=new SceneCreator();
        public IniHandler MissionIni {get;}=new IniHandler();
        public string PlayerSideName {get;set;}="Taskforce1";
        public string EnemySideName {get;set;}="Taskforce2";
    }
    public sealed class LanguageResourceHandler
    {
        public static LanguageResourceHandler Fixture=new LanguageResourceHandler();
        public string Language {get;set;}="en";
        public string? getSignatureName(string key,bool log)=>log ? throw new Exception("must not log during capture") : key=="Radar_Weather_Radar" ? "Airliner Weather Radar" : null;
    }
    public sealed class BriefingTextValue {public string Value {get;set;}="";}
    public sealed class EventLog
    {
        public static EventLog Fixture=new EventLog();
        public BriefingTextValue MissionBriefing {get;}=new BriefingTextValue();
        public System.Collections.Generic.List<PublishedIntelFixture> Intelligence {get;}=new System.Collections.Generic.List<PublishedIntelFixture>();
        public object AllIntelligence=>throw new Exception("future intelligence is not mission briefing");
    }
    public sealed class PublishedIntelFixture
    {
        public DateTime Time {get;set;}
        public string IntelligenceText {get;set;}="";
    }
}
