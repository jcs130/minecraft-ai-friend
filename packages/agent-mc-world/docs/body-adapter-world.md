# One body per Minecraft client

The `agent-mc-world/client` entry exports `BodyAdapter`, `BODY_PROTOCOL`, `createBodyAdapterWorld` and `validateMinecraftDoneChecks`. The adapter contract is shared with `packages/agent-harness`. A host supplies one trusted driver object. The SDK imports no Paper bridge or host package. An ordinary client still connects directly through its configured provider.

```ts
import { MinecraftAgentClient, createBodyAdapterWorld, createMinecraftTaskVerifier,
  MinecraftTaskWorker, type BodyAdapter, type MinecraftTaskOptions } from 'agent-mc-world/client';

async function open(options: ConstructorParameters<typeof MinecraftAgentClient>[0],
    adapter: BodyAdapter, expected: { serverId: string; bodyId: string },
    decide: MinecraftTaskOptions['decide']) {
  const client = new MinecraftAgentClient(options, createBodyAdapterWorld(adapter, expected));
  await client.connect();
  const worker = new MinecraftTaskWorker(client, {
    tools: ['mc_body'], decide, verify: createMinecraftTaskVerifier(client),
  });
  return { client, worker, close: async () => {
    try { await worker.close(); } finally { await client.disconnect(); }
  } };
}
```

## Ownership and tools

* Use a private data directory per server, account, agent and body. The factory checks the selected server and body after attachment. A process-local lease prevents another client from driving the same adapter or bound identity. The actual transport must enforce exclusive control across processes. On a handoff or generation change, detach and create a fresh driver.
* The host controls account selection, authority, model calls and wake scheduling. Load a companion bridge only from trusted code. No path in server data or model output selects a module. Never mount a second autonomous writer on an attached body.
* Query `mc_body` with `{"op":"catalog"}`, then `{"op":"observe"}`. Capabilities may change. An unavailable field stays unknown. Only fresh, living-body samples supply task evidence. Native level keys and dimension types are distinct.
* Call `client.call('mc_body', {op:'act', verb:'move', args:{at:[12,64,10]}}, {requestId})` only if the catalogue advertises this mapping. The SDK retains the original ID in the host ledger. A long or non-portable ID gets a deterministic transport ID in `outcome.data.requestId`. Use either ID as the argument to `{op:'result', requestId}`, with a fresh RPC call ID. Preserve the original body binding. A transport without a durable lookup can continue to return unknown after a restart.
* `accepted` and `unknown` keep the write pending. Queries never reissue the action. A separate `{op:'stop'}` acknowledgement does not settle a previous write. Reconcile a cancelled ticket by its original ID and run. A terminal task receipt always carries `goalCompleted:false`.
* Supply up to eight complete `doneChecks` on start. Inventory and position checks read observations. Blueprint checks require a bound site record from the blueprint tool, which companion adapters may lack. A completed construction record describes the recorded site progress, not a fresh survey of every block. Without independent checks, a model finish is only `reported`. A host can supply its own explicit verifier.

## Driver boundaries

The optional drivers under `../agent-harness/src/body` in the packages tree cover a Mineflayer client, hosted Numen, Numen via the mcbot channel, and a Touhou Little Maid bridge. Install the corresponding host and server transports separately. Viewer, voice, script languages, stop guarantees and inventory visibility depend on the selected driver. No driver implicitly loads a server pack. The common client runs no hidden model or retry loop.

Run `pnpm test` and `pnpm run typecheck` in each package. The public SDK tests cover stale observations, handoff fences, cancellation, original-ID recovery and ticket checks. The four-driver tests use real bridge code with simulated network edges. Live-server verification must additionally record initial/final facts, the original request and the native execution kind and ID.
