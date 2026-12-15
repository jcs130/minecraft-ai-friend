# Social continuity across Minecraft hosts

The host owns the character, current authorization, model and turn loop. The SDK owns player observations, chat routing, invitation receipts and the facts that connect them. The body supplies native evidence. None of these hooks sends a message or schedules a second turn.

## Use one current scene

1. Read `client.status().facts` or `client.currentFacts()`. An open, verified, directed public **text** turn can carry `socialRequest`. Pass the original `socialRequest.reply` fields to the existing chat tool with the model's own text. A message history ID, display name, public roster entry or voice transcription cannot be used as the reply binding.
2. Preserve `communication` when selecting scene parts. It carries a short current cue for hosts with a bounded scene. Keep `commitments` for outstanding work and visits. A request for help is not an accepted visit. The existing `SocialInvitationBook` owns the association between invitation, original task, receipt version, world and player. Do not rebuild that association from chat history.
3. The existing host loop can opt in to advice with `MinecraftClientOptions.companions`. Supply exact permitted account names, current tool permissions and an optional proximity range. A host with changing turn-level permissions may also call the pure helpers exported by `agent-mc-world/client` and `agent-mc-world/autonomy`. Select a single cue for the model. Check the live binding, recipient, distance, authorization and in-flight work again at dispatch.
4. Treat a lost acknowledgement as unresolved. Reconcile the original request. A sent line, delivery to a client, hearing a voice, seeing a person and reaching a destination are distinct observations. Never infer a reply or a completed shared trip from a successful send.

```ts
const client = new MinecraftAgentClient({
  ...hostOptions,
  companions: { allowedPeers: approvedAccounts, canSpeak, canWalk, range: 6 },
})
```

Without opt-in, live directed messages and existing commitments remain available. The SDK does not suggest approaching arbitrary players. A withdrawal closes the relevant open bindings. Anonymous `socialQuietUntil` may suppress unsolicited approaches without exposing private conversations. It does not grant or revoke permissions.

## Body evidence

Native Mineflayer sight requires a visible player entity whose UUID agrees with the online account and whose account survives the existing server and NPC filters. Attached bodies can publish the optional `BodySnapshot.socialPeers` at capture time. It binds a verified visible account and position to the original body ID, generation, server, level and sample time. Provide an explicit native work reading before requesting idle suggestions. An activity heartbeat cannot refresh an older sighting. Older adapters remain usable without verified sightings. They must not upgrade arbitrary entities, TAB, a chat nickname or a transcribed voice into trusted peers.

Rendering a cue never makes a private channel public. Keep server-specific controls in the server pack. See [nearby hearing](body-hearing.md) and [independent speech checks](conversation-dispatch.md).
