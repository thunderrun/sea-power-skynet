using System;

namespace SeaPowerAi.Experiment;

/// <summary>Restores only a value still owned by this lease; never overwrites an external change.</summary>
public sealed class FlagLease
{
    private readonly Func<bool> read;
    private readonly Action<bool> write;
    public bool Active { get; private set; }
    public bool Original { get; private set; }

    public FlagLease(Func<bool> read, Action<bool> write)
    {
        this.read = read;
        this.write = write;
    }

    public void Acquire()
    {
        if (Active) return;
        Original = read();
        write(true);
        Active = true;
    }

    public bool Release()
    {
        if (!Active) return true;
        Active = false;
        if (!read()) return false;
        write(Original);
        return true;
    }
}
