using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq.Expressions;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text.RegularExpressions;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Stock deck readiness and exact launch/abort requests on an admitted owned deck.</summary>
public sealed class NativeFlightDeckQueue
{
    private const int MaximumQueueScan=128;
    private const int MaximumLoadoutStores=64;
    private static readonly Regex AircraftIdPattern=new Regex(@"\A[A-Za-z0-9_.:-]{1,128}\z");
    private readonly Member tasks,tasksToRemove,landing,taskVehicle,taskCommands,uid,launchAllowed,cancelled,vehicleType,fitIndex,launchCount,
        machine,stateName,aircraftFile,aircraftName,loadouts,loadoutName,loadoutAmmunition,inventory,launchesDisabled,disabledByMission,
        inoperable,inoperableValue,deckDestroyed,aircraftCount,
        squadrons,squadronCount,callsigns,vehicleIndex,squadronIndex,loadoutIndex,requestedCount,pendingVehicleIndex,pendingSquadronIndex;
    private readonly Member? currentAmmo,accountableAmmo;
    private readonly Member taskInfo,taskDuration,assignedGroundCrew,optionsInstance,timingsMode,multipliers,readyUpEnabled;
    private readonly object instantMode;
    private readonly Type pendingType,launchType,parametersType;
    private readonly MethodInfo create,allow,abort,canForceRecover,tryForceRecover;
    private readonly bool createHasMissionPreparation;
    private readonly Func<object,object,int,bool> canLaunch;
    private readonly ConditionalWeakTable<Dictionary<string,int>,AircraftLoadoutStore[]> storesByFit=new();
    private readonly ConditionalWeakTable<object,StandbyCache> standbyByDeck=new();
    private readonly Dictionary<Guid,string> launchIds=new();
    private long launchIdScene=-1;
    private int nextLaunchId;

    private sealed class StandbyCache
    {
        public bool Inoperable,LaunchesDisabled,DisabledByMission;
        public float CurrentAmmo;
        public int AccountableCount,AccountableHash,StockHash;
        public AircraftInventory[] Items=Array.Empty<AircraftInventory>();
    }

    public NativeFlightDeckQueue(Assembly game,Type deck,Type vehicle,Type fit,Type squadron,Type parameters)
    {
        tasks=Bind(deck,"FlightDeckTasks");tasksToRemove=Bind(deck,"_flightDeckTasksToRemove");landing=Bind(deck,"LandingInProgress");
        inventory=Bind(deck,"_vehiclesOnBoard");launchesDisabled=Bind(deck,"LaunchesDisabled");
        disabledByMission=Bind(deck,"DisabledByMission");
        inoperable=Bind(deck,"Inoperable");inoperableValue=Bind(inoperable.ValueType,"Value");
        deckDestroyed=Bind(deck,"IsDestroyed");
        currentAmmo=TryBind(deck,"_currentAmmo");accountableAmmo=TryBind(deck,"_accountableAmmunition");
        aircraftCount=Bind(vehicle,"Numbers");squadrons=Bind(vehicle,"Squadrons");
        squadronCount=Bind(squadron,"Numbers");callsigns=Bind(squadron,"Callsigns");
        parametersType=parameters;vehicleIndex=Bind(parameters,"_vehicleIndex");squadronIndex=Bind(parameters,"_squadronIndex");
        loadoutIndex=Bind(parameters,"_loadoutIndex");requestedCount=Bind(parameters,"_launchCount");
        pendingType=game.GetType("SeaPower.PendingLaunchTask",true)!;launchType=game.GetType("SeaPower.LaunchTask",true)!;
        var deckTask=game.GetType("SeaPower.FlightDeckTask",true)!;
        taskVehicle=Bind(deckTask,"Vehicle");taskCommands=Bind(deckTask,"Commands");
        // The Info getter also expands cargo and looks up patrol zones. Read just the deck's status text.
        taskInfo=Bind(deckTask,"info");taskDuration=Bind(deckTask,"_duration");assignedGroundCrew=Bind(pendingType,"AssignedGroundCrew");
        var options=game.GetType("SeaPower.OptionsManager",true)!;
        optionsInstance=Bind(game.GetType("SeaPower.Singleton`1",true)!.MakeGenericType(options),"_instance");
        timingsMode=Bind(options,"FlightDeckTimingsMode");instantMode=Enum.Parse(timingsMode.ValueType,"Cheater");
        multipliers=Bind(game.GetType("SeaPower.Globals",true)!,"_multipliers");
        readyUpEnabled=Bind(game.GetType("SeaPower.DM_TestTools",true)!,"_allowAircraftReadyUpTime");
        uid=Bind(pendingType,"_uid");launchAllowed=Bind(pendingType,"launchAllowed");cancelled=Bind(pendingType,"_isCancelled");
        vehicleType=Bind(pendingType,"VehicleType");fitIndex=Bind(pendingType,"_loadoutIndex");launchCount=Bind(pendingType,"LaunchCount");
        pendingVehicleIndex=Bind(pendingType,"_vehicleIndex");pendingSquadronIndex=Bind(pendingType,"_squadronIndex");
        machine=Bind(pendingType,"_stateMachine");stateName=Bind(machine.ValueType,"CurrentStateName");
        aircraftFile=Bind(vehicle,"_fileName");aircraftName=Bind(vehicle,"DisplayName");loadouts=Bind(vehicle,"Loadouts");loadoutName=Bind(fit,"DisplayName");
        loadoutAmmunition=Bind(fit,"AmmunitionAmounts");
        if (TryMethod(deck,"createLaunchTask",vehicle,fit,squadron,typeof(string),parameters,typeof(bool),typeof(float),typeof(bool)) is MethodInfo betaCreate)
        {
            create=betaCreate;createHasMissionPreparation=true;
        }
        else
        {
            create=Method(deck,"createLaunchTask",vehicle,fit,squadron,typeof(string),parameters,typeof(bool),typeof(float));
        }
        allow=Method(pendingType,"AllowLaunchFunc",typeof(object));
        abort=Method(deck,"abortLaunchTask",typeof(Guid),typeof(bool));
        var canLaunchMethod=Method(deck,"CanLaunchVehicle",fit,typeof(int));
        var pDeck=Expression.Parameter(typeof(object),"deck");
        var pFit=Expression.Parameter(typeof(object),"fit");
        var pCount=Expression.Parameter(typeof(int),"count");
        canLaunch=Expression.Lambda<Func<object,object,int,bool>>(
            Expression.Call(Expression.Convert(pDeck,deck),canLaunchMethod,Expression.Convert(pFit,fit),pCount),
            pDeck,pFit,pCount).Compile();
        canForceRecover=Method(deck,"CanForceRecover",taskVehicle.ValueType);
        tryForceRecover=Method(deck,"TryForceRecover",taskVehicle.ValueType);
    }

    private static Member Bind(Type type,string field)=>NativePlayerObservationSource.Bind(type,field);
    private static Member? TryBind(Type type,string field) {try {return Bind(type,field);} catch {return null;}}
    private static MethodInfo? TryMethod(Type type,string name,params Type[] args)=>type.GetMethod(name,BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,args,null);
    private static MethodInfo Method(Type type,string name,params Type[] args)=>TryMethod(type,name,args)
        ?? throw new MissingMethodException(type.FullName,name);
    private IList? Queue(object deck)=>tasks.Read(deck) is IList list && list.Count<=MaximumQueueScan ? list : null;
    public bool IsInoperable(object deck)=>(inoperable.Read(deck) is object prop && inoperableValue.Read(prop) is true) || deckDestroyed.Read(deck) is true;
    public bool IsDisabledByMission(object deck)=>disabledByMission.Read(deck) is true;
    public bool IsLaunchesDisabled(object deck)=>launchesDisabled.Read(deck) is true;
    public bool Operational(object deck)=>!IsInoperable(deck) && !IsDisabledByMission(deck);
    public bool LaunchEnabled(object deck)=>Operational(deck) && !IsLaunchesDisabled(deck);
    private static bool ValidId(string? value)=>value!=null && AircraftIdPattern.IsMatch(value);
    private string? Callsign(object group)=>callsigns.Read(group) is IList calls && calls.Count>0 ? calls[0] as string : null;
    private string? Id(object task)
    {
        if (uid.Read(task) is not Guid guid || guid==Guid.Empty) return null;
        if (!launchIds.TryGetValue(guid,out string? id))
        {
            id="launch-"+(++nextLaunchId).ToString(System.Globalization.CultureInfo.InvariantCulture);
            launchIds[guid]=id;
        }
        return id;
    }
    private static object? EntryAt(object? entries,object? index)=>entries is IList list && index is int i && i>=0 && i<list.Count ? list[i] : null;
    // Stock abort refunds the indexed squadron before accessing the loadout. Check both before calling it.
    private bool HasAbortOperands(object deck,object task)=>EntryAt(inventory.Read(deck),pendingVehicleIndex.Read(task)) is object type &&
        EntryAt(squadrons.Read(type),pendingSquadronIndex.Read(task))!=null && vehicleType.Read(task) is object groupType &&
        EntryAt(loadouts.Read(groupType),fitIndex.Read(task))!=null;
    private string Phase(object task)=>(machine.Read(task) is object state ? stateName.Read(state) as string : null) switch {
        "HandleAwaitDeckSpaceTask"=>"awaiting_deck_space", "HandleAwaitGroundCrewTask"=>"awaiting_ground_crew",
        "HandleReadyUpTask"=>"preparing",
        // Stock AllowLaunchFunc removes Commands[1] before setting launchAllowed.
        "HandleAwaitSpawnTask"=>(bool)launchAllowed.Read(task)! || taskCommands.Read(task) is IList {Count:>=2} ? "ready" : "awaiting_spawn",
        "HandlePendingLaunchTask"=>"spawning", _=>"unknown"};

    private AircraftLoadoutStore[]? Stores(object fit)
    {
        // The deck holds the game-resolved ammunition definitions. Availability changes
        // independently; these per-aircraft counts describe the fit, not the magazine.
        if (loadoutAmmunition.Read(fit) is not Dictionary<string,int> amounts || amounts.Count>MaximumLoadoutStores) return null;
        if (storesByFit.TryGetValue(amounts,out var cached)) return cached;
        var stores=new List<AircraftLoadoutStore>();
        foreach (var amount in amounts)
        {
            if (amount.Value<=0) continue;
            string referenceId=NativeReferenceBook.AmmoId(amount.Key);
            if (!ValidId(amount.Key) || !ContractValidation.DisplayText(referenceId)) return null;
            stores.Add(new AircraftLoadoutStore {ReferenceId=referenceId,RoundsPerAircraft=amount.Value});
        }
        var result=stores.ToArray();
        storesByFit.Add(amounts,result);
        return result;
    }

    private double PreparationRate()
    {
        if (readyUpEnabled.Read() is not true || optionsInstance.Read() is not object options ||
            timingsMode.Read(options) is not object mode || mode.Equals(instantMode) || multipliers.Read() is not IDictionary rates ||
            rates[mode] is not float rate || !(rate>0) || float.IsInfinity(rate)) return 0;
        return rate;
    }

    private PendingAircraftGroup? Describe(object task,string id,double preparationRate)
    {
        if (vehicleType.Read(task) is not object type ||
            aircraftFile.Read(type) is not string file || !ValidId(file) ||
            aircraftName.Read(type) is not string name || !ContractValidation.DisplayText(name) ||
            loadouts.Read(type) is not IList fits || fitIndex.Read(task) is not int index || index<0 || index>=fits.Count || fits[index] is not object fit ||
            loadoutName.Read(fit) is not string title || !ContractValidation.DisplayText(title) ||
            launchCount.Read(task) is not int count || count<1) return null;
        string? info=(taskInfo.Read(task) as string)?.Replace('\r',' ').Replace('\n',' ').Replace('\t',' ').Trim();
        var group=new PendingAircraftGroup {LaunchId=id,AircraftId=file,Name=name,LoadoutId="loadout-"+index,LoadoutName=title,
            Count=count,Phase=Phase(task),LaunchAllowed=(bool)launchAllowed.Read(task)!,Stores=Stores(fit),
            Info=ContractValidation.DisplayText(info)?info:null};
        if (group.Phase is "preparing" or "awaiting_ground_crew")
        {
            int crew=Math.Max(0,(int)assignedGroundCrew.Read(task)!);
            group.GroundCrew=crew;
            // HandleReadyUpTask consumes remaining work at this rate per crew per simulation second.
            if (group.Phase=="preparing" && crew>0 && preparationRate>0 && taskDuration.Read(task) is float work && work>=0)
            {
                double seconds=Math.Ceiling(work/(preparationRate*crew));
                if (seconds<=int.MaxValue) group.PreparationEtaSeconds=(int)seconds;
            }
        }
        return group;
    }

    public AircraftInventory[] Standby(object deck)
    {
        if (inventory.Read(deck) is not IList aircraft) return Array.Empty<AircraftInventory>();
        bool canCache=currentAmmo!=null;
        bool inop=IsInoperable(deck),disabled=IsLaunchesDisabled(deck),missionDisabled=IsDisabledByMission(deck);
        float ammoVal=canCache && currentAmmo!.Read(deck) is float f ? f : 0f;
        int accCount=0,accHash=0,stockHash=0;
        if (canCache)
        {
            object? accObj=accountableAmmo?.Read(deck);
            if (accObj is Dictionary<string,int> accDict)
            {
                accCount=accDict.Count;
                foreach (var kv in accDict) unchecked {accHash^=(kv.Key?.GetHashCode()??0)*397^kv.Value;}
            }
            else if (accObj is IDictionary acc)
            {
                accCount=acc.Count;
                foreach (DictionaryEntry e in acc) unchecked {accHash^=(e.Key?.GetHashCode()??0)*397^(e.Value?.GetHashCode()??0);}
            }
            int seen=0;
            for (int ti=0;ti<aircraft.Count && seen<32;ti++)
            {
                object? type=aircraft[ti];if (type==null) continue;
                int count=(int)aircraftCount.Read(type)!;if (count<=0) continue;
                seen++;
                int maximum=0;
                if (squadrons.Read(type) is IList groups)
                    for (int gi=0;gi<groups.Count;gi++)
                        if (groups[gi] is object group && Callsign(group)!=null) maximum=Math.Max(maximum,(int)squadronCount.Read(group)!);
                int fitsCount=loadouts.Read(type) is IList fits ? fits.Count : 0;
                unchecked {stockHash=(stockHash*397)^RuntimeHelpers.GetHashCode(type)^(count*17)^(maximum*31)^(fitsCount*7);}
            }
            if (standbyByDeck.TryGetValue(deck,out var cached) &&
                cached.Inoperable==inop && cached.LaunchesDisabled==disabled && cached.DisabledByMission==missionDisabled &&
                cached.CurrentAmmo==ammoVal && cached.AccountableCount==accCount &&
                cached.AccountableHash==accHash && cached.StockHash==stockHash)
                return cached.Items;
        }
        var result=new List<AircraftInventory>();
        for (int ti=0;ti<aircraft.Count && result.Count<32;ti++)
        {
            object? type=aircraft[ti];if (type==null) continue;
            // Airfields can have dozens of supported but unstocked types before the actual air group.
            int count=(int)aircraftCount.Read(type)!;if (count<=0) continue;
            string? id=aircraftFile.Read(type) as string,label=aircraftName.Read(type) as string;
            if (!ValidId(id) || !ContractValidation.DisplayText(label) || loadouts.Read(type) is not IList fits) continue;
            int maximum=0;
            if (squadrons.Read(type) is IList groups)
                for (int gi=0;gi<groups.Count;gi++)
                    if (groups[gi] is object group && Callsign(group)!=null) maximum=Math.Max(maximum,(int)squadronCount.Read(group)!);
            int maxGroup=Math.Min(16,Math.Min(count,maximum));
            var choices=new List<AircraftLoadout>();
            for (int i=0;i<Math.Min(32,fits.Count);i++)
            {
                if (fits[i] is not object fit) continue;
                string? title=loadoutName.Read(fit) as string;
                if (!ContractValidation.DisplayText(title)) continue;
                int loadoutMax=MaxLaunchableCount(deck,fit,maxGroup);
                choices.Add(new AircraftLoadout {LoadoutId="loadout-"+i,Name=title!,
                    Available=loadoutMax>0,MaxLaunchCount=loadoutMax>0 ? loadoutMax : (int?)null,Stores=Stores(fit)});
            }
            result.Add(new AircraftInventory {AircraftId=id!,Name=label!,Count=count,MaxLaunchCount=maxGroup,Loadouts=choices.ToArray()});
        }
        var built=result.ToArray();
        if (canCache)
        {
            var entry=standbyByDeck.GetOrCreateValue(deck);
            entry.Inoperable=inop;entry.LaunchesDisabled=disabled;entry.DisabledByMission=missionDisabled;
            entry.CurrentAmmo=ammoVal;entry.AccountableCount=accCount;
            entry.AccountableHash=accHash;entry.StockHash=stockHash;
            entry.Items=built;
        }
        return built;
    }

    private int MaxLaunchableCount(object deck,object fit,int maxGroup)
    {
        if (maxGroup<=0) return 0;
        if (canLaunch(deck,fit,maxGroup)) return maxGroup;
        if (maxGroup==1 || !canLaunch(deck,fit,1)) return 0;
        int lo=1,hi=maxGroup-1;
        while (lo<hi)
        {
            int mid=(lo+hi+1)/2;
            if (canLaunch(deck,fit,mid)) lo=mid; else hi=mid-1;
        }
        return lo;
    }

    public bool Launch(object deck,CommandEnvelope command)
    {
        if (!LaunchEnabled(deck) || Queue(deck)==null || inventory.Read(deck) is not IList types) return false;
        string id=command.LoadoutId!;int count=command.AircraftCount!.Value;
        if (!id.StartsWith("loadout-",StringComparison.Ordinal) || !int.TryParse(id.Substring(8),out int fitIndex) || fitIndex<0) return false;
        for (int t=0;t<types.Count;t++)
        {
            object type=types[t]!;if (!Equals(aircraftFile.Read(type),command.AircraftId)) continue;
            if ((int)aircraftCount.Read(type)!<count || loadouts.Read(type) is not IList fits || fitIndex>=fits.Count || squadrons.Read(type) is not IList groups) return false;
            for (int s=0;s<groups.Count;s++)
            {
                object group=groups[s]!;
                if ((int)squadronCount.Read(group)!<count || Callsign(group) is not string callsign) continue;
                object fit=fits[fitIndex]!;
                if (!canLaunch(deck,fit,count)) return false;
                object args=Activator.CreateInstance(parametersType)!;
                vehicleIndex.Write(args,t);squadronIndex.Write(args,s);loadoutIndex.Write(args,fitIndex);requestedCount.Write(args,count);
                // Stock Launch and Ready use the same overload and differ only in initial launch permission.
                object? task=create.Invoke(deck,createHasMissionPreparation
                    ? new object[]{type,fit,group,callsign,args,command.SettingValue=="start",float.NaN,false}
                    : new object[]{type,fit,group,callsign,args,command.SettingValue=="start",float.NaN});
                return task!=null && pendingType.IsInstanceOfType(task) && Id(task)!=null;
            }
            return false;
        }
        return false;
    }

    public FlightDeckStatus? Observe(object deck,long scene,string actorId,Func<object,string?>? recoverableActorId=null,Action<string,string>? onLaunchingAircraft=null)
    {
        if (scene!=launchIdScene) {launchIdScene=scene;launchIds.Clear();nextLaunchId=0;}
        if (Queue(deck) is not IList queue || tasksToRemove.Read(deck) is not IList removing) return null;
        var result=new FlightDeckStatus {LandingInProgress=(bool)landing.Read(deck)!,
            Inoperable=IsInoperable(deck),DisabledByMission=IsDisabledByMission(deck),LaunchesDisabled=IsLaunchesDisabled(deck)};
        double preparationRate=queue.Count>0 && !result.Inoperable && !result.DisabledByMission ? PreparationRate() : 0;
        int pendingCount=0;
        var groups=new List<PendingAircraftGroup>();
        var active=new List<PendingAircraftLaunch>();
        var recoverable=new List<string>();
        foreach (object? task in queue)
        {
            if (task==null) continue;
            if (pendingType.IsInstanceOfType(task))
            {
                pendingCount++;
                if ((bool)cancelled.Read(task)! || Id(task) is not string id) continue;
                bool retiring=removing.Contains(task);
                if (!retiring&&(int)launchCount.Read(task)!<=0) continue;
                var group=groups.Count<64?Describe(task,id,preparationRate):null;
                if(group!=null)groups.Add(group);
                // Cancellation needs the pending task's identity, even when its fit cannot be described.
                if(active.Count<64&&(retiring||HasAbortOperands(deck,task)))active.Add(new PendingAircraftLaunch {LaunchId=id,AircraftId=group?.AircraftId,
                    LoadoutId=group?.LoadoutId,Count=group?.Count,CancelRequested=retiring});
            }
            else if (launchType.IsInstanceOfType(task))
            {
                result.LaunchTaskCount++;
                if(recoverableActorId!=null && taskVehicle.Read(task) is object aircraft && recoverableActorId(aircraft) is string id)
                {
                    onLaunchingAircraft?.Invoke(actorId,id);
                    if(recoverable.Count<64 && CanRecoverLaunch(deck,queue,aircraft) && !recoverable.Contains(id))
                        recoverable.Add(id);
                }
            }
        }
        result.PendingCount=pendingCount;result.PendingGroups=groups.ToArray();
        result.OwnedPending=active.ToArray();
        if(recoverableActorId!=null)result.ForceRecoverableAircraft=recoverable.ToArray();
        return result;
    }

    private bool CanRecoverLaunch(object deck,IList queue,object aircraft)
    {
        // Stock Force Recover also accepts ClearRunway recovery tasks. Only cancel a launch here,
        // and match the first task for this aircraft, as the stock operation does.
        foreach(object? task in queue)
            if(task!=null && ReferenceEquals(taskVehicle.Read(task),aircraft))
                return launchType.IsInstanceOfType(task) && (bool)canForceRecover.Invoke(deck,new[]{aircraft})!;
        return false;
    }

    public bool ForceRecoverLaunch(object deck,object aircraft)=>Queue(deck) is IList queue &&
        CanRecoverLaunch(deck,queue,aircraft) && (bool)tryForceRecover.Invoke(deck,new[]{aircraft})!;

    public bool LaunchPrepared(object deck,string launchId)
    {
        if (!LaunchEnabled(deck) || Queue(deck) is not IList queue) return false;
        foreach (object? task in queue)
            if (task!=null && pendingType.IsInstanceOfType(task) && Id(task)==launchId &&
                !(bool)cancelled.Read(task)! && (int)launchCount.Read(task)!>0 && !(bool)launchAllowed.Read(task)! && Phase(task)=="ready")
            {
                // Stock Launch button in HandleAwaitSpawnTask, not a toggle or a new task.
                allow.Invoke(task,new object?[]{null});return true;
            }
        return false;
    }

    public bool Cancel(object deck,CommandEnvelope command)
    {
        if (Queue(deck) is not IList queue || tasksToRemove.Read(deck) is not IList removing) return false;
        foreach (object? task in queue)
        {
            if (task==null || !pendingType.IsInstanceOfType(task) || (bool)cancelled.Read(task)! || Id(task)!=command.SettingValue ||
                removing.Contains(task) || (int)launchCount.Read(task)!<=0 || !HasAbortOperands(deck,task) || uid.Read(task) is not Guid guid || guid==Guid.Empty) continue;
            abort.Invoke(deck,new object[]{guid,false});
            return !queue.Contains(task) || removing.Contains(task) || (bool)cancelled.Read(task)! || (int)launchCount.Read(task)! == 0;
        }
        return false;
    }
}
