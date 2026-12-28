# Recovering a rejected goal plan

Goal-plan errors include the failing operation path and the selected probe's
accepted fields. Independent errors in separate steps or probes are reported
together (up to eight paths, with an explicit remainder count). Repair guidance
is included once per source; the entire plan remains rejected, so valid pieces
cannot silently replace the old plan. Position and dropped-item errors include a complete shape
with placeholder values. Replace those placeholders with observed facts or the
intended target; the example is not an instruction to travel or gather items.

- `position` uses `region: [[x1,y1,z1],[x2,y2,z2]]` and `dimension`. It checks
  current containment, not whether a historical arrival occurred.
- `item` counts dropped items in an observable region. It cannot query a server
  commission by `key` or `field`, and a pile of emeralds does not prove a reward
  was claimed. Its 4096-cell observable-volume cap remains; position containment
  does not scan cells and does not share that cap.
- `status` reads only `health`, `food`, `oxygen` and `burning`. Equipment,
  commissions and server dungeon states have no implicit status field.
- Server replies, conversations and historical actions use a step's `judgment`
  instead of `verify`. Later `milestone` evidence remains a host judgment, not
  independent proof of success.
- A rejected `revise` reports `revise.plan[...]` and leaves the original goal
  and its evidence intact. It does not silently reinterpret unknown fields,
  save a partial plan, or mark a step complete.

Goal bookkeeping neither starts nor pauses body tasks. After a schema failure,
keep the intended result and choose a suitable evidence source; do not substitute
an unrelated predicate merely to make the plan parse.

The repair hints address repeated argument guessing. They do not establish that
a model will follow the hint or that live request latency has improved. Test the
packaged SDK/MCP rejection and repaired submission before adopting an update.

## Verifying a paved connection

A road goal needs evidence at both ends and along the route. Use surface
block coordinates, one block below the traveler's feet. Survey both ends
before committing to a route. Replace this example with the observed
world key, surface IDs and positions.

```json
{"add":{"text":"Connect the two gates with a cobblestone path","plan":[{"do":"Pave the path between gates","verify":{"source":"path","dimension":"minecraft:overworld","at":[0,64,0],"to":[8,66,0],"is":"cobblestone","minCells":9}}]}}
```

The check counts both ends of the shortest connected route. It requires
a full solid block of the specified material, two blocks of headroom,
cardinal steps with at most one block of height change, and room to jump
above the lower block. A single block cannot certify a multi-cell build.
An observation that a connection is missing may answer a survey question.
It leaves a construction goal open.

For a one-block-wide proposal, use `mc_blueprint` with
`{"plan":{"kind":"road","key":"gate-path","width":1,"from":[0,64,0],"to":[8,66,0]}}`.
The proposal authorizes no work. Inspect the anchor, materials, access and
conflicts before building. Walk the finished route within loaded chunks.
The survey can accumulate visible surfaces around bends in the current
connection and world. Subsequent changes or missing chunks can invalidate
the proof before closure. Split long routes at shared endpoints.

For a horizontal retry of `goto`, pass `[x,z]`. A recent local target can
make the same X and Y look like an unintended long-distance detour. In
that case the executor keeps the existing task and asks for correction.
Use a verified three-coordinate destination to disambiguate the move.
