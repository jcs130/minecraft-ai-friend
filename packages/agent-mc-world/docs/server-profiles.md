# Server profiles

One world section can describe several servers and pick one:

```json
"world": {
  "server": "paper-survival",
  "servers": {
    "paper-survival": { "host": "survival.example.test", "port": 25565, "version": "auto",
                        "username": "ag_example", "auth": "offline",
                        "loginConfigFile": "./private-login-config.json",
                        "safety": { "publicChat": true } },
    "snapshot":       { "host": "snapshot.example.test", "version": "26.2", "username": "ag_example" }
  }
}
```

Full example: `examples/minecraft-servers.json`.

## Selecting

- `server` in the world section (host config key `worlds.<id>.server`), or
- `AGENT_MC_SERVER=<profile>` for one process start (wins over the file).

Switching is a connection change: save the new value, then restart the world
(console: `POST /api/config` then `POST /api/run/restart`). Hot config updates keep the
server chosen at start. Without `servers` nothing changes: the top-level `host`/`port`/... are used.

The selected profile's `host, port, version, username, auth, loginConfigFile, fakeHost,
publicDnsFallback, connectAddresses, dohResolvers, connectTimeoutMs, maxReconnectAttempts,
viewerAssetsDir` replace the section's own values (`applyServerProfile`, `core/server-profiles.ts`).
Server-specific values are never inherited from the section: a profile without `port`, `version`,
`fakeHost` or `connectAddresses` gets 25565, `auto` and no pinned address/SNI host, so one server's
pinned IP can't be dialed for another. Account and transport tuning (`username`, `auth`,
`loginConfigFile`, DoH resolvers, timeouts, viewer assets) do inherit. Login files still match each server and account independently. `loginConfirmation` belongs to the selected profile: it defaults to `plugin`, or may explicitly require `mc-auth-success`; a previous server's strict marker is not inherited.

## Spectator join address

On the modern Mineflayer viewer, `GET /healthz` reports `serverJoin: { address, port, title? }`
for the connected server. The optional title comes from the active profile label.
The endpoint returns `serverJoin: null` during an unavailable connection or when no address can be shown.

Leave `viewerServerAddress` empty to display the configured public host and port.
An automatic address stays hidden when the connected peer is known to be private.
If this client connects through a private proxy, set the public Java player address in
the selected profile, for example `"viewerServerAddress": "play.example.org:25570"`.
Set it to `"off"` to hide the join address. For unnamed servers, set this option
directly in the world section. Named profiles never inherit another server's address.
Local addresses, handshake overrides, resolved peer addresses, credentials, and unrelated ports
stay out of this metadata. The viewer does not perform a connectivity check for viewers.

## Java protocol version

Use `version: "auto"` to negotiate with the selected Java server on each connection.
The status protocol number selects the codec. An advertised release name can distinguish
releases that share that number. An unrecognized protocol is reported before login.
Java 26.2 uses the packaged experimental codec when the server advertises protocol 776.

Set an explicit release, such as `"1.21.11"`, when a proxy advertises only a range, hides
status, or requires a specific client. Pinned profiles skip version discovery. Viewer
resources follow the connected client's release. Server-specific plugins and their
custom channels are still selected through the server profile.

## Server-specific gameplay

Put any `escapeCommand` for a named server under that profile. If omitted, the selected
profile uses no player escape command. Deployments that used a shared top-level command
with named profiles should move it into the intended profiles.

An optional `servers.<id>.guide` holds an operator-supplied reference for menus, shops,
travel and other local rules. Set `profile` to the same profile ID, `title` and `revision`
to the source publication, and `entries` to an array of `id`, `title`, `summary`, `text`
and `reference` records. Reference entries may point to book pages. The guide is read as
data and recorded outcomes still determine which actions worked.

With a matching guide, the exploration pulse includes one short, unverified topic.
It cycles through the guide in 15-minute windows using the snapshot timestamp.
Repeated reads of the same sample have no side effects. The topic is a suggestion,
including during an existing journey. It never interrupts a task, issues a command,
marks a place visited or authorizes spending.

`mc_options {"intent":"explore"}` adds a single `core.server-guide` option with a
bounded index and two read-only calls. One reads the highlighted entry. The other
lists the first ten summaries. Pass the returned `nextOffset` as `offset` for the
next page. Check current menus, permissions, prices and ownership before acting.
For a trade, verify inventory and balance changes independently. On server changes,
read the new options before following an entry ID.

Use `mc_knowledge { "source": "server", "action": "search", "query": "shop" }`
to see matching summaries and `get` with a returned entry ID to read its details.
The knowledge tool takes its scope from the selected profile. The caller cannot read
a different profile by supplying a server ID. Vanilla and explicitly configured
MineDojo knowledge remain separate sources. The same tool is exposed to SDK, MCP
and host adapters.

## Optional single-item coin sales

Ordinary menu clicks refuse transactions. A server operator who knows the official
menu can opt in for one account and one surplus material. The Mineflayer adapter
requires the exact nonblank lore template, including one explicit right-click
single-item sale line and a positive unit price in a supported in-game currency
(`coins`, `金币` or `游戏币`). Use a trusted plugin's custom data key as an
additional marker. The marker alone cannot authenticate a shop.
Omit `servers.<id>.safety.singleSale` unless the material, reserve, server and terms
have been approved. Example for an illustrative profile, under its existing safety rules:

```json
{
  "singleSale": {
    "username": "example_player",
    "command": "/market",
    "title": "Trading post",
    "slot": 12,
    "item": "cobblestone",
    "unitPrice": "0.1",
    "keep": 64,
    "currency": "coins",
    "marker": "example:shop",
    "lore": ["Price: {price} {currency}", "Right click: sell 1"]
  }
}
```

1. Use `mc_command` with `action:"run"` and the exact configured command, still
   subject to normal permission checks. Read the resulting menu with
   `mc_command {"action":"window"}`. A matching offer includes a short-lived
   `sellOneQuote` in the text. Reading never clicks.
2. Only for owned, expendable material, choose the quoted `mc_do` step explicitly.
   The executor checks the connection, world, open window, slot, unit price, direction,
   cursor, reserve and plain stock again. A quote expires 45 seconds after window
   opening. It permits one ordinary right click. Buying and whole-stack sales remain
   blocked. This trusts the configured server to implement its own advertised menu.
3. Verify settlement separately using server feedback, stock and balance. A sent
   click is insufficient. If the outcome is uncertain, do not reopen and repeat.
   The per-window guard is not a cross-session transaction ledger.

## No secrets in profiles

Profiles are validated before use, including inherited account names. Public SDK configuration files accept the profile map and resolve each profile's login/viewer paths relative to that file before readiness validation. Keys such as `password`, `token`, `secret` are rejected.
Accounts log in through `loginConfigFile`, whose entries reference an environment variable
(`credentialEnv`) or a private file — never an inline password.

`account` rules (`usernamePrefix`, `maxLength` default 16, `avoidNames`) are checked too, so a
profile cannot accidentally use a reserved admin name.

`selectable: false` keeps a profile listed and validated (dry run) but refuses to start with it.

## Safety rules (`safety`)

| key | effect |
| --- | --- |
| `publicChat` | `false` refuses ordinary chat locally (`LOCAL_PUBLIC_CHAT_DISABLED`). Default true. |
| `chat` | `minIntervalMs` (2000), `perMinute` (8), `dedupMs` (60000), `maxChars` (200) anti-spam. |
| `commands` | `mode: all` + `block`, or `mode: allowlist` + `allow`; `minIntervalMs` (1000). `/login` `/register` always pass. |
| `privateMessages` | `false` refuses /msg, /tell, /r ... . Private commands are independent of `publicChat` and still follow `commands` rules. |
| `protectedCircles` | `{name,x,z,r,world?}` areas for body guards (`insideProtectedCircle`). |
| `structureGuard` | hints for ownership-based structure guards: `radius`, `relaxedWorlds` (native world keys such as `minecraft:resource`). |
| `worldRestriction` | Optional `allowedWorlds` of native world keys. Stop all body work in an unverified or unlisted world. `returnFrom` and `returnCommand` can recover specified worlds. |
| `stopOnWarning`, `warningKeywords` | merged into `miningLimits` (`hardStopOnWarning`, `warningKeywords`). |

Refusals throw `LOCAL_*: ...` before anything is sent, so the agent sees a local refusal
rather than a silent server rejection. The rules are also exposed to world extensions as
`bot.cortiServer`, `bot.cortiServerSafety` and `bot.cortiWorldKey()`.

`mc_command` uses this profile's authenticated player connection. Use
`{ "action": "suggest", "command": "/hel" }` for server completions or
`{ "action": "run", "command": "/help" }` to send one permitted command. For
a command that opens a screen, `{ "action": "window" }` reads its current title
and slots. An accepted send leaves the command's game effect unverified.
Configure `safety.commands` on the server profile before enabling execution.
Keep plugin command names, including aliases, in that profile's guide.

For example, `"worldRestriction": { "allowedWorlds": ["example:play"], "returnFrom":
["minecraft:overworld"], "returnCommand": "/warp play" }` permits execution in
`example:play`. Entry into any other world cancels active and queued body work.
Only an authoritative `minecraft:overworld` login or transition triggers recovery.
The return command follows the profile's ordinary command policy and has a
bounded retry window. Execution resumes when the server reports an allowed
world, with fresh body readiness required for actions. A profile can omit
`returnFrom` and `returnCommand` to require manual recovery.

A deployment with a local playback coordinator can explicitly set
`simpleVoiceChat.speechFloor` on the selected server profile. Supply both
the loopback HTTP `url` and the coordinator's `agent` identifier. Leave
the object absent for deployments without a coordinator.

## Server pack boundary

### Shared movement and self-preservation

Each live body has one executor and one combat session. The session evaluates damage,
visibility, equipment readiness and the selected policy. The executor arbitrates
admission **before** cancelling queued tasks. Server packs supply scoped facts through
the existing extension hooks (for example, a confirmed arena phase). Do not create
a second movement loop or infer a rule from a server name. Consumers that embed the
executor directly should pass both `activeCombatMatch` and `activeRetreat` from
the same live session and dispose of that session on disconnect.

- `fight` controls proactive entry. `onHurt` applies to confirmed damage.
  An explicit `fight` response without ready equipment is limited to a single
  nearby visible hostile mob. It does not authorize chasing other entities.
- Redundant single-step `flee` requests return a wait receipt while the same
  escape owns movement. No new task is started. A stalled automatic retreat
  may yield to a new route. An explicit posture or a compound rescue remains
  subject to the usual safety and admission checks.
- A long `flee` can finish early after sustained dry, supported clearance.
  Report displacement and the nearby threat reading separately. Neither a
  path result nor a missing target proves a kill or completion of a larger goal.

### Profile-specific knowledge and protocols

Bind the selected profile before exposing tools or creating the client. An operator can provide a data-only guide in `servers.<id>.guide`. It has `profile` (equal to the profile ID), `title`, `revision` and an array of `{id,title,summary,text,reference}` entries. Use `mc_knowledge({source:"server",query:"travel"})` and then `mc_knowledge({source:"server",id:"travel"})`. Each result identifies the reference and whether the current world verified it. A profile without a guide returns `unavailable`. Shared vanilla and MineDojo sources are independent.

A custom wire protocol belongs in the selected server extension. Use `BridgeOptions.onServerReady(bot,reconnect)` for optional per-connection announcements after authentication, spawn and PLAY readiness. Respawning on the same connection does not repeat the handshake. Own custom channels, command meanings, listeners and disposal in the extension. Keep the generic SDK usable with a third server that has neither plugin nor guide.

Use matching server/account/realm scope for observations and receipts. Test the same account and dimension on two different servers and an unconfigured third server. Test new packages through SDK, MCP and a real consumer before updating its pinned dependency.

## Player identity across profiles

A host supplies its character name, persona, portrait, chosen texture and voice. A server profile selects its own login and optional plugin dialect. Current profile readings expire with that connection. Never infer a character's chosen skin from a login alias, a missing texture, a viewer overlay or another player's name.

Use the read-only `mc_appearance({})` tool through the World, SDK or MCP. Pass `expected: {textureHash, model}` to compare the account's advertised texture and slim/classic arm model with the host's selection. The result includes the observed account and UUID when available. Other body adapters can supply the same facts; missing native evidence is explicitly unknown. A host can also import `compareSelfSkin` from `agent-mc-world/client`.

On a server that supports SkinsRestorer, add `prepareRestore: "skinsrestorer"` to get a proposed self-only chat step on mismatch. Apply it through the normal action tool on that same connection if intended. Re-read the player profile for completion. Matching or unknown observations produce no step. Servers with a different skin system use their own adapter. Agent-specific PNGs, voice references, model IDs and character habits belong in the character's own repository.
