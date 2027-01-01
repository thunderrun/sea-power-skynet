using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq.Expressions;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>
/// Dual-build native TacticalDoctrine adapter supporting both 0.9.3/261116 (toggle/option properties)
/// and 0.9.3/261216+ (AutoEngageRuleSet). Bound once on a worker; zero-allocation hot reads at 1 Hz.
/// </summary>
public sealed class NativeTacticalDoctrine
{
    private readonly Member isPlayer,actorParameters,unitRoles,doctrine,allowAlignment,toggleOverride,toggleValue,toggleResolved,sprintAndDrift,boolValue;
    private readonly object fighterRole;

    // 261116 legacy bindings
    private readonly Member? tightAircraft,autoSurface,samSurface,asmSurface,aaSalvoSize,fightersDoNotEngage,legacyFightersDoNotEngage;
    private readonly Member? optionOverride,optionValue,optionResolved;
    private readonly object? salvoOne,salvoTwo,salvoSaturation;

    // 261216 AutoEngageRuleSet bindings
    private readonly bool usesRuleSet;
    private readonly Member? autoEngageRuleSet,ruleSetIsSet,ruleSetResolvedRules;
    private readonly MethodInfo? ruleSetReplaceRules;
    private readonly Type? ruleType,ruleListType;
    private readonly Func<object,int>? domainOf,getDomainMask,getWeaponMask,getTargetMask,getPolicy,getSatMode;
    private readonly Func<object,float>? getSatValue;
    private readonly Func<object,bool>? getHasSat,getHasConditions,getNeedsRoundDetail,getHasInvalidRange;
    private readonly Action<object,int>? setDomainMask,setWeaponMask,setTargetMask,setPolicy,setSatMode;
    private readonly Action<object,float>? setSatValue;
    private readonly Func<object,object>? cloneRule;
    private readonly int domainAircraft,domainShip,weaponSam,weaponAam,weaponAsm,weaponGuns;
    private readonly int targetMediumAir,targetAshm,targetIncoming,targetShip,targetSurfacedSub,targetSubmarine,targetLand;
    private readonly int policyNever,policyFree,policyTight,policyAlways,satDefault,satCount;
    private readonly int weaponClassCount,allWeaponsMask,airAndMissileMask,surfaceTargetMask;
    private readonly int[]? airAndMissileCategories,surfaceTargetCategories;
    private readonly int[,]? validWeaponMask;

    // Optional auto-engage cleanup bindings (always present on real Sea Power assemblies; verified in NativeBindingProbe).
    private readonly Member? engageQueue,alignmentTasks,weaponSystems,taskIsAutoAttack,taskTarget,taskUid,
        alignUid,alignGuidedWeapon,mountExecuting,mountAutoEngaging,mountTakenTask,mountTarget,mountAlignmentUid;
    private readonly MethodInfo? removeEngageTaskAt,endAlignment,isAirTarget,isWeapon,mountEndEngageTask;

    public bool UsesRuleSet => usesRuleSet;
    public bool HasAutoEngageCleanupBindings =>
        engageQueue!=null && alignmentTasks!=null && weaponSystems!=null && taskIsAutoAttack!=null && taskTarget!=null && taskUid!=null &&
        alignUid!=null && alignGuidedWeapon!=null && mountExecuting!=null && mountAutoEngaging!=null && mountTakenTask!=null &&
        mountTarget!=null && mountAlignmentUid!=null &&
        removeEngageTaskAt!=null && endAlignment!=null && isAirTarget!=null && isWeapon!=null && mountEndEngageTask!=null;

    public NativeTacticalDoctrine(Assembly game)
    {
        Type actor=game.GetType("SeaPower.ObjectBase",true)!;
        isPlayer=Bind(actor,"IsPlayerObject");
        actorParameters=Bind(actor,"_obp");
        unitRoles=Bind(actorParameters.ValueType,"_unitRoles");
        fighterRole=Enum.Parse(unitRoles.ValueType.GetGenericArguments()[0],"Fighter");
        doctrine=Bind(actor,"TacticalDoctrine");
        Type settings=doctrine.ValueType;
        allowAlignment=Bind(settings,"AllowAlignment");
        toggleOverride=Bind(allowAlignment.ValueType,"IsSet");
        toggleValue=Bind(allowAlignment.ValueType,"Value");
        toggleResolved=Bind(allowAlignment.ValueType,"ResolvedValue");
        sprintAndDrift=Bind(actor,"SprintAndDriftDoctrine");
        boolValue=Bind(sprintAndDrift.ValueType,"Value");

        autoEngageRuleSet=TryBind(settings,"AutoEngageRuleSet");
        if (autoEngageRuleSet!=null)
        {
            usesRuleSet=true;
            Type ruleSetType=autoEngageRuleSet.ValueType;
            ruleSetIsSet=Bind(ruleSetType,"IsSet");
            ruleSetResolvedRules=Bind(ruleSetType,"ResolvedRules");
            ruleType=game.GetType("SeaPower.AutoEngageRule",true)!;
            Type rulesType=game.GetType("SeaPower.AutoEngageRules",true)!;
            ruleListType=typeof(List<>).MakeGenericType(ruleType);
            ruleSetReplaceRules=ruleSetType.GetMethod("ReplaceRules",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{ruleListType},null)
                ?? throw new MissingMethodException(ruleSetType.FullName,"ReplaceRules");

            Type domainEnum=game.GetType("SeaPower.AutoEngageShooterDomain",true)!;
            Type weaponEnum=game.GetType("SeaPower.AutoEngageWeaponClass",true)!;
            Type targetEnum=game.GetType("SeaPower.AutoEngageTargetCategory",true)!;
            Type policyEnum=game.GetType("SeaPower.AutoEngagePolicy",true)!;
            Type satModeEnum=game.GetType("SeaPower.AutoEngageSaturationMode",true)!;

            domainAircraft=EnumInt(domainEnum,"Aircraft");
            domainShip=EnumInt(domainEnum,"Ship");
            weaponGuns=EnumInt(weaponEnum,"Guns");
            weaponSam=EnumInt(weaponEnum,"SAM");
            weaponAam=EnumInt(weaponEnum,"AAM");
            weaponAsm=EnumInt(weaponEnum,"ASM");
            int targetLargeAir=EnumInt(targetEnum,"LargeAircraft");
            targetMediumAir=EnumInt(targetEnum,"MediumAircraft");
            int targetSmallAir=EnumInt(targetEnum,"SmallAircraft");
            int targetHelo=EnumInt(targetEnum,"Helicopter");
            targetAshm=EnumInt(targetEnum,"AntiShipMissile");
            targetIncoming=EnumInt(targetEnum,"IncomingWeapon");
            targetShip=EnumInt(targetEnum,"Ship");
            targetSurfacedSub=EnumInt(targetEnum,"SurfacedSubmarine");
            targetSubmarine=EnumInt(targetEnum,"Submarine");
            targetLand=EnumInt(targetEnum,"Land");
            policyNever=EnumInt(policyEnum,"Never");
            policyFree=EnumInt(policyEnum,"WeaponsFree");
            policyTight=EnumInt(policyEnum,"WeaponsTight");
            policyAlways=EnumInt(policyEnum,"Always");
            satDefault=EnumInt(satModeEnum,"Default");
            satCount=EnumInt(satModeEnum,"Count");

            airAndMissileMask=(1<<targetLargeAir)|(1<<targetMediumAir)|(1<<targetSmallAir)|(1<<targetHelo)|(1<<targetAshm)|(1<<targetIncoming);
            airAndMissileCategories=new[]{targetLargeAir,targetMediumAir,targetSmallAir,targetHelo,targetAshm,targetIncoming};
            surfaceTargetMask=(1<<targetShip)|(1<<targetSurfacedSub)|(1<<targetSubmarine)|(1<<targetLand);
            surfaceTargetCategories=new[]{targetShip,targetSurfacedSub,targetSubmarine,targetLand};

            var domainValues=Enum.GetValues(domainEnum);
            var weaponValues=Enum.GetValues(weaponEnum);
            var targetValues=Enum.GetValues(targetEnum);
            int maxDomain=0,maxWeapon=0,maxTarget=0;
            foreach (object v in domainValues) maxDomain=Math.Max(maxDomain,Convert.ToInt32(v));
            foreach (object v in weaponValues) {int iv=Convert.ToInt32(v);maxWeapon=Math.Max(maxWeapon,iv);allWeaponsMask|=1<<iv;}
            foreach (object v in targetValues) maxTarget=Math.Max(maxTarget,Convert.ToInt32(v));
            weaponClassCount=maxWeapon+1;

            var isValidCell=rulesType.GetMethod("IsValidCell",BindingFlags.Static|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{domainEnum,weaponEnum,targetEnum},null)
                ?? throw new MissingMethodException(rulesType.FullName,"IsValidCell");
            validWeaponMask=new int[maxDomain+1,maxTarget+1];
            foreach (object dVal in domainValues)
            {
                int di=Convert.ToInt32(dVal);
                foreach (object tVal in targetValues)
                {
                    int ti=Convert.ToInt32(tVal);
                    int mask=0;
                    foreach (object wVal in weaponValues)
                        if ((bool)isValidCell.Invoke(null,new[]{dVal,wVal,tVal})!) mask|=1<<Convert.ToInt32(wVal);
                    validWeaponMask[di,ti]=mask;
                }
            }

            var domainOfMethod=rulesType.GetMethod("DomainOf",BindingFlags.Static|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{actor},null)
                ?? throw new MissingMethodException(rulesType.FullName,"DomainOf");
            var pActor=Expression.Parameter(typeof(object),"actor");
            domainOf=Expression.Lambda<Func<object,int>>(
                Expression.Convert(Expression.Call(domainOfMethod,Expression.Convert(pActor,actor)),typeof(int)),pActor).Compile();

            getDomainMask=CompileIntGetter(ruleType,"DomainMask");
            getWeaponMask=CompileIntGetter(ruleType,"WeaponMask");
            getTargetMask=CompileIntGetter(ruleType,"TargetMask");
            getPolicy=CompileIntGetter(ruleType,"Policy");
            getSatMode=CompileIntGetter(ruleType,"SaturationMode");
            getSatValue=CompileFloatGetter(ruleType,"SaturationValue");
            getHasSat=CompileBoolGetter(ruleType,"HasSaturation");
            getHasConditions=CompileBoolGetter(ruleType,"HasConditions");
            getNeedsRoundDetail=CompileBoolGetter(ruleType,"NeedsRoundDetail");
            getHasInvalidRange=CompileBoolGetter(ruleType,"HasInvalidRangeLimit");

            setDomainMask=CompileIntSetter(ruleType,"DomainMask",typeof(int));
            setWeaponMask=CompileIntSetter(ruleType,"WeaponMask",typeof(int));
            setTargetMask=CompileIntSetter(ruleType,"TargetMask",typeof(int));
            setPolicy=CompileIntSetter(ruleType,"Policy",policyEnum);
            setSatMode=CompileIntSetter(ruleType,"SaturationMode",satModeEnum);
            setSatValue=CompileFloatSetter(ruleType,"SaturationValue");

            var cloneMethod=ruleType.GetMethod("Clone",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,Type.EmptyTypes,null)
                ?? throw new MissingMethodException(ruleType.FullName,"Clone");
            var pRule=Expression.Parameter(typeof(object),"rule");
            cloneRule=Expression.Lambda<Func<object,object>>(
                Expression.Convert(Expression.Call(Expression.Convert(pRule,ruleType),cloneMethod),typeof(object)),pRule).Compile();
        }
        else
        {
            tightAircraft=Bind(settings,"ShipsOnWeaponsTightEngageHostileAircraft");
            autoSurface=Bind(settings,"AutoAttackSurface");
            samSurface=Bind(settings,"ShipsAutoUseSAMsAgainstSurfaceTargets");
            asmSurface=Bind(settings,"ShipsAutoUseAntiShipMissilesAgainstSurfaceTargets");
            aaSalvoSize=Bind(settings,"AASalvoSize");
            fightersDoNotEngage=Bind(settings,"FightersDoNotEngageAntiShipMissiles");
            optionOverride=Bind(aaSalvoSize.ValueType,"IsSet");
            optionValue=Bind(aaSalvoSize.ValueType,"Value");
            optionResolved=Bind(aaSalvoSize.ValueType,"ResolvedValue");
            salvoOne=Enum.Parse(optionResolved.ValueType,"One");
            salvoTwo=Enum.Parse(optionResolved.ValueType,"Two");
            salvoSaturation=Enum.Parse(optionResolved.ValueType,"Saturation");
            legacyFightersDoNotEngage=Bind(actor,"FighterDoNotEngageAntiShipMissilesDoctrine");
        }

        const BindingFlags instanceFlags=BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic;
        engageQueue=TryBind(actor,"_currentEngageTasks");
        alignmentTasks=TryBind(actor,"_alignmentTasks");
        weaponSystems=TryBind(actorParameters.ValueType,"_weaponSystems");
        removeEngageTaskAt=actor.GetMethod("RemoveEngageTask",instanceFlags,null,new[]{typeof(int)},null);
        endAlignment=actor.GetMethod("EndAlignment",instanceFlags,null,new[]{typeof(int),typeof(string)},null);
        isAirTarget=actor.GetMethod("isAirTarget",instanceFlags,null,Type.EmptyTypes,null);
        isWeapon=actor.GetMethod("isWeapon",instanceFlags,null,Type.EmptyTypes,null);
        if (game.GetType("SeaPower.EngageTask",false) is Type taskType)
        {
            taskIsAutoAttack=TryBind(taskType,"_isAutoAttack");
            taskTarget=TryBind(taskType,"_targetObject");
            taskUid=TryBind(taskType,"_uid");
        }
        if (game.GetType("SeaPower.AlignUnitToTarget",false) is Type alignType)
        {
            alignUid=TryBind(alignType,"_uid");
            alignGuidedWeapon=TryBind(alignType,"_guidedWeapon");
        }
        if (game.GetType("SeaPower.WeaponSystem",false) is Type systemType)
        {
            mountExecuting=TryBind(systemType,"_executingEngageTask");
            mountAutoEngaging=TryBind(systemType,"_isAutoEngaging");
            mountTakenTask=TryBind(systemType,"_takenEngageTask");
            mountTarget=TryBind(systemType,"_targetObject");
            mountAlignmentUid=TryBind(systemType,"_alignmentUID");
            mountEndEngageTask=systemType.GetMethod("EndEngageTask",instanceFlags,null,new[]{typeof(bool)},null);
        }
    }

    private static Member Bind(Type type,string name)=>NativePlayerObservationSource.Bind(type,name);
    private static Member? TryBind(Type type,string name)=>NativePlayerObservationSource.TryBind(type,name);
    private static int EnumInt(Type enumType,string name)=>Convert.ToInt32(Enum.Parse(enumType,name));

    private static MemberExpression MemberAccess(Expression instance,Type type,string name)
    {
        const BindingFlags flags=BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic;
        if (type.GetField(name,flags) is FieldInfo f) return Expression.Field(instance,f);
        if (type.GetProperty(name,flags) is PropertyInfo p) return Expression.Property(instance,p);
        throw new MissingMemberException(type.FullName,name);
    }
    private static Func<object,int> CompileIntGetter(Type type,string name)
    {
        var p=Expression.Parameter(typeof(object),"o");
        return Expression.Lambda<Func<object,int>>(Expression.Convert(MemberAccess(Expression.Convert(p,type),type,name),typeof(int)),p).Compile();
    }
    private static Func<object,float> CompileFloatGetter(Type type,string name)
    {
        var p=Expression.Parameter(typeof(object),"o");
        return Expression.Lambda<Func<object,float>>(Expression.Convert(MemberAccess(Expression.Convert(p,type),type,name),typeof(float)),p).Compile();
    }
    private static Func<object,bool> CompileBoolGetter(Type type,string name)
    {
        var p=Expression.Parameter(typeof(object),"o");
        return Expression.Lambda<Func<object,bool>>(Expression.Convert(MemberAccess(Expression.Convert(p,type),type,name),typeof(bool)),p).Compile();
    }
    private static Action<object,int> CompileIntSetter(Type type,string name,Type targetType)
    {
        var p=Expression.Parameter(typeof(object),"o");
        var v=Expression.Parameter(typeof(int),"v");
        var m=MemberAccess(Expression.Convert(p,type),type,name);
        Expression rhs=targetType==typeof(int) ? v : Expression.Convert(v,targetType);
        return Expression.Lambda<Action<object,int>>(Expression.Assign(m,rhs),p,v).Compile();
    }
    private static Action<object,float> CompileFloatSetter(Type type,string name)
    {
        var p=Expression.Parameter(typeof(object),"o");
        var v=Expression.Parameter(typeof(float),"v");
        return Expression.Lambda<Action<object,float>>(Expression.Assign(MemberAccess(Expression.Convert(p,type),type,name),v),p,v).Compile();
    }

    private bool IsFighter(object actor)=>actorParameters.Read(actor) is object p && unitRoles.Read(p) is IList roles && roles.Contains(fighterRole);
    private bool? FlagValue(Member flag,object actor)=>flag.Read(actor) is object reactive ? boolValue.Read(reactive) as bool? : null;
    private bool? ToggleResolved(Member setting,object d)=>setting.Read(d) is object item ? toggleResolved.Read(item) as bool? : null;

    public NativeAutoEngagementDoctrine? ReadResolved(object actor,UnitKind kind)
    {
        if (doctrine.Read(actor) is not object d) return null;
        if (!usesRuleSet) return ReadResolvedLegacy(actor,d,kind);
        return ReadResolvedRuleSet(actor,d,kind);
    }

    private NativeAutoEngagementDoctrine ReadResolvedLegacy(object actor,object d,UnitKind kind)
    {
        bool player=(bool)isPlayer.Read(actor)!;
        var result=new NativeAutoEngagementDoctrine {AutoAttackSurface=ToggleResolved(autoSurface!,d)};
        if (kind==UnitKind.Surface)
        {
            result.AllowAlignment=ToggleResolved(allowAlignment,d);
            result.SprintAndDrift=FlagValue(sprintAndDrift,actor);
            // Sea Power 261116 gates these four surface doctrines on IsPlayerObject; omit them on opponent ships.
            if (player)
            {
                result.WeaponsTightHostileAircraft=ToggleResolved(tightAircraft!,d);
                result.AutoUseSamsAgainstSurface=ToggleResolved(samSurface!,d);
                result.AutoUseAntiShipMissilesAgainstSurface=ToggleResolved(asmSurface!,d);
                if (aaSalvoSize!.Read(d) is object salvo && optionResolved!.Read(salvo) is object salvoVal)
                    result.AaSalvoSize=Equals(salvoVal,salvoOne) ? "one" : Equals(salvoVal,salvoTwo) ? "two" : Equals(salvoVal,salvoSaturation) ? "saturation" : null;
            }
        }
        else if (kind==UnitKind.Aircraft && player && IsFighter(actor))
        {
            bool? blocked=ToggleResolved(fightersDoNotEngage!,d),legacy=FlagValue(legacyFightersDoNotEngage!,actor);
            if (blocked.HasValue || legacy.HasValue) result.FightersEngageAshm=!(blocked==true || legacy==true);
        }
        return result;
    }

    private NativeAutoEngagementDoctrine ReadResolvedRuleSet(object actor,object d,UnitKind kind)
    {
        IList? rules=autoEngageRuleSet!.Read(d) is object rs ? ruleSetResolvedRules!.Read(rs) as IList : null;
        int domain=domainOf!(actor);
        var result=new NativeAutoEngagementDoctrine {AutoAttackSurface=rules!=null ? ReadAutoAttackSurface(rules,domain) : (bool?)null};
        if (kind==UnitKind.Surface)
        {
            result.AllowAlignment=ToggleResolved(allowAlignment,d);
            result.SprintAndDrift=FlagValue(sprintAndDrift,actor);
            if (rules!=null)
            {
                // AutoEngageRules applies to both player and opponent units in 261216+.
                int airPolicy=ResolvePolicy(rules,domainShip,weaponSam,targetMediumAir);
                if (airPolicy==policyNever) airPolicy=ResolvePolicy(rules,domainShip,weaponGuns,targetMediumAir);
                result.WeaponsTightHostileAircraft=airPolicy==policyTight || airPolicy==policyAlways;
                result.AutoUseSamsAgainstSurface=ResolvePolicy(rules,domainShip,weaponSam,targetShip)!=policyNever;
                result.AutoUseAntiShipMissilesAgainstSurface=ResolvePolicy(rules,domainShip,weaponAsm,targetShip)!=policyNever;
                result.AaSalvoSize=ReadAaSalvoSize(rules);
            }
        }
        else if (kind==UnitKind.Aircraft && IsFighter(actor) && rules!=null)
        {
            result.FightersEngageAshm=ResolvePolicy(rules,domainAircraft,weaponAam,targetAshm)!=policyNever;
        }
        return result;
    }

    private int ResolvePolicy(IList rules,int domain,int weaponClass,int target)
    {
        if (domain<0 || domain>=validWeaponMask!.GetLength(0) || target<0 || target>=validWeaponMask.GetLength(1) ||
            (validWeaponMask[domain,target]&(1<<weaponClass))==0) return policyNever;
        int dBit=1<<domain,wBit=1<<weaponClass,tBit=1<<target;
        for (int i=0;i<rules.Count;i++)
        {
            object? r=rules[i];
            if (r==null) continue;
            if ((getDomainMask!(r)&dBit)==0 || (getTargetMask!(r)&tBit)==0 || (getWeaponMask!(r)&wBit)==0) continue;
            if (getHasInvalidRange!(r) || getHasConditions!(r)) continue;
            return getPolicy!(r);
        }
        return policyNever;
    }

    private bool ReadAutoAttackSurface(IList rules,int domain)
    {
        if (domain<0 || domain>=validWeaponMask!.GetLength(0) || surfaceTargetCategories==null) return false;
        for (int ti=0;ti<surfaceTargetCategories.Length;ti++)
        {
            int target=surfaceTargetCategories[ti];
            int valid=validWeaponMask[domain,target];
            if (valid==0) continue;
            for (int wc=0;wc<weaponClassCount;wc++)
                if ((valid&(1<<wc))!=0 && ResolvePolicy(rules,domain,wc,target)!=policyNever) return true;
        }
        return false;
    }

    private string? ReadAaSalvoSize(IList rules)
    {
        int dBit=1<<domainShip,wBit=1<<weaponSam;
        for (int i=0;i<rules.Count;i++)
        {
            object? r=rules[i];
            if (r==null) continue;
            if ((getDomainMask!(r)&dBit)==0 || (getWeaponMask!(r)&wBit)==0 || (getTargetMask!(r)&airAndMissileMask)==0) continue;
            if (getHasInvalidRange!(r) || getHasConditions!(r) || getPolicy!(r)==policyNever || !getHasSat!(r)) continue;
            if (getSatMode!(r)==satCount)
            {
                int count=(int)getSatValue!(r);
                return count==1 ? "one" : count==2 ? "two" : null;
            }
            return null;
        }
        return "saturation";
    }

    public bool TryApply(object actor,UnitKind kind,CommandEnvelope command,MethodInfo setPosture,Type weaponStatusType)
    {
        string? value=command.SettingValue;
        bool updateOnly=value=="update";
        string? posture=updateOnly ? null : value switch {"hold"=>"Hold","tight"=>"Tight","free_air" or "free_air_surface"=>"Free",_=>null};
        bool hasStandingOrders=command.SprintAndDrift!=null || command.AllowAlignment!=null || command.AaSalvoSize!=null || command.FightersEngageAshm!=null;
        if ((!updateOnly && posture==null) || (updateOnly && !hasStandingOrders)) return false;

        object? d=doctrine.Read(actor);
        if (!usesRuleSet) return TryApplyLegacy(actor,d,kind,command,value,posture,setPosture,weaponStatusType);
        return TryApplyRuleSet(actor,d,kind,command,value,posture,setPosture,weaponStatusType);
    }

    private bool TryApplyLegacy(object actor,object? d,UnitKind kind,CommandEnvelope command,string? value,string? posture,MethodInfo setPosture,Type weaponStatusType)
    {
        bool player=(bool)isPlayer.Read(actor)!;
        object? surfaceSetting=null;
        if (posture=="Free")
        {
            // The 261116 target picker bypasses AutoAttackSurface for land units.
            if (kind==UnitKind.Unknown || (kind==UnitKind.Land && value=="free_air") ||
                d==null || autoSurface!.Read(d) is not object setting) return false;
            surfaceSetting=setting;
        }
        object? sprintFlag=null;
        if (command.SprintAndDrift!=null)
        {
            if (kind!=UnitKind.Surface || sprintAndDrift.Read(actor) is not object flag) return false;
            sprintFlag=flag;
        }
        object? alignSetting=null;
        if (command.AllowAlignment!=null)
        {
            if (kind!=UnitKind.Surface || d==null || allowAlignment.Read(d) is not object setting) return false;
            alignSetting=setting;
        }
        object? salvoSetting=null;object? salvoEnum=null;
        if (command.AaSalvoSize!=null)
        {
            salvoEnum=command.AaSalvoSize switch {"one"=>salvoOne,"two"=>salvoTwo,"saturation"=>salvoSaturation,_=>null};
            if (salvoEnum==null || kind!=UnitKind.Surface || !player || d==null || aaSalvoSize!.Read(d) is not object setting) return false;
            salvoSetting=setting;
        }
        object? fighterSetting=null;object? legacyFighterFlag=null;
        if (command.FightersEngageAshm!=null)
        {
            if (kind!=UnitKind.Aircraft || !player || !IsFighter(actor) || d==null ||
                fightersDoNotEngage!.Read(d) is not object setting || legacyFightersDoNotEngage!.Read(actor) is not object legacy) return false;
            fighterSetting=setting;legacyFighterFlag=legacy;
        }

        if (sprintFlag!=null) boolValue.Write(sprintFlag,command.SprintAndDrift!.Value);
        if (alignSetting!=null) {toggleOverride.Write(alignSetting,true);toggleValue.Write(alignSetting,command.AllowAlignment!.Value);}
        if (salvoSetting!=null) {optionOverride!.Write(salvoSetting,true);optionValue!.Write(salvoSetting,salvoEnum!);}
        if (fighterSetting!=null)
        {
            bool block=!command.FightersEngageAshm!.Value;
            toggleOverride.Write(fighterSetting,true);toggleValue.Write(fighterSetting,block);
            // Clear/match the legacy per-unit flag that Sea Power ORs with TacticalDoctrine.
            boolValue.Write(legacyFighterFlag!,block);
        }
        if (posture!=null)
        {
            if (surfaceSetting!=null) {toggleOverride.Write(surfaceSetting,true);toggleValue.Write(surfaceSetting,value=="free_air_surface");}
            setPosture.Invoke(actor,new[]{Enum.Parse(weaponStatusType,posture),(object)false});
        }
        DropDisallowedAutoEngagements(actor,dropSurface:value is "free_air" or "tight" or "hold",dropAshm:command.FightersEngageAshm==false);
        return true;
    }

    private bool TryApplyRuleSet(object actor,object? d,UnitKind kind,CommandEnvelope command,string? value,string? posture,MethodInfo setPosture,Type weaponStatusType)
    {
        bool needsRuleSet=posture=="Free" || command.AaSalvoSize!=null || command.FightersEngageAshm!=null;
        object? ruleSet=d!=null ? autoEngageRuleSet!.Read(d) : null;
        if (needsRuleSet && (ruleSet==null || ruleSetResolvedRules!.Read(ruleSet) is not IList)) return false;
        if (posture=="Free" && kind==UnitKind.Unknown) return false;

        object? sprintFlag=null;
        if (command.SprintAndDrift!=null)
        {
            if (kind!=UnitKind.Surface || sprintAndDrift.Read(actor) is not object flag) return false;
            sprintFlag=flag;
        }
        object? alignSetting=null;
        if (command.AllowAlignment!=null)
        {
            if (kind!=UnitKind.Surface || d==null || allowAlignment.Read(d) is not object setting) return false;
            alignSetting=setting;
        }
        if (command.AaSalvoSize!=null)
        {
            if (command.AaSalvoSize is not ("one" or "two" or "saturation") || kind!=UnitKind.Surface) return false;
        }
        if (command.FightersEngageAshm!=null)
        {
            if (kind!=UnitKind.Aircraft || !IsFighter(actor)) return false;
        }

        if (sprintFlag!=null) boolValue.Write(sprintFlag,command.SprintAndDrift!.Value);
        if (alignSetting!=null) {toggleOverride.Write(alignSetting,true);toggleValue.Write(alignSetting,command.AllowAlignment!.Value);}

        if (needsRuleSet)
        {
            var list=CloneRules((IList)ruleSetResolvedRules!.Read(ruleSet!)!);
            int domain=domainOf!(actor);
            if (posture=="Free") ApplySurfaceAutoAttack(list,domain,value=="free_air_surface");
            if (command.FightersEngageAshm!=null) ApplyFightersEngageAshm(list,command.FightersEngageAshm.Value);
            if (command.AaSalvoSize!=null) ApplyAaSalvoSize(list,command.AaSalvoSize);
            CommitRules(ruleSet!,list);
        }

        if (posture!=null) setPosture.Invoke(actor,new[]{Enum.Parse(weaponStatusType,posture),(object)false});
        DropDisallowedAutoEngagements(actor,dropSurface:value is "free_air" or "tight" or "hold",dropAshm:command.FightersEngageAshm==false);
        return true;
    }

    public bool TryDisableSurfaceAutoAttack(object actor)
    {
        if (doctrine.Read(actor) is not object d) return false;
        if (!usesRuleSet)
        {
            if (autoSurface!.Read(d) is not object setting) return false;
            toggleValue.Write(setting,false);
            toggleOverride.Write(setting,true);
            DropDisallowedAutoEngagements(actor,dropSurface:true,dropAshm:false);
            return true;
        }
        if (autoEngageRuleSet!.Read(d) is not object ruleSet || ruleSetResolvedRules!.Read(ruleSet) is not IList current) return false;
        var list=CloneRules(current);
        ApplySurfaceAutoAttack(list,domainOf!(actor),allowSurface:false);
        CommitRules(ruleSet,list);
        DropDisallowedAutoEngagements(actor,dropSurface:true,dropAshm:false);
        return true;
    }

    private void DropDisallowedAutoEngagements(object actor,bool dropSurface,bool dropAshm)
    {
        if ((!dropSurface && !dropAshm) || !HasAutoEngageCleanupBindings) return;
        bool TargetDisallowed(object? target)
        {
            if (target==null) return false;
            bool weapon=(bool)isWeapon!.Invoke(target,null)!;
            if (dropAshm && weapon) return true;
            if (!dropSurface) return false;
            return !weapon && !(bool)isAirTarget!.Invoke(target,null)!;
        }
        // Stop disallowed auto-engaging mounts first via EndEngageTask(true), which preserves
        // alignment whenever another system or a live guided round still depends on it.
        IList? mounts=actorParameters.Read(actor) is object obp ? weaponSystems!.Read(obp) as IList : null;
        if (mounts!=null)
        {
            for (int i=0;i<mounts.Count;i++)
            {
                object? mount=mounts[i];
                if (mount==null || mountExecuting!.Read(mount) is not true) continue;
                object? taken=mountTakenTask!.Read(mount);
                bool isAuto=mountAutoEngaging!.Read(mount) is true || (taken!=null && taskIsAutoAttack!.Read(taken) is true);
                if (!isAuto) continue;
                object? target=(taken!=null ? taskTarget!.Read(taken) : null) ?? mountTarget!.Read(mount);
                if (TargetDisallowed(target))
                    mountEndEngageTask!.Invoke(mount,new object[]{true});
            }
        }
        // Drop only queued native auto-attack tasks; leave explicit commander orders and live in-flight missiles untouched.
        if (engageQueue!.Read(actor) is IList tasks)
        {
            IList? alignments=alignmentTasks!.Read(actor) as IList;
            for (int i=tasks.Count-1;i>=0;i--)
            {
                object? task=tasks[i];
                if (task==null || taskIsAutoAttack!.Read(task) is not true) continue;
                if (!TargetDisallowed(taskTarget!.Read(task))) continue;
                object? uidObj=taskUid!.Read(task);
                removeEngageTaskAt!.Invoke(actor,new object[]{i});
                if (uidObj is int uid && !AlignmentInUseOrGuiding(alignments,mounts,uid))
                    endAlignment!.Invoke(actor,new object[]{uid,"DropAutoEngagements"});
            }
        }
    }

    private bool AlignmentInUseOrGuiding(IList? alignments,IList? mounts,int uid)
    {
        if (mounts!=null)
        {
            for (int i=0;i<mounts.Count;i++)
            {
                object? mount=mounts[i];
                if (mount!=null && mountExecuting!.Read(mount) is true && mountAlignmentUid!.Read(mount) is int mUid && mUid==uid)
                    return true;
            }
        }
        if (alignments!=null)
        {
            for (int i=0;i<alignments.Count;i++)
            {
                object? align=alignments[i];
                if (align!=null && alignUid!.Read(align) is int aUid && aUid==uid)
                {
                    object? guided=alignGuidedWeapon!.Read(align);
                    if (guided!=null && !guided.Equals(null)) return true;
                }
            }
        }
        return false;
    }

    private IList CloneRules(IList current)
    {
        var list=(IList)Activator.CreateInstance(ruleListType!)!;
        for (int i=0;i<current.Count;i++)
            if (current[i] is object r) list.Add(cloneRule!(r));
        return list;
    }

    private object CreateRule(int domainMask,int weaponMask,int targetMask,int policy,int satMode,float satValue)
    {
        object r=Activator.CreateInstance(ruleType!)!;
        setDomainMask!(r,domainMask);
        setWeaponMask!(r,weaponMask);
        setTargetMask!(r,targetMask);
        setPolicy!(r,policy);
        setSatMode!(r,satMode);
        setSatValue!(r,satValue);
        return r;
    }

    private bool IsPlainRule(object r,int domainMask,int weaponMask,int targetMask,bool withSaturation)=>
        getDomainMask!(r)==domainMask && getWeaponMask!(r)==weaponMask && getTargetMask!(r)==targetMask &&
        !getHasConditions!(r) && !getNeedsRoundDetail!(r) && getHasSat!(r)==withSaturation;

    private void RemoveExactRules(IList list,int domainMask,int weaponMask,int targetMask,bool withSaturation)
    {
        for (int i=list.Count-1;i>=0;i--)
            if (list[i] is object r && IsPlainRule(r,domainMask,weaponMask,targetMask,withSaturation))
                list.RemoveAt(i);
    }

    private void ApplySurfaceAutoAttack(IList list,int domain,bool allowSurface)
    {
        int dBit=1<<domain;
        RemoveExactRules(list,dBit,allWeaponsMask,surfaceTargetMask,withSaturation:false);
        if (!allowSurface)
        {
            if (ReadAutoAttackSurface(list,domain))
                list.Insert(0,CreateRule(dBit,allWeaponsMask,surfaceTargetMask,policyNever,satDefault,0f));
        }
        else
        {
            bool needsEnable=!ReadAutoAttackSurface(list,domain) ||
                (domain==domainShip && (ResolvePolicy(list,domainShip,weaponAsm,targetShip)==policyNever || ResolvePolicy(list,domainShip,weaponSam,targetShip)==policyNever));
            if (!needsEnable) return;
            // Append after safety rules (such as LightTorpedoes vs Ship = Never, ASM vs SurfacedSub = Never).
            int appendedAt=list.Count;
            list.Add(CreateRule(dBit,allWeaponsMask,surfaceTargetMask,policyFree,satDefault,0f));
            bool stillBlocked=!ReadAutoAttackSurface(list,domain) ||
                (domain==domainShip && (ResolvePolicy(list,domainShip,weaponAsm,targetShip)==policyNever || ResolvePolicy(list,domainShip,weaponSam,targetShip)==policyNever));
            if (stillBlocked)
            {
                // Replace the trailing rule with a leading rule if an earlier custom Never rule blocked it.
                list.RemoveAt(appendedAt);
                list.Insert(0,CreateRule(dBit,allWeaponsMask,surfaceTargetMask,policyFree,satDefault,0f));
            }
        }
    }

    private void ApplyFightersEngageAshm(IList list,bool engage)
    {
        int dBit=1<<domainAircraft,tBit=1<<targetAshm;
        RemoveExactRules(list,dBit,allWeaponsMask,tBit,withSaturation:false);
        if (engage)
        {
            if (ResolvePolicy(list,domainAircraft,weaponAam,targetAshm)==policyNever)
                list.Insert(0,CreateRule(dBit,allWeaponsMask,tBit,policyFree,satDefault,0f));
        }
        else
        {
            if (ResolvePolicy(list,domainAircraft,weaponAam,targetAshm)!=policyNever)
                list.Insert(0,CreateRule(dBit,allWeaponsMask,tBit,policyNever,satDefault,0f));
        }
    }

    private void ApplyAaSalvoSize(IList list,string size)
    {
        int dBit=1<<domainShip,wBit=1<<weaponSam;
        // Remove any prior plain saturation-override rules we inserted for Ship SAM air/missile targets.
        for (int i=list.Count-1;i>=0;i--)
        {
            if (list[i] is object r && getDomainMask!(r)==dBit && getWeaponMask!(r)==wBit &&
                (getTargetMask!(r)&airAndMissileMask)!=0 && (getTargetMask!(r)&~airAndMissileMask)==0 &&
                !getHasConditions!(r) && !getNeedsRoundDetail!(r) && getHasSat!(r))
                list.RemoveAt(i);
        }
        if (size=="saturation")
        {
            // FirstPassingSaturation skips plain rules; clear saturation on matching ship SAM air rules.
            for (int i=0;i<list.Count;i++)
            {
                if (list[i] is not object r) continue;
                if ((getDomainMask!(r)&dBit)!=0 && (getWeaponMask!(r)&wBit)!=0 &&
                    (getTargetMask!(r)&airAndMissileMask)!=0 && getHasSat!(r) && !getHasConditions!(r))
                {
                    setSatMode!(r,satDefault);
                    setSatValue!(r,0f);
                }
            }
            return;
        }
        // Preserve per-target policies (never promote Never or downgrade Tight/Always).
        // For missile-defense categories (AntiShipMissile/IncomingWeapon), promote WeaponsFree -> WeaponsTight
        // so AutoEngageRules.FirstPassingSaturation still matches when ships are on Weapons Tight without
        // enabling WeaponsTightHostileAircraft for aircraft targets.
        int freeMask=0,tightMask=0,alwaysMask=0;
        for (int i=0;i<airAndMissileCategories!.Length;i++)
        {
            int target=airAndMissileCategories[i];
            int p=ResolvePolicy(list,domainShip,weaponSam,target);
            if (p==policyNever) continue;
            if (p==policyFree && (target==targetAshm || target==targetIncoming)) p=policyTight;
            int bit=1<<target;
            if (p==policyAlways) alwaysMask|=bit;
            else if (p==policyTight) tightMask|=bit;
            else freeMask|=bit;
        }
        float count=size=="one" ? 1f : 2f;
        if (freeMask!=0) list.Insert(0,CreateRule(dBit,wBit,freeMask,policyFree,satCount,count));
        if (tightMask!=0) list.Insert(0,CreateRule(dBit,wBit,tightMask,policyTight,satCount,count));
        if (alwaysMask!=0) list.Insert(0,CreateRule(dBit,wBit,alwaysMask,policyAlways,satCount,count));
    }

    private void CommitRules(object ruleSet,IList list)
    {
        // Set IsSet before ReplaceRules: OnIsSetChanged(false->true) clones parent rules into _rules.
        ruleSetIsSet!.Write(ruleSet,true);
        ruleSetReplaceRules!.Invoke(ruleSet,new object[]{list});
    }
}
