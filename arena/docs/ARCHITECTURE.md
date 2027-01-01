# How the companion works

```text
Sea Power under Proton  ↔  C# bridge  ↔  local TypeScript host  ↔  browser
                                             ↕
                              Pi Durable conversations / Pi model providers
```

**The game** supplies each side’s own plot and native execution. The bridge captures each side’s picture and applies admitted work on the Unity thread; each side has its own authenticated loopback, broker and worker. If the opponent is attached, the bridge leases its taskforce, formation and deck assignment producers while retaining unit reactions and scenario scripts. The game decides scoring and delivers messages addressed to each side when their triggers run.

**The opposing brief writer** is a privileged scenario-author role, separate from both commanders. If the opponent needs opening orders, this tool-free call uses Opponent Theater’s provider, even with Player AI off. It receives the scenario overview, player opening briefing and objective text from the same mission, and the opponent’s own force and routes. The host includes the mission’s complete trigger scripts so that conditions, actions and dependencies can be read together. If the scripts exceed the byte budget, it omits them as a set; otherwise, remaining space can carry referenced unit names and labels. The writer is instructed to preserve fog of war in its output. Its request is never appended to either commander’s conversation. The host reserves the call once per opposing match, saves the resulting text for reattachment and replay, and gives native and operator-authored openings priority.

**The host** receives and records snapshots for each attached side even with the browser closed or that commander off. Each side has its own Theater, task commanders, contact history, cursors, command journal and durable conversations. Theater allocates units and commands flight decks. Task commanders see their side's shared picture and order their assigned units. Disabling a commander interrupts its turns and withdraws queued prompts without closing the bridge or canceling native orders. Re-enabling schedules one catch-up review. Role and model profiles are fixed for the match.

The first automatic Theater review waits for 30 simulated seconds. Theater then follows its wall clock. A task's wall clock measures inactivity since its last placed input. A complete battlefield report advances that conversation's picture independently of either clock. A batch of Theater directives gets one update at the receiving model boundary; pending, superseded and withdrawn messages leave the cursor alone. See the [tool reference](COMMANDER_TOOL_REVIEW.md) for timing, handoffs and native orders.

**The browser** displays either live side and messages its Theater. Cinematic mode stays bound to the player bridge, irrespective of the selected companion view. A game-attested side recording ID lets a fresh link reopen that side's recording and durable conversations. Commands with uncertain outcomes are not replayed. Snapshot replay uses recorded side information; Tacview is a separate recorder perspective, never a source for live decisions.

## Pauses and mission messages

By default, a scored victory or defeat keeps the recording and side links open. On **Continue**, the existing commanders receive the resumed picture. With **Auto-exit on completion** enabled, the first native victory or defeat starts a ten-minute countdown on `GameTime.missionElapsedTime`. Turning off auto-exit or unloading cancels it. An authored `_endMissionTime` takes precedence and opens its own debrief, which can be the first place the game reports a score. The bridge confirms the scored automatic debrief’s return command and quits Unity after the native return finishes. A manual debrief or scene change alone does not trigger a quit.

`IsSavingAllowed` gates initial attachment; once attached, the same side, plot and monotonic clock retain the session. `BeginAcceptedExit` and `DoUnload` stop command processing before teardown. A replaced scene or side still invalidates the link.

The bridge publishes the pause edge on each attached side. While the clock and scene are unchanged, it skips the full observation and serialization. A new report, native event, applied command, local input or changed clock can refresh the picture. The transport worker continues to handle disconnects, stop requests and reference answers without new snapshots. It compresses each live snapshot independently off the Unity thread and keeps only the newest pending snapshot. The host publishes a snapshot only once its frame is complete and decoded. Frame readers grow from bytes received; the wire length and runtime representations set the size ceiling. Command validation still checks the current side and the complete cited roster.

The host and bridge check the live revision in the discovery ticket before either side attaches. The player link supplies the independent **Player AI** and **Auto-exit on completion** settings as soon as it authenticates, before the first live observation. On build 261116 the relevant UI paths are:

| Native path | What the bridge does |
|---|---|
| Loaded opening `MissionBriefView` | Display Commander choices and leave the native Play button to the player. There is no acknowledgement timer for this view. |
| `Trigger.TryActionTrigger` opens a mission message | Track the exact factory result in the main game’s `WindowHost`. Its native Loaded handler takes the clock; the primary command clears message-pause and normally restores 1×. Player AI allows 30 seconds to read informational messages. Closing a message retires the instance, so reopening it from alert history never starts another timer. |
| Outro and follow-up messages | The trigger can set the result after opening its dialog. Once auto-exit sees a score or a pending native end timer, it immediately uses the primary action (**Continue playing** on an outro), even with Player AI off. Otherwise the player chooses whether to continue. |
| On-mission-start deck-preparation notice | The same one-button factory sets `stopTimeOnClose=false`. Only after that exact dialog closes, if it owned the pause and the game HUD is clear, resume at native normal speed. |
| Player hotkey/toolbar, Escape, replay, scene loading/unloading, exit or debrief | These have separate pause owners. A stopped clock alone authorizes no action. Free-content windows can execute authored triggers and stay under player control. |

Radio sequences can reduce compression to normal while preserving a pause. They do not create an acknowledgement timer. The older `SPAI_SURFACE_DISMISS_MISSION_POPUPS` experiment switch applies only to the standalone runner.

For the evidence behind individual bindings, see the [native action catalog](NATIVE_ACTIONS.md), [contact information catalog](NATIVE_CONTACT_INFO.md) and [research index](../research/README.md). The [Python MVP](../archive/mvp-python/README.md) is historical and is not on the active runtime path.
