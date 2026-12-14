# Body driver dependencies

All four routes implement the [same SDK contract](../../agent-mc-world/docs/body-adapter-world.md).
Use `agent-mc-world/client` for `BodyAdapter`, `BodyWorldSelection`, `createBodyAdapterWorld` and
`MinecraftAgentClient`. Choose a driver in trusted host code. Only one controller may write to a body.
Numen has two transports. Both report body kind `numen`.

| Route | Driver in this workspace | Required at runtime |
| --- | --- | --- |
| Java player | `MineflayerBodyAdapter` | One connected SDK client, its event stream and exclusive control key where configured |
| Hosted Numen | `numenHostedAdapter` wrapping `NumenBodyAdapter` | The hosted-role coordinator, `numenCorePort` from `paper/integrations/numen-hosting`, selected role and active control epoch |
| Numen over mcbot | `NumenBodyAdapter` with `McbotNumenPort` | The authenticated owner's Java connection and matching mcbot plugin channels on the server |
| Touhou Little Maid | `MaidBodyAdapter` | The authenticated owner's connection, existing owned maid, `createMaidPort` and `MAID_TOOL` from the Touhou Maids bridge |

## Package boundaries

* Keep the SDK usable without the harness, host framework or Paper tree. The public client exports the
  skill parser and schemas, observation validator, mining limits and wake classifier shared by drivers.
* The harness is a private workspace package. Its workspace links provide the built SDK and memory
  package. Drivers and tests consume the public SDK entry points. Build the sibling SDK before running
  the harness. A host that installs only the SDK must supply a driver or connect to an existing gateway.
  Avoid copying the harness barrel into a standalone installation. It also loads the maid bridge.
* For a separate driver distribution, resolve SDK imports through `agent-mc-world/client`, package each
  transport with its own dependencies, and load the selected driver only. Keep credentials, owner sessions
  and server installation outside the SDK. Verify capabilities after attachment before proposing actions.

## Checks

From a checkout with SDK development dependencies installed, run this read-only check against the built SDK.
To test a clean installation, pass the host directory containing `node_modules/agent-mc-world`.

```sh
cd packages/agent-mc-world
node scripts/verify-body-sdk.mjs
node scripts/verify-body-sdk.mjs /path/to/isolated-host
```

The check reports the resolved version and verifies runtime exports and type names. It opens no game
connection. Run the harness body tests separately for transport mapping and receipt handling.
For live acceptance, record the selected server, world key and body identity, check fresh observations,
and correlate a permitted action with its original request ID, native execution ID and final observation.
An unknown outcome requires lookup by the original ID. Never resend it as a new action.

## Admission of another driver

1. Bind the original body, server, owner and current control generation. Invalidate pending observations on handoff. A local reservation only prevents duplicate writers within one process. The actual server or coordinator owns exclusion across processes.
2. Advertise only mapped verbs. Keep selection, transport I/O and event conversion in the driver. Route plans and completion checks through the shared client, including for hosts using MCP. The host owns goals, model selection, personal memory and delivery.
3. Obtain an actual level key from the native connection. Keep dimension type, world UUID and instance ID separate and preserve unknown fields. An unloaded entity's registered location cannot prove arrival. Same-type levels and different instances must never share location evidence.
4. Correlate kind and original request ID with the native operation. Reject mismatched IDs, tools or generations. A stop acknowledgement, an accepted job, a failed move through a portal or a planner saying it finished cannot prove the goal. A fresh inventory can independently verify an item count when the level key is missing.
5. Add a driver fixture and exercise cancellation, duplicate calls, missing evidence, lease change, stale snapshots, archive-only events and verified completion. Run the checks against the built public client. Use an isolated authorized account for any game-changing test.

## Promotion evidence

Record the core commit, package version, archive SHA-256, host commit and test counts together. Both hosts must consume the same archive bytes. Confirm Viewer inclusion for a release and run the public export check in the installed host. Retain a previous release until runtime receipts are confirmed. Report simulated transitions separately from live observations. A successful source checkout alone does not qualify a host for promotion.

Run the transport-independent byte comparison with Python 3.11 or newer. Use the two expected digests from the build receipts. The installed path is the package itself. The check reads both archives without extracting them. It allows npm to remove a CR only on the hashbang line of a bin entry and reports every such change.

```sh
python scripts/verify-body-distributions.py "$SDK_TGZ" "$WORLD_TGZ" "$HOST/node_modules/agent-mc-world" "$SDK_SHA256" "$WORLD_SHA256"
```
