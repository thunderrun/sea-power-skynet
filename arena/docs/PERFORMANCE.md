# Performance for responsive gameplay

This private hobby project needs a responsive game, not a production certification process. The budgets below are reference candidates for concrete performance work, not mandatory per-change gates. Prefer simple ownership and bounded work; add synchronization, instrumentation and measurements only where a real behavior or slowdown warrants them. See the [development discipline](../AGENTS.md).

The game is CPU-demanding. The adapter and external commander must be cheap when idle, bounded during decisions and measurable independently of the game's own work. These are **initial proposed budgets**, not measured achievements or promises. Establish an in-game baseline and adjust explicitly in the performance issues.

## Initial budget candidates

Reference workloads must be recorded; initial tiers could be small (20 controlled units / 50 known tracks), representative (100 / 250), and stress (250 / 1,000). These are test sizes, not assumed typical mission counts.

| Component | Proposed representative-workload target |
|---|---|
| Adapter main-thread capture + apply | p95 ≤ 0.5 ms, p99 ≤ 1 ms; budget work across frames rather than stall |
| Adapter idle path | No network/disk I/O, whole-world enumeration or per-frame reflection; no polling allocations when nothing is due |
| External service while idle | <1% of one logical CPU; no busy loop; explicit wakeups/timeouts |
| External service steady gameplay work | Aim <5% of one logical CPU averaged over a representative session, excluding authorized local inference/optimization |
| Service working set | The MVP proposed ≤64 MiB for a minimal cloud-backed host; measure the Node/Pi Durable companion before adopting a v2 target |
| Buffers and work | Latest-observation replacement, bounded command/result queues and payload limits; no unbounded backlog |

Model/network latency is separate from local CPU time. Provider quota is a ceiling, not a reason to process snapshots continuously. A future local inference provider needs its own CPU/GPU/memory budget and is not included in the cloud-backed targets.

## Rules for runtime work

- Capture only when due or dirty, use incremental observations where useful, and cache static capabilities/metadata. Do not scan Unity's whole world every frame.
- Keep Unity access and command application on safe main-thread points; move networking, serialization/planning where safe and expensive policy work off that thread. Never pass mutable Unity objects to background workers.
- Bound candidate generation, spatial expansion, JSON sizes, event coalescing, in-flight inference and log volume. Avoid an all-units × all-cells search on every update.
- Keep one commander host with a bounded JSON waypoint interpreter. Bound request size, program step work, active waits, commands and outputs; yield for observations or receipts instead of polling. Analysis jobs use Pi Durable background conversations, with deadlines and a sandbox for read-only calculations. Keep sandboxed scripts out of the game-order path.
- Optimize allocations after measuring attribution; do not make pooled mutable state race-prone merely to reduce a benchmark number.
- Prefer quiet idle/event-driven behavior. Wall-clock caps still apply under compression. Drop obsolete observations, not accepted irreversible commands without acknowledgment.
- Verified native defenses, guidance and immediate safety do not wait for cloud decisions. Some player-manual reactions have no equivalent default native automation; see the [role audit](../research/PLAYER_SIDE_AUTOMATION_AUDIT_2026-11-16.md). Any added reaction controller needs separate authorization/design, bounded local execution and explicit evaluation attribution; do not silently enable opponent/debug AI to fill the gap.
- Prefer verified native execution under a declared profile to duplicating reaction controllers. The [historical experiment](../archive/mvp-python/docs/NATIVE_EXECUTION_EXPERIMENT.md) distinguishes stock, observer, native and driver configurations; record the cost of enabling extra native behavior as well as adapter overhead. Instrumented frame times are not uninstrumented baseline measurements.

## When investigating a slowdown

Compare baseline game versus adapter-only versus adapter + idle service versus active commander, on the same recorded settings/workload. Measure frame-time distribution, adapter-attributed CPU and allocations, GC, service CPU/RSS, queue depth, payload size, command admission/apply delay and end-to-end model latency. Report absolute cost and regression, not average FPS alone.

Record game/adapter/service versions, hardware, platform/Proton version, graphics settings, counts, time compression and actual simulation advancement. Validate platform command behavior at 1×, then at 2×, 5× and 10× in authorized live runs. The companion provisionally accepts all stock rates supported by the installed game's selector. Rates above 10× use approximate physics and are not validated for gameplay fidelity or timely order application. The same wall cadence and simulation-time expiry apply at all rates. Lower frame rate can also change the game's timestep.

Hosted CI runs cheap offline tests. It cannot certify in-game performance; synthetic throughput is diagnostic only. No automatic perf test may launch the user's game, touch saves or make model calls.
