# Standalone goal execution

`agent-mc-world/client` exports `runMinecraftTask`. An SDK consumer can hand a connected body a goal and supply a model through `decide`. The core builds each decision input from current game facts, mounted tools and recent outcomes. It dispatches tools through the existing SDK, waits for the original native terminal and supplies it to the next decision. The same loop can run inside another Agent framework or from Node.js.

The example uses a Chat Completions endpoint that supports JSON-object responses. Set `MC_TASK_MODEL_URL` to the full endpoint URL, `MC_TASK_MODEL` to the selected model, and `MC_TASK_MODEL_KEY` if the endpoint requires authentication. Use a configured account with an idle body and a private [client configuration](../skills/minecraft-agent/references/connection.md).

```sh
node node_modules/agent-mc-world/examples/minecraft-task-agent.mjs /path/to/client.json "Harvest ripe wheat near the camp, replant it and check the inventory"
```

### Use from another framework

```ts
import { runMinecraftTask } from 'agent-mc-world/client';

const result = await runMinecraftTask(body, goal, {
  decide: (input, signal) => modelPort.decide(input, signal),
  verify: ({ before, after, steps }) => checkGoal(before, after, steps),
  maxTurns: 20,
  timeoutMs: 180_000,
});
```

`body` is the existing, ready `MinecraftAgentClient`. A decision selects a mounted tool with `{type:'call', tool, args}`, reports an outcome with `{type:'finish', summary}`, or describes an obstacle with `{type:'blocked', summary}`. The optional tool allowlist can define the scope for a particular task. Use the mounted tool-help entry for exact arguments and the script entry for multistep programs.

A model's finish returns `reported` when no verifier is configured. The verifier checks the goal after a native action terminal and when the model claims completion. `completed` requires the predicate to accept the before/after facts and original receipt references. A verified action can therefore finish the goal immediately. If the verifier declines a model completion claim, the next decision receives `verificationFailed`. Include both the relevant world state and its change in the predicate when the requested task requires both.

The caller retains the body for the duration of the goal and should serialize other body writers. Cancellation ends the decision loop. If the body may still be executing, use the returned request and execution IDs with `body.request()` and `body.task()` to reconcile it. A fresh goal invocation starts a new run of the goal, so reconcile an interrupted result before issuing it again.

The standalone SDK entry and the existing MCP game-tool entry can share the same core. The default MCP server exposes the existing body tools. Deployments can keep their body-specific server packs, model configuration and host memory at their respective entry points.
