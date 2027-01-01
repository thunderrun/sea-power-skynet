using SeaPowerAi.Contracts;

namespace SeaPowerAi.Adapter;

/// <summary>Build scaffold, not a BepInEx entry point or implemented game bridge.</summary>
public static class AdapterMetadata
{
    public const string PluginId = "studio.heyu.seapower.ai";
    public const int ProtocolDraft = ProtocolVersion.Draft;
}
