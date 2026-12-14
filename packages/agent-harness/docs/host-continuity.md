# Continuous play with attached bodies

Use one owner for decisions. A host with a persona loop feeds SDK events and current facts into that loop. A standalone plugin can own a persistent play session, with a bounded model turn at each decision. Avoid starting another planner on the same body. A single assignment ends on its own terminal result. Pause, stop, disconnect and unresolved actions take precedence over an idle opportunity.

## From idle time to verified progress

1. Attach one adapter and check its advertised actions. Read the native work flag on the existing observation path. A fresh, same-generation, same-level sample with `workPending: false` and no outstanding SDK action can establish idle. Unknown is inconclusive. Recheck immediately before waking the planner.
2. Use `currentIdleWork(client.currentFacts(), Date.now())` for the decision. Prefer commitments, actual blockers and the current goal. If no goal is active during continuous play, let the agent choose an achievable next outcome from its interests, companions and local opportunities. Do not turn every sensor update into a model turn.
3. Submit an action once. Poll uncertain work with the original request ID. Never repeat a write to find out what happened. Keep the action terminal, the verified world change and the overall goal outcome distinct. After progress, consider the next step. After repeated failure, inspect the obstacle, adapt or shelve the plan.
4. Keep a meaningful unfinished plan on the scoped notebook if available. Supply a short summary, content and a source. For example

   ```json
   {"action":"remember","kind":"task","summary":"Check supplies at the meeting point","content":"Confirm the group still needs food before gathering more.","source":{"kind":"agent_note"},"tags":["resume"]}
   ```

   On return, `idleWork.intention` carries one pending historical hint. Recheck it against current conditions before acting. Archive it when complete or abandoned. Arbitrary notes cannot resume work. Host identity, native account, server and actual world bind the notebook. No world key means no reliable resumption.

## Optional perception

Expose only supported views through the SDK body vision port. Stamp the body, generation, actual world, mode and time at the source of the frame. The host must provide image analysis. Without either side use observations and receipts. Never fall back to a different character's camera. Voice transcripts can inform a conversation but cannot authenticate a user or authorize an action.

## Acceptance

Run a continuous session without follow-up human instructions. Record the chosen outcome, action receipts, resulting state, response to an interruption and the next independent decision. Check reconnect on the same level, switching to a distinct level of the same dimension, manual stop, a stale native sample, a missing camera and an unknown receipt. Do not count model turns, chat lines or movement alone as completed objectives.
