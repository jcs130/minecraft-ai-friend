# Agent MC Autonomy

The Numen hosting source candidate accepts an explicitly advertised `mc_numen`
body through the existing controller and injected bridge. It uses the actual
native tool catalog and observation instead of inventing a Mineflayer queue.
Disconnecting a remote body retains pending work when the core reports
`disconnectStopsBody=false`; cancellation still needs a server receipt. This
does not add another decision loop or activate any hosted role automatically.
See the [hosting integration](../../paper/integrations/numen-hosting/README.md).

Version 0.2.153 consumes canonical core call-capability inspection and versioned
work resolution through the existing MCP bridge. `inspect_call` never dispatches
the inspected operation; legacy cores remain explicitly unknown. `resolve_work`
uses the core's scoped occurrence/revision matching and never adopts a host goal
completion. Current work states reach strategic review with bounded context and
complete original evidence paging. See the core's `SHARED_HOST_CAPABILITIES.md`.
The personality/model and single body controller remain unchanged; this does not
start a new worker loop or enable background learning automatically.

Version 0.2.137 exposes `derive_control_motion` and `control_motion_view` for
known, contiguous multi-step native controls. The `agent-mc-control-motion/v1`
record preserves start/end positions and measured net displacement in planner,
status and strategic-review views. Intermediate jumping can end at the origin;
without other observed stock/window effects that terminal no longer retires an
earlier native failure. Intentional round trips remain valid, no tool is blocked
or replayed, and unknown/discontinuous/mixed evidence is not called zero motion.
Current live observations still invalidate reads normally. This does not certify
route progress, all server effects, or improvement after deployment.

Version 0.2.136 keeps failed-plan recovery stable across transient native window
IDs. Reopening the same menu does not reset the measured failure count. Original
IDs and changed-window evidence stay in the dated receipts; menu type, target,
inventory, position, scope, death and expiry checks remain. This addresses a
failed interaction, not an instruction to choose a particular next action or
a claim that a game goal completed. Host loading and real gameplay require
separate verification.

Version 0.2.135 consumes canonical core rc.145. Surface routes continue without
waiting for an unrelated full-oxygen refill, while the next submerged leg still
requires confirmed breathing. Water discovery distinguishes feet contact from
head submersion and exposes the existing continuous swim action. The fixed
archive and complete source/build/type receipts are checked independently of
the host; existing goals, model selection and personal memory are unchanged.

Version 0.2.133 retains bounded review evidence when the native executor repeatedly
marks the same public-chat-only plan as `noop`. `ChatNoopReview` is a public Python
export; the controller passes its `chat_noop_review` through full, compact and
strategic outcome views. Two distinct original terminals are required. The
16-entry, 120-second ledger records hashes and native references, without storing
another copy of dialogue. Missing physical effects remain unknown; a new message
or objective completion is never inferred. This evidence does not block calls,
cancel native work or replay plans. Scope/death/run changes, expiry and a matching
successful chat retire an episode. Commands and mixed physical plans are excluded.
Offline checks verify delivery of the review, not improved live behavior.

Version 0.2.129 adds an explicit offline operator profile for a confirmed clean
disconnect whose cancelled event waiter left a restart fence. It verifies the
current native tool index, returned requests and archived terminal effects,
then records an immutable acknowledgement through the existing CAS recovery
contract. Missing or unknown action effects still refuse recovery. It does not
start a body, replay work, change planner policy or certify a game goal.

Version 0.2.128 consumes independently built core rc.130, retaining raw player
packet identity, bounded server chat decoration and non-waking own echoes.
World identity and position/container memory isolation from rc.129 are included.
Canonical archive, source, lock and build hashes stay pinned. Planner, model,
persona and standing-goal policy remain unchanged; loading and real cooperation
require separate native evidence.

Version 0.2.127 consumes current sparse visible-surface observations regardless
of JSON property order. Bounded previews and retained native outcomes preserve
the producer's scan/unknown/continuation fields, absolute sample coordinates and
original receipt references. An exhausted scan is distinct from complete world
knowledge. Native turn ownership and the pinned core rc.128 are unchanged;
offline consumption checks do not establish improved live navigation.

Version 0.2.126 consumes the independently built engine-only core rc.128. Attack
receipts distinguish an observed target death from an unverified own kill, and
preserve released arrows across the death-event race. Explicit entity targeting
and bounded message continuity remain. The exact source, archive, companion lock
and build hashes stay pinned. Planner policy, identity, goals and personal memory
are unchanged; updating source does not reload an active player.

Version 0.2.124 also yields already-satisfied native plans and unchanged saved
death lessons at the normal decision cadence, without a whole-planner delay or
incrementing the plain-reply inactivity counter. The exact native receipt stays
in history; neither result proves new movement, learning or goal completion.
Real provider retries and the configured idle cadence for plain replies remain.

Version 0.2.123 removes whole-planner exponential waits for rejected operations
and malformed tool calls. Exact invalid calls remain fenced; corrected arguments,
help and other operations continue at normal decision cadence. Native validation,
pending/unknown work, stop and provider outage deadlines remain authoritative.
See [call correction scheduling](docs/call-correction.md). The body remains pinned
to independently built core rc.124.

Version 0.2.122 adds measured failed-open recovery, including skipped dependent
withdrawals and explicit interaction faces. Version 0.2.121 pins independently built core rc.124. Explicitly included
shortcut sorting can use cursor-free exchanges while retaining native per-click
confirmation. MCP results match JSON wire semantics. Existing carried items and
unknown actions are not silently cleared; the planner and personal-memory ports
remain unchanged.

Version 0.2.120 uses a valid producer-owned `stateRevision` when comparing
admission/read-reuse state. A sample clock alone no longer invalidates a dated
answer when the producer explicitly declares unchanged semantic state. Facts
without this optional contract, or with malformed metadata, still compare full
text. Raw dated facts remain in model context and archives; scope, expiry,
pending work and unknown-dispatch safeguards are unchanged. This does not prove
a prior answer remains current or that a game goal has succeeded.

Version 0.2.119 retains current native RPG state and observed combat capabilities
ahead of optional bulk world detail in compact decision requests. These remain
dated observations, not permission to use a skill or verified progression; the
existing archive handles and context budget still apply.

Planner-facing protocol schemas, progressive help and validation corrections share the same runtime ownership projection. The planner can read `task`, `facts`, `archive` and `archive_runs`; turn boundaries and barrier acknowledgement remain with the coordinator. A backend's broader transport manual must not reintroduce hidden control operations. Other progressive tool help continues to use the native shared contract. This lookup needs no model or game action.

Version 0.2.116 retains the core's typed repeat-attempt metadata in planner
outcomes and compact strategic reviews, including completed tasks whose compared
readings stayed unchanged. Long receipts and later observations cannot silently
erase these historical samples. Completion still does not verify a goal;
unknown/changed samples retain their original meaning and authorize no replay.

Version 0.2.115 rejects invalid `mc_original` pagination before opening the
dispatch uncertainty journal. The planner receives a normal failed-tool result
with the actual 1..1000 page bound and can continue playing. Native action and
unknown-dispatch safeguards are unchanged.

The administrator-only `python -m agent_mc_autonomy.local_rejection_recovery`
command can reconcile this historical pre-dispatch validation failure. It
requires exact failed-state/status/last-decision hashes, the original validation
trace, an idle ownership lease, an empty native queue, and explicit prior-process
attestation. It preserves original evidence and records rejection rather than
action success; it never replays work or starts a game. An interrupted prepared
audit blocks ordinary startup until an explicit same-ID recovery completes.

The 0.2.114 source candidate pins the independently built core rc.116 and adds
an explicit optional server-engine composition port. A host supplies a local
module and SHA-256; the same engine and bridge can be composed with the viewer
or used headlessly. This does not select a server, model or account, and does
not enable autonomous gameplay by default. Verification hashes are derived from
the engine-only archive itself and checked against an independently extracted
installation. Server behavior remains in the
separately installed server package.

The 0.2.103 installer automatically uses a short per-user runtime cache. Users do
not need administrator privileges, registry changes or a long-path system toggle.
The full manifest hash still authenticates every installation; shortened folder
names never permit a conflicting payload to be replaced. Existing prepared
registrations remain readable. Resource and backend verification both use exact
extended Windows paths, including when the host executable lacks long-path support.

The 0.2.102 distribution pins core rc.99, including rejected-plan repair contracts,
terminal death boundaries, observed command recovery and independent declared
server queries. `mc_query` retains its native schema in both context modes and
can be used as an immediate read during navigation; its sent receipts are not
body tasks or goal completion, and the framework does not cache or resend them.
Core query permissions, reply provenance, native barriers and model deadlines remain.
Windows backend verification uses extended filesystem paths so a host without
long-path awareness can verify installed files beyond MAX_PATH. Missing members
name their relative build path; absent, altered and escaping files remain rejected.

The 0.2.101 development distribution pins the integrated core rc.95. Authored
opening spells recheck actual combat and body admission; read-only script workers
do not claim the native body. Current task progress and unavailable observations
have explicit snapshot coverage. Message batches retain source/result revisions,
and identical attributed note retries reuse their original persistent entry.
The composter repair, fixed viewer/resources, model choices and native barriers remain.

The 0.2.100 distribution pins core rc.90, which preserves legitimate
composter interactions with crop items and reports actual level/inventory effects.
Scout tools retain the native paging description instead of an obsolete local
total-volume limit. The existing viewer, model settings and native barriers remain.

The 0.2.99 distribution pins core rc.89 and the shared viewer at 8b89927d.
The core restores material-based viewer readiness and excludes idle sneak/jump
signals from movement progress. The viewer includes upstream native appearance,
HUD, portal and resource readiness changes, verified against its source inventory
and browser bundle hashes. Original Minecraft 1.21.1 assets remain pinned.

The 0.2.98 distribution consumes fixed core rc.88, including optional local
MineDojo reference indexes and portable viewer resource diagnostics. Configure
`knowledge.minedojo_index_file` as an explicit absolute SQLite path, with
`knowledge.retrieval` set to `hybrid`, `lexical` or `local-vector`; an empty path
leaves this source unconfigured. Preparation and provenance are documented in
[the shared core guide](../agent-mc-world/docs/minedojo-knowledge.md). These are
historical references, separate from personal game memory, with no automatic
corpus download, embeddings service or gameplay action. The separately verified
external viewer/resources remain pinned. The 0.2.97 idle review scheduling,
inventory confirmation, unknown-result barriers and original native queue remain.

The 0.2.94 controller ends the current model chain when a typed native action
completes immediately without creating a task, such as an already-satisfied
arrival. It preserves the original receipt, counts the reply as no new task,
and uses the existing bounded idle backoff. A successful no-op is not movement
or project completion. Native arrival rules, arguments, pending work and unknown
dispatch barriers remain unchanged; core stays pinned to rc.80.

The 0.2.93 distribution pins upstream core rc.80. It retains default visible
surface observations and bounded, caller-selected continuation while adding
structured partial/blocked/unknown execution evidence and strict typed input
validation. Native combat can act before injury and resume existing safe work;
journey discoveries are factual choices, without an automatic detour. Method
practice/evaluation remains explicitly configured and disabled unless selected.
No new model loop, body queue, automatic retry, account change or relaxed
inventory/stop/permission barrier is introduced by this distribution update.
Structured MCP unknown outcomes preserve the same in-flight and restart fence
as native unknown evidence, including when the reply has no execution object.

The 0.2.91 distribution pins core rc.73 and uses its registry-derived skill
alternatives only with the explicit `llamacpp` wire profile. Required fields
such as `harvest.at` are constrained during generation; other providers retain
the flat declaration. Native validation remains authoritative. Proven
no-dispatch argument failures retain their typed correction across world drift
and clock expiry; repeated failures now yield at normal cadence without a global backoff. No arguments
or replacement activities are selected automatically; stop, unknown inventory,
the sole native queue and inference deadlines are unchanged.

The 0.2.90 distribution adds the explicit Chat-only `planner.tool_schema_profile = "llamacpp"` option. It represents string limits above 256 characters as contract text instead of finite provider grammar repetitions, avoiding llama.cpp's grammar-complexity rejection. Native schemas still enforce every original limit before dispatch; the CPU counter uses the actual projected wire declarations. The default profile remains unchanged, and selecting this option does not discover a service or start gameplay. Core remains rc.70.

The 0.2.89 distribution pins core rc.70, which preserves explicit storage counts and retained inventory when a full container accepts only part of a transfer. Planner, review and native queue policy are unchanged.

`0.2.87` keeps the full-context system instructions and provider tool declarations
stable when an optional voice subscriber appears or expires. Current voice
availability is explicit in the final scene's `current_tool_policy`; an absent
subscriber still cannot authorize speech metadata or stale outbox delivery.
Compact-context behavior, native queue ownership and speech freshness are
unchanged. This removes a source of prefix churn, not proof that all live model
deadlines or long-term autonomous play have improved.

`0.2.86` makes identical scoped death-lesson reports explicit no-ops, preserves
changed evidence and main-brain reflection precedence, and stops the current
read chain with bounded idle backoff on a duplicate. The planning context marks
saved/deferred reflection separately from an outstanding report; a recorded
hypothesis does not establish behavioral improvement or gate native action.

`0.2.85` pins the core travel-dispatch feedback repair. The original native
queue, arrival idempotence and command confirmation rules are unchanged. A
completed travel step does not establish server command execution or activity
membership; the core schema and receipt now expose the unsent-command case.

0.2.84 preserves native execution kind together with the execution ID in pending,
original evidence, viewer playback and offline recovery assessment. Task and method
counters can share the same ID; a terminal from one cannot finish the other.
Legacy evidence without a kind stays conservative and never proves completion.
See [execution identity](docs/execution-identity.md) for the regression boundaries.

0.2.83 pins core rc.65, which rechecks an exact-cell placement denial before a
further retry. The body/review model coordination and existing queue/unknown
barriers are unchanged. This dependency update neither enables optional practice
workers nor establishes successful protected navigation or sustained learning.

0.2.72 refreshes the public pending set immediately after durable native
receipt processing, including while an unrelated model request is still slow.
It does not read a second queue, retire unknown outcomes or replay work.

0.2.70 also binds the optional native viewer to the core camera port for the
same live body. It revokes stale attachments before reconnect/stop; no second
viewer or game connection is started. Actual native photographs support
first/third/3dview; unsupported coordinate-overview/FOV requests remain explicit.

0.2.69 pins core rc.55 so its current goal ledger reaches every native facts
request. The optional isolated practice SDK is included, with no implicit
worker/model installation or activation.

0.2.68 exposes native goal/method/tactic/memory contracts directly in full mode
and retains core project/method summaries in strategic review. Native reflexes
remain independent. Goals, method saves and candidate programs are evidence to
inspect, not automatic learning, execution or goal achievement.

For a continuing project, retain its purpose, milestone, actual outcome and next
condition in the existing core goal table and scoped game notes as applicable.
The table alone is session-local. Use `mc_script`'s `api:authoring` guide for the
write/validate/run/review/adopt/reuse cycle and keep negative evidence and older
versions. Combat candidate programs require their documented selector; current
rules-only operation does not imply a fast model or local program selector was
enabled. No host-specific controller or personal-memory implementation is added.

0.2.67 corrects retained-reasoning normalization for that counter and keeps the
body alive when the total inference deadline expires. 0.2.66 adds an explicitly bound `vllm_chat` CPU context counter alongside the
existing `ninfer_chat` mode. Tokenizer/template files, hashes, endpoint and model
must match the selected deployment; unsupported template inputs or media retain
the conservative byte fallback. Install the `context` extra to use local
counting. A configured capacity does not establish retained history or speed.

Compact strategic reviews now preserve validated step-effect target coordinates
and change flags within the existing sample budget. These remain dated client
observations, never verified stage completion or permanent retry constraints.
`ReviewPolicy.review_max_output_tokens` defaults to 3072 and is independent of
the body planner output limit. Adapters should use the smaller of both limits;
truncated outputs still must not be acknowledged or applied.

0.2.55 reports a rejected tool JSON's exact parser location and bounded raw
excerpt in the next selected planner notice, so window eviction cannot leave
only a generic error. One first, known no-dispatch syntax error can request an
immediate correction when the body is idle; repeated invalid replies retain
normal decision cadence. Native pending/unknown work and stop still fence it.
Arguments are never repaired, guessed or executed automatically.

0.2.54 carries still-applicable, dated generic bag/queue/failure answers in the
selected context even when their original conversation exchange was evicted.
State, scope, expiry and running-work fences remain intact; a retained answer
does not reopen a window or establish current permissions. The first two new
completed spatial reads since measured body progress can hand off without the
ordinary event throttle. Longer scan chains and failure backoff remain bounded;
no action is selected or replayed automatically. Original journals stay intact.

0.2.53 pins the shared core's rules-only organization correction. Discard/stow
rules no longer imply rearranging unrelated inventory slots. Explicit merging
and sorting remain available; server confirmation and unknown-operation
quarantine are unchanged. This update does not itself recover an old cursor,
restart a host or establish a survival/performance improvement.

0.2.52 pins the shared core's direct stored-item/offhand exchange and bounded
stack-difference diagnostics. No unrelated hotbar slot is borrowed; server
confirmation, unknown-result protection and original receipts remain strict.

0.2.51 also keeps a preceding native failure after a completed body request
whose effect is unchanged, unknown, absent or inconsistent with its samples.
Only validated native change can retire that context. Later actions remain
available and old receipts remain unchanged; this is not automatic retry or
proof that the earlier failed objective succeeded.

0.2.50 counts camera-only `look`/inspection batches as observation activity.
Completing one keeps the preceding native body failure and its recovery details
available to the next decision, including under context pressure. Camera turns
still execute through the native queue and are never substituted by a cached
view. A batch that also walks, interacts or gathers remains body work. This
corrects failure-context retirement; it does not establish that a blocked route
or an inventory synchronization failure has recovered.

0.2.49 pins core `0.5.7-rc.50`, which fixes shared skill-field declarations
rejecting valid entity/block targets. Per-skill native validation remains in
place. The model-provider guide also documents a verified vLLM parameter-order
constraint incompatibility and its independent service configuration; no model
service setting is changed automatically by installing this package.

0.2.48 pins core `0.5.7-rc.48`, including the upstream compact facts/catalog,
event-window and repeated-observation SDK helpers. These are explicit host-facing
APIs: this dependency update does not activate server-specific filtering, alter
the Python planner's context policy or establish a latency improvement. Raw
events, receipts, private history and the native queue remain preserved.

0.2.47 flushes and synchronizes each host-state write before publishing the
atomic replacement. Failed writeback preserves the previous dispatch/stop
record; unreadable state still blocks startup and is never silently reset.
The pinned core is `0.5.7-rc.47`, built from `c484edbd`, with opt-in viewer
audience limits and host-facing compact catalog/wake-classification helpers.
The catalog helpers remain explicit opt-ins; this update does not discard
chat, receipts or history, start gameplay, or verify survival.

0.2.46 accepts explicit `planner.parameters.thinking_token_budget` for vLLM
Chat endpoints: non-negative integers set the reasoning limit; `-1` leaves it
unlimited within the total output limit. A finite budget must leave room for the
answer. Omission and other protocols retain their existing behavior. This setting
does not select a backend or change a host SDK. Newer Chat servers' `reasoning`
field and the existing `reasoning_content` field both remain private scoped
history, with their original wire names and the explicit replay policy retained.

0.2.27 pins core `0.5.7-rc.32`, including the official Java 1.21.1 ingredient
tag reference for mixed-material crafting. Grid proposals still require actual
server output; full context, host personality and queue semantics are unchanged.

0.2.26 pins the independently built `agent-mc-world@0.5.7-rc.31` body.
Existing-path navigation, split inventory acknowledgements, offhand equipment
and occupied-feet coordinates now reach pinned consumers as well as core users.
The external viewer remains separately pinned. This dependency update does not
start a game, change model/context settings or establish live survival success.

0.2.25 adds an explicit Chat-only `planner.reasoning_history="current_turn"`
policy for compatible providers. The default `"all"` keeps existing native
replay unchanged. The opt-in omits only `reasoning_content` from assistant
messages before the latest user message; a current tool-call continuation keeps
its reasoning. Public answers, tool calls/results, persona, selected memories,
the context-window setting and original provider journals remain intact.
Other native protocols reject this opt-in to preserve signed/encrypted replay.
This is an explicit provider compatibility choice, not a universal speed or
reasoning-quality guarantee.

0.2.24 reuses completed queued reads and dry runs across both native read and
body-tool entry points. Dated answers share the bounded five-minute recovery
window, so a 60+ second inference does not expire the answer before the model
can use it. Exact preview repeats yield to a recovery decision with real body
work still available; changed facts/geometry, running work and expiry permit
new reads. Non-spatial previews retain their original receipt and query
reference too. Acceptance and successful previews remain distinct from actual
movement, inventory changes or verified goals. Context capacity is unchanged.

0.2.23 retains measured failed withdrawals separately from whole-batch effects.
Two failures for the same item/quantity and explicitly opened container can
refuse another matching batch for at most 120 seconds, even if walking, window
closure, narration or later steps changed. It requires correlated native
terminal samples and the same connection, world, death epoch and inventory.
Changed stock/container/item/quantity or preceding acquisition work remains
available. This is dated client-visible recovery evidence, not a statement of
current container contents, server permissions or verified goal completion.

0.2.22 also moves the complete current planning goal to the changing full-context
tail. Updated host proposals no longer alter the prefix before retained history;
user/standing-goal priority and original wording remain intact. Layout digests
of the stable head, tool catalogue and first retained history group distinguish
goal updates from catalogue changes or real-window retirement without logging
private prompts. No context capacity, dispatch permission or compact-mode
projection is changed.

0.2.21 reuses exact evidence in full context. A native terminal outcome is
appended once as immutable historical evidence between complete exchanges;
the changing tail references that same value only while its source is included
in the actual request. Window eviction restores the complete row rather than
leaving a dangling reference. Different executions/events remain distinct.
The native wrapper's exact long `execution.evidence.receipt` copy can reference
its readable `text` in the same model-facing tool result. Originals and receipt
journals are unchanged. Current facts, chat, selected memories, persona, tool
arguments and opaque provider replay are not deduplicated or summarized.
`context.evidence_reuse` reports included sources and referenced/inline rows
without private text. Compact mode and the configured context limit are
unchanged. Full-window retirement and changing tool catalogues can still move
the cache prefix; this optimization does not prove live latency or survival.

0.2.20 also checks completed, successful native tasks for independently measured
effects. Two identical plans with validated unchanged state receive the same
bounded recovery evidence as failed/noop attempts, including when requested
stock was already present. Missing or unknown effect samples do not prohibit
work; a changed inventory, position or scope allows another attempt. Completion
still does not establish goal progress, and the planner chooses subsequent work.

0.2.19 uses the injected model token counter for resident full-context history,
so a UTF-8 byte count no longer evicts a reusable request prefix prematurely.
Unavailable counters retain the conservative byte bound; the complete request
assembler still enforces the window and reports omitted exchanges. Compatible
Chat endpoints can explicitly accept `reasoning_budget_tokens` to bound thinking
while reserving final-answer space. It is never enabled or sent by default.
Body/viewer pins, host SDKs and action permission boundaries are unchanged.

0.2.18 retains real body receipts ahead of repeated observation traffic under
window pressure. Full context retires whole old native records before dropping
the entire feedback section or selected host memory, and records the omission
count. Compact/full resident feedback also evicts observations before body
outcomes. Original journals remain intact; acceptance/completion still does not
prove the goal, and no action or recipe is selected by this policy.

0.2.17 preserves the shared `mc_do` action port when a repeated read used it.
The identical observation is still rejected with its retained evidence, while
the planner can choose a different real body action immediately. Read-only
ports retain the recovery window added in 0.2.16, now bounded at five minutes
so slower inference/scheduling cannot reopen the first redundant tool before
other answered queries have yielded. Fresh state and running work still restore
reads immediately; original evidence remains queryable.

0.2.16 keeps answered reads deferred together for a bounded recovery window,
instead of letting inventory/queue queries alternate across one-turn exclusions.
Changed evidence, connection changes or expiry restore availability; running
native work can still refresh its status. Mixed voxel/route scouts reuse their
completed observation rather than submitting the same read again. Full and
compact context modes carry the same persistent read-progress guidance. The
planner continues to choose actions; no recipe, movement or goal is scripted.
Body/viewer pins and host interfaces remain unchanged. Offline replay is not
proof of sustained autonomous survival.

0.2.15 pins the minimal `0.5.7-rc.20.env.1` body backport: a dead or
respawning body cannot restart an environment reflex. Death retires its own
escape controls and water history, so respawn is not reported as successful
rescue. Viewer, dependency graph and host model/persona settings keep their
verified baseline. Package tests do not establish sustained survival.

0.2.14 makes the death-review tool require an explicit episode ID for get/report,
including in its published schema. Missing IDs return an argument correction;
fresh scoped context supplies exact read arguments. A malformed report never
selects an episode or saves a lesson implicitly. The body/viewer pins and host
interfaces remain unchanged; saved lessons still do not prove better survival.

0.2.13 pins shared viewer `ef251a6c`: retired viewer HTTP sockets, including
incomplete browser requests, cannot hold the next same-port connection behind
shutdown. Browser bundles use their source directory for stable receipts across
consumer working directories. The Minecraft core remains 0.5.7-rc.20; gameplay,
native task ownership and host model/persona settings are unchanged.

0.2.12 pins core 0.5.7-rc.20, including the interrupted-GUI task terminal
repair and the upstream navigation checkpoint, water-observation and private-chat
corrections. A GUI-local interruption ends as blocked instead of leaving the
native queue occupied forever; real cancellation and unknown-click safeguards
remain intact. Viewer resources and host model/persona boundaries are unchanged.
Source/package checks do not establish live autonomous survival.

0.2.11 tolerates a brief Windows reader lock when atomically publishing status:
the same prepared snapshot is retried for at most 250 ms. A real Windows handle
test covers a 100 ms lock; persistent permission and disk errors still fail with
their original diagnostics. No retry dispatches Minecraft work or advances the
snapshot timestamp. Authoritative dispatch/uncertainty handling is unchanged.

0.2.10 adds opt-in `autonomy.context_mode = "full"`. It preserves supplied native
event text/fields, tool results/manuals, host projections and complete planning
exchanges without the compact mode's fixed 700-character/24-event/eight-exchange
limits. Buffers follow the configured window; only whole records/exchanges are
evicted at its measured limit, with explicit omission diagnostics. Output,
framing and image reserves still apply. Stable identity stays at the prefix and
changing facts/recent messages at the tail. Host provenance/freshness/selection
contracts and dispatch safety are unchanged. An explicitly full-mode request
also retains all eligible public host candidates (up to the public query's 60
records) and original text within a 1 MiB publication envelope; the choice is
bound to the exact owning request. Full mode cannot recreate language
the host never supplied. Public viewer status remains bounded.

0.2.9 pins the Java registered-chat-format repair. Decision receipts retain
the native run/cursor references actually shown to the planner, including
rejected inference attempts, without copying private messages into diagnostics.
Shown events are delivery evidence, not proof of consideration or response.

0.2.8 pins the engine-child IPC attribution repair and the shared viewer's
bounded delivery-cadence interpolation. YSM animation keeps the displayed
heading; raw player observations, gameplay and host interfaces are unchanged.
Private messages and blocked actions take priority over routine event noise.
Request diagnostics record which events were included; only those events are
consumed after a valid response. Omitted events remain pending within the bounded
backlog and retain native archive access. Delivery does not mark messages as
considered, authorize their content or prove a successful response.

0.2.7 forwards actual planner and operator attribution through MCP metadata.
Planner tool calls carry `system2`; direct operator actions carry `human`.
Fast focus advice does not relabel planner actions as system one. Viewer
and core source pins identify the matching attribution and panel-order fixes.

0.2.6 consumes validated native `observedEffect` step readbacks in decisions and
host reviews. Accepted work and build previews no longer erase read history;
measured movement, inventory or other terminal effects can reset it. Two exact
ineffective attempts under unchanged measured body state receive a bounded
recovery response instead of another dispatch. The failed skill's native help
is read once and retained at the dynamic request tail. Dated client-visible
effects remain separate from verified goal success; unknown dispatch still
blocks replay. Core and viewer pins remain those of 0.2.5.

0.2.5 pins the native protection-receipt repair and the shared inventory-icon
renderer, including exact server profile-head icons and native health-packet
evidence. An explicitly selected, SHA-checked server presentation may provide a
separate item catalog and bounded read-only status refresh options. The default
body loads no server code or resources and adds no server polling/model loop.

`minecraft-ai-friend` owns the complete Minecraft autonomous runtime. This optional
Python package composes the sibling `agent-mc-world` body through its public MCP
protocol. It has **no Neko, Cortico or other persona SDK dependency**. The body
package itself stays model-free; the planner is an explicitly configured port.

0.1.89 renews an expired request only when its recorded history proves it was
never offered or inspected. Reconnection time cannot then become an unanswered
host decision and an extra five-minute silence. New evidence receives a new ID;
real, rejected and unknown delivery attempts retain their existing limits and
backoff. No renewal dispatches a body action or acknowledges an old request.

0.1.88 waits for an already-active native connection retry without calling
connect again, replaying work or running the planner on unavailable facts. Exact
terminal receipts continue draining; fresh queue/body facts are required on
recovery. Explicit stop wins, and stopped/unknown authentication states still
fail closed. This is separate from a server's reason for disconnecting clients.

0.2.32 pins core 0.5.7-rc.36: post-send item changes retain honest use receipts,
planner body facts carry the native maximum health, and the current scoped work
and server-travel lifecycle improvements are included. The viewer and third-party
dependencies remain pinned separately.

0.2.31 applies that same recovery path to the initial connection. An active,
typed native retry can outlast server maintenance without the former two-minute
startup deadline terminating the coordinator. Event receipts and operator stop
remain live while waiting; planning starts only after fresh online body facts.

0.1.87 pins viewer `3553c60d`: native terrain preparation yields to browser tasks
instead of waiting for painting frames, retaining coherent staged scene commits
even when RAF is throttled. Original resources and the existing scene budgets are
unchanged. Source checks are separate from live browser and FPS acceptance.

0.1.86 keeps live body/location/queue facts as individually bounded fields even
when inventory and observation receipts are long. Recovery completion requirements
appear first, use short control text, and missing reflections return the existing
bound contract without requiring another inspection. Freshness, death provenance,
user priority and unknown-dispatch checks remain in force; this does not prove
sustained survival or a host's spoken output.

0.1.85 deduplicates discovered tools and projects native tuple arguments for
providers requiring homogeneous `items`. Original schemas still validate every
dispatch. HTTP rejections publish bounded reason categories and keep the native
queue alive, with a five-minute configuration-error backoff. Successful streaming
is unchanged; arbitrary provider bodies and credentials are never published.
The shared viewer is pinned to `43e23250`, with bounded received/decoded column
caches instead of permanent failure on a normal 625-column stream.

0.1.84 pins shared viewer `32e2edb9`: exact written/writable book components,
verified bottle/bone-meal/seed GUI item classes and upstream shorter trails.
Unsupported dynamic or server-specific models remain explicitly unavailable;
this does not establish complete rendering parity or sustained survival.

0.1.83 preserves the body's actual rendering registry/profile when an optional
server HUD supplies skills and vitals. Server metadata cannot relabel vanilla
item decoding; the exact core and viewer pins from 0.1.82 remain unchanged.

0.1.82 adds an optional, hash-checked local server presentation port. Configure
`server_extension.presentation_module` and `presentation_sha256` together; both
default to empty. The module receives the existing bot and can supplement its
own HUD through `createPresentationObserver(bot)` / `snapshot()` / `close()`.
Detection, plugin-channel names and server schemas belong in the optional
resource pack, never this runtime. An unavailable port does not stop standard
gameplay; it cannot replace pose, inventory or another player's identity. This
version pins core `0.5.7-rc.5` (`78b67164`) and shared viewer `bc8539ae`, including
upstream compact combat evidence, container observations and named-item icons.
Source/dependency checks do not establish live server, speech or survival success.

0.1.81 also reuses exact answered bag, queue and blocked queries under unchanged
observed state. After a redundant read, only that tool is absent for one recovery
decision; previous evidence, originals and other tools remain available. Fresh
state, different arguments and the bounded expiry permit querying it again.
This addresses the live same-turn large-backpack query loop without opening a
container, choosing a task or fabricating progress on the player's behalf.

0.1.80 retains structured results from every spatial observation in a terminal
batch before truncating its long title. Exact completed spatial-only batches at
unchanged observed state reuse dated evidence for up to five minutes instead of
queuing the same scan again. Changed facts, query geometry, game scope, accepted
body work or expiry permit fresh reads. Unknown cells remain unknown; the
planner chooses a different observation, feasible action or blocked report.
No movement, user goal or native completion is fabricated. This retains the
0.1.79 water-rescue core pin; independent tests do not prove sustained survival.

0.1.78 adds a neutral Windows x64 offline runtime bundle, explicit preparation
and portable host defaults. It pins core `0.5.7-dev.20261017.3` and viewer
`f0f2227e65ea05ea89dcd4954790ec787a3a2e7a`, retaining the reviewed Windows
status-publication retry. Recipients use included Node 22.22.1 and need no Git,
npm or Python builder. See [offline delivery and host integration](docs/offline-runtime.md).

0.1.77 preserves private first-exception diagnostics across cleanup failures and
adds explicit offline operator acknowledgement for a failed, empty local body
ledger. Old native work remains unknown; acknowledgement never replays a request
or starts gameplay. See [the recovery contract](docs/runtime-failure-recovery.md).
It requires the new kernel's additional pending-maintenance startup fence.

0.1.76 corrects the .75 artifact pin to the exact Git build produced by the public
builder, retaining core 0.5.7-dev.20261016.39 and the same source revision. Raw Git
source bytes and strict build receipts now agree; runtime and public declarations
are byte-identical to the previously tested .39 package. Existing installation
checks remain strict. The separate default viewer receipt remains unchanged.

0.1.75 pins reviewed engine-only core 0.5.7-dev.20261016.39 from source
`3ee62ca25b60693132f7b7b8ae6bac3df7ad452f`. Optional `mc_knowledge` help,
search and get now expose six Java 1.21.1 survival references: bed, night shelter,
equipment, base, storage and farming. They are advisory and version-scoped;
retrieval neither selects work nor writes personal memory. Existing food and
recipe retrieval remains available. See [the integration note](docs/survival-context-pin-20261016.md)
for the exact dependency boundary and offline verification limits.

0.1.74 defaults `context_tokens` to 65536 (64K); 131072 (128K) is optional when
the configured service supports it. Explicit settings, including 32768, remain
unchanged. Set the limit to the actual service capacity: this setting does not
discover or enlarge the model server's context window. The fallback counter still
uses a conservative UTF-8 byte upper bound plus output/framing reserves, not a
measured model token count. The packed catalogue fails closed at an insufficient
explicit 32K under that fallback. Tool schemas and argument validation are unchanged.

This distribution packages the reviewed tool corrections, deep-water geometry, exact late
death-episode hydration and dated contrary evidence with the current native GUI
producer and interrupted stow accounting. Engine-only core 0.5.7-dev.20261016.39
also preserves incoming host-selected retries, inventory policy and native Java
readiness. Exact core source/archive/build/declaration receipts and the separately
supplied shared viewer source c799ae1a (aquatic actors and inventory/recipe icons)
are recorded in `core_distribution/source.json`, including actual archive and
build hashes. The optional external viewer is built from its tracked source with
the original YUI catalog; it is not embedded in this engine-only package. The
core source retains its upstream bundled-viewer lock as provenance, disabled for
this distribution. New installations remain disconnected; offline verification
does not establish natural voice, complete entity/item coverage or survival.

0.1.71 isolates optional viewer-state persistence failures from the game lifecycle.
Failed writes preserve the last complete snapshot; the next ordinary publication
attempts the latest state, and disposed or obsolete attachments cannot publish.
The new engine-only core 0.5.7-dev.20261016.24 includes observed-effect receipts,
endpoint no-op handling, pre-dispatch correction evidence and dry-run readback
exclusion. Exact source, archive and build/declaration receipts are pinned in
`core_distribution/source.json`. The external viewer remains a separate fixed
input. This offline candidate still requires host/provider and live acceptance.

0.1.70 added the reviewed short final completion contract: inspection supplies the
actual heartbeat and evidence references, available decisions and conditional
goal/reflection requirements. Authored reasons, goals and lessons remain the
host's decisions; the existing validation and no-replay boundaries still apply.
This is an offline package candidate, pending host/provider and live acceptance.
Its historical core and viewer inputs are described below.

0.1.69 integrates the reviewed fresh-connection/death-recovery, strategic
applicability and speech work with independently built core 0.5.7-dev.20261016.13.
The exact archive and build/declaration receipts are pinned in
`core_distribution/source.json`; this is an engine-only local artifact, not an
npm release or viewer bundle. Optional `viewer.default_appearance` defaults to
`server`; a host may choose `bundled:yui-ysm` for Web presentation. The selected
ID reaches the native page without changing account/session identity or body
configuration; explicit stored browser choices, including server-follow, win.
Saving settings still does not start gameplay. Viewer source, original asset
integrity, actual served builds and live scene/voice acceptance remain separate.

Host review proposals carry an immutable game identity and body/death baseline.
Actual death, scope changes, or missing legacy baselines retire their current
applicability to `needs_reassessment`; original text, lineage and receipts stay
in the command ledger. `current_goal` and planner intent resume retained user
goals (or the standing goal), while `historical_goal` identifies the unreassessed
proposal. Native cancellation, matching alive facts and inventory synchronization
still govern recovery; host ACK, speech and learning do not gate local action.
Delayed host admission rechecks that same baseline. After fresh inspection,
`revise` can replace a reassessable historical proposal, or explicit `continue`
can revalidate it under a new UUID/baseline without reporting old work complete.
An unrelated new user intent requires a new subordinate proposal instead.
Offline recovery tests do not prove live play.

Current death review hydration selects only the newest real scoped episode that
matches available lifecycle evidence and still needs reflection. Older unfinished
episodes stay in `death_review search/get` as history, even when the newest episode
already has a lesson or honest deferral. An obsolete current-review envelope is
superseded without ACK or fabricated learning; its own retry backoff cannot block
fresh ordinary presence/profile inspection. Historical inspection timestamps never
count as a fresh inspection of a replacement envelope.

0.1.67 adds optional compact host inspection (`compact=True`) and immutable
review evidence snapshots. Query `decide(id, "inspect", evidence_ref=...,
detail_path=["evidence", "death_episode", "receipts"], detail_offset=0)`;
concatenate bounded `json_chunk` pages, then parse the original JSON. The snapshot
also contains original goal lineage. Historical pages never mark a current
inspection or acknowledge a decision. Original snapshots remain on disk; operators
should archive the private session directory according to their retention policy.
Hosts can require ordinary inspect-before-final with `require_inspection=True`;
the default preserves existing neutral callers, while death inspection remains
mandatory. Accepted duplicate finals still return their original receipt.

A short death `evidence_ref` must match the last inspected immutable snapshot;
the runtime expands only episode/source provenance, never the authored lesson,
applicability or deferral reason. `bind_character` publishes a configured public
static profile after fresh inspection without strategic ACK. Static identity
survives intent/session changes within its scoped expiry; explicit dynamic
persona, intent and selected memories retain their original session/revision
fences. Static refresh cannot overwrite a fresh explicit persona, select memories
or revive expired intent. Stable identity remains in the planner prefix and
dynamic context at the tail. Core .9 remains pinned; offline tests do not establish
host model compliance, natural speech or live survival.

0.1.66 requires an inspected pending death's final decision to include an
evidence-referenced lesson with applicability or an honest justified deferral.
Missing/invalid reflection is recoverable before speech, goal, context or
acknowledgement effects. Legacy acknowledged pending receipts can be freshly
inspected and completed atomically for the same scoped episode, preserving the
original goal and speech receipts without replay. Improvement stays unverified.
Core .9 inputs remain unchanged; this is offline source/package proof only.

0.1.65 retains validated native step outcomes before receipt truncation, including
successes in blocked batches. Review and commentary share bounded samples,
outcome counts, omission counts and source queries; native `ok` does not verify
the objective. Late accepted previews cannot replace retained terminal outcomes.
The fixed core includes current-stock recipe preview wording and the respawn
movement repair. The speech and death-reflection APIs below remain available.

0.1.64 keeps transport delivery, main-brain inspection/decision, factual death
reflection and playback receipts separate. Accepted death notifications remain
pending until an evidence-referenced lesson or explicit deferral is supplied in
the existing final review decision. Inspection never acknowledges strategy or
executes a body action. Lessons remain hypotheses, not verified improvement.

The existing review loop offers optional idle presence after 45 seconds by
default (`idle_presence_seconds`, range 30–900). Fresh accepted event invitations
reset this interval; existing review deduplication, retry backoff and stop rules
remain authoritative. This is an offered conversation opportunity, not evidence
that speech played. Quiet periodic context transport still needs no decision.
Hosts can inject a nonblocking `before_dispatch` output enqueue into the validated
final decision. Its correlation is prepared before the ordinary goal mailbox
submission; failures never gate native work or emergency reflexes. The package
contains no speech model, host import or TTS client.

0.1.63 invalidates an in-flight planning request when a new death episode arrives,
including a result finishing during event polling. The old turn closes before a
fresh recovery request; stale tool calls remain blocked after the body respawns.

0.1.62 requests one post-respawn planning opportunity after matching fresh identity,
death episode, synchronized inventory and all prior native task terminals arrive.
Inference failure backoff and unknown-outcome blocking still apply. Planner and
host review receive the historical death, measured displacement and original stage
proposal so they can explain whether that objective remains applicable.

0.1.56 consumes the verified core's bounded, registry-based carried-item
edibility evidence, distinguishing known nonfoods from unknown custom items.
It retains the 0.1.55 bounded native body/failure feedback, progressive real visual
capture, an optional human-only account console, and opt-in per-request
planning profiles. Native work keeps its original queue; profiles do not
switch models or create an extra inference loop. Unsupported host reasoning
parameters use an explicit budget-only fallback. It retains factual death episodes and inferred lessons in the existing
`reviews.sqlite3`. Up to 32 episodes per actual realm/account/agent survive
restart; original event run/cursor/time, bounded game facts, actions and receipts
remain queryable through the local `death_review` search/get/report tool. Lessons
are attributed planner hypotheses and never mark behavioral improvement verified.
The existing planner request receives scoped history and applicability; no extra
inference loop or body queue is started. Planning waits for respawn and fresh
lifecycle facts. An accepted host review notification consumes that episode once,
while its original evidence remains inspectable in the pending review. Quiet
unchanged periodic reviews may use `ReviewPort.defer(id, accepted)` for context-only
delivery, without claiming a main decision or submitting a goal. Death and state
changes cannot be deferred. Built-in survival guides are optional knowledge;
persona, current interests and explicit user goals drive the activity choice.

The prior 0.1.53 release pinned checked core 0.5.4, including Java 1.21.1 defaults,
native interface fixes and structured action-admission evidence. The coordinator
keeps native recovery references at the dynamic request tail and suppresses an
identical rejected plan while non-clock facts remain unchanged, for at most
120 seconds before rechecking. Fresh material/world facts permit an earlier retry.
Named-item retrieval now outranks generic food/cooking words, and synchronized
absence of edible food is explicit in the latest facts. The renderer remains an explicit independent input; optional
panels follow validated connection data, and no host source patch is required.

While an unresolved failure is present, planning history keeps only the newest
complete action exchange whose receipt proves that the proposal was rejected
before native work. Older such proposals remain in the original journal, with
bounded artifact queries at the changing request tail. Accepted work, uncertain
outcomes, read answers and mixed exchanges are retained. Large receipt previews
preserve the native admission marker so compaction cannot hide that distinction.
This reduces repeated invalid proposals in the input; it does not prove that a
model will choose a valid next action or that long-term survival has passed.

### Shared host identity and context

An attached agent owns personality, relevant personal memories and high-level
intent. Its body planner must receive those materials, rather than infer a second
identity from a generic game prompt. `ReviewPort.decide(..., host_context=...)`
accepts a bounded neutral projection: `agent_name`, `persona`, `persona_source`
(`character_profile` excerpt or `host_projection`), `current_intent`, and up to six
selected memories with original `id`, `source`, `text`. This is not a complete
host session snapshot or a replacement personal-memory service.

The controller's injectable context provider reads a private `HostContextPort`
projection. Stable identity is budgeted into the system prefix; changing intent
and selected memories are budgeted once at the request tail. The budget reports
what actually fit. Current body facts and explicit user intent take precedence;
memories do not authorize actions or prove current world capabilities.

The projection expires after ten minutes and is bound to the running body session
and mailbox intent revision, including a newly inserted review stage. New user
feedback, a different session, stale/disconnected state or an invalid review cannot
reuse it. Hosts invalidate it on opt-out or role changes. Public status and review
receipts contain counts/hash metadata only. No host SDK, implicit memory endpoint,
extra model loop or copied personality database is introduced. Without an attached
host, the explicitly configured standalone planner continues normally.

Local `mc_tool_help` names and JSON-pointer paths are resolved before any possible
body dispatch is journaled. A nonexistent property, invalid array index or
unavailable tool returns a known validation rejection with documentation lookup
guidance. It does not disconnect the body or create an unknown game outcome;
an unresolved real native failure remains available beside the failed read.

A tracked body task's successful terminal receipt and an actual submitted-goal
transition each allow one immediate planning handoff. They do not add a second
queue or speculative inference while native work is running. Ordinary observation
completions retain the configured decision throttle, and failed calls, provider
backoff, explicit stop and unknown dispatch retain their existing guards. This
removes an avoidable post-task cooldown; it does not remove model latency or prove
that a model's next plan is feasible.

In 0.1.25, temporary inference transport failures and HTTP 408/429/500/502/503/504
pause planning with exponential backoff capped at 300 seconds. The native body,
event polling and reflexes stay connected. No tool is dispatched from a failed
request and pending actions are never replayed. Explicit stop, user feedback,
permanent HTTP errors and unknown native outcomes retain their existing semantics.

```text
Neko / Cortico / other Agent                 Explicit model endpoint
  personality, high-level goals, voice         standalone planner
                |                                     |
       ReviewPort / Mailbox                    Planner protocol
                +------------------+------------------+
                                   |
             agent-mc-autonomy (this package)
      useful event reviews / context budget / goal scheduling
             optional vision / rule or System One focus
                                   |
                   agent-mc-world public MCP
        sole native work queue / skills / facts / original receipts
                                   |
             Minecraft 1.21.1 server (local or remote)
```

## Run independently

For a real rendered client, see `java-client.example.toml` and the core's
`docs/java-client.md`. Pass a freshly built core explicitly with `--entry`;
the historical pinned installer below does not yet contain that provider.
Capability checks reject an old/Mineflayer-only backend before connecting.
Autonomy's controller discovers operations, claims and renews the native lease;
it does not launch Minecraft or add a second body queue. Leave `enabled=false`
until identity, authentication, actions and background rendering are verified.

Install with Python 3.11+ (`pip install ./packages/agent-mc-autonomy`). Install and
build `packages/agent-mc-world` separately following its documentation; pass the
actual built MCP entry explicitly. No private deployment or model is discovered.

Copy `standalone.example.toml` to a private configuration. Set the server/account,
an absolute shared data directory, `autonomy.enabled = true`, and an explicit
planner provider/model. Choose a documented provider preset or an explicit
compatible endpoint. Keep API credentials in the environment variable named by
`api_key_env`.

### Model providers and authentication (0.1.16)

The shared planner supports OpenAI Chat/Responses, Claude Messages and Gemini
native protocols, including tool calls, opt-in images, streaming, thinking
continuations and explicit model parameters. Presets cover Qwen, DeepSeek, Kimi,
GLM, Doubao, SiliconFlow, OpenAI, Anthropic and Google. OAuth is available through
official OpenAI/Google flows, with optional OS credential storage and rotating
token refresh; Google ADC is also optional. Nothing signs in or calls a model
automatically. See [configuration, parameter and OAuth guide](docs/model-providers.md).

The pinned installer uses the engine-only
[preview.203 release archive](https://github.com/jcs130/minecraft-ai-friend/releases/tag/agent-mc-world-v0.5.7-rc.160-preview.203).
With Node.js 22+ and npm, pass the release `.tgz` and a fresh runtime directory:

```sh
python -m agent_mc_autonomy.core_distribution.install --destination ./mc-runtime --archive ./agent-mc-world-0.5.7-rc.160-preview.203.tgz
python -m agent_mc_autonomy.core_distribution.check_disconnected --directory ./mc-runtime
```

Installation checks the archive, the pinned build and type receipts, entry shims
and every listed file. Use `--offline` when npm dependencies are cached. The MCP
check uses a disconnected client and temporary state.

For hosts that already own a connected body and a model slot, see the
[MinecraftTaskWorker host example](docs/minecraft-task-worker.md) for goal
lifecycle and original action receipt lookup.

### Game memory

Java 1.21.1 is the primary optimization target. When the selected core advertises
`mc_knowledge`, the controller exposes it as an immediate read for bounded vanilla
reference search/get. Its implementation and source data stay in the core. See
[versioned vanilla knowledge](../agent-mc-world/docs/vanilla-knowledge.md).
Only discovery guidance belongs in the stable prefix; fetched references use
ordinary bounded tool history. No embedding endpoint is implicitly selected.

The `[memory]` table forwards local, local-vector, vector or remote retrieval settings to the
shared core. See [game-memory configuration and provider contracts](../agent-mc-world/docs/game-memory.md).

`mode = "local-vector"` uses the core's offline CPU token-vector and keyword rank
fusion. It downloads no model, forwards no credential environment and makes no
external retrieval request. This is lexical similarity, not neural semantic
embedding. The existing local notebook stays authoritative. Optional
`memory.agent_id` forwards the core's stable `memoryAgentId`; empty preserves
legacy ownership. Changing it selects another notebook scope without moving or
merging notes, changing the account ledger, or creating a game connection.

`perception.mineral_vision` defaults to false and forwards only the shared core's
observation policy. Explicit true permits bounded loaded-mineral block queries
within 32 blocks, including occluded minerals. It does not reveal unloaded
terrain, change entity sight, or relax movement/permission checks. Image input
remains separately controlled by `perception.enabled`.
`mc_memory` is available through progressive `mc_tool_help` / `mc_invoke`; neither
the autonomous runtime nor a host adapter keeps a second notebook implementation.
Only the configured key environment variable is forwarded to the body. Local
mode needs no model; remote providers are Mem0, Bailian, PowerContext or an explicit
HTTP bridge. Historical memory never overrides fresh world observations.

Optional PowerContext 1.3 / HTTP service learning is configured by `[memory].learning_enabled` (default false), forwarded to the core. Its `mc_memory` service operations capture attributed game outcomes, organize pending candidates and recall bounded historical experience. Human review stays in the memory service; no automatic approval, Skill installation, host policy update or weight training. See [core learning workflows](../agent-mc-world/docs/game-memory-learning.md).

Local notes remain active in remote mode on cores supporting local/cloud roles. `[memory].read_preference` defaults to `balanced`; the Agent can select `search.preference` for each task. In 0.1.26 the default hint is omitted from client configuration for compatibility with existing strict 0.4 cores; nondefault preferences require a supporting core and are forwarded unchanged. The core owns durable replication receipts, unknown-write reconciliation and bounded local fallback for already-read cloud knowledge. The host only forwards this setting; it does not implement a second memory store or background learning loop. See [local/cloud roles](../agent-mc-world/docs/game-memory.md#local-and-cloud-roles).

```sh
agent-mc-autonomy check --config config.local.toml --entry /path/to/bin/minecraft-agent-mcp.mjs
agent-mc-autonomy run --config config.local.toml --entry /path/to/bin/minecraft-agent-mcp.mjs --goal "Survive safely, obtain food and prepare shelter"
agent-mc-autonomy status --config config.local.toml
agent-mc-autonomy feedback --config config.local.toml --mode insert --goal "Gather food, then resume" --request-id <uuid>
agent-mc-autonomy stop --config config.local.toml --request-id <uuid>
```

`--queue-only` invokes no model: it executes explicitly submitted native steps,
and does not pretend to plan natural-language goals. Optional image input is
declared explicitly; absent/unsupported vision falls back to textual facts. Fast
focus defaults to rules; `host` accepts an injected selector and `system_one`
uses an explicit local/remote provider, with bounded fallback to rules.

## Host adapter contract

Recent host language in 0.1.74 uses an independent, optional short lease and a
fresh replacement tail on every actual model round. See
[the generic host recent contract](docs/host-recent-context.md) for the public
adapter API, exact binding, budgeting and scoped original paging.

Embedded mode calls `run_session(settings, entry, data_root, planner, goal,
publish, stopped)`. A planner implements `decide(messages, tools)` and `aclose()`;
an optional `select_fast` provides fast focus. External mode leaves this process
running and shares its account-scoped data directory with frontends. Closing a
frontend must not stop an independently launched runtime.

The native controller alone owns begin/end-turn, barriers, event cursors and
action dispatch. A host posts natural goals to `Mailbox`, never starts another
body controller for the same account. `insert` uses native safe checkpoints and
resumes prior goals; `replace` is an explicit user choice. UUIDs are durable,
uncertain dispatch blocks replay, and planner completion reports are never
treated as verified gameplay completion.

### Optional local token counting

Embedders can pass `context_counter=counter` to `run_session` or `Controller`,
or attach the counter to their planner as `planner.context_counter`.
`HttpPlanner(..., context_counter=counter)` exposes the same port. A custom
standalone launcher can call `agent_mc_autonomy.cli.main(...,
context_counter_factory=factory)`; `factory(HttpPlannerConfig)` runs before the
planner is constructed, only for autonomous `run`. Returning `None` keeps the
default. Configuration files never load arbitrary module strings.

The exported `ContextCounter` protocol is a synchronous callable
`counter(messages, tools) -> int` with a stable public `name` (1–96 ASCII letters,
digits or `_.:/+-`, starting with a letter or digit). It returns nonnegative input
token counts; an optional `units` attribute must be `tokens`. It must perform no
network, model or game calls. The adapter owns
the selected model, tokenizer, template and protocol normalization; an
`HttpPlanner` adapter can use `model_protocols.request(config, messages, tools,
max_output_tokens)` to obtain the real wire representation. Count tools and
native replay data too. Do not tokenize serialized request JSON and label that
an exact provider count. The implementation must be deterministic and invalidate
itself when its model/template binding changes. No tokenizer library or
host-specific model path is required by the framework.

Diagnostics expose `counter`, `units`, `input`, `output_reserve`,
`framing_reserve`, `total` and `limit`. The framework independently retains the
configured output reserve and 1024 framing tokens; a current image still adds
the existing `image_reserve` after text assembly. This does not claim an exact
multimodal count. Cache hits still occupy context and are not subtracted.
An invalid count (including booleans) or counter exception restarts the entire
assembly using the existing byte bound, with only its failure type recorded as
`counter_fallback`. The default counter name and byte-budget behavior remain
unchanged, reported as `units=token_upper_bound` rather than measured tokens.

### 0.1.13: preserve room for observations and validate before dispatch

The resident `mc_do`/`mc_scout` schemas retain the native queue/array envelope,
skill names and dependency controls. Their large cross-skill parameter union is
available through `mc_tool_help`; `mc_help` supplies selected skills' exact fields,
examples and conditions. Steps remain flat objects, never JSON strings. This
progressive disclosure leaves room for fresh facts and complete recent exchanges
without increasing the context limit. The byte counter remains a conservative
fallback, not an exact tokenizer or a measured cache-hit rate.

All model calls in a response are checked against the original discovered native
schemas before dispatching any of them. Mailbox actions also validate before an
uncertain-dispatch journal is written. Invalid parameters receive a correction
notice and bounded retry; no implicit coercion or action replay occurs. Genuine
unstructured mutation outcomes still block and require receipt reconciliation.

### 0.1.12: revisit unexecuted plans without requiring an unrelated event

A text-only reply submits no game action and cannot end the standing goal. The
controller keeps it in history and revisits fresh facts after the configured idle
interval, backing off to at most five minutes for further unactioned replies.
The next request says what was not dispatched; status and strategic reviews expose
the reply count and scheduled delay. Native work still takes precedence. New user
goals, feedback and urgent body events bypass the planning pause; stop remains
immediate. No game command is inferred or fabricated from the plain text.

### 0.1.11: keep actionable surroundings in planner and strategic reviews

Nearby life, terrain and visible structures precede lengthy task geometry in the
context budget. The planner's receipt copy omits transport metadata and exact
duplicate receipt text; control processing and the original journal are unchanged.
Strategic reviews include these surroundings, both ends of bounded terminal results
and original handles. Hosts are asked to ground stages in this world's evidence and
the standing/user goal, rather than importing objectives from unrelated memories.

### 0.1.10: retain JSON-rich action outcomes under tight context budgets

Terminal fact previews are fitted against the complete serialized request, including
nested JSON escaping. A large native observation can now keep its outcome, bounded
preview and original handle alongside the latest inventory result. Budget diagnostics
also report facts omitted when even their handles cannot fit. Full originals remain
unchanged; this fix does not increase model calls or the configured context limit.

### 0.1.9: revise a delivered strategic stage without stacking goals

The review port distinguishes an undelivered goal from an active planning stage.
`inspect` returns its delivery state and whether the reviewing host may `revise`
its own active stage. A revision receives a durable UUID and links to the old
stage; it preserves running native work and the paused user-goal stack. Old
payloads and receipts remain intact. This is a strategy change, not a success
report or a native cancellation. Queued, paused, finished or user-owned stages
cannot be revised by the review port; fresh user intent fences stale reviews.

### 0.1.8: accept bounded sequential read batches

Providers may return multiple calls even when parallel calling is disabled. The
controller validates the complete response before dispatch, runs immediate reads
in order, and allows only one queued or acting tool as the final call. A failure,
stop request or native turn boundary leaves remaining calls explicitly marked as
not dispatched in model history. Native work still owns completion and queueing;
unknown outcomes still block replay.

### 0.1.7: keep the body connected during invalid planner replies

Repeated incomplete/malformed model replies have dispatched no native action.
They back off exponentially up to five minutes instead of disconnecting the
Minecraft client after the third rejection. Normal event/stop handling and
native reflexes stay alive; the next valid response clears the backoff. Exact
rejections remain in the private journal. Unknown native outcomes still stop
execution and require reconciliation rather than replay.

### 0.1.6: keep useful evidence in strategic reviews

The bounded main-brain summary retains more of the objective and inventory,
including tools previously hidden after a 70-byte prefix. It reports how long
health/inventory/food readings have been unchanged and the bounded read count.
These are observations, not a stuck verdict or a new trigger for model calls;
normal review intervals, queue ownership and optional host boundaries remain.

### 0.1.5: retain plans that did not submit work

Plain replies stay in bounded assistant history. The next dynamic tail records
that no action was dispatched from that reply, so an idle wakeup is not an
unexplained repeat of the same request. This does not force another inference,
submit a guessed action, or interrupt useful native work. The exact response
remains in the private decision journal.

### 0.1.4: retain bounded read activity across short history windows

The dynamic request tail includes successful read-call counts since the last
accepted body action in this runtime. Evicting old exchanges no longer hides a
long sequence of observations. Counts are bounded, do not establish a stall or
goal success, and do not block reads or script actions. Rejected actions do not
reset them. The planner still selects work from current evidence.

### 0.1.3: keep evidence instead of internal fact hashes

Model-visible facts omit internal revision hashes so they cannot crowd out the
latest action result. Original handles and full persisted observations remain
unchanged; stable instructions still precede the fresh state at the request tail.

### 0.1.2: preserve orientation and the standing objective

Ray previews retain the eye frame, measured world direction and native geometry
semantics. Relative pitch/yaw alone cannot describe where the player looked,
especially after mining overhead. Full receipts remain available by handle.
A submitted stage retains the standing objective as context while explicitly
keeping the stage's priority. The planner reports observed stage completion to
resume the standing goal; this remains an unverified report, not auto-completion.

### 0.1.1: invalid tool calls keep the body connected

Malformed arguments, unadvertised tool names, multiple simultaneous calls and
attempts to cross the controller's turn boundary are rejected before dispatch.
The exact model reply and a `dispatched: false` diagnostic remain in the private
decision journal. A correction notice goes at the next request's dynamic tail;
repeated invalid calls back off up to 60 seconds. The controller does not silently
reroute an unadvertised call or disconnect the player for this planning error.
Unknown native outcomes still block replay and require receipt reconciliation.

The optional strategic loop belongs here as well:

```python
from agent_mc_autonomy.review import ReviewPolicy, ReviewPort

reviews = ReviewPort(account_host_directory)
reviews.configure(ReviewPolicy(enabled=True))
envelope = reviews.offer()  # transport this to a persona; never call observe here
if envelope["offered"]:
    review = envelope["review"]
    # Send review['summary'] and its ID with your host's public API.
    # Afterwards record transport acceptance, not decision/playback success:
    reviews.delivered(review["id"], accepted=True)
    # The actual host decision calls one of:
    reviews.decide(review["id"], "inspect")
    reviews.decide(review["id"], "continue", reason="Current native work is progressing")
    # Or insert one concrete stage goal. Never automatically replace ongoing work.
    # revise updates only this review port's already-delivered active stage.
```

Only runtime publication creates reviews. Material changes and terminal task
results trigger bounded reviews, repeated successful looks do not count as
progress, and periodic review continues without audience chat. Death/runtime
failure can supersede an ordinary request. Current body/inventory/food/goal/queue
and original-query access remain useful; no accumulating prompt transcript or
separate summarizing model call is added. Stable planning instructions precede
dynamic facts at the request tail.

Review IDs, retries and results live in SQLite. Freshness/session/intent fences
reject late decisions after new user feedback. Two delivery attempts per review
and backoff bound unanswered requests. A lost acknowledgement is reconciled with
the durable goal mailbox. Optional review storage failure cannot kill gameplay.
The strategic port is disabled by default and never starts a stopped runtime.

Since 0.1.14, strategic review evidence also includes the current unresolved
tool error and its request/turn journal reference. A successful help lookup or
model response does not clear an execution failure. The diagnostic clears when
the planner obtains an accepted native execution, without claiming goal success.
Argument/schema dumps stay out of the host envelope; error text is bounded and
the original receipt or rejected decision remains available for investigation.

Viewer assembly uses the body's public extension ports and an explicitly
installed `mc-visual-console` checkout/catalog. Rendering code and assets remain
in that separate project. No viewer, speech engine or server is bundled here.

## Verification and source

Since 0.1.19, request assembly returns unused fresh-fact reserve to recent complete
tool exchanges after measuring the final dynamic tail. Whole tool pairs remain in
order and the existing serialized context bound still applies. Core spatial
observations support both `client-loaded-world` and `client-visible-world` sources;
the bounded projection retains unknown areas and original-query access. These
context fixes do not independently establish successful gameplay.

Since 0.1.20, compact action/observation tools retain the discovered backend's
scalar parameter names, types, enums and bounds. Long manuals stay available
through progressive help. Native validation and skill-specific
requirements are unchanged; an optional mode never becomes required for all skills.
The neutral `ownership.session_is_owned` probe checks an existing account lease
without creating state or starting a process. A held lease must be combined with
a fresh connected snapshot; it does not verify gameplay or revive a stopped host.

Since 0.1.21, host review stages carry explicit provenance and parent-goal IDs.
Only explicitly user-sourced goals are described as user intent; legacy records
remain unknown. Complete original ancestry is queryable through paged review
inspection, while the prompt keeps the current user goal and proposed stage.
Rejected calls with valid wire envelopes retain a matching failure result for
every call in the next request. Malformed envelopes remain in the original
journal without poisoning provider tool-history protocols.

Since 0.1.22, flat action/scout steps also retain every native composite parameter
structure, including observation sites/rays/bounds, build anchors and recipe grids.
Repeated property descriptions are removed; short numeric-array units remain.
This avoids hiding arguments that even basic skills need. The complete backend
schema and help remain authoritative; no new conditional requirements or parameter
aliases are invented. More structure can reduce history under a tight budget.

Since 0.1.23, an accepted host review revision of the same stage preserves
complete tool exchanges, including help and rejection results, for the next
budgeted request. New goals, user feedback and unknown-source revisions still
discard old-goal context. This does not cancel native work or change queue policy.

Since 0.1.24, a matched adapter can supply real input-token counting through the
public ContextCounter port. Unverified or failed counters retain the conservative
fallback with explicit units. Legacy repeated bag/queue/blocked reads also carry
their actual same-turn prior answer when available; raw journals remain unchanged.

Since 0.1.28, `commentary_observation` and `commentary_changes` expose fresh,
host-neutral speaking signals separately from strategic reviews. Inventory
quantity/durability churn and look-only tasks are quiet; meaningful health/hunger
transitions, new item types and useful native task results remain available.
Hosts choose wording, rate limits and voice delivery. Review acknowledgements
never instruct a host to speak, and a commentary opportunity is not playback or
verified goal completion. Raw facts and query handles remain intact for planning.

Since 0.1.29, queued observations (including stationary `find` in `mc_do`)
retain the last rejected body plan in the request tail, even after history is
evicted. A corrected read can resolve its own invalid arguments; an unrelated
accepted read cannot prove recovery of a body action. Rejected batches explicitly
report that their earlier steps did not run, so a feasible next action can be
submitted without repeating blocked optional searches. Native safety guards,
unknown-outcome blocking and raw receipts remain unchanged.

Since 0.1.30, an intervening failed observation and its cached retry also retain
the unresolved body rejection. Correcting that observation clears only its own
diagnostic; it cannot erase the body failure from the next planner request.

Since 0.1.31, Chat/Responses planners can explicitly set
`planner.parameters.tool_choice = "required"` on a provider that supports it.
This prevents text-only plans when tools are advertised; the model still chooses
the tool and arguments, and native validation remains authoritative. The default
is unchanged. Requests without tools omit this option. It does not guarantee a
useful body action or enable an unsupported provider capability.

Since 0.1.32, any newly accepted nonterminal native task ends the planning turn,
including a scout submitted while user feedback is awaiting its first body plan.
The coordinator waits for the native result instead of planning repeatedly from
an acceptance. Observation work still does not consume the feedback queue policy.

Compact main inspection selects at most three distinct retained native event
sources, reserving the latest explicit failed action when newer observations
would displace it. Selection uses terminal/action flags and structured results,
never receipt prose. Original execution/run/cursor/time and mixed result counts
remain; structured sample previews preserve failure and success within the
existing 700-byte allocation. `native_outcome_selection` reports omitted and
duplicate counts and the original detail path. No journal history is loaded.
The existing 3200-byte facts limit and current queue/stage delivery remain.

`prior_main_judgment` adds a small labeled historical view of the previous main
decision, with 300-byte reason and 180-byte goal previews and its original detail
path. It is model judgment, not world fact or user authorization. Current fresh
facts and later real results take precedence over old failures or judgments;
neither permits replay, automatic stage completion or revision. Changed
scope/run/episode requires fresh evidence. Immutable detail queries retain the
full original review projection, including all omitted rows and the prior
decision; native raw receipt detail remains with the existing archive tools.
This projection does not impose food rules or guarantee a better model decision.

Run `python -m pytest -q` here. Tests deny host SDK imports, network and service
launches; the isolated process test exercises both a fake autonomous planner and
queue-only operation. These tests do not prove live survival, actual model
capability, voice playback or all possible host integrations. Cortico integration
is supported by the neutral ports, not claimed as a shipped/tested adapter.

Version 0.1.37 preserves a submitted task's native blocked/partial/rejected
terminal as an actionable planner failure. A subsequent read or new acceptance
does not erase it. Six bounded recent outcomes remain changing evidence at the
request tail, with native archive references; successful body completion can
clear the active failure but never verifies the overall goal. Terminal event
receipts now use the same spatial projection as direct tool receipts, keeping
measured coordinates/directions without repeating full voxel arrays. Original
events and receipt journals remain unchanged and queryable. This fixes a known
failure-feedback gap; live sustained survival still needs separate observation.

The initial runtime was extracted from the user's autonomous plugin at
`jcs130/n.e.k.o_plugin_minecraft_autonomous@581e65b`. Its Apache-2.0 license is
preserved in this package. The sibling body retains its own license. The Neko
plugin now consumes this package at a fixed commit; it must not carry a second
copy of the controller, context policy or review scheduler.

## Checked ground-navigation update (0.1.38)

The explicit core distribution is now pinned to independent headless `agent-mc-world` 0.4.3.
It rejects damaging dry navigation drops, predicts imminent falls with the actual installed
physics engine and no longer exempts an observed deep fall because the goal is lower.
Source/build hashes and the isolated consumer checks remain mandatory. This update
does not establish long-term survival or authorize restarting another host.

## Action parameter projection (0.1.39)

Keep short native meanings for target, direction, mode, count and spatial inputs.
The compact scout description includes a legal inclusive voxel example; the action
description explains that find without direction only observes. Repeated read
attempts receive a changing request-tail notice to choose an action when facts
suffice or query a specific unresolved fact. This is advisory and does not
automatically move the body, interrupt work or claim progress.

Flat steps also retain concise native scalar applicability (for example control
duration and relative angles, and find/flee distance), plus the original shared
target semantics. A rejected string-valued `steps` receives its genuine array
shape and original schema pointer; JSON-looking text is never repaired or run.
Exact repeated single-call, fully rejected exchanges retain the latest complete
assistant/tool pair with bounded repeat provenance. Different arguments, errors,
corrections, reasoning or opaque provider state remain distinct; mixed exchanges,
successful work and uncertain outcomes are preserved. Original responses and
receipts remain in their journals. This reduces repeated context without promising
that a model will stop proposing invalid calls.

## Reuse attached viewer pages (0.1.42)

An internal viewer reports its actual attached stream count. Startup allows a
bounded four-second reconnect grace without blocking gameplay; an already
attached page is reused instead of opening another browser tab on each runtime
handover. With no attached page, automatic opening still happens once. External
viewer integrations keep their existing explicit opener behavior.

## Current food reserve in standalone reads (0.1.41)

Direct SDK facts now include the same synchronized food-reserve readout as host
events, with native item IDs for the planner. Hunger and non-food inventory no
longer have to be interpreted as food stock. Unconfirmed inventory remains
unknown; this read does not scan the world or consume host events.

## Inventory identity and recipe feedback (0.1.40)

Current verified inventory IDs are prioritized with inventory quantities in the
changing request tail. Replacing an unconfirmed snapshot clears those IDs; quantity
changes do not resend the identity map. Unknown IDs are identity errors, not evidence
that a known item is absent. Craft failure guidance distinguishes crafting-grid
recipes from furnace processing instead of recommending a guessed grid for every
missing recipe. No alias substitution, body action or additional model call is added.

## Optional same-decision narration (0.2.1)

Ordinary in-game conversation does not require the optional companion roster.
When the native `mc_do` schema advertises the `chat` skill, both context modes
explain how to choose a short, situational chat step, optionally alongside useful
work in the same native task. The planner may initiate or reply, without a chat
quota, wake timer or automatic broadcast. Local narration is a separate channel:
`_spoken_text` is an argument field, not a function or skill. Mistaking it for a
tool produces a specific pre-dispatch correction, never an implicit game message.
Original native chat delivery receipts are required; transport acceptance does
not establish that another player heard the message. Offline routing tests do
not establish future model sociability or autonomous survival.

`NarrationPort` is an optional host-neutral output contract. A frontend subscribes
to the owned actor/body binding and claims fresh lines for its own voice service.
With a subscription, the projected `mc_do` schema accepts optional
`_spoken_text` metadata, including for tool-only models. It is stripped before
validation/dispatch against the original native schema. The existing planning
response may alternatively carry exactly `{"spoken_text":"a short natural utterance"}`
in assistant content alongside its normal tool call. Other analysis text is not
implicitly speech. The supplied
persona, selected memories and recent conversation stay in their existing context
ports; no second model call, host SDK import or native queue is introduced.

The durable outbox retains at most 32 records, paces ordinary lines, expires
detached subscriptions after 15 seconds and unsent lines after 30 seconds, and
binds delivery to actor, world/account, runtime, native run, intent revision and
death episode. Claiming happens once before transport; unknown delivery is never
replayed. Stop or changed bindings revoke the old line. Audio acceptance and
playback evidence are separate from native work completion. A host without this
optional subscription keeps the existing autonomous behavior and prompt.


### Retaining server feedback across observations

Current `serverFeedback` facts receive space before large spatial observations at the changing request tail. Strategic host reviews include a bounded excerpt and the original fact reference. A later successful scout does not erase a prior server rejection. Feedback is historical evidence to interpret with current position and action receipts, not a new instruction, current permission or verified outcome. No additional model or speech request is made by this projection.

## Bounded authoritative state replacement (0.2.143)

The controller now shares the status publisher's bounded Windows replacement
retry. It retries the same flushed and fsynced candidate for at most 250 ms,
without repeating a native request or receipt callback. Permanent permission,
non-Windows and disk errors still fail visibly and preserve the previous
uncertainty fence. A real Windows reader handle held for 100 ms reproduces the
previous failure and verifies recovery. No model, game policy or core pin changes.
# Canonical report and wait inspections

`MinecraftBridge.inspect_report_review(record, review)` and
`select_execution_wait(observations, options)` forward to the advertised core MCP
contract. They keep no second hash/review policy, model loop or body queue. An
older core returns explicit `available:false`/`disposition:unknown`; there is no
permissive local fallback. Input remains caller-supplied evidence, and neither
inspection adopts a decision or proves game completion. Hosts still own report
delivery, stage checks, persistence and wakeup scheduling.
