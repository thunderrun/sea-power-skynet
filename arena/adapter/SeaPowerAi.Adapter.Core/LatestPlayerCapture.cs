using System;
using System.Threading;

namespace SeaPowerAi.Adapter.Core;

/// <summary>One detached latest capture, including invalidation/fault markers. No unbounded backlog.</summary>
public sealed class LatestPlayerCapture : IDisposable
{
    private readonly object gate=new object();
    private readonly AutoResetEvent changed=new AutoResetEvent(false);
    private PlayerCapture? pending;
    private bool closed, completing, signaled, disposed;
    public void Publish(PlayerCapture capture)
    {
        if (capture==null) throw new ArgumentNullException(nameof(capture));
        lock (gate) {if (closed || completing || disposed) return;pending=capture;signaled=false;changed.Set();}
    }
    /// <summary>Wake a worker waiting in timed Take without publishing a capture.</summary>
    public void Signal()
    {
        lock (gate) {if (closed || disposed) return;signaled=true;changed.Set();}
    }
    public PlayerCapture? Take()
    {
        while (Take(out var capture,Timeout.Infinite)) if (capture!=null) return capture;
        return null;
    }
    /// <summary>False only when closed or drained. An open timeout or Signal returns true with no capture.</summary>
    public bool Take(out PlayerCapture? capture,int timeoutMilliseconds)
    {
        capture=null;
        while (true)
        {
            lock (gate)
            {
                if (closed) return false;
                if (pending!=null) {capture=pending;pending=null;signaled=false;return true;}
                if (signaled) {signaled=false;return true;}
                if (completing) return false;
            }
            if (!changed.WaitOne(timeoutMilliseconds)) return true;
        }
    }
    // Close wakes a waiting worker and drops any now-obsolete pending scene snapshot.
    public void Close() {lock (gate) {if (closed) return;closed=true;pending=null;signaled=false;if (!disposed) changed.Set();}}
    public void CloseAfterPending() {lock (gate) {if (closed || completing) return;completing=true;if (!disposed) changed.Set();}}
    // The owner must close and join the consumer before disposing its wait handle.
    public void Dispose() {lock (gate) {if (disposed) return;closed=true;pending=null;signaled=false;changed.Set();disposed=true;}changed.Dispose();}
}
