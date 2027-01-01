using System;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Bind the native mission popup factory and its primary acknowledgement command.</summary>
public sealed class NativeMissionPopup
{
    public MethodInfo Factory {get;}
    private readonly Member popupStyle,messageRole,header,body,actionCommand;
    private readonly MethodInfo execute;

    public NativeMissionPopup(Assembly game)
    {
        Type messages=game.GetType("SeaPower.RichMissionMessages",true)!;
        Factory=messages.GetMethod("CreateMissionPopupModal",BindingFlags.Public|BindingFlags.Static)
            ?? throw new MissingMethodException(messages.FullName,"CreateMissionPopupModal");
        Type data=Factory.GetParameters()[0].ParameterType;
        popupStyle=Bind(data,"PopupStyle");messageRole=Bind(data,"MessageRole");header=Bind(data,"Header");body=Bind(data,"Body");
        // Modal and Window are sibling types. The stock primary button closes the
        // modal and clears native message-pause state through its own callback.
        actionCommand=Bind(Factory.ReturnType,"ActionCommand");
        execute=actionCommand.ValueType.GetMethod("Execute",new[]{typeof(object)})
            ?? throw new MissingMethodException(actionCommand.ValueType.FullName,"Execute");
    }

    private static Member Bind(Type type,string name)=>NativePlayerObservationSource.Bind(type,name);

    public MissionReport? ReadReport(object data)
    {
        string? role=messageRole.Read(data)?.ToString(),style=popupStyle.Read(data)?.ToString();
        if (role=="Outro" || style=="Outro") return null;
        string? text=body.Read(data) as string,title=header.Read(data) as string;
        if (string.IsNullOrWhiteSpace(text)) return null;
        return MissionReport.Create(role=="Intro" || style=="Intro" ? "briefing" : "message",
            string.IsNullOrWhiteSpace(title) ? text! : title+"\n\n"+text);
    }

    public void Acknowledge(object modal)
    {
        if (actionCommand.Read(modal) is object command) execute.Invoke(command,new object?[]{null});
    }
}
