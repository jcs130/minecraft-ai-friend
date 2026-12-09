## 0.5.7-rc.160-preview.297

- Fix instant false-completion bug on `retrofit` blueprint first-time survey (`skillBuildBlueprint` in `core/skills-build.ts`): call `ctx.partial(...)` (so the executor emits `phase: "partial"`, `outcome: "partial"`, NEVER `phase: "completed", outcome: "ok"`!) and lead line 1 with `⚠尚未开工（仅保存初始探测，0 格已放，绝对不是施工完成！）` plus the exact follow-up `build` call before truncation; also enforce a final invariant guard so non-`dryRun`, non-`stopAfter` blueprint builds never complete without exact voxel match.
- Clarify `site_mode:"new"` vs `site_mode:"retrofit"` in `blueprintDesign` brief (`core/world.ts`) so newly designed houses on empty/forest land use `"new"` instead of `"retrofit"`.

## 0.5.7-rc.160-preview.296

- Harden `level` (`gradeSiteArea`, `scanSiteGradePlan`, `isSafeGradeShaveCell`) and `auditBuiltStructureSite` against aimless pacing and accidental shaving of completed structures:
  - Protect ALL bound blueprints (both active AND completed via `isInsideAnyBoundBlueprint`) and `ctx.works` built blocks from shaving and `anchors`-mode interior filling, and remove `cobblestone`/`cobbled_deepslate` from natural-terrain auto-shaving (only persisted temporary scaffolds are reclaimed).
  - Add consecutive failure caps (`MAX_SHAVE_FAIL_STREAK = 6`, `fillFailStreak < 3`), a 45s wall-clock deadline (`MAX_LEVEL_DURATION_MS`), dynamic nearest-exposed-block sorting, 4s walk timeouts, and harvest-tool prechecks so `level` never paces endlessly across unreachable blocks.

## 0.5.7-rc.160-preview.295

- Fix System-1 fast-chat amnesia (`settleGameChat` in `core/world.ts`): include the actual incoming player message(s) (`<speaker>说「<text>」 → 我已回复：<reply>`) in `minecraft.chat.reply` so the main LLM always knows what the player answered (e.g., `"我在线"`) instead of re-asking the same question.
- Stop unsolicited `mc_chat` spam & `"你在线不？"` context pollution: raise unsolicited public chat cooldown when no player spoke from 10s/30s to 60s/90s (cap 4/3 per 10 min), tighten near-duplicate Dice threshold from `0.88` to `0.68`, add a 5-minute non-error presence-ping dedup (`PRESENCE_PING_RE`) that also skips asking "你在线不？" when a player just spoke, remove short ticking second countdowns that tempted 0.4s retry loops, and instruct immediate `end_turn` while reconnecting.
- Auto-heal orphaned `speech-floor` leases after process restarts (`releaseStalledSvcSpeechFloor` in `core/svc-speech-floor.ts` + startup cleanup in `MinecraftWorld.start`): automatically calls `POST /v1/release-stalled` for the same agent when a pre-restart lease has been stalled >15s, preventing 3–4 minute post-restart silence on both in-game SVC voice and livestream `avatar_voice`.

## 0.5.7-rc.160-preview.294

- Add native `level` site-grading skill (`{"skill":"level","blueprint":"<key>","margin?":0..4}` and `{"skill":"level","anchors":[[x1,groundY,z1],[x2,groundY,z2]]}`, plus `mc_scout` `dryRun:true`): shaves loose dirt/stone/gravel/leaves/scaffold bumps top-down (reclaiming fill stock) and fills foundation overhangs plus 1-block shallow pits & deep holes bottom-up while protecting blueprint walls, chests, doors, beds, and fixtures.
- Upgrade `auditBuiltStructureSite` & `skillBuildBlueprint`: detect 1-block shallow perimeter pits (`shallowPits`) alongside deep pits (`deepPits`) and 2-block outer-ring clutter, auto-underpin unsupported layer-0 foundation cells (`y = minY - 1`) before building when earth/stone fill is carried, run a bounded post-build auto-grading pass on completion, and surface a prominent line-1 `⚠` warning + 1-step `level` fix hint whenever yard roughness remains.
- Protect bound blueprint 4-block yard aprons in `skillCollect` (`isBlueprintYardApronGround`) so bulk dirt/stone/cobblestone gathering prefers blocks outside the house's own yard instead of digging pits around doorways and walls.

## 0.5.7-rc.160-preview.293

- Fix in-game public chat reply drops for solo players (`solo_other_player`): teach System-1 chat classifier about `onlineOtherPlayers === 1`, lower response threshold and promote direct/question cues to `wake` `reply_public`, eliminate misleading `（旁听｜建议不回公屏）` labels on solo players, and append an explicit `mc_chat` channel reminder (warning that Minecraft players cannot hear `avatar_voice`) on directed in-game player messages.
- Harden background `mc_worker` continuity: relax `parseDecision` to tolerate fenced JSON, omitted empty `args`, inferred `type: "call"`, and `message`/`reason` fallbacks, and retry up to 2 malformed-decision / unknown-tool turns with a scratchpad correction cue instead of terminating the worker immediately.
- Add anti-self-deception `mc_goal milestone` validation rejecting contradictory 0-progress judgments (e.g. `拆除 0 块…需改用`) and append an `[在建未完工蓝图]` reminder to `mc_goal {}` queries whenever bound blueprints remain partially built.

## 0.5.7-rc.160-preview.292

- Auto-craft the best available axe (`iron_axe` -> `stone_axe` -> `wooden_axe`) before bulk non-emergency wood demolition (`>=4` wooden structure blocks) in `skillExcavate` and `clearBlueprintConflicts` (`ensureAxeForWoodWork`) when materials and a crafting table are reachable, degrading gracefully without blocking.
- Upgrade `mc_blueprint { design }` with optional `at` and `size` parameters and a live read-only site dossier (`blueprintDesignSiteDossier`: relative ground heightmap, water/unloaded flags, top surfaces, existing blocks, `ownBase` summary, and combined carried+stored stock), bump deep-model budget to 5 rounds, and enforce strict voxel-exact blueprint completion (`0 missing, 0 wrong, 0 extra, 0 unknown`) in `skillBuildBlueprint` and `previewBlueprint`.
- Fix false idle motion readout by reporting `我正原地作业` instead of `我站着没动` in `narrateWorldSegments` whenever the executor, combat session, or reflex owner is actively working, and expose `MinecraftTaskWorker.activeSummary()` plus goal metadata on `minecraft.task_agent.accepted` events for live snapshot and commentary feedback.

## 0.5.7-rc.160-preview.291

- Enforce strict front-face and interaction line-of-sight (`canClickBlockFace`, `visibleInteractionFace`, `interactionBlockVisible`) across `placeConfirmed`, `installConfirmedDig`, `tryPlaceIntoCell`, `padAdjacent`, `placeBlockNearby`, `skillBuild`, `skillExcavate`, `skillTunnel`, `skillGather`, `temporary-scaffold`, `containers`, and `mc_script` (`method-mineflayer`), eliminating through-wall/ceiling/floor placement and through-glass digging.
- Normalize `WorksBook` dimension keys (`minecraft:overworld` ↔ `overworld`), add `matchesWorkBlock` (dirt/grass/farmland, stripped wood, copper stages) and `claimLegacyInBox`, allow single-cell `excavate` `storage:"remove"` on chests with attached own/confirmed fixtures (e.g., `oak_wall_sign`), point `preservedCell` at the actual fixture, record `ensureStation` and `mc_script placeBlock` in `works`, and replace dead-end `collect` hints with actionable `excavate` `built:"remove"` guidance.
- Fix `mc_memory` scope stability (`unknown-world` fallback only, preserving live world scopes), align `recallForFastChat` scope with `mc_memory`, expose `ownBase` facts (bound blueprints including completed builds, verified/legacy `works`, nearby chests) in `requestFacts()`, tag ownership in `observeCampLayout`, attach `liveBaseMatch` to memory lookups, and lead `mc_visual` `structure_survey` with verified own-structure facts.
- Fix Windows 15.625 ms timer cadence stretch in both `simple-voice-chat-udp-worker.mjs` and `svc-viewer-audio.ts` via monotonic deadline pacing (eliminating 0.64x speed SVC voice stutter), disable 30s viewer mirror capture on `mc_svc perform` (`program: true`), emit `minecraft.voice` (`meta.svcPerformance`) on terminal song states, surface upstream HTTP 503/JSON diagnostics in `SvcPublicSpeech`, add `OPUS_APPLICATION_AUDIO` (`cmd 4`) mode in `OfficialSvcOpusOracle.java` for singing fidelity, and align `outboundChatCooldown` duplicate suppression with `chatInputEpoch`.

## 0.5.7-rc.160-preview.258

- Add 15s cross-round `mc_queue` anti-poll cooldown that compacts redundant running-task status polls and warns against polling instead of `end_turn`.
- Short-circuit blind `mc_observe {mode:"voxels",detail:"full"}` queries when `observedCells === 0` so multi-KB empty voxel grids are omitted.

## 0.5.7-rc.160-preview.257

- Add unified 6-category item classification (`weapon_gear`, `tool`, `consumable`, `material`, `misc`, `special`), `safeEmptyHand` protection against full-bag `bot.unequip('hand')` drops, category-based `organize` rules, enchanted/custom-named `toss` guardrails, best-weapon `stow` reminders, and category-filtered `mc_bag {"detail":"storage"}` warehouse overviews + stronger-stored-weapon notices.
- Persist non-temporary `build` and in-progress blueprint placements into `minecraft-works.json` with native world-identity verification (`isVerifiedOwn`) and atomic saves, allow modifying verified same-world self-built blocks in `skillExcavate` / `clearBlueprintConflicts`, and annotate self-owned blocks & bound blueprint footprints in `mc_review_view` `structure_survey`.

## 0.5.7-rc.160-preview.256

- Allow blueprint site clearing (`clearBlueprintConflicts`) and single-block auto-clear (`skillBuild`) to clear replaceable ground clutter (such as `snow` layers, `leaf_litter`, vines, grass) without requiring a drop-preserving tool like a shovel.

## 0.5.7-rc.160-preview.255

- Preserve `posture: 'sneak'` (and `movements.allowParkour = false`) during `flee` and non-fighting combat retreat so Deep Dark stealth no longer pops out of crouch into a sprint.
- Add rotated lateral and shorter cave-escape candidate headings inside `flee` when the direct away vector is blocked by cavern walls.
- Extend `attackDeadlineMs` to 180s for high-HP boss targets (`warden`, `wither`, `ender_dragon`, `elder_guardian`, `ravager`), and surface `mc_policy {"noFight":[]}` / `mc_policy {"posture":"sneak"}` guidance on `noFight` warden retreat notices.

## 0.5.7-rc.160-preview.254

- Make `mc_blueprint` `inspect` accept `{ inspect: { key } }` without mandatory `cells` to return a concise blueprint overview/progress summary, while preserving cell-level inspection when `cells` is passed.
- Add anti-poll `hint` to unchanged/throttled `mc_observe` readouts.
- Support safe bare-hand 2×2 tool-repair combining in `craft`: automatically selects the 2 most-damaged unenchanted, unnamed copies, refuses to strip enchanted/custom-named items (pointing to `anvil`) or undamaged copies, verifies durability reduction when 2 items combine into 1, and documents this in `craft` / `mc_knowledge`.

## 0.5.7-rc.160-preview.253

- Enforce `structureProtectionEvidence` and natural-tree foliage verification in `skillCollect` so logging/collection never dismantles player-built log pillars, beams, cabins, or architectural blocks.
- Expand `structureProtectionEvidence` and pathfinder `safeToBreak` to protect blocks supporting wall/floor/ceiling-mounted fixtures (`stone_button`, `wall_torch`, `torch`, `lantern`, ladders, signs, trapdoors, levers) and crafted `*_wood`/`*_hyphae` blocks.

## 0.5.7-rc.160-preview.252

- Preserve the base Chinese item/material type alongside custom `displayName` across equipment, held item, and bag readouts (`银月清歌（下界合金头盔）`), and place worn equipment/held/offhand before the 36-slot bag list in `mc_bag`.
- Support array, nested `{ enchantments }`, `{ levels }`, and map enchantment component layouts in `readEnchants`.
- Raise active `mc_memory` capacity (`MAX_ENTRIES = 2000`) and allow out-of-turn unthrottled curation when called with `callerRole: 'dream'`.

## 0.5.7-rc.160-preview.251

- Route Simple Voice Chat UDP traffic through the active game TCP socket peer (normalized IPv4, tagged `pinned-socket-peer` when matching `connectAddresses`) when `voicechat:secret` omits a voice hostname, instead of re-resolving an unreachable configured domain.
- Apply initial visible watch filtering to explicit `tunnel(..., until)` calls as well so restarting beside an exposed wall ore does not trigger a 1-step stall loop.

## 0.5.7-rc.160-preview.250

- Ship the shared Viewer audio playback and drain acknowledgements with the exact Java overlays and console assets.
- Preserve native proximity voice independently of the broadcast speech queue and surface authenticated transport readiness.
- Keep scoped storage, navigation experience, cave progression, and idle visual capture grounded in current world evidence.
- Serve the canonical Java 26.2 runtime registry when the experimental protocol stack is selected.

## 0.5.7-rc.160-preview.226

- Publish compatible full and compact tool schemas for OpenAI-compatible Responses endpoints. Retain exact ray and observation-mode validation before MCP dispatch.
- Discover available mounts, minecarts and animal interactions from current game state, with scene-specific context and on-demand guides.

## 0.5.7-rc.160-preview.225

- Stop boats at dry banks by default and identify safe dismount and recovery options. The explicit `ride.allowLand` option permits slow, flat-ground portage.
- Route walking around grounded boat hulls and choose a safe outward step after dismounting.
- Keep idle continuation tied to native body evidence so in-flight work can suppress premature wakeups.

## 0.5.7-rc.160-preview.224

- Attach speech visibility and known skills to native task receipts. Cancelled tasks, script-owned substeps and pure preparation completions are silent. Substantive and unclassified actions retain normal commentary eligibility.

## 0.5.7-rc.160-preview.223

- Expose live combat, retreat, survival, and navigation choices through `mc_policy` while preserving legacy defaults and movement ownership.
- Route verified private replies through the active connection. Keep scoped social contacts across dimensions of the same server and account.
- Include the web console and versioned 3D Viewer in the preview. Verify the shipped console, renderer, and worker files before packaging.

## 0.5.7-rc.160-preview.222

- Keep approaches to hidden excavation targets walk-only and clear visible approved blueprint conflicts before inspecting newly exposed cells.
- Publish one complete initial block-entity snapshot after the viewer finishes streaming its first chunks. Live block-entity updates and requested chunk repairs remain prompt afterward.

## 0.5.7-rc.160-preview.220

- Unify the hosted task agent previously shipped only in the DSH managed core: `mc_task_agent` gains `wait` (bounded terminal wait) and `reconcile` (verify an interrupted goal from fresh game facts without replaying tools), with a durable per-scope task store and task lifecycle events published on the native event cursor.
- Scope the event journal by server, account and memory identity so restarts replay the same run safely; events carry stable native ids for redelivery de-duplication.
- `mc_task_agent` reserves the body for its own steps and the stdio MCP entry accepts `MC_TASK_MODEL_*` for chat or Responses deciders plus an optional verifier module.

## 0.5.7-rc.160-preview.219

- Patch `minecraft-protocol` serializer/deserializer `SlotComponent.bees` on protocol `>= 773` (`1.21.9`–`26.2`) to read/write the `TypedEntityData` `varint` entity type ID before occupant `anonymousNbt`, preventing `TAG_Int_Array` misalignment crashes (e.g. `array size is abnormally large, not reading: 168493065` in `entity_metadata`).

## 0.5.7-rc.160-preview.218

- Include compact occupying block coordinates/names inline in `build` blocked receipts (`占格:...`).
- Surface alternative furnace fuels in inventory and nearby furnace coordinates in `smelt` blocked receipts.
- Tag `mc_observe` with `'snapshot'` so host handoff notes keep only the latest spatial snapshot.

## 0.5.7-rc.160-preview.217

- Emit `flush` instead of `piggyback` on furnace and brewing stand estimated completion reminders (`furnaceTick()`).

## 0.5.7-rc.160-preview.216

- React promptly to validated missing-column requests and coalesce block entity updates when columns arrive in bursts.
- Pin the paired Viewer browser and Java assets with lazy chunk decoding, prioritized meshing, and contiguous cave visibility.

## 0.5.7-rc.160-preview.215

- Recognize modern boat and raft entity variants throughout mounting, steering, dismount, trip, and recovery.
- Use the current world key for navigation, landmark defaults, and world transition feedback on multi-world servers.

## 0.5.7-rc.160-preview.214

- Preserve native failure codes serialized in step decisions when recording operation experience.

## 0.5.7-rc.160-preview.213

- Explain exact harvest occlusion and use a bounded second approach to collect visible drops missed by near arrival.
- Describe two-dimensional travel as horizontal routing when the supplied elevation was a guess.
- Attribute repeated failure lessons to the native failing step and preserve concrete causes without duplicating generic templates.
- Keep external embedding requests within a ten-input budget, including the query.

## 0.5.7-rc.160-preview.212

- Share a bounded repair budget between viewer streaming and browser requests. Prioritize visible missing columns and discard stale requests across moves and reconnects.
- Retain cave section visibility near grid boundaries with the updated renderer.
- Apply temporary water and lava reflex controls outside the action queue, releasing only the selected reflex's inputs and hold.
- Try a walk-only path to verified dry ground near a submerged body when the oxygen reading or swim planner cannot supply a route.
- Keep offering safe checkpoints while a timed-out search still follows a partial route, so queued work such as a buoyant meal can happen before resuming the same destination.
- Keep exact ray, direction, route radius and arrival bounds visible in compact tool schemas.

## 0.5.7-rc.160-preview.211

- Protect common construction blocks in automatic routes and prefer routes with fewer edits. Disable automatic 1×1 towers by default.
- Try a short walk-only surface route first. Limit automatic ascent and provide bounded ladder and bamboo-scaffolding work routines.
- Report known exploration frontiers from the current world. Read `mc_options` independently of the active planner turn.
- Match scoped historical lessons across legacy and current dimension names.

## 0.5.7-rc.160-preview.210

- Search Minecraft skills, help, and scoped experience using combined local retrieval. Optional bounded embeddings rerank public reference skills.
- Promote reusable methods with observed action evidence and withdraw candidates after repeated real failures. Deduplicate failure lessons and attach relevant local advice to blocked outcomes.
- Support native, OpenAI Chat Completions, and Responses decision providers with bounded execution and validated candidate IDs.

## 0.5.7-rc.160-preview.209

- Keep the confirmed main-hand weapon in an agreed player duel. Empty hands and work tools do not draw a weapon from inventory.
- Report healthy unarmed player contact without escalating, including during an existing monster fight. Keep armed damage response, monster defence and low-health retreat.
- Keep player retaliation tied to the observed entity and clear it when stopping, dying, or disconnecting. Passive proximity never begins a fight with a player.

## 0.5.7-rc.160-preview.208

- Recover from blocks enclosing the player's eyes without exposing hidden cells. Report the blocking cell on an occluded dig and skip first-person captures while embedded.
- Safely align a spiral tunnel after a matching nearby navigation attempt. Preserve the precheck and dry-run guarantees.
- Verify requested block orientation against the server. Submit construction drafts with bounded `ops` or the existing palette and layer format.
- Review composition, facade depth, circulation and visible structural support. Select first or third person, or request overview when the viewer can provide visibility-filtered evidence.

## 0.5.7-rc.160-preview.207

- Summarize long enchantment lists on worn gear. Expand current worn items and the offhand with `mc_bag {"detail":"equipment"}`.
- Limit the default `mc_queue` text to 2,200 characters while retaining active method status and the pointer to the full terminal receipt.

## 0.5.7-rc.160-preview.206

- Recover a full inventory through a server-confirmed discard of the explicitly selected cursor stack.
- Skip dependent same-cell interactions after failed construction and reject common script mistakes before admission.
- Route around repeatedly unconfirmed supports, probe short safe escape moves, and throttle repeated no-shore searches while preserving emergency ascent.
- Bound immediate spatial readouts to 7,500 characters with continuations and current local evidence.

## 0.5.7-rc.160-preview.205

- Show the active Minecraft server's public join address and port on the Web viewer, including with independently installed viewer resources. Clear it on disconnect and omit it in clean captures.
- Keep internal transport addresses private. The active server profile can declare a public alias or turn off address display.

## 0.5.7-rc.160-preview.204

- Use native furnace properties and paired furnace/inventory evidence to verify deposits. Report slot conflicts and partial deposits with observed quantities.
- Discard stale placement misses when the block is confirmed and avoid caching collisions with the player's own hitbox.
- Move reflexes into a dedicated module while retaining the existing executor exports.

## 0.5.7-rc.160-preview.203

- Replace deployment-specific references in the distributed documentation with generic usage and test examples.

## 0.5.7-rc.160-preview.202

- Accept the optional spectator speech source in strict private JSON client profiles. An empty value retains the role default.

## 0.5.7-rc.160-preview.201

- End repeated construction approaches from unchanged footing while keeping confirmed placements. Separate undispatched local blockers from placement packets with unknown results.
- Recover a stalled close-range melee approach with one native route. Keep normal approach progress and record real attacks independently from received damage.
- Provide scoped asynchronous blueprint preview, specialist scene review and compact blueprint drafting through optional host model callbacks. The shared runtime owns capture, receipts, cancellation and build validation. A submitted design does not place blocks.
- Batch authenticated Minecraft conversation without acquiring the body. Direct gameplay requests return to the main agent. Route authored text and SVC speech through their original channels.
- Expose measured spectator activity and an independent viewer speech source ID. Verify local viewer overlays against the pinned shared renderer and their exact asset manifest.

## 0.5.7-rc.160-preview.200

- Inspect carried Java maps, their server-sent images and map-pixel destinations through one read-only SDK, MCP and host contract.
- Keep packet coverage distinct from unexplored map cells. Report absolute marker coordinates only when current map metadata is available, and label remote relative offsets whose player marker identity is unconfirmed.

## 0.5.7-rc.160-preview.199

- Inspect specific blueprint cells and stage coordinate-level revisions against the exact design in use. Keep site anchors when accepting a revision and survey the world again before continuing construction.
- Include door and bed companion cells in the initial site survey. Skip a blocked multipart step without attempting placement when its occupant is to be preserved.

## 0.5.7-rc.160-preview.198

- Limit passive ascent to a short progress-checked stroke. Release jump when breathing is possible and pass an obstructed rise to the emergency route selection.
- Expose bounded, oxygen-aware target swimming and route previews to hosts with a borrowed Mineflayer body.

## 0.5.7-rc.160-preview.197

- Resolve each automatic Java connection from the server's advertised protocol number and a compatible installed registry. Keep that selection bound to the connection attempt.
- Expose the Java stack resolver to hosts that attach their own Mineflayer body.
- Initialize the experimental 26.2 chunk and physics adapters in packed consumers with an existing dependency hook.

## 0.5.7-rc.160-preview.196

- Release failed native container opens as soon as the active contents packet cannot be decoded. Distinguish unknown contents from empty storage and deduplicate automatic storage attempts.
- Preserve storage during incidental digging. Allow explicit single-cell storage removal and report confirmed removal separately from item recovery.
- Expose confirmed inventory crafting to hosts attached to an existing Mineflayer body. Preserve completed craft rounds when a later round is blocked.
- Recheck unchanged failed blueprint work against a bounded record of observed conditions.
- Support bounded model-facing spatial readouts and continuation while preserving the default SDK response.

## 0.5.7-rc.160-preview.195

- Use the full eye-to-crop distance to detect intervening solid blocks even when the crop has no collision shape.
- Expose the inventory window synchronization guard and confirmation check to hosts attached to an existing Mineflayer body.

## 0.5.7-rc.160-preview.194

- Let a host recheck unresolved body work at a separate, slower interval after the normal idle cues.

## 0.5.7-rc.160-preview.193

- Reject blueprint cells that require incompatible states of the same paired block. Retain cached designs for inspection and correction, and reject their conflicting construction before queueing world changes.
- Describe the scope of the actual visible camp scan. The borrowed observation accepts the host's cleanup capability and avoids suggesting a skill the host has not mounted.

## 0.5.7-rc.160-preview.192

- Clear visible excavation and confirmed blueprint conflict faces first. Revisit an occluded target after confirmed progress and report the remaining cells when visibility still blocks completion.
- Yield after two excavation approaches with no confirmed dig. Continue checking blocks already within reach before returning a partial or blocked outcome.
- Open a tunnel cross-section in visible order, keeping the native dig checks on every packet and requiring the original landing before advancing.
- Verify the starter materials of explicit crafting grids at execution, including after earlier steps used stock. An empty native output advises using the named product resolver for ordinary recipes while custom layouts stay server-authoritative.

## 0.5.7-rc.160-preview.190

- Recognize grounded bodies hanging over a waterline. A requested surface action can restore footing with one confirmed placement through the existing placement policy.

## 0.5.7-rc.160-preview.189

- Recognize loaded cave air when choosing an emergency swim target. Check the full passage before selecting a breathing pocket or bank.
- Carry confirmed connected-body mining cues to the browser, suppressing duplicate block sounds when the server sends its own cues.
- Negotiate prevalidated Brotli or gzip responses for the two large viewer scripts, with the original script as an explicit fallback.

## 0.5.7-rc.160-preview.188

- Expose current water contact, measured eye depth, air freshness, and bounded swim progress for hosts attached to an existing Mineflayer body. Use the same contact evidence for wet interaction approaches and preserve actual footing on rescue.

## 0.5.7-rc.160-preview.187

- Admit short voice-only nearby replies through the borrowed native SVC connection after checking the speaker’s UUID, live position, visibility and native voice range. Track those replies separately from text deliveries. Recheck the speaker and connection before microphone admission.

## 0.5.7-rc.160-preview.186

- Allow hosts to configure the idle readiness cue intervals while preserving the default 90s initial cue, 180s retry, and two-cue limit.

## 0.5.7-rc.160-preview.185

- Set up a local catalogue of four credited CC0 blueprints. Adopt one using the existing blueprint validator and site survey.
- Share bounded first-person image capture and the camp repair guide with connected hosts.
- Stop rotating through containers after a stalled wet approach. Preserve any confirmed transfers and report how to resume from dry footing.

## 0.5.7-rc.160-preview.165

Melee chase hands gaze to the pathfinder. Automatic switches between similar targets require confirmation, lateral search uses directional keys, and retreat favors a continuing safe direction when routes score similarly.

## 0.5.7-rc.160-preview.164

Register durable camp locations with mc_map and inspect previously observed facilities and container contents with mc_bag. Scoped by server, native world, dimension, account and agent. Carried counts remain separate.

## 0.5.7-rc.160-preview.160

## 0.5.7-rc.160-preview.161

Conflicting targeted and bulk container withdrawals now point to `all` and retain the original item and source. A correction only gives an executable example when the caller supplied a valid quantity. Whole-container withdrawal remains available explicitly.

Nearby vocal performances share the native SVC microphone with priority replies and resumable frame offsets.

## 0.5.7-rc.160-preview.154

Model-authored Minecraft programs can use the Mindcraft world and skills namespaces with the active Mineflayer connection. Includes scoped observations, original call receipts, and cancellable actions. Consult mc_script api:"mindcraft".

## 0.5.7-rc.160-preview.153

Single supported Mineflayer calls on the script tool now accept `{native:{name:"lookAt",args:[point,true]}}` and dispatch to the connected body without starting a JavaScript worker. Named aliases use the same path. Script programs, cancellation, body leases and persisted request replay retain their existing contracts. The legacy inventory alias returns the slot summary. Use `{native:{name:"inventory.items",args:[]}}` for the item snapshots accepted by equip.

## 0.5.7-rc.160-preview.152

Native nearby SVC packets can be transcribed on the client using a server-profile ASR endpoint. Speaker identity comes from the authenticated packet and current player roster. Listening runs independently of the body queue.

## 0.5.7-rc.160-preview.151

Resolve supported Mineflayer-shaped tool calls before normal grant checks and replay. Native Simple Voice Chat accepts a per-server UDP port and waits for authentication before sending audio.

## 0.5.7-rc.160-preview.150

Resume the normal reconnect policy after all dial candidates fail before the protocol client receives a socket. Discard late results after a manual stop or a replacement connection.

## 0.5.7-rc.160-preview.149

Keep inventory facts and deltas independent of the host's tool names. Explicit SDK and MCP inventory reads retain their slot and page continuations.

## 0.5.7-rc.160-preview.148

Avoid replaying an in-flight approach when extending its itinerary. An unknown server query named mc_bag points to the native inventory read.

## 0.5.7-rc.160-preview.147

Choose an open throw with a verified retreat across supported crop rows and torches. Report why a retreat was blocked.

## 0.5.7-rc.160-preview.146

Exact crop harvest and state reads accept ordinary coordinate records. After dropping items, the sender uses the pickup-settlement window to step away on verified level ground and reports the observed movement.

## 0.5.7-rc.160-preview.145

Report a full optional goal board before validating a new plan. The rejection leaves existing projects intact and lets callers proceed with ordinary actions.

## 0.5.7-rc.160-preview.144

Add one-call, host-selected exploration to the Mineflayer action tool. Directional travel and fixed destinations use the ordinary native navigation queue and terminal receipts.

## 0.5.7-rc.160-preview.143

Resolve find target categories using the same registry as until, prefer visible reachable gathering targets and retain packet authors in the web viewer.

## 0.5.7-rc.160-preview.137

- List and read written or writable books from synced player slots, or page through a native opened book. Handle modern item components and legacy book NBT.
- Send compact opened-book metadata automatically. Read page bodies explicitly without issuing item use or submitting actions.

## 0.5.7-rc.160-preview.136

- Scope player escape commands and optional gameplay guides to the selected server profile. Read guides through the existing knowledge tool across SDK, MCP and World consumers.
- Remove plugin-specific command examples from common menu instructions.

## 0.5.7-rc.160-preview.135

Treat omitted explosion block offsets as unknown instead of throwing from the protocol event handler and resetting the connection.

## 0.5.7-rc.160-preview.134

Record connection-error stacks so protocol decode failures can be diagnosed without changing reconnect behavior.

## 0.5.7-rc.160-preview.133

Expose configured server/account/agent service scope in World request facts across native world changes and unavailable observations, without claiming authentication or body readiness. Keep spatial scope and native identity evidence unchanged.

## 0.5.7-rc.160-preview.132

Integrate mainline named server profiles, 1.21.11 connection recovery, rich-text surfaces and placement diagnostics with the verified navigation, receipt, storage and strict-login candidate. Export server selection through the public extension boundary.

## 0.5.7-rc.160-preview.131

Integrate deployed segmented navigation, protected-region evidence, native ranged weapons, paged query receipts, detached storage and checkpoint wakeups with mainline protocol support and stable companion commentary.

## Unreleased

Experimental Java 26.2 stack (protocol 776) with audited data parsing, still `officialSupportRecommended=false`. Native Simple Voice Chat client `mc_svc` (compat 20, off by default) with official receive layout, DNS voice hosts via public-DNS fallback, Authenticate/ConnectionCheck retries, and a `simpleVoiceChatGate` hook so server packs can hold voice until the right backend. Deeply nested chat components (TrChat) and CESU/MUTF-8 NBT strings decode correctly. Server-specific behaviour for 橘乡 lives in the optional pack `packages/agent-mc-world-packs/tangerinecology`, not in the core.

## 0.5.7-rc.160-preview.126

- Recheck queued checkpoint actions when the fire reflex returns movement control and finishes bucket recovery. Other active body holds continue to gate the queue.
- Show acknowledged actions waiting to start in the body activity HUD.

## 0.5.7-rc.160-preview.124

- Spatial site observations identify a measured slab or stair landing and supply a ready-to-submit exact navigation step. Unknown clearance yields a walking-only route probe.

## 0.5.7-rc.160-preview.123

- Use native arrow crossbows and throwable tridents in ranged combat, with ammunition and enchantment checks, confirmed loading and launch, and projectile-specific hit evidence on Java 1.21.1.
- Support explicit crossbow and trident selection for ranged combat while preserving melee selection and existing ordinary bow behavior.

## 0.5.7-rc.160-preview.122

Large successful server query results expose an exact, bounded first page to the model. Continue using the original request ID and returned offset. SDK data and the archived receipt retain the complete server observation.

## 0.5.7-rc.160-preview.120

Server extensions can claim rendered chat relays after login. The common system notice, command-feedback and mining-warning handlers skip claimed chat components. Each adapter owns relay delivery and identity evidence. Native player chat keeps its existing sender evidence.

## 0.5.7-rc.160-preview.115

Equipment and inventory lookups accept the qualified vanilla IDs returned by transfers. Qualified IDs match an exact inventory identity, including when checking armor already worn. Display names and category selectors remain available for ordinary queries.

## 0.5.7-rc.160-preview.114

Read a server query's original observation through `mc_query_receipt`. Event notices and pending queries supply its exact arguments. New queries expose only query and argument fields at the top level, and existing receipt-only callers remain compatible.

## 0.5.7-rc.160-preview.113

Open-container take and stow report quantities matched on both the container and carried sides. Partial transfers expose the amount still needed. A retained window reports provisional observations until close, and uncertain transfers point to a read instead of a repeat click. Item selectors keep the selected stack as their source. Missing scaffold materials link to the take guide.

## 0.5.7-rc.160-preview.112

Ambient sound investigations now yield to pending travel, building or supply goals after a short probe. Fresh evidence can reopen the search. Tunnel recovery reports available carried scaffold stock before suggesting another attempt.

## 0.5.7-rc.160-preview.111

Expose bounded, confirmed changes to carried inventory through world events, current facts and the existing read-only bag tool. Named reads return the current carried quantity independently of historical containers.

## 0.5.7-rc.160-preview.110

Server extensions can match an inventory transfer command to its system receipt. The next body step starts after the reported items appear in the player's inventory. An unconfirmed transfer reports the missing evidence and is never resubmitted automatically.

## 0.5.7-rc.160-preview.109

Game memory, waypoint notes, photography, the message inbox and isolated practice declare their scheduling requirements independently of write permissions. Reading navigation settings leaves the running path and persisted settings intact. Queued scouting preserves pending travel, held inputs and active scripts. A server command refusal leaves real containers, books and dialogs open.

## 0.5.7-rc.160-preview.108

Script validation identifies syntax-only checks. If a method calls an unavailable timer, the failure receipt points to the original run and the supported physics-tick wait. Directional look errors identify the appropriate control input. Footing placement distinguishes a missing attachment face from an attempted placement whose result is still unconfirmed.

## 0.5.7-rc.160-preview.107

Mob deaths can carry the server's final damage type, responsible entity and direct entity. Nearby observations and matching attack receipts retain those identities. Ordinary servers continue to report uncredited native deaths.

## 0.5.7-rc.160-preview.106

Collision rays report their world compass bearing alongside view-relative angles. Tunnel previews report footing along the proposed corridor and available scaffold materials. When a waypoint is occupied, navigation diagnostics point to nearby landing checks and optional excavation previews.

## 0.5.7-rc.160-preview.105

Exact bag reads include the carried inventory slot and the player-window slot for each stack. Filtered reads retain the total number of free carried slots.

## 0.5.7-rc.160-preview.104

The Java movement simulator uses collision-shape step heights from 1.21. Walking from a path block to level ground under a low ceiling can take a 1/16-block step. Idle movement records the attempted waypoint and delivers a single observation when consecutive walks from the same place make no progress.

## 0.5.7-rc.160-preview.103

The event stream distinguishes named HUD bars, stage changes, progress bands, countdown restarts, deadlines and removal. Localized countdown samples remain available in current facts. SDK readers can compare a particular bar against a task-specific deadline or request a strictly unread event tail.

## 0.5.7-rc.160-preview.102

Toss now reports a focused inventory lookup for unmatched selectors. It suggests a registry ID and pick only when the action would select one matching stack. Explicit unsupported slot selectors reject the entire batch before execution.

## 0.5.7-rc.160-preview.101

Action batches report the first invalid input in each of up to eight steps in the same structured and text receipt. Validation keeps dependency numbering, leaves the body queue untouched, and identifies any unchecked tail.

## 0.5.7-rc.160-preview.100

- Distinguish visible item drops from harvestable blocks in action contracts. Project current material budgets and expose a versioned resource-acquisition practice with independent outcomes.

## 0.5.7-rc.160-preview.99

- Validate trajectory reward pages against original outcomes before storing them. Scorers can identify the exact step, retain accepted pages and repair a draft created by an earlier release.

## 0.5.7-rc.160-preview.98

- Idle navigation checks its starting cell when sampling, reusing and starting a route. A supported shallow-water start can take a single verified step onto a dry bank.

## 0.5.7-rc.160-preview.97

- Exclude unloaded blocks during idle path searches and live replanning. A missing block position leaves the game connection and existing movement constraints intact.

## 0.5.7-rc.160-preview.95

- Preserve plugin menus opened by villager interaction, with bounded slot readback and explicit no-purchase evidence. Keep native trade indices distinct from plugin button slots.
- Clean up merchant listeners and cancelled new windows without closing unrelated pre-existing windows. Native quotation behavior is preserved.

## 0.5.7-rc.160-preview.94

- Preserve attempted action identity, targets and observed timestamps through native reports, continuation summaries and gameplay memory episodes. Read-only coverage is distinct from inventory or movement effects.
- Report native forced position changes without guessing an external initiator; retain typed before/after evidence.
- Label route probes as unexecuted plans. Sampling clocks do not renew progress budgets.

## 0.5.7-rc.160-preview.93

- Export bounded gameplay memory projections through the public context and client entry points. Preserve native task/combat effects, message authors, timestamps and source references; archive-only delivery does not erase terminal evidence. Keep transport, attributed speech, observed effects and goal completion distinct.

## 0.5.7-rc.160-preview.91

- Export the exact get/score/review input schemas used by the trajectory validators. Task-scoped consumers can expose real nested score fields instead of relying on prose beside an opaque input object. Help and execution share the same definitions; no game/model execution is added.

## 0.5.7-rc.160-preview.90

- Add completed multi-step trajectory evaluation, discounted returns, explicit score revisions/review and evidence-linked reuse. Preserve unknown outcomes, cancelled work, original terminals and net-change contradictions; never treat score adoption as verified learning.
- Export the host-neutral trajectory book and SDK/MCP capability; bound retrieval and page long evaluation output. No model or body loop in core.

## 0.5.7-rc.160-preview.87

- Expose model-organized, versioned scene guidance through the shared game-memory contract. Preserve source attribution, applicability and counterexamples; retrieve bounded task-local guidance without fixed spell routing, body actions or claims of verified learning.

## 0.5.7-rc.160-preview.86

- Deliver comparable operation evidence in direct World tool text as well as SDK/MCP replies; preserve native receipt identity and do not replay the body.

## 0.5.7-rc.160-preview.85

- Deliver bounded comparable native failure evidence in ordinary SDK/MCP action replies; supersede it after a comparable completion without replaying, vetoing or inventing rewards. Correct JitRL unknown-action estimates so a measured negative outcome can change a held-out choice. Keep unknown Q, readiness, original receipts and goal-success boundaries explicit.

## 0.5.7-rc.160-preview.84

- Add scoped JitRL candidate advice and exact-receipt feedback to the shared game notebook. Preserve null outcomes, full typed-choice probabilities and native physical inventory evidence. Ranking uses no model calls or automatic body/skill adoption.

## 0.5.7-rc.160-preview.83

- Match block protection replies, queries and navigation caches by native server level identity instead of the physics dimension type. Preserve exact-cell denials, legacy fallback and cross-world isolation without adding a permission-query requirement.

## 0.5.7-rc.160-preview.81

- Ensure tight decision-evidence pages advance through compact original references; explicitly reject envelopes that cannot fit even one reference (upstream PR #248).

## 0.5.7-rc.160-preview.80

- Bound the full serialized decision evidence envelope, including metadata, escaped text and omitted references. Add ordered pages and stable numeric references for recovering oversized originals without losing explicit omission boundaries.
- Add opt-in read-only native YSM diagnostics for the official NeoForge 2.6.5 client. Distinguish the 2.6.5 release from its normal 2.6.0 protocol, channel negotiation and actual model catalogue; do not send a handshake or substitute server model state.

## 0.5.7-rc.160-preview.79

- Detour boats around small banks on loaded water, checking the swept hull and rider clearance before every tick. Keep bounded search, cancellation, server correction and explicit blocked receipts; no automatic dismount.

## 0.5.7-rc.160-preview.78

- Preserve the selected view for boat item use without coordinates; do not retarget a solid block behind water. Separate calculated aim from unknown server hit and verify inventory plus new entity identity.

## 0.5.7-rc.160-preview.77

- Handle native vehicle removal on the Bot event emitter and clear passenger attachment; resume walking after confirmed dismount without requiring an extra teleport packet. Preserve missing-position boundaries across login, death, respawn and configuration.
- Report exact boat-recovery prerequisites rather than implying that any failure means a passenger is aboard; recheck grounding after the awaited look before attacking an empty boat.

## 0.5.7-rc.160-preview.76

- Preserve directional-search origin and completed legs across combat suspension; never count interrupting motion as a complete searched corridor.
- Avoid immediate reverse search steps to recently checked origins for the same clue; scope and expire observed local search history.

## 0.5.7-rc.160-preview.75

- Release combat retreat ownership after observed surface breathing and sustained threat clearance; retain submerged/unknown breathing and recent-hit protection. Report surface escape separately from landing.

## 0.5.7-rc.160-preview.74

- Keep the sampled idle route through synchronous selection instead of randomly resampling and rejecting it. Existing body, threat, terrain and cancellation checks remain active.

## 0.5.7-rc.160-preview.73

- Idle movement can select a nearby reachable destination, follow existing routes around obstacles and step up, with bounded search/range/duration and cancellation before a new body owner. Preserve the same body queue, collision constraints, dry ground and live threat checks. Public idle decision exports support independent hosts; no model calls or game-specific script.

## 0.5.7-rc.160-preview.72

- Confirm server inventory and cancellation before automatic crafting/smelting workstation placement; do not place with an optimistic or rejected hand swap.

## 0.5.7-rc.160-preview.71

- Classify built-in routine reads separately from execution; a failed versioned-library read with a matching built-in routine provides its exact discovery entry without dispatching it.
- Keep the sustained-water notice interval across brief head submersion; only offer the choice while breathing at the surface.
- Add explicit script queue handoff through `mc.do(steps,{queue})`; `boat_trip` applies it once, then waits for native step acknowledgements. Default append remains unchanged; unsupported native Java overrides fail before dispatch.

## 0.5.7-rc.160-preview.70

- Reconsider transport during measured surface-water journeys; retain destination and expose the complete boat_trip routine without forcing an action.
- Allow an owned meal checkpoint at a verified breathing surface, hold bounded buoyancy, and resume the original navigation after cleanup. Preserve underwater, combat, inventory and cancellation boundaries.

## 0.5.7-rc.160-preview.69

- Keep bounded last-seen hostile clues for 30 seconds across decision latency; retire confirmed deaths without treating entity removal as death or following hidden motion.
- Hand occluded combat contacts back as `lost-sight`, preserving low-health retreat and suspended-task recovery. Partial cover uses actual eye height and multiple body sight rays.
- Offer checked perpendicular search steps around cover, preferring observed contacts to ambient sounds. Native 1.21.1 ray/physics replay covers reacquisition without through-wall attacks.

## 0.5.7-rc.160-preview.68

- Retry undelivered combat attention on a fresh matching battlefield and suppress further shadow rankings only after the host acknowledges delivery.

## 0.5.7-rc.160-preview.67

- Allow opted-in autonomous idle strolling through the existing interruptible body lease. Balance movement against glance variants, vary local directions, bound consecutive strolls around an idle anchor, and suppress movement around hazards, hostiles and active body scripts.

## 0.5.7-rc.160-preview.66

- Expose observed offhand defense separately from backpack ownership; confirm and explain explicit shield replacement without forcing equipment choices.

## 0.5.7-rc.160-preview.65

- Separate physical fire contact from planner clearance. Validate explicit ranged spacing against the current local corridor; blocked retreat can still fire a verified shot. Clarify that a local combat clear does not complete a server room.

## 0.5.7-rc.160-preview.64

- Preserve combat ownership when fire has no executable escape; revalidate bounded search, unfinished-room intent and current armor/spare facts.

## 0.5.7-rc.160-preview.63

- Let explicit equipment transactions finish during low-health combat; retain native confirmation, cancellation and environmental rescue priority. Report authored candidate exclusions without adding or forcing attacks.

## 0.5.7-rc.160-preview.62

- Support bounded, read-only Numen battlefield snapshots and opt-in task-owner feedback for repeated ambiguous shadow rankings. Preserve native target references and the existing body controller.

## 0.5.7-rc.160-preview.61

- Bound accepted tactical event views for execution workers; retain source hashes and action/terminal distinction. Integrate native NeoForge login/appearance helpers and explicit per-account retryable service-unavailable disconnect markers.

## 0.5.7-rc.160-preview.60

- Clarify equipped engage versus observation-only track in fast combat requests. Preserve authored tactics but make live body ownership authoritative.
- Escalate a repeated idle ambiguous ranking once per unchanged encounter to the task owner with decision/scene/version evidence. Include actual non-execution in subsequent requests; retain selection thresholds and all action validation.
- Export typed host-decision feedback for ordinary World streams and active execution inboxes.

## 0.5.7-rc.160-preview.59

- Keep learning admission predicates in the parent tool table, alongside read-only predicates, instead of passing functions through the engine initialization IPC. Verify the actual combat tool and learning admission through a real SDK/MCP child lifecycle.

## 0.5.7-rc.160-preview.58

- Read current health, food, position and active work for Numen bodies that expose sampled facts. Keep the full inbox and native guide behind their existing explicit reads.

## 0.5.7-rc.160-preview.57

- Add collision-checked, costed fire crossings; release failed reflex ownership; expose bounded combat program probes/history and current identity observations.

## 0.5.7-rc.160-preview.56

- Prefer a received custom display name in visible entity observations while retaining the raw protocol type, UUID and executable target. No global mob rename, name-derived allegiance or hidden-name disclosure.
- Carry the same label through attention, proximity, SDK observations and the compact fast-decision request. A mod entity projected as a vanilla mob can be described by its actual received name without changing physics or targeting.
- Verify modern and legacy metadata, plain vanilla entities, arbitrary name tags, occlusion and server-attested companions. These checks do not attest an unprovided original mod type.

## 0.5.7-rc.160-preview.54

- Preserve a server-confirmed vehicle attachment when a later position or delayed respawn packet arrives; keep walking physics disabled while mounted. Treat passenger packets as full snapshots, including empty dismounts, without duplicate mount events.
- Include the current vehicle and bounded visible boats in travel facts, separately from carried boats and crafting supplies. Visible boats still require ownership and seat checks.
- Explain that replacing the pending queue leaves the active task running and identify the explicit immediate-preemption entry. Accept exact `minecraft:` food identifiers consistently in preflight and execution.
- Verify mounted physics in real deep water, both packet orders, modern and legacy passenger snapshots, actual food consumption, and queue preemption. These regressions do not certify a live completed boat journey.

## 0.5.7-rc.160-preview.52

- Include bounded, freshly synchronized boat material counts and carried workbenches in water-travel facts. Keep unknown stock distinct from absent stock and recipe readiness, and expose focused inventory/recipe/driving help without starting a body action.

## 0.5.7-rc.160-preview.51

- Report all independent entity/item goal-probe errors together; reject display names used as registry IDs. Preserve measured game voice duration failures and safe recovery without resending text or audio.

## 0.5.7-rc.160-preview.50

- Include a compact, current water-travel choice in the native body-owner facts during travel or water contact. Carry over the observed boat availability and point to recipe, placement, and driving help on demand.

## 0.5.7-rc.160-preview.45

- Report unchanged-scene placement retries suppressed by the local cache as `placement-retry-cached`, with no new packet sent and the original recovery conditions. Preserve cell iteration, cancellation, cache lifetime and actual placement behavior.
- Retain the current query-context and portal-entry fixes alongside the latest main-branch companion travel changes.

## 0.5.7-rc.160-preview.44

- Preserve block collision metadata in optimized path searches so explicitly selected Nether portals remain enterable. Task-scoped portal permission no longer mutates the shared search cache.
- Exercise portal entry, shallow water, raised sills, goal ownership, cancellation and measured dimension changes with the production pathfinder optimization enabled.

## 0.5.7-rc.160-preview.43

- Route into the selected Nether portal through actual collision and support checks, including raised sills; scope portal-entry permission to the owned route and restore it on cancellation or failure.
- Require measured dimension change for transit success and preserve that evidence when the old navigation is revoked by the transition. Explain the transit contract when an ordinary goto explicitly targets an observed portal block.

## 0.5.7-rc.160-preview.41

- Preserve complete configured routes after preferred walking preflight rejection, while retaining explicit walk-only and active no-dig leases.
- Report exact carried food IDs for recovery from localized selectors, and resolve registered vanilla resource IDs in gathering and block/entity matching.

## 0.5.7-rc.160-preview.40

- Add explicit precise ground polylines, segment posture, declared avoid cells/blocks, dynamic geometry checks and actual waypoint receipts through the shared action/script contract.
- Keep invisible, unloaded and omitted dense voxel counts distinct in current read feedback.

## 0.5.7-rc.160-preview.38

- Validate short grounded recovery and idle movement against the actual swept player volume and loaded collision shapes, instead of rejecting an entire cell beside a fence or open mechanism. Retain continuous dry support, hazard and unknown-geometry checks, stopping margin, cancellation and control ownership.

## 0.5.7-rc.160-preview.37

- Retain real cooldown refusals in the bounded server feedback facts; share scaffold eligibility and effective movement policy.

## 0.5.7-rc.160-preview.36

- Unify scaffold material assessment across policy, native navigation and placement. Report unsupported configured materials separately from explicit disable, preserve authorized material selection, expose effective movement policy to journey consumers and export the shared assessment.

## 0.5.7-rc.160-preview.35

- Wait for the current native landing/physics epoch before starting environment or damage reflexes. Positive respawn health alone no longer turns stale fire/water cells into a new rescue and body-queue hold; normal rescue resumes after fresh position and physics evidence.
- Apply the same landing boundary to explicit spatial observations, so a tool cannot return an old-location frame while the current snapshot says the body is unverified.
- Add on-demand `mc_bag {detail:"slots", item?}` for exact self inventory window slots, stack counts, names, durability and enchantments. Read the original player window without moving items or running scripts; distinguish unsynchronized inventory, container slots, equipment and the hotbar. Keep summary reads compact and refresh slot-sensitive reads even when aggregate counts have not changed.

## 0.5.7-rc.160-preview.34

- Keep bounded native failure, observed-effect and spatial-coverage evidence in explicit queue reads; export a reusable compact execution summary. Export pure checkpoint content evidence for hosts: compare matched query payloads and spatial revisions without transport-clock/ID churn, preserve domain facts, and distinguish pending or entirely unknown observations from new content. Novel content is not verified goal progress.

## 0.5.7-rc.160-preview.33

- Return fast matched read-only server replies in the original World tool invocation, with a bounded 350 ms observation window. Preserve synchronous SDK calls, pending IDs, provenance, timeout/cancellation and concurrent body actions; never resend queries.

## 0.5.7-rc.160-preview.32

- Diagnose the requested exact feet/head cells independently of open neighbours. Report measured full-cube obstruction before a futile navigation wait when no complete route exists; preserve unknown/partial shapes and explicit terrain-editing routes.

## 0.5.7-rc.160-preview.31

- Preserve complete short system/plugin notices in requested message results, including confirmation identifiers; keep resident indexes and long-message previews compact.

## 0.5.7-rc.160-preview.30

- Retry a briefly locked atomic request-receipt replacement within 75 ms. Never re-execute the tool, delete the prior pending record, or hide a persistent storage fault.
- Declare selectable current-fact partitions independently of optional or disconnected observations. Absent values remain unknown; no previous body state is restored and no empty data enters the factual context.
- Add explicit absolute orientation to short control steps, using the spatial observation coordinate frame. Relative turns remain the default; collision, body ownership, cancellation and measured movement receipts are unchanged.

## 0.5.7-rc.160-preview.29

- Keep server-attested role and verified ownership beside personal names in compact observations and nearby tracking. Display names and protocol targets remain unchanged; a name alone does not establish identity, friendliness, ownership or life state.
- Classify structured server failures by their result fields, before preview truncation. Skill restrictions, historical failures and nullable error fields in successful state/help replies no longer populate the recurring error ledger. Original server events remain available.

## 0.5.7-rc.160-preview.28

- Pair authored game speech with attested nearby text, sent while audio is synthesized. Preserve a shared request ID, durable text/audio outcomes and existing chat delivery events; never replay unknown sends or fall back to global/private chat. Uploaded audio may carry an explicit authored caption.
- Preserve body-action waits and native system evidence when sending ordinary conversation. Upload audio in bounded 64 KiB bursts, yielding for cancellation and connection events instead of sleeping after every 16 KiB packet. Record synthesis/upload/server-state timestamps separately from actual hearing.
- Prefer server-attested personal names over decorated protocol names in compact entity observations; retain raw identity, ownership and entity types.

## 0.5.7-rc.160-preview.27

- Carry UUID-correlated server entity identity through snapshots, proximity and death events, attention, find results, and public SDK observations. Keep raw protocol types and targeting unchanged; never infer ownership from custom names or rename a player from an NPC identity.
- Scope identity resolvers to a single connection, including read-only observation facades. Preserve explicit occlusion and use entity-tracking provenance instead of invented sounds for nearby non-hostile entities.

## 0.5.7-rc.160-preview.26 (unpublished candidate)

- Recheck native offered combat steps after isolated program evaluation. If terrain changed, reject this frame's steps with `programDeferred: scene-changed` and evaluate again on the next fresh frame without disabling the authored program. Invalid authored geometry, actual program failures and execution-time safety checks remain unchanged in Mineflayer and Java.
- Expose the distinction between host-choice programs and automatic spell rules in the tactic readout. Mana conservation must change the relevant automatic rule; candidate order alone cannot prove a change in automatic casts.

## 0.5.7-rc.160-preview.24 (unpublished candidate)

- Keep concurrent battlefield reads from disabling an Agent-authored combat program. Contended readers retain fresh default candidates and report `programDeferred`, without borrowing another frame's policy or masking real failures.
- Measure multipart query limits in UTF-8 bytes so Chinese replies cannot exceed the bounded aggregate or final envelope.
- Integrate reviewed supervisor context, named NPC observations, weapon capabilities and multipart server queries with the Numen body adapter. Keep host-authored actions and original receipts authoritative.
- Confirm actual enchanting results before reporting success; provide exact failed-skill usage and preserve partial query evidence without automatic retries.

- Add source-authored supervisor event views through `agent-mc-world/context`. Accepted tactical choices expose a bounded summary linked to the exact original payload; missing or mismatched views retain full evidence. Rejected choices and unknown outcomes stay complete.
- Declare tool-help targets through an optional `helpFor` capability so host supervisors can route execution-contract discovery to task workers without copying or guessing tool names. SDK/MCP execution and original event delivery remain unchanged.
- Preserve protocol-observed custom names and UUIDs for named non-animal entities in visual facts and interaction receipts, without changing their target type or inferring ownership.
- Deliver named neutral and owned-pet deaths with structured identity and an appropriate wake-up trigger; ordinary combat-target receipts retain their existing ownership and notification behavior.
- Stop treating NPC button interfaces carried by generic chest packets as evidence of an accessible inventory. Keep verified vanilla container-entity readouts separate from unknown interaction menus.

## 0.5.7-rc.160-preview.18 (unpublished candidate)

- Expose argument-specific SDK/MCP call capability inspection using the original schema and canonical predicates; inspection does not execute, acquire the body or authorize a later call.
- Preserve typed work identities, revisions and native world observations through SDK facts. Match work references through the same public resolver for MCP consumers; disconnected/stale/conflicting observations never close host tasks automatically.

## 0.5.7-rc.160-preview.17 (unpublished candidate)

- Reconstruct coordinate-dependent dripstone and bamboo collision shapes using the same calculation as the live body. Validate recorded shapes at their original positions, including external terrain updates; reject forged or relocated geometry.

## 0.5.7-rc.160-preview.16 (unpublished candidate)

- Separate offline method validation from live execution, preserving native body ownership and original pending calls during background learning.
- Expose explicit background-learning capability branches for immutable method edits and Harness² practice; preserve live execution and adoption evidence boundaries.
- Capture scoped immutable local scenes through the script discovery entry and reconstruct Java 1.21.1 collision practice with original pose, velocity, verified block states and external terrain events. Unknown cells stop trials; renamed identical captures are not independent holdouts. Combat, oxygen and server plugin effects remain unsupported.
- Bind Harness² admission and terminal notifications to one execution identity for asynchronous waiting, and allow explicit recorded training/holdout selection.

## 0.5.7-rc.160-preview.15 (unpublished candidate)

- Honor Agent-authored combat observation radii beyond 16 blocks end to end; do not invent upper bounds for RPG mana or observed enemy-count predicates. Spell availability, body ownership, actual tracked entities and cooldown checks remain authoritative.
- Return the exact invalid rule field and condition, preserving the previous tactic when a revision is rejected.

## 0.5.7-rc.160-preview.14 (unpublished candidate)

- Explicit host-selected engagement can approach visible targets within 32 blocks without expanding passive automatic engagement. Preserve the selected target while approaching, weapon checks and scene cancellation.
- Offer a cancellable two-to-three-block idle stroll through the existing decision/body controller on verified flat ground. Do not offer it during work, interaction or nearby hostile presence; recheck danger and ground during movement.
- Publish current body phase with stable elapsed time and expiring freshness to public viewers independently of model activity. These display records neither add prompt context nor report task completion.

## 0.5.7-rc.160-preview.13 (unpublished candidate)

- Require actual fire/lava contact before environment rescue takes the body away from combat; residual burning near an unrelated hazard no longer repeatedly cancels combat or eating.
- Expose independent retaliation and navigation jump policy through the existing SDK/MCP policy tool. Default to full, level one-cell gap jumps, with explicit off/native alternatives and unchanged collision/landing guards.
- Label biome telemetry as terrain classification, not an asserted named venue or movement.
- Includes preview.12 ranged target ownership, acquisition and decision-label fixes.

## 0.5.7-rc.160-preview.11 (unpublished candidate)

- Return a bounded first page from oversized solid-box probes instead of discarding the entire observation. Partial receipts keep real matches, unknown cells, exact unread regions and explicit absolute-coordinate follow-up calls; no automatic continuation or relaxed write limits.
- Include upstream activity attribution contracts; attribution alone remains separate from versioned completion evidence.

## 0.5.7-rc.160-preview.9 (unpublished candidate)

- Select an existing workstation with a confirmed walking route before trying closer stations behind floors or walls. Use the same interaction reach for route probes and execution, preserving unknown routes, cancellation, native inventory confirmation and movement ownership.
- Use workstations already within interaction reach without demanding an unnecessary two-block landing. Keep route planning bounded and restore movement settings after each attempt.

## 0.5.7-rc.160-preview.8 (unpublished candidate)

- Separate pre-authentication proxy health from genuine game death recovery so login zero-health packets do not hide a synchronized inventory.

## 0.5.7-rc.160-preview.7 (unpublished candidate)

- Correct Java 1.21.1 inline armor trim and food component layouts so a single customized item cannot shift every following inventory slot. Preserve protocol-specific 1.20.6, 1.21.3 and 1.21.4 compatibility.
- Surface complete player-inventory packet decode failures separately from initial synchronization. Reject partially consumed inventory packets, retain old data as unconfirmed, and recover only on a new complete player snapshot. Do not reconnect, replay inventory mutations or infer empty slots.

## 0.5.7-rc.160-preview.6

- Keep executable per-call read predicates in the parent process and send only serializable extension descriptors to the engine child. Exercise the real child channel through SDK/MCP.

## 0.5.7-rc.160-preview.5 (unpublished candidate)

- Expose strict per-call read classification for combat tactic, battlefield, decision and report queries across SDK, IPC and Java clients. Mixed read/update requests remain mutations; hosts can permit evidence collection alongside a body-owning worker without granting tactic writes.
- Accept finite absolute RPG health thresholds above 20, including fractional values, in tactic validation, persisted settings and rule schemas. Availability, mana, cooldown and body ownership checks remain unchanged.

## 0.5.7-rc.160-preview.4 (unpublished candidate)

- Preserve death episode identity, ledger count and independently timestamped recovery health while spatial readiness is unavailable. Distinguish an authenticated connection from missing respawn position; never promote health alone to a valid landing.
- Log native body boundary, first position and first physics transitions without per-frame noise, to support protocol diagnosis. This does not fabricate missing packets or force a reconnect.

## 0.5.7-rc.160-preview.3

- Project inventory organization previews into compact slot/count/variant views. Keep exact NBT/component identities for execution preconditions and conservation checks, rather than repeating them in model-facing results. Export the preview through SDK and extension contracts.
- Retain the Java 1.21.1 codec and earlier navigation repairs from the preceding candidate. Not yet loaded or published.

## 0.5.7-rc.160-preview.2 (unpublished candidate)

- Restrict the obsolete food-component workaround to Java 1.20.5/1.20.6. Preserve the real 1.21.1 usingConvertsTo field so native inventory packets containing custom food do not lose their following component/slot boundaries. Verify through the real protocol decoder and Mineflayer inventory plugin.
- Apply the potion custom-name workaround only to the known affected versions, preserving newer wire fields.

## 0.5.7-rc.160-preview.1 (unpublished candidate)

- Delay first World activation until both authentication and configuration transport readiness hold. A proxy can confirm authentication before the backend's first PLAY position; retry activation after that native position so the World sees its connected bot and installs query, perception and body lifecycle listeners exactly once.

## 0.5.7-rc.157-preview.1 (unpublished candidate)

- Keep the native map identity in sites, rays and voxel receipts, including the compact readout prefix. Distinguish equal coordinates in different maps sharing the same dimension type; missing map identities remain unknown.

## 0.5.7-rc.153

- Pin Zod 4.6.6 to include the oversized-collection validation memory fix (GHSA-mrhx-c7xc-m3w5).

- Publish validated physical readiness, durable state recovery, nutrition and journey review, current rejected-command advice, and optional host-owned visual decision contracts.
- Preserve host-owned personas, credentials, goals, memory and optional server integration; source publication does not reload existing clients.

# Changelog

## 0.5.7-rc.155-preview.1 (unpublished candidate)

- Invalidate current body/spatial facts while native landing or physics evidence is missing. Request facts and deferred snapshots retain goals and historical terminals, but do not expose the old location, equipment, surroundings or decision candidates as current readings.
- Suppress proximity and gesture observations based on that stale body; resume ordinary reads after a real server landing and native physics tick. Preserve transport/chat and the no-automatic-replay policy.

## 0.5.7-rc.154 (unpublished candidate)

- Expose the connected crafting experiment as an explicit host-model entry, reusing SDK/MCP, dedicated clients, original executor and MethodLibrary; keep the scripted verifier separate.
- Supply bounded original action rejection feedback with training inventory/health evidence. Require failed training evidence in real-mode model inputs, preserve source revision and independent holdouts, audit model attempts/known tokens and report measured work without inventing a monetary charge.
- Add no-connection preflight and cancellation/failure evidence. No live profile, method adoption, npm publication or real-model/server success claim.

## 0.5.7-rc.148

- Wire the existing Harness² practice service into the core SDK/MCP tool catalogue, request facts, completion events, console monitor and disconnect/reconnect lifecycle. Hosts explicitly supply the model, worker and isolated execution port; unconfigured help reports unavailable without starting anything.
- Add `createClientMethodPractice`: execute through a dedicated connected client's existing `mc_script` and canonical MethodLibrary, independently read complete inventories, retain original UUIDs/call evidence, and fence unresolved trials across restart. No copied game executor or automatic adoption.
- Include an explicit two-vanilla-server integration verifier covering actual crafting, independent holdouts, MCP discovery/start/result/cancel and service reconstruction. Real-model quality and production deployment remain separate acceptance steps.

## 0.5.7-rc.147

- Use the same interaction-reach approach for coordinate-targeted withdrawals, pinned furnaces and brewing stands, and enchanting tables as ordinary container activation. A container already within reach no longer requires an unnecessary two-block landing. Preserve cancellation, native window admission, item transfer accounting and post-operation confirmation.

## 0.5.7-rc.146

- Distinguish a no-progress route with no native movement or motor commands from a collision while walking. End the stalled owned route with planning evidence rather than running an irrelevant unwedge or claiming the player/server is frozen. Retain actual movement/work stalls, deadline, cancellation and unknown readings.

## 0.5.7-rc.145

- Continue surface-only swim routes without demanding an unrelated full-oxygen refill at every waypoint. Confirm a refill before the next submerged leg and maintain bounded surface input while waiting; preserve unknown oxygen, cancellation and incomplete results.
- Keep water-travel discovery visible while the feet remain in water and the head is breathing. Report head submersion separately and expose the existing continuous `swim` action alongside short controls and agent-authored programs.

## 0.5.7-rc.144

- Use the existing four-block interaction reach throughout a block-approach route, rather than requiring a second two-block arrival goal after the route starts. Keep cancellation, native hand preparation and effect verification unchanged; prevent needless approach failures at chests and ledges.
- Retain countdown ticks in live HUD facts while publishing status-bar stage changes and progress bands. Preserve objective counts, coordinates, appearance/removal and boss damage signals instead of flooding language-model event history every second.

## 0.5.7-rc.143

- Support an explicit host-owned MCP turn boundary. Enforce the same operation subset in execution, discovery and environment text; retain standalone caller-owned turns and the host SDK lifecycle.

## 0.5.7-rc.142

- Expose a pure conservative partition for independent body suffixes behind leading social speech. Preserve explicit queue order, cross-step dependencies, commands and native admission.
- Include the existing parameter error path, expected field and validated example in text receipts, so text-only host projections retain the correction without loading every skill contract.

## 0.5.7-rc.141

- Include the public server-tool and equipment source entries already declared
  by the canonical build receipt in npm archives.
- Verify every declared source input in installed-package checks, so a working
  runtime cannot conceal an incomplete source inventory. Runtime behavior is
  unchanged from rc.140.

## 0.5.7-rc.140

- Expose the existing verified food-risk reference through public SDK/extension exports and live backpack, food-reserve and low-health facts.
- Keep concrete explicit-meal preflight cautions even without safe alternatives. Retain requested items, soft warnings and actual post-consumption effects; do not add a blanket risky-food prohibition.
- Share the routine risk catalogue with familiar-action recognition and retain safe raw food and the existing emergency fallback.
- Integrate the latest upstream explicit no-action decision-review contracts without removing the deployed rc.139 capability line.

## 0.5.7-rc.131

Keep the existing server/account/agent binding for optional memory-service workflows across native map changes. Local spatial notes retain their separate native-map namespaces and captures include native world identity. Preserve ownership rejection and pending-correction checks; do not rebind or rewrite existing memory ledgers.

## 0.5.7-rc.130

Keep durable goal intentions scoped to server/account/agent across native map changes; map-specific runtime proof is re-read. Preserve the original checkpoint namespace instead of silently replacing it when upgrading world identity isolation.

Add optional nearby voice through the existing authenticated connection, canonical standalone/SDK helper, native-world/authentication gating, same-ID recovery and separate game/livestream outputs. Reuse one audio artifact and preserve current voice/provider in the presentation extension. Retain real UUID/utterance provenance in a separate nearby-voice inbox channel. Include the latest upstream native-world isolation and the previously prepared reliability fixes.
## 0.5.7-rc.139

- Integrate main and the deployed rc.137 client capability line without changing server code.
- Preserve proximity voice, chat audience evidence and memory-service identity alongside main's plan, command and measured-motion review.
- Publish configured read-only query IDs and structured argument discovery from the same protocol definitions used to dispatch commands.
## 0.5.7-rc.160-preview.20 (unpublished candidate)

- Separate a desired heal/low-health observation from actual exclusive survival body ownership. Fast withdrawal stays available while healing is cooling down; native engagement health gates remain enforced.
- Feed real sound bearings and expiring last-seen hostile locations into fast decisions. Optional checked short search steps reuse the existing executor and never attack an occluded entity or follow its hidden live coordinates.
- Share full-report receipts, revision/idempotence review inspection and native execution wait reduction through public contracts, SDK and MCP. Preserve host stage checks and scheduling; caller-supplied evidence never becomes verified game completion.
- Native terminal receipts dominate admission callbacks regardless of arrival order; isolate waits by exact world/kind/id and host lifetime, preserving ambiguity and unknown effects.
- Include the independent speech/body capability from preview.19; voice keeps its existing queue and request identity without taking a movement worker's body lease.
## 0.5.7-rc.160-preview.53

- Treat server-confirmed mounting separately from death or world changes. Retain the verified position epoch while Mineflayer suspends walking physics, including reconnect packet ordering, without trusting stale vehicle pointers.
- Add the optional `boat_trip` script for observed placement, exact-entity mounting, bounded waypoints, checked shore landing and verified empty-boat recovery. Preserve cancellation, single-body ownership and partial results.
- Keep current water-travel choices ahead of large terrain details in route decisions; expose the new script and recovery contract through the shared SDK/MCP help.
## 0.5.7-rc.160-preview.86

- Deliver comparable operation evidence in direct World tool text as well as SDK/MCP replies; preserve native receipt identity and do not replay the body.
