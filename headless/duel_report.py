"""Make an offline, side-by-side debrief from a Skynet referee log and two Commander traces."""

from __future__ import annotations

import argparse
from collections import Counter
from html import escape
import json
import math
from pathlib import Path
import statistics
import time
import uuid
import webbrowser

from duel_clients import ASTRA
from duel_prompt import CARRIERS
from runner import read_json, retry_sharing_violation

SIDES = ("player", "opponent")


def rows(path):
    with path.open("rb") as f:
        for line in f:
            if line.endswith(b"\n"):
                yield json.loads(line)


class Trace:
    """Incrementally follow newline-committed records. Never guess a loss from a missing unit."""

    def __init__(self, side):
        self.side = side
        self.offset = self.frames = self.last_time = self.highest_rate = 0
        self.initial = None
        self.events, self.names, self.losses, self.objectives = Counter(), {}, {}, {}
        self.sequences, self.launches = set(), set()
        self.sent, self.responded, self.queued = set(), set(), set()
        self.repeated_sends = 0
        self.samples = []
        self.degraded = False

    def update(self, path):
        with path.open("rb") as stream:
            stream.seek(self.offset)
            for raw in stream:
                if not raw.endswith(b"\n"):
                    break  # Revisit a partial final line on the next refresh.
                row = json.loads(raw)
                if not self.offset:
                    if row.get("control_role") != self.side:
                        raise ValueError("The recording belongs to a different side")
                elif "snapshot_sequence" in row and "own_units" in row:
                    self.observe(row)
                elif row.get("event") == "command_sent":
                    command_id = row["command"]["command_id"]
                    self.repeated_sends += int(command_id in self.sent)
                    self.sent.add(command_id)
                elif row.get("command_id") and type(row.get("stage")) is int:
                    if row["stage"] == 2:
                        self.queued.add(row["command_id"])
                    elif 3 <= row["stage"] <= 11:
                        self.responded.add(row["command_id"])
                self.offset += len(raw)

    def observe(self, row):
        clock = row["simulation_s"]
        if not math.isfinite(clock) or clock < self.last_time:
            raise ValueError("Invalid snapshot clock")
        self.frames += 1
        self.last_time = clock
        self.highest_rate = max(self.highest_rate, row.get("simulation_rate") or 0)
        self.degraded |= bool(row.get("battlefield_events_degraded"))
        fleet = row["own_units"]
        if self.initial is None:
            self.initial = len(fleet)
        for unit in fleet:
            actor = unit["actor_id"]
            label = (unit.get("identity") or {}).get("display_name")
            if label:
                self.names[actor] = label
            if (unit.get("tactical_state") or {}).get("damage_state") == "destroyed":
                self.losses.setdefault(actor, round(clock, 1))
        for event in row.get("battlefield_events") or []:
            seq = event.get("sequence")
            if seq is None or seq in self.sequences:
                continue
            self.sequences.add(seq)
            kind, actor = event["kind"], event.get("actor_id")
            self.events[kind] += 1
            if kind == "own_unit_destroyed" and actor:
                self.losses[actor] = round(event.get("simulation_s", clock), 1)
                if event.get("label"):
                    self.names.setdefault(actor, event["label"])
            if kind == "own_aircraft_took_off" and actor:
                self.launches.add(actor)
        for obj in (row.get("player_objectives") or {}).get("entries") or []:
            self.objectives[obj["objective_id"]] = {
                "name": "".join(obj.get("text_chunks") or []), "state": obj.get("state")}
        sample = [round(clock, 1), len(row.get("contacts") or []), len(fleet), len(self.losses)]
        if not self.samples or self.samples[-1][1:] != sample[1:] or clock >= self.samples[-1][0] + 30:
            self.samples.append(sample)

    def result(self):
        if not self.frames:
            raise ValueError("Replay has no snapshots")
        return {"samples": self.samples, "frames": self.frames, "last_s": round(self.last_time, 1),
                "max_rate": self.highest_rate, "opening_units": self.initial, "events": dict(self.events),
                "events_degraded": self.degraded, "distinct_aircraft_launched": len(self.launches),
                "losses": [{"actor": k, "name": self.names.get(k, k), "time_s": v} for k, v in self.losses.items()],
                "objectives": list(self.objectives.values())}


def inspect_trace(path, side):
    trace = Trace(side)
    trace.update(path)
    return trace.result()


def analyze(folder, traces=None):
    summary = read_json(folder / "duel.json")
    if summary["run_id"] != folder.name:
        raise ValueError("Mismatched referee record")
    timeline, index = [], {}
    readers = {}
    commands = {side: Counter() for side in SIDES}
    no_id = {side: Counter() for side in SIDES}
    if traces is None:
        traces = {}
    for entry in rows(folder / "decisions.jsonl"):
        key = (entry["side"], entry["id"])
        if entry["event"] in ("decision", "expired"):
            if key in index:
                raise ValueError("Repeated decision")
            item = {k: entry[k] for k in ("side", "id", "basis_s")}
            expired = entry["event"] == "expired"
            item.update(orders=len(entry.get("orders", [])), receipts={}, expired=expired,
                        submitted_s=entry.get("submitted_s"), response_s=entry.get("response_s"),
                        note="Decision expired before submission" if expired else entry["note"])
            index[key] = item
            timeline.append(item)
        if entry["event"] == "receipt":
            if key not in index or index[key].get("replied") or index[key]["expired"]:
                raise ValueError("Receipt has no matching open decision")
            index[key]["replied"] = True
            for result in entry["results"]:
                if result.get("command_id"):
                    commands[entry["side"]][result["command_id"]] += 1
                else:
                    no_id[entry["side"]][result["status"]] += 1
            index[key]["receipts"] = dict(Counter(r["status"] for r in entry["results"]))
            index[key]["results"] = [{k: r[k] for k in ("actor_id", "op", "status", "simulation_s", "event", "reason")
                                      if k in r} for r in entry["results"]]
    summary["timeline"] = sorted(timeline, key=lambda t: t["basis_s"])
    for side in SIDES:
        seat = summary["seats"][side]
        capture_id = str(uuid.UUID(Path(seat["replay"]).stem))
        trace = folder / "commander/matches" / (capture_id + ".jsonl")
        if seat["replay"] != "commander/matches/" + trace.name or trace.resolve() != trace.absolute():
            raise ValueError("Linked recording")
        reader = traces.setdefault(trace, Trace(side))
        if reader.side != side:
            raise ValueError("One recording cannot represent both sides")
        reader.update(trace)
        readers[side] = reader
        seat["trace"] = reader.result()
        latencies = [t["response_s"] for t in timeline if t["side"] == side and t["response_s"] is not None]
        seat["median_response_s"] = round(statistics.median(latencies), 2) if latencies else None
    # The broker records native feedback separately from the companion order log.
    # Compare both directions. Do not publish private IDs or any hidden plot data.
    for side, other in (SIDES, SIDES[::-1]):
        own, opposite = readers[side], readers[other]
        ids = set(commands[side])
        paired = ids & own.sent & own.responded
        crossed = ids & (opposite.sent | opposite.queued | opposite.responded)
        audit = {"command_ids": len(ids), "matched": len(paired), "crossed": len(crossed),
                 "repeated_ids": sum(commands[side].values()) - len(ids),
                 "repeated_sends": own.repeated_sends,
                 "missing_feedback": len(ids - paired),
                 "unattributed": len((own.sent | own.queued | own.responded) - ids),
                 "without_command_id": dict(no_id[side])}
        audit["verified"] = bool(ids) and not any(
            audit[k] for k in ("crossed", "repeated_ids", "repeated_sends", "missing_feedback", "unattributed")
        ) and not (set(no_id[side]) - {"rejected"})
        summary["seats"][side]["broker"] = audit
    summary["broker_verified"] = all(summary["seats"][side]["broker"]["verified"] for side in SIDES)
    steps = [r["data"] for r in rows(folder/"journal.jsonl") if r["op"] == "step"]
    summary["clock_steps"] = len(steps)
    # An interactive clock is outside the 1× benchmark even if all sampled
    # frames happened to be at its opening speed.
    summary["clock_verified"] = summary.get("clock_mode") != "interactive" and bool(steps) and all(
        step.get("requested_speed") == 1 and step.get("speed_before_pause") in (0, 1)
        and step.get("speed_restores", 0) == 0 for step in steps
    ) and all(seat["trace"]["max_rate"] == 1 for seat in summary["seats"].values())
    return summary


def stamp(seconds):
    minutes, remaining = divmod(max(0, int(seconds)), 60)
    if minutes >= 60:
        return f"{minutes // 60}:{minutes % 60:02d}:{remaining:02d}"
    return f"{minutes:02d}:{remaining:02d}"


def line_plot(seats, duration):
    """Step plot of side-reported contacts. Never reconstruct enemy unit positions."""
    peak = max(1, *(s[1] for seat in seats.values() for s in seat["trace"]["samples"]))
    plot = []
    for n in range(5):
        x = 32 + 226 * n
        anchor = "start" if n == 0 else "end" if n == 4 else "middle"
        plot.append(f'<path d="M{x} 20V145" class="grid"/><text x="{x}" y="169" text-anchor="{anchor}">'
                    f'{stamp(duration*n/4)}</text>')
    for n in (0, 1):
        y = 145 - 125*n
        plot.append(f'<path d="M32 {y}H936" class="grid"/><text x="24" y="{y+4}" text-anchor="end">{n*peak}</text>')
    for side in SIDES:
        series = seats[side]["trace"]["samples"]
        path = "M32 145"
        for clock, contacts, _, _ in series:
            path += f"H{32 + min(1, clock/max(1, duration))*904:.2f}V{145-125*contacts/peak:.2f}"
        path += "H936"
        plot.append(f'<path d="{path}" class="plot {side}"/>')
    return '<svg role="img" aria-label="Contacts reported by each side over game time" viewBox="0 0 970 182">' + "".join(plot) + "</svg>"


def html(summary, watching=False):
    seats = summary["seats"]
    labels = dict(zip(SIDES, ("Britain", "Argentina") if summary["scenario"] == CARRIERS else ("Player", "Opponent")))
    duration = max([summary["native"]["elapsed_seconds"]] + [s["trace"]["last_s"] for s in seats.values()])
    refresh = watching and summary["state"] in ("briefing", "running")
    outcome = labels[summary["winner"]] + " won" if summary["winner"] else {
        "time_limit": "Time limit reached · No verdict", "running": "Match in progress",
        "briefing": "Preparing opening orders · Clock paused",
        "error": "Interrupted · No verdict", "scripted_verified": "Scripted checks passed"
    }.get(summary["state"], "No verdict")
    build = summary.get("build", {})
    version = f' · Sea Power {build["game_version"]} ({build["game_build"]})' if build else ""
    if summary.get("clock_mode") == "interactive":
        speed = "Player-controlled clock · Excluded from benchmark scores"
        peak = max(seat["trace"]["max_rate"] for seat in seats.values())
        if peak:
            speed += f" · Peak recorded speed {peak:g}×"
    elif summary["clock_verified"]:
        speed = "1× verified"
    else:
        speed = "1× requested · " + ("awaiting verification" if refresh else "clock unverified")
    horizon = f' / {stamp(summary["limit_s"])}' if refresh else ""
    cards = []
    for side, seat in seats.items():
        trace = seat["trace"]
        counts = seat["statuses"]
        acknowledged = sum(counts.get(s, 0) for s in ("accepted", "acknowledged", "applied", "observed"))
        model = seat["model"]
        if seat.get("executor"):
            model += " + " + seat["executor"]
        latency = seat["median_response_s"]
        metrics = [("Decisions", seat["received"]), ("Orders", seat["submitted_orders"]),
                   ("Accepted or acknowledged", acknowledged), ("Median response", f'{latency} s' if latency is not None else "—"),
                   ("Expired decisions", seat.get("expired", 0)), ("Peak contacts", seat["max_contacts"]),
                   ("Takeoffs", trace["events"].get("own_aircraft_took_off", 0)),
                   ("Weapon launches", trace["events"].get("weapon_launched", 0)), ("Recorded losses", len(trace["losses"]))]
        body = "".join(f"<div><dt>{k}</dt><dd>{escape(str(v))}</dd></div>" for k, v in metrics)
        if seat.get("executor"):
            audit = (f'Helium reviews confirmed by Skynet · {seat.get("explicit_helium_turns", 0)}'
                     f' &nbsp; / &nbsp; Identified by provider · {seat.get("native_helium_turns", 0)}')
        elif seat["model"] == ASTRA:
            audit = "One Codex instance · One conversation" if seat.get("instances") == 1 else "Codex"
        elif seat["model"] == "scripted":
            audit = "Scripted game check"
        else:
            audit = "One Antigravity session"
        if trace["events_degraded"]:
            audit += "<br>Sea Power reported gaps in the event feed."
        broker = seat.get("broker")
        if broker:
            audit += (f'<br>Broker feedback · {broker["matched"]}/{broker["command_ids"]} matched'
                      f' · {broker["crossed"]} on the other side')
            if broker["without_command_id"]:
                refused = broker["without_command_id"].get("rejected", 0)
                unknown = sum(broker["without_command_id"].values()) - refused
                if refused:
                    audit += f'<br>{refused} rejected before submission'
                if unknown:
                    audit += f'<br>{unknown} other receipts without a command ID'
            for field, label in (("repeated_sends", "repeated sends"), ("repeated_ids", "duplicated IDs"),
                                 ("unattributed", "unattributed IDs")):
                if broker.get(field):
                    audit += f'<br>{broker[field]} {label}'
            if not broker["verified"] and not refresh:
                audit += "<br>Command routing could not be verified."
        lost = "".join(f'<li>{stamp(v["time_s"])} · {escape(v["name"])}</li>' for v in trace["losses"])
        losses = f"<h3>Recorded losses</h3><ul>{lost}</ul>" if lost else ""
        cards.append(f'<section class="{side}"><h2>{labels[side]}</h2><code>{escape(model)}</code>'
                     f'<dl>{body}</dl><p class="audit">{audit}</p>{losses}</section>')
    lines = []
    for t in (summary["timeline"][-12:][::-1] if refresh else summary["timeline"]):
        label = labels[t["side"]]
        note = t["note"] or "No message"
        statuses = ", ".join(f"{n} {k}" for k, n in t["receipts"].items())
        if not statuses:
            statuses = "expired" if t["expired"] else ("hold" if t.get("replied") and not t["orders"] else "unconfirmed")
        latency = f'{t["response_s"]:.1f} s' if t["response_s"] is not None else "—"
        detail = []
        for receipt in t.get("results", []):
            when = stamp(receipt["simulation_s"]) if receipt.get("simulation_s") is not None else ""
            text = " · ".join(str(r) for r in (when, receipt.get("actor_id"), receipt.get("op"), receipt["status"],
                                                receipt.get("reason") or receipt.get("event")) if r)
            detail.append("<li>" + escape(text) + "</li>")
        receipt_text = escape(statuses)
        if detail:
            receipt_text = f'<details><summary>{receipt_text}</summary><ul>{"".join(detail)}</ul></details>'
        lines.append(f'<tr class="{t["side"]}"><td>{stamp(t["basis_s"])}</td><td>{label}</td><td>{escape(note)}</td>'
                     f'<td>{receipt_text}</td><td>{latency}</td></tr>')
    states = {1: "active", 2: "completed", 3: "failed", 4: "cancelled"}
    seen = seats["player"]["trace"]["objectives"] or seats["player"].get("objectives", [])
    objectives = "".join(f'<li>{escape(item["name"])} · {escape(states.get(item.get("state"),"unknown"))}</li>'
                         for item in seen)
    title = escape(summary["scenario"].removesuffix(".ini"))
    return f"""<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
{'<meta http-equiv="refresh" content="10">' if refresh else ''}
<title>Skynet · {title}</title>
<style>
*{{box-sizing:border-box}}body{{background:#091622;color:#e6eff4;font:16px/1.45 system-ui,sans-serif;margin:0}}
main{{margin:auto;max-width:1160px;padding:4vw 3vw 6vw}}header,section,article{{border:1px solid #28404e;padding:24px;background:#102230}}
header{{background:linear-gradient(110deg,#133240,#111f30);border-top:4px solid #78ded4}}small,code,td:first-child,td:last-child,dd,svg{{font-family:Consolas,monospace}}
small{{letter-spacing:.12em;color:#b8d2df}}h1,h2,p,dl{{margin:.3em 0}}h1{{font-size:clamp(24px,4vw,42px);line-height:1.15}}
h2{{font-weight:550;font-size:1.34rem}}code,dt,p,li{{color:#b2c8d4}}code{{font-size:14px;overflow-wrap:anywhere}}
.cards{{display:grid;grid-template-columns:repeat(2,1fr);gap:15px;margin:15px 0}}
.player{{--ink:#68e4d7}}.opponent{{--ink:#ffb883}}section h2,td:nth-child(2){{color:var(--ink)}}
section{{border-top:3px solid var(--ink)}}dl{{display:grid;grid-template-columns:repeat(3,1fr);gap:16px 12px;margin-top:22px}}
dl div{{display:flex;flex-direction:column;justify-content:space-between}}dt{{font-size:13px}}dd{{font-size:23px;margin:0;font-weight:bold}}article{{margin-top:15px;overflow:auto}}
svg{{width:100%;min-width:550px;fill:#a3bdca;font-size:13px}}.grid{{stroke:#2a4659}}.plot{{fill:none;stroke:var(--ink);stroke-width:2.8}}
.opponent.plot{{stroke-dasharray:7 4}}table{{border-collapse:collapse;width:100%;min-width:680px;font-size:14px}}
th,td{{text-align:left;padding:13px 9px;border-bottom:1px solid #254252;vertical-align:top}}th,td:first-child,td:last-child{{white-space:nowrap}}
th{{color:#9fbac9;font-weight:500}}ul{{padding-left:1.3em}}footer{{margin-top:22px;color:#91abbc;font-size:14px}}
.audit{{font-size:13px;margin-top:18px;padding-top:12px;border-top:1px solid #254252}}summary{{color:var(--ink);cursor:pointer}}
details ul{{min-width:225px;font-size:13px}}details li{{padding-bottom:6px}}h3{{font-size:16px;margin-bottom:0}}
@media(max-width:730px){{.cards{{grid-template-columns:1fr}}header,section,article{{padding:16px}}}}
</style><main><header><small>SEA POWER &nbsp; / &nbsp; SKYNET &nbsp; / &nbsp; {escape(summary["mode"].upper())}</small>
<h1>{title}</h1><h2>{outcome}</h2><p>{stamp(duration)}{horizon} game time &nbsp; · &nbsp; {speed} &nbsp; · &nbsp; Seed {int(summary["seed"])}{escape(version)}</p>
{'<p>Read-only spectator view · Refreshes every 10 seconds</p>' if refresh else ''}
</header><div class="cards">{"".join(cards)}</div>
<article><h2>Reported contacts</h2><p>Solid line for {labels['player']}, dashed for {labels['opponent']}. Each side sees its own tracks.</p>
{line_plot(seats,duration)}</article>
{('<article><h2>Player objectives</h2><ul>' + objectives + '</ul></article>') if objectives else ''}
<article><h2>{'Latest decisions' if refresh else 'Decision log'}</h2><p>Each row starts at the observation time. Expand receipts to see game timestamps and actions.</p><table><thead><tr><th>Observed</th><th>Side</th><th>Order summary</th><th>Receipts</th><th>Response</th></tr></thead>
<tbody>{''.join(lines)}</tbody></table></article>
<footer>Local report · {escape(summary['run_id'])}<p>Receipts record order handling. Losses require a destruction event or destroyed state from the owning side. Only Sea Power awards victory.</p></footer></main></html>"""


def replace_text(path, content):
    tmp = path.with_name(f".{uuid.uuid4().hex}.tmp")
    try:
        tmp.write_text(content, encoding="utf-8")
        retry_sharing_violation(lambda: tmp.replace(path))
    finally:
        tmp.unlink(missing_ok=True)


def watch(folder, open_browser=True):
    """Offline spectator view. Never read a live mailbox or open a game port."""
    traces, path = {}, folder / "watch.html"
    shown = False
    while True:
        summary = analyze(folder, traces)
        replace_text(path, html(summary, watching=True))
        if not shown:
            print(f"Read-only match view {path}", flush=True)
            if open_browser:
                webbrowser.open(path.as_uri())
            shown = True
        if summary["state"] not in ("briefing", "running"):
            return
        if time.time() - (folder / "duel.json").stat().st_mtime > 120:
            raise RuntimeError("Referee updates stopped. Check the game log.")
        time.sleep(5)


def write_report(folder):
    summary = analyze(folder)
    for filename, content in (("debrief.json", json.dumps(summary, ensure_ascii=False, allow_nan=False, indent=2)),
                              ("debrief.html", html(summary))):
        replace_text(folder / filename, content)
    return folder / "debrief.html"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    selection = parser.add_mutually_exclusive_group(required=True)
    selection.add_argument("--directory", type=Path)
    selection.add_argument("--lab", type=Path)
    parser.add_argument("--run-id")
    parser.add_argument("--watch", action="store_true")
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    if args.lab:
        from duel_replay import select_run
        folder, _ = select_run(args.lab.resolve(), args.run_id, watching=args.watch)
    else:
        folder = args.directory.resolve()
    if args.watch:
        try:
            watch(folder, not args.no_browser)
        except KeyboardInterrupt:
            pass
    else:
        print(write_report(folder))
