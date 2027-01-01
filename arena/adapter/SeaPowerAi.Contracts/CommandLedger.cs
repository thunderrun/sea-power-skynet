using System;
using System.Collections.Generic;

namespace SeaPowerAi.Contracts;

public enum LedgerRegistration { New = 0, Duplicate = 1, Conflict = 2, Full = 3 }

/// <summary>Single-owner worker-side bounded idempotency history. Never evicts in-flight accepted work.</summary>
public sealed class CommandLedger
{
    private sealed class Entry
    {
        public string Fingerprint = "";
        public long RetainUntilMs;
        public bool Terminal;
    }
    private readonly Dictionary<string, Entry> entries = new Dictionary<string, Entry>(StringComparer.Ordinal);
    private readonly int capacity;
    public int Count => entries.Count;

    public CommandLedger(int capacity = ContractValidation.MaximumIdempotencyEntries)
    {
        if (capacity < 1 || capacity > ContractValidation.MaximumIdempotencyEntries) throw new ArgumentOutOfRangeException(nameof(capacity));
        this.capacity = capacity;
    }

    // The authenticated session/scene owns one ledger. Validate the command/context first;
    // fingerprint is computed by the broker over canonical semantic content, never trusted from a model.
    public LedgerRegistration Register(string commandId, string fingerprint, long nowMs, long retainUntilMs)
    {
        if (string.IsNullOrEmpty(commandId) || commandId.Length > 128 || fingerprint == null || fingerprint.Length != 64 || nowMs < 0 || retainUntilMs < nowMs)
            throw new ArgumentException("Invalid bounded ledger registration");
        foreach (char ch in fingerprint)
            if (!((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f'))) throw new ArgumentException("Canonical lowercase SHA-256 required");
        if (entries.TryGetValue(commandId, out Entry prior))
            return prior.Fingerprint == fingerprint ? LedgerRegistration.Duplicate : LedgerRegistration.Conflict;
        var expired = new List<string>();
        foreach (var item in entries)
            if (item.Value.Terminal && item.Value.RetainUntilMs < nowMs) expired.Add(item.Key);
        foreach (string key in expired) entries.Remove(key);
        if (entries.Count >= capacity) return LedgerRegistration.Full;
        entries.Add(commandId, new Entry { Fingerprint = fingerprint, RetainUntilMs = retainUntilMs });
        return LedgerRegistration.New;
    }

    public bool MarkTerminal(string commandId)
    {
        if (!entries.TryGetValue(commandId, out Entry entry)) return false;
        entry.Terminal = true;
        return true;
    }
}
