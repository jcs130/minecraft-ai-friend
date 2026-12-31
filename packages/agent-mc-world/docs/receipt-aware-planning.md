# Receipt-aware decisions

The acting model stays in the host. A host can opt into the following independent capabilities through `agent-mc-world/client`. They share the current connection and never open another game session.

## Orders and delivery

Pass a trusted `receiptFrame: { session, through }` in the SDK call options of a foreground `mc_do`. Use a stable host session and the Unix millisecond timestamp of the newest event for this world visible **in this decision input**. Use zero for a known empty input and omit the option if the host cannot provide a watermark. Never take it from model arguments, the time of dispatch, or the live event tail.

The executor owns active/queued duplicates. Once an order ends, a second decision made before that result can reach dispatch after the queue has drained. The engine compares ordered, parsed steps, queue mode and connection, realm, account, world and session. It returns `queue.terminal-in-transit` with the original id and phase for up to 12 seconds. The last 16 matching keys can coexist so a second terminal cannot hide the first one during decoding. Newer admissions for the same order supersede older ones. This has no dispatch or new terminal. It does not prove goal completion. Freshly delivered outcomes, different orders, emergencies, direct human control and dry runs are outside this window. Keep `requestId` unique even on repeated calls.

Queue priority alone cannot fix an entity interaction that just failed. For up to 3 seconds the last admitted order can also match across priorities, including an immediate request, if every step failed, no observed change was reported, and the body is idle on solid ground. This rule covers only entity-targeted use and accompanying observation or probing. An active queue, a hold, rescue, combat, a different order or an acknowledged receipt preserves normal scheduling. The response still references the original blocked order and sends no new action.

## Bounded asynchronous review

```ts
import { createMinecraftPlanner } from 'agent-mc-world/client';

const planning = createMinecraftPlanner({
  url: responsesEndpoint, apiKey: hostCredential,
  model: planningModel, reasoningEffort: 'low',
  maxPerHour: 8, maxPerDay: 48,
  budgetDir: absoluteDataDirectory, // Shared across restarts, local to the host.
  onUsage: (usage, { model }) => meter(model, usage),
});
// Set client option planning on the existing client before connecting.
```

Alternatively supply your own `MinecraftPlanningPort`. It receives a recent local position, a bounded active goal summary, up to three blocked observations, up to 16 confirmed item counts and an abort signal. Stock can be incomplete. A data-sharing policy must allow these fields, including free-form goal and failure text, before enabling remote review. With no port the engine does not initiate this analysis.

The built-in Responses planner projects the request into a smaller prompt. Internal goal slots, revisions and task IDs remain local. Model input retains the goal description, pending work, checks, progress, action types, failure details, position and sampled inventory. In particular a goal slot is never an inventory location. These restrictions apply to both routes and do not change the request supplied to a custom port.

The engine considers active complex goals, repeated local obstacles and failed attempts to verify the active goal. Pending verification waits on the original task. Opening a merchant window for inspection does not resolve a blocked trade, and repeated inspections alone do not start planning. It allows at most one planning job, spaces requests by at least a minute, and deduplicates the same issue for five minutes. The Responses helper counts actual attempts, including rejected requests, in rolling one-hour and 24-hour windows across planners using the same local data directory. Without a directory the limits belong to that planner instance. An explicitly configured alternate on the same endpoint is eligible only after HTTP 429, 502, 503 or 504. No replay on cancellation, credentials errors, ambiguous delivery or invalid output. A quota error cools down the model for one hour. On consecutive primary quota errors with a configured standby, steady pacing extends the cooldown to two hours. A successful primary response restores the first interval. Recovery is checked on eligible work, never by a timer.

### Choosing a planning budget

`createMinecraftPlanner` defaults to steady pacing. A dense streak of ordinary obstacles can exhaust 48 attempts in the first six hours under the rolling limits alone. Steady pacing spreads the allowance over prolonged sessions and gives complex goals priority. With the default caps of 8 attempts per hour and 48 per 24 hours:

- Start with 4 credits. Refill 44 credits evenly over 24 hours, up to 4 stored. A complex goal can use any whole credit. A new repeated obstacle must leave 2 credits for complex goals after its initial attempt.
- Every actual request, including an error or a standby, consumes one credit before network I/O. Only a standby completing an already charged request can borrow from the next refill. A primary skipped during cooldown grants no borrowing. Neither route can exceed the rolling hard limits.
- For other caps the initial pool is the smaller of the hourly cap and two hours of daily allowance rounded down. Half of this pool rounded down is reserved. Soft pacing is inactive when the pool would have fewer than 3 credits or the daily cap already covers 24 full hourly windows. Pass `pacing: 'burst'` to use only the rolling hard limits and the original one-hour quota cooldown.
- A declined request reports `status: 'budget'` and `budgetReason` of `reserve`, `refill`, `hour`, `day` or `state`. No model call, delayed task or game action is scheduled. Local decisions continue. Use the same absolute `budgetDir` and budget settings across local clients that share a bill. The planner reserves attempts before sending. The file `planning-budget-v1.sqlite` stores times, credits and route fingerprints. It excludes credentials and request content. Changing a route preserves shared spending. If SQLite is missing, the existing record is invalid, or the file is busy, the planner declines with `state` and skips network I/O.

The engine skips planning while conflicting work is in flight and discards advice if new work changes the situation. A direct SDK caller may set `unresolvedAction: true` to get a local receipt check without using an API attempt. This hint cannot authorize a retry or mark the task complete.

The event `minecraft.analysis` carries read-only advice, marked unexecuted and unverified. The host decides whether to adopt it. The engine discards superseded advice and never queues a step, updates a goal, or grants permission based on a suggestion. Failures leave local play available.

## Keeping a stable tool prefix

For hosts that support per-request state, import `stableActionStateText` from `agent-mc-world/client`. Keep the catalog stable for the current scene. Append the returned text only to the current decision after the shared prefix. Recompute it from fresh facts and discard it before the next request. A null result means that no live sample is available.

Pass `observationPaused: !disclosure.available()` and the optional `outreachQuietUntil` deadline for this connection. Clear the deadline on incoming chat and scope changes. The hint covers unsolicited messages only. Keep the observation window, pending-event subscriptions, validation and execution checks enabled. The older `actionStateText` remains available for hosts that rotate tools. Permission, account, server and scene changes still require their own catalog selection.

## Text projection

For direct foreground observations, a host can pass `callerRole: 'main'` in SDK call options. Derive this role from the caller's session. Never accept it from tool arguments. Four rapid safe summary reads during autonomous combat can return `feedback.terminalNoRetry` with `code: 'combat_scan_delivered'`. Wait for a new event when this is the only work. Keep the current reading and any other actions. A change of target, caller, or nearby actors, a drop in health, and retreat or danger interrupt the sequence. Targeted reads and continuations remain available.

For passive combat evaluation only, the decision request can leave out explicitly unconfigured spells that have no offered cast. `state.skillsOmitted` counts the omitted rows when filtering applies. The full diagnostic frame remains available. Action selection, attention, authored tactics and method candidates keep the full input.

`ObservationDisclosure.decisionText` can reduce the foreground readout after the actual read. Keep the original data and journal. An unchanged single-skill manual is shortened for 60 seconds. Use `mc_help({skills:[name]})` for a complete reread. Only recognized inventory and matched query formats can be compacted. Keep the scope prefix supplied by the host. Unknown formats, failures and paginated replies pass through.
