# Host a Minecraft task on an existing body

`agent-mc-world` `0.5.7-rc.160-preview.203` exports `MinecraftTaskWorker` from `agent-mc-world/client`. The host supplies a goal and its own model slot. The worker supplies current facts and tool schemas to that slot, submits actions to the existing body, and brings native outcomes back into the task loop.

Mount the worker once after the host has a connected, ready `MinecraftAgentClient`. In a N.E.K.O. integration, adapt the already selected model slot to `decide(input, signal)`. Forward the signal through the model bridge so cancellation reaches the underlying request. The callback receives `goal`, `facts`, `tools`, `recent` and `verificationFailed`. Return `{type: 'call', tool, args}` for an advertised tool or `{type: 'finish', summary}` or `{type: 'blocked', summary}` to report an outcome. This is a Node.js SDK integration. A host in another process can supply decisions over its own IPC while keeping the body and worker together on the Node side.

```js
import { MinecraftTaskWorker } from 'agent-mc-world/client';

/**
 * @param {import('agent-mc-world/client').MinecraftAgentClient} body
 * @param {Pick<import('agent-mc-world/client').MinecraftTaskOptions, 'decide'>} modelSlot
 */
export function mountMinecraftTaskWorker(body, modelSlot) {
  const taskAgent = {
    decide: (input, signal) => modelSlot.decide(input, signal),
  };
  const worker = new MinecraftTaskWorker(body, taskAgent);

  return {
    start({ id, run }, goal) {
      return worker.start(id, run, goal);
    },
    wait({ id, run }) {
      return worker.settled(id, run);
    },
    async cancel({ id, run }) {
      if (!worker.cancel(id, run)) throw new Error('Unknown Minecraft goal ticket');
      return worker.settled(id, run);
    },
    readAction(requestId, observedExecution) {
      const request = body.request(requestId);
      // A cancelled tool call can leave an admitted action recorded by request ID.
      const execution = request.outcome?.execution ?? observedExecution;
      const native = execution ? body.task(execution.kind, execution.id) : null;
      return { request, execution, native };
    },
    close() {
      return worker.close();
    },
  };
}

// In the host that already owns body and modelSlot:
// const tasks = mountMinecraftTaskWorker(body, modelSlot);
// const ticket = { id: 'host-goal-42', run: body.status().run };
// tasks.start(ticket, 'Collect ripe wheat from the garden and replant it');
// const completion = tasks.wait(ticket); // Handle this as a background promise.
// const cancelled = await tasks.cancel(ticket); // Call on an explicit stop request.
// const receipts = cancelled.steps.map(step => tasks.readAction(step.requestId, step.execution));
```

Keep the original `{id, run}` and goal in the host. `start` returns a `running` snapshot immediately. The same ticket and goal observe the existing job. Stale runs and an attempt to change the goal under the same ID are rejected. Schedule `wait` without blocking conversation, and serialize other action writers for the same body while the task runs. Close the worker before replacing or disconnecting that body.

Cancellation can pass through `cancelling` before settling as `cancelled`. Native actions may already have been accepted at that point. For any settled result, keep each `steps[].requestId` and any `steps[].execution` reference. The goal ticket, the result's internal ID, the original tool request ID and the native execution ID belong to different operations. `readAction` returns the original request outcome and the latest native execution receipt when available. If the disposition is unknown or a native action is still pending, reconcile it before issuing another action. Job snapshots live in the worker process. Keep original request references in the host for reconciliation after a restart.

A model's `finish` yields `reported` in this example. Supply a host-owned `verify` predicate in the worker options to require measured game evidence for `completed`. An accepted request alone is insufficient evidence of goal completion.

For embedded MCP, use `createMinecraftMcpServer(body, version, { taskAgent })` from `agent-mc-world/mcp` in place of mounting the SDK worker above. That server owns the worker. Discover the prefix with `tools/list`, then call `mc_task_agent` with `start`, `status` or `cancel` and the retained ticket fields. Call `mc_protocol` with `protocol: 'agent-mc/v1'`, `action: 'request'` and the original request ID as `id`. To fetch the native execution, use `action: 'task'` with its original `kind` and `id`. Cancel and reconcile the job before retiring the embedded transport. The stock `minecraft-agent-mcp` command starts without a model slot and exposes the body tools and receipt queries.
