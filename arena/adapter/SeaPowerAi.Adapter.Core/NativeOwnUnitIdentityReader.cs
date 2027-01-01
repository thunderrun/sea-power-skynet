using System;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Cached labels of an already admitted owned actor; no UI, catalog or target lookup.</summary>
internal sealed class NativeOwnUnitIdentityReader
{
    private readonly Member name,nameValue,classLabel;
    public NativeOwnUnitIdentityReader(Assembly game)
    {
        Type actor=game.GetType("SeaPower.ObjectBase",true)!;
        name=NativePlayerObservationSource.Bind(actor,"Name");
        nameValue=NativePlayerObservationSource.Bind(name.ValueType,"Value");
        classLabel=NativePlayerObservationSource.Bind(actor,"ClassNameShort");
        if (nameValue.ValueType!=typeof(string) || classLabel.ValueType!=typeof(string)) throw new InvalidOperationException("unsupported_own_identity_shape");
    }
    private static string? Label(object? value)=>value is string text && ContractValidation.DisplayText(text) ? text : null;
    public OwnUnitIdentity Read(object actor)
    {
        object? currentName=name.Read(actor);
        return new OwnUnitIdentity {DisplayName=currentName==null ? null : Label(nameValue.Read(currentName)),ClassLabel=Label(classLabel.Read(actor))};
    }
}
