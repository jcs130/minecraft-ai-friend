# Bounded activity recovery

`agent-mc-world/autonomy` is a side-effect-free SDK entry. `agent-mc-world/client` re-exports the same AutonomyRecoveryPolicy class. The caller owns observation, model, tools, session, authorization, and any scheduling.

Use one instance per active controller, realm, character and objective. Drop it at a control handoff, change of identity or actual goal replacement. Pass a strictly increasing turn number. Feed a short opaque fingerprint of a complete non-action turn, repeated read or failed attempt, excluding volatile request IDs. Do not feed chat text, credentials, reasoning or notes. Suppress interrupted turns, live work, deliberate waits, and inactive bodies. Only verified objective advances are progress. Use immutable evidence IDs and ignore receipt replays. An acceptance, model success, timestamp change or moving away from a goal is insufficient.

```ts
import { AutonomyRecoveryPolicy } from 'agent-mc-world/autonomy';
const policy = new AutonomyRecoveryPolicy();
const decide = (turn: number, fingerprint: string) =>
  policy.sample({turn, signal: {kind: 'idle', fingerprint}});
```

Three consecutive equal samples suggest inspection. Three more suggest changing the route. Three more suggest waiting. Further suggestions stop until verified progress. The limit is per objective across different repeated signatures. `uncertain` yields at most one reconciliation cue per outstanding request. Resolve only by its exact original ID. Unknown actions never imply retry or success. Invalid request IDs or excessive state fail quiet. The host's durable operation ledger remains authoritative after restart.

The SDK also exposes IdleReadinessWakePolicy for timed body readiness and the existing Minecraft client work/effect helpers. Their clock and evidence inputs remain separate from the turn counter. No automatic skill execution, model service, account lookup, or timer is created by importing the module.

## Selecting an activity

`ActivityPlanner.plan(frame)` ranks only the actions the host currently offers. Weight the usefulness, cost and risk of each route on a 0–10 scale. A blocked objective keeps its ID but drops its resume option. Cooperative actions require a confirmed partner. Only distinct terminal evidence can change a preference. A completed objective goes back to inspection for delivery verification. Busy, delayed, unknown and unavailable states take precedence over scoring.

Use a new goal key per accepted instance. Recreate the planner when the control lease changes. A previous journal entry may suggest what to inspect, but cannot authorize a route or establish present progress. Controller code remains responsible for visibility, access, life state and verifying the original operation.
