using System;
using System.Collections;
using System.Collections.Generic;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Stock unit radar roles, with formation propagation explicitly disabled.</summary>
internal sealed class NativeRadarRoles
{
    private readonly Type radar;
    private readonly Role[] roles;

    private sealed class Role
    {
        public readonly string Id,Label;
        public readonly Member Devices;
        public readonly MethodInfo Enable,Disable;
        public Role(Type actor,Type parameters,string id,string label,string field,string suffix)
        {
            Id=id;Label=label;Devices=NativePlayerObservationSource.Bind(parameters,field);
            Enable=actor.GetMethod("Enable"+suffix,new[]{typeof(bool),typeof(bool)}) ?? throw new MissingMethodException("radar_role_enable");
            Disable=actor.GetMethod("Disable"+suffix,new[]{typeof(bool)}) ?? throw new MissingMethodException("radar_role_disable");
        }
    }

    public NativeRadarRoles(Assembly game,Type actor,Type parameters)
    {
        radar=game.GetType("SeaPower.SensorSystemRadar",true)!;
        roles=new[]{new Role(actor,parameters,"radar-air-search","Air-search radars","_airSearchRadars","AirSearchRadars"),
            new Role(actor,parameters,"radar-surface-search","Surface-search radars","_surfaceSearchRadars","SurfaceSearchRadars")};
    }

    public bool IsRadar(object device)=>radar.IsInstanceOfType(device);
    public bool IsSearchRadar(object? parameters,object device)=>Devices(roles[0],parameters)?.Contains(device)==true ||
        Devices(roles[1],parameters)?.Contains(device)==true;
    public bool Handles(string? id)=>id=="radar-air-search" || id=="radar-surface-search";
    private static IList? Devices(Role role,object? parameters)=>parameters!=null && role.Devices.Read(parameters) is IList list && list.Count is >0 and <=64 ? list : null;

    public IEnumerable<PlatformSetting> Settings(object? parameters,Func<object,bool> powered,Func<object,bool> operable)
    {
        foreach (var role in roles)
        {
            if (Devices(role,parameters) is not IList list) continue;
            int on=0,count=0;bool writable=false;
            foreach (object? device in list)
                if (device!=null) {count++;if (powered(device)) on++;writable|=operable(device);}
            if (count!=0) yield return new PlatformSetting {SettingId=role.Id,Label=role.Label,Value=on==0 ? "off" : on==count ? "on" : "mixed",
                Choices=writable ? new[]{"on","off"} : Array.Empty<string>()};
        }
    }

    public bool Apply(object actor,object? parameters,string id,string? value,Func<object,bool>? operable,Func<object,string?>? blockReason,out string? blocked)
    {
        blocked=null;
        if (value!="on" && value!="off") return false;
        foreach (var role in roles)
            if (role.Id==id && Devices(role,parameters) is IList list)
            {
                if (value=="on")
                {
                    if (blockReason!=null)
                    {
                        bool anyUnblocked=false;string? firstBlock=null;
                        foreach (object? device in list)
                        {
                            if (device==null || (operable!=null && !operable(device))) continue;
                            if (blockReason(device) is string reason) firstBlock??=reason;
                            else anyUnblocked=true;
                        }
                        if (!anyUnblocked && firstBlock!=null) {blocked=firstBlock;return false;}
                    }
                    role.Enable.Invoke(actor,new object[]{false,false});
                }
                else role.Disable.Invoke(actor,new object[]{false});
                return true;
            }
        return false;
    }
}
