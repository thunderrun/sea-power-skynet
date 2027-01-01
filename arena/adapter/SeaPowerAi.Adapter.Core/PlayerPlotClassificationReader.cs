using System;
using System.Collections;
using System.Collections.Generic;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

public enum ClassificationAvailability
{
    NotIdentified, OptionsUnavailable, MetadataUnavailable, NoReportedClass, InvalidReportedClass,
    DeferredByBudget, NoCatalogMatch, NoDefaultVariant, InvalidDisplayLabel, AmbiguousDisplayLabel, LabelEmitted
}

/// <summary>Fixed read-only player-knowledge gate + public cached display-class metadata, main-thread only.</summary>
internal sealed class PlayerPlotClassificationReader
{
    internal const int MaximumCachedClasses=128, MaximumNewClassesPerCapture=16;
    // Public metadata namespaces for this pinned build, not a unit's hidden folder/type.
    private static readonly string[] Folders={"aircraft","ammunition","biologic","land_units","vessels"};
    private readonly Member identified, boolean, reportedClass, classValue, variants, displayName, detailName, natoNames, cacheVersion, metadataInstance, unitData, catalogRevision, tupleMetadata;
    private readonly MethodInfo optionsExist, metadataExist;
    private readonly ConstructorInfo catalogKey;
    private IDictionary? catalog;
    private readonly Dictionary<string,string> labels=new Dictionary<string,string>(StringComparer.Ordinal);
    private readonly Dictionary<string,string?> details=new Dictionary<string,string?>(StringComparer.Ordinal);
    private readonly Dictionary<string,string?> referenceKeys=new Dictionary<string,string?>(StringComparer.Ordinal);
    private readonly HashSet<string> attempted=new HashSet<string>(StringComparer.Ordinal);
    public bool? NatoNamesEnabled {get;private set;}
    public int MetadataVersion {get;private set;}
    public int? CatalogVersion {get;private set;}

    public PlayerPlotClassificationReader(Assembly game)
    {
        Type vehicle=game.GetType("SeaPower.Vehicle",true)!,parameters=game.GetType("SeaPower.SimpleObjectParameters",true)!,
            options=game.GetType("SeaPower.OptionsManager",true)!;
        identified=NativePlayerObservationSource.Bind(vehicle,"Identified");boolean=NativePlayerObservationSource.Bind(identified.ValueType,"Value");
        reportedClass=NativePlayerObservationSource.Bind(vehicle,"Class");
        Type sourced=Nullable.GetUnderlyingType(reportedClass.ValueType) ?? throw new InvalidOperationException("unsupported_class_shape");
        classValue=NativePlayerObservationSource.Bind(sourced,"Value");
        if (classValue.ValueType!=typeof(string)) throw new InvalidOperationException("unsupported_class_shape");
        variants=NativePlayerObservationSource.Bind(parameters,"_variants");
        displayName=NativePlayerObservationSource.Bind(game.GetType("SeaPower.VariantInfo",true)!,"ClassName");
        detailName=NativePlayerObservationSource.Bind(game.GetType("SeaPower.VariantInfo",true)!,"DefaultName");
        natoNames=NativePlayerObservationSource.Bind(options,"NatoUnitNamesEnabled");
        cacheVersion=NativePlayerObservationSource.Bind(game.GetType("SeaPower.IniHandler",true)!,"CacheVersion");
        Type singleton=game.GetType("SeaPower.Singleton`1",true)!.MakeGenericType(options);
        optionsExist=singleton.GetMethod("InstanceExists",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Static,null,new[] {typeof(bool)},null)
            ?? throw new MissingMethodException("existing_options_guard");
        Type provider=game.GetType("SeaPower.UnitMetadataProvider",true)!,providerSingleton=game.GetType("SeaPower.Singleton`1",true)!.MakeGenericType(provider);
        metadataExist=providerSingleton.GetMethod("InstanceExists",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Static,null,new[] {typeof(bool)},null)
            ?? throw new MissingMethodException("existing_metadata_guard");
        metadataInstance=NativePlayerObservationSource.Bind(providerSingleton,"Instance");unitData=NativePlayerObservationSource.Bind(provider,"UnitData");
        catalogRevision=NativePlayerObservationSource.Bind(provider,"_dataCacheVersion");
        Type[] parts=unitData.ValueType.GetGenericArguments();
        catalogKey=parts[0].GetConstructor(new[] {typeof(string),typeof(string)}) ?? throw new InvalidOperationException("unsupported_catalog_key");
        tupleMetadata=NativePlayerObservationSource.Bind(parts[1],"Item2");
        if (optionsExist.ReturnType!=typeof(bool) || metadataExist.ReturnType!=typeof(bool) || tupleMetadata.ValueType!=parameters || displayName.ValueType!=typeof(string))
            throw new InvalidOperationException("unsupported_class_metadata_shape");
    }
    public void Clear() {labels.Clear();details.Clear();referenceKeys.Clear();attempted.Clear();}
    public void BeginCapture()
    {
        // Guard every singleton getter. Read the UI's loaded dictionary directly: FindCached
        // additionally rejects a global INI-version mismatch caused by ordinary mission load.
        bool? names=(bool)optionsExist.Invoke(null,new object[] {false})! ? (bool?)natoNames.Read() : null;
        int version=(int)cacheVersion.Read()!;
        object? provider=(bool)metadataExist.Invoke(null,new object[] {false})! ? metadataInstance.Read() : null;
        IDictionary? current=provider==null ? null : unitData.Read(provider) as IDictionary;
        int? revision=provider==null ? null : (int?)catalogRevision.Read(provider);
        if (names!=NatoNamesEnabled || version!=MetadataVersion || !ReferenceEquals(current,catalog) || revision!=CatalogVersion) Clear();
        NatoNamesEnabled=names;MetadataVersion=version;CatalogVersion=revision;catalog=current;attempted.Clear();
    }
    public ContactClassification? Read(object vehicle,out ClassificationAvailability availability)
    {
        // IsClassified is NOT this gate in the inspected build. Never read a cached class ID
        // before the plot's Identified.Value gate, even if some internal class value exists.
        availability=ClassificationAvailability.OptionsUnavailable;
        if (NatoNamesEnabled==null) return null;
        availability=ClassificationAvailability.NotIdentified;
        if (!(bool)boolean.Read(identified.Read(vehicle))!) return null;
        availability=ClassificationAvailability.MetadataUnavailable;
        if (catalog==null) return null;
        object? sourced=reportedClass.Read(vehicle);
        availability=ClassificationAvailability.NoReportedClass;
        if (sourced==null) return null;
        string? code=classValue.Read(sourced) as string;
        availability=ClassificationAvailability.InvalidReportedClass;
        if (string.IsNullOrEmpty(code) || code!.Length>128) return null;
        string label;
        if (!labels.TryGetValue(code,out label))
        {
            availability=ClassificationAvailability.DeferredByBudget;
            if (labels.Count>=MaximumCachedClasses || attempted.Count>=MaximumNewClassesPerCapture || !attempted.Add(code)) return null;
            string? found=null,foundDetail=null,referenceKey=null;bool detailConflict=false;bool firstDetail=true;
            foreach (string folder in Folders)
            {
                object key=catalogKey.Invoke(new object[] {folder,code});
                object? entry=catalog[key];
                if (entry==null) continue;
                object? metadata=tupleMetadata.Read(entry);
                if (metadata==null) continue;
                var defaults=variants.Read(metadata) as IDictionary;
                availability=ClassificationAvailability.NoDefaultVariant;
                if (defaults==null || !defaults.Contains("Default")) return null; // No true-object/actual-variant fallback.
                string? candidate=displayName.Read(defaults["Default"]) as string;
                var assessment=new ContactClassification {Label=candidate ?? "",Basis=ClassificationBasis.ControlledSidePlot};
                availability=ClassificationAvailability.InvalidDisplayLabel;
                if (!ContractValidation.Classification(assessment)) return null;
                availability=ClassificationAvailability.AmbiguousDisplayLabel;
                if (found!=null && !string.Equals(found,candidate,StringComparison.Ordinal)) return null;
                string? detail=detailName.Read(defaults["Default"]) as string;
                if (string.IsNullOrWhiteSpace(detail) || detail==candidate || !ContractValidation.Classification(new ContactClassification {Label=candidate!,Basis=ClassificationBasis.ControlledSidePlot,DetailLabel=detail})) detail=null;
                if (!firstDetail && detail!=foundDetail) detailConflict=true;
                referenceKey=firstDetail ? folder+":"+code.ToLowerInvariant() : null;
                foundDetail=detail;firstDetail=false;
                found=candidate;
            }
            availability=ClassificationAvailability.NoCatalogMatch;
            if (found==null) return null;
            label=found;labels.Add(code,label);details.Add(code,detailConflict ? null : foundDetail);referenceKeys.Add(code,referenceKey);
        }
        // Only public Default display labels leave this reader. Raw IDs/actual variants
        // are never substitutes for the map/details UI's released identification.
        availability=ClassificationAvailability.LabelEmitted;
        return new ContactClassification {Label=label,Basis=ClassificationBasis.ControlledSidePlot,DetailLabel=details[code],CatalogKey=referenceKeys[code]};
    }
}
