"""Local Linux diagnostics for one development game launch."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess


def counters(path, names):
    values = {}
    for line in path.read_text(errors='replace').splitlines():
        key, _, value = line.partition(':')
        if key in names:
            values[key] = int(value.split()[0])
    return values


def processes(proc, root, game_pid, host_pid, tracked):
    # Proton uses intermediate launchers. Follow their descendants even after
    # reparenting, but never carry an old PID over to an unrelated process.
    tasks, children, pending = {}, {}, []
    for folder in proc.iterdir():
        if not folder.name.isdecimal():
            continue
        try:
            stat = (folder/'stat').read_text(errors='replace')
            # Field 2 (comm) can contain spaces and closing parentheses.
            head, _, tail = stat.rpartition(')')
            fields = tail.split()
            pid, parent, start = int(folder.name), int(fields[1]), int(fields[19])
        except (OSError, ValueError, IndexError):
            continue
        name = head.partition('(')[2]
        tasks[pid] = (start, parent, name)
        children.setdefault(parent, []).append(pid)
        if pid == game_pid or tracked.get(pid) == start:
            pending.append(pid)
        elif name in ('Sea Power.exe', 'node.exe'):
            # Wine can reparent a Windows process before the first sample.
            try:
                target = os.readlink(folder/'cwd')
                # Windows readlink can return the extended drive path for the
                # same absolute link used by the local diagnostics fixture.
                if os.name == 'nt':
                    target = target.removeprefix('\\\\?\\')
                if Path(target).is_relative_to(root):
                    pending.append(pid)
            except OSError:
                pass
    tracked.clear()
    while pending:
        pid = pending.pop()
        if pid not in tracked:
            tracked[pid] = tasks[pid][0]
            pending.extend(children.get(pid, ()))
    # The source host spawns this launcher, so it isn't a child of Proton.
    selected = list(tracked)
    if host_pid in tasks and host_pid == os.getppid() and host_pid > 1:
        selected.append(host_pid)
    rows = []
    for pid in selected:
        start, parent, name = tasks[pid]
        try:
            usage = counters(proc/str(pid)/'status', ('VmRSS', 'RssAnon', 'VmSwap'))
        except OSError:  # exited during the sample
            continue
        if 'VmRSS' in usage:
            rows.append(dict(pid=pid, ppid=parent, start_ticks=start, name=name,
                             rss_kib=usage['VmRSS'], anon_kib=usage.get('RssAnon'), swap_kib=usage.get('VmSwap')))
    return sorted(rows, key=lambda row: row['rss_kib'], reverse=True)


def warn(available, rows):
    message = f'Only {available / 2**20:.1f} GiB RAM available. Consider exiting the mission.'
    if rows:
        top = rows[0]
        message += f" Largest monitored process: {top['name']} (PID {top['pid']}), {top['rss_kib'] / 2**20:.1f} GiB resident."
    try:
        subprocess.run(['notify-send', '-u', 'critical', 'Sea Power Commander: low memory', message],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=2)
    except (OSError, subprocess.TimeoutExpired):
        pass  # Desktop notifications are optional.


def wait_with_memory_log(process, cache, external, proc=Path('/proc')):
    host_pid = os.getppid() if external else None
    tracked, warned = {}, False
    path = cache/'memory.jsonl'
    try:
        if path.exists():
            path.replace(cache/'memory.previous.jsonl')
        with path.open('x') as out:
            while True:
                mem = counters(proc/'meminfo', ('MemTotal', 'MemAvailable', 'SwapTotal', 'SwapFree'))
                rows = processes(proc, cache.parent, process.pid, host_pid, tracked)
                available = mem['MemAvailable']
                low = available < mem['MemTotal'] * 0.20
                sample = dict(time=datetime.now(timezone.utc).isoformat(timespec='seconds'),
                              total_kib=mem['MemTotal'], available_kib=available, swap_total_kib=mem['SwapTotal'],
                              swap_free_kib=mem['SwapFree'], low_memory=low, processes=rows)
                out.write(json.dumps(sample, separators=(',', ':'))+'\n')
                out.flush()
                os.fsync(out.fileno())  # Keep the last samples through a hard reset.
                if low and not warned:
                    warned = True
                    warn(available, rows)
                try:
                    return process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    pass
    except (OSError, KeyError, ValueError, IndexError):
        # Diagnostics must never release the game lock early or change its exit code.
        return process.wait()
