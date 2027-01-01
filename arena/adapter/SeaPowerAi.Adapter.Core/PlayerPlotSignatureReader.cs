using System;
using System.Collections.Generic;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Actual signature bits from the admitted plot state, not the UI's union of detected and candidate signatures.</summary>
internal sealed class PlayerPlotSignatureReader
{
    private readonly MethodInfo hasSignature,getSignature,eachBit,metadataExists,languageExists,label;
    private readonly Member metadataInstance,languageInstance,idMap,categoryMap;
    private Dictionary<int,string>? keys;
    private Dictionary<string,string>? categories;
    private object? language;
    private readonly Dictionary<string,string?> labels=new Dictionary<string,string?>(StringComparer.Ordinal);

    public PlayerPlotSignatureReader(Assembly game,Type manager,Type entity)
    {
        Type signature=game.GetType("SeaPower.DetectedSignature",true)!;
        MethodInfo Component(string name)
        {
            foreach(var method in manager.GetMethods(BindingFlags.Public|BindingFlags.Instance))
            {
                if(method.Name!=name||!method.IsGenericMethodDefinition||method.GetGenericArguments().Length!=1)continue;
                var args=method.GetParameters();
                if(args.Length==1&&args[0].ParameterType==entity)return method.MakeGenericMethod(signature);
            }
            throw new MissingMethodException(manager.FullName,name);
        }
        hasSignature=Component("HasComponent");getSignature=Component("GetComponentData");
        eachBit=(game.GetType("SeaPower.ClassInfoUtils",true)!.GetMethod("EachBit",BindingFlags.Public|BindingFlags.Static)
            ??throw new MissingMethodException("player_plot_signature_bits")).MakeGenericMethod(signature);
        Type singleton=game.GetType("SeaPower.Singleton`1",true)!;
        (MethodInfo,Member) Singleton(Type type)
        {
            var closed=singleton.MakeGenericType(type);
            return (closed.GetMethod("InstanceExists",BindingFlags.Public|BindingFlags.Static,null,new[]{typeof(bool)},null)
                ??throw new MissingMethodException(closed.FullName,"InstanceExists"),NativePlayerObservationSource.Bind(closed,"Instance"));
        }
        Type metadata=game.GetType("SeaPower.SensorMetadataProvider",true)!,localizer=game.GetType("SeaPower.LanguageResourceHandler",true)!;
        (metadataExists,metadataInstance)=Singleton(metadata);(languageExists,languageInstance)=Singleton(localizer);
        idMap=NativePlayerObservationSource.Bind(metadata,"SignatureIdMap");categoryMap=NativePlayerObservationSource.Bind(metadata,"CategoryMap");
        label=localizer.GetMethod("getSignatureName",new[]{typeof(string),typeof(bool)})??throw new MissingMethodException("player_plot_signature_label");
    }

    public void BeginCapture()
    {
        object? metadata=(bool)metadataExists.Invoke(null,new object[]{false})! ? metadataInstance.Read() : null;
        keys=metadata==null ? null : (Dictionary<int,string>?)idMap.Read(metadata);
        categories=metadata==null ? null : (Dictionary<string,string>?)categoryMap.Read(metadata);
        object? nextLanguage=keys!=null&&(bool)languageExists.Invoke(null,new object[]{false})! ? languageInstance.Read() : null;
        if(!ReferenceEquals(language,nextLanguage) || labels.Count>=512) labels.Clear();
        language=nextLanguage;
    }

    public void Read(object manager,object? state,ContactDetails details)
    {
        if(keys==null||categories==null)return;
        var args=new[]{state};if(!(bool)hasSignature.Invoke(manager,args)!)return;
        var rows=new List<ContactSignature>();
        foreach(int bit in (IEnumerable<int>)eachBit.Invoke(null,new[]{getSignature.Invoke(manager,args)})!)
        {
            if(!keys.TryGetValue(bit,out var key)||!categories.TryGetValue(key,out var category)||
                !ContractValidation.DisplayText(key)||!ContractValidation.DisplayText(category))continue;
            if(rows.Count==ContractValidation.MaximumContactSignatures){details.DetectedSignaturesTruncated=true;break;}
            if(!labels.TryGetValue(key,out var name))
            {
                // Biologic labels use a second singleton via the UI formatter. Keep the
                // already released key instead of reaching into that catalog here.
                name=language!=null&&!key.StartsWith("Biologic_",StringComparison.Ordinal) ? label.Invoke(language,new object[]{key,false}) as string : null;
                labels[key]=name=ContractValidation.DisplayText(name) ? name : null;
            }
            rows.Add(new ContactSignature {Key=key,Category=category,Label=name});
        }
        details.DetectedSignatures=rows.Count==0 ? Array.Empty<ContactSignature>() : rows.ToArray();
    }
}
