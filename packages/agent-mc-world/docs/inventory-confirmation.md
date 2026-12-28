# Inventory confirmation and split server updates

The shared Mineflayer executor confirms one inventory click from server packets,
not from Mineflayer's optimistic local window. SDK, MCP and World adapters use the
same barrier.

A complete `window_items` frame can precede its final `set_slot` cursor or slot
update. Recheck the accumulated authoritative frame after those updates. The
frame must belong to the current window instance, have arrived after dispatch,
and match every predicted changed slot and the cursor. An old complete frame,
an unrelated window, or a different stack/count cannot confirm the click.

This reconciliation sends no additional click and starts no reconnect. Once the
operation has timed out, it remains an unknown result; the existing fresh full
snapshot recovery applies. Do not replay the previous transfer or crafting
operation because a later inventory read becomes available.

Inventory uncertainty pauses item changes. Read-only observation, conversation,
and safe movement that needs no item use remain possible. A disconnected body
still requires a new connection and fresh observations before any action.

Regression coverage uses the pinned native Mineflayer inventory plugin and
1.21.1 packets, including delayed cursor/slot completion and stale or mismatched
frames. This establishes the protocol failure mode; it does not identify an
unrecorded live packet sequence or prove improved gameplay after deployment.

## Moving items through an open container

The `take` and `stow` step decisions use `unit: "items"` for an attempted
open-window transfer. They match the selected container contents against the
player-slot change. A closed-window receipt records `completed` and `remaining`
as quantities. For example, taking up to 12 when the container has 5 produces
`status: "partial", completed: 5, remaining: 7`. A one-sided change leaves the
amount unknown. Read `next_safe_read` and the original container before retrying.

Consecutive steps can keep the same container open. Such an intermediate step
may report temporary changes in both halves of the window, with `status: "unknown"`
and null quantities pending close. A dependent next step can still use the window.
When these steps move the same item in opposite directions, the final net count
alone cannot certify either transfer separately.

## Occupied offhand replacement

Modern player-inventory offhand equipment uses one confirmed exchange, rather
than holding the requested item on the mouse cursor. A hotbar source uses the
ordinary number-key action on the offhand slot. A stored source uses the
protocol's F-key action (`window_click` mode 2, button 40) directly on that source.
The displaced offhand goes to the source slot. All unrelated hotbar slots and
the selected hotbar remain unchanged, including with a full inventory. This
needs no free space, discard, item-name filter or server-specific rule. The
pinned window library omits F-key prediction; the core supplies it only for the
modern player inventory, before the existing server-confirmation barrier.

Borrowing an unrelated hotbar slot can fail when a server protects a shortcut
item there. A simulated server independently reproduces that refusal and the
resulting source/hotbar mismatch on 1.20.6 and 1.21.1. The F-key path avoids
moving that unrelated item; it does not bypass a refusal affecting either
intended slot. There is no fallback click or retry after a denied F-key swap.
Historical live mismatch logs did not record stack values, so this reproduction
does not by itself establish the exact cause of every earlier live refusal.

After the requested offhand and empty cursor have been server-confirmed, the
equipment operation is done. Do not send a third click to restore a preferred
inventory layout: the live 2026-10-18 task reached the requested shield at
13:55:32.553, then an unnecessary restoration produced mismatched slots and a
false overall failure/quarantine. The original failed task remains failed in
the audit; later state recovery does not rewrite that history.

Each exchange still requires the actual server slots and cursor to match. A
denied exchange stops the sequence without retry, cursor pickup or reporting
success. The latest known source slot may have changed if an earlier exchange
succeeded, so query actual inventory before deciding another operation. Existing
unknown-outcome recovery remains in force; this does not bypass server rules.

Timeout diagnostics distinguish a missing post-dispatch full snapshot from an
already received snapshot with mismatched slots or cursor. For up to eight
mismatched slots they now retain the authoritative pre-dispatch, predicted and
actual item IDs/counts/damage and a SHA-256 identity digest, plus mode/button and
cursor differences. Missing pre-dispatch evidence stays missing. Digests cover
components/NBT without logging custom names, lore, profiles or their raw data;
omitted detail counts are explicit. Both failures preserve the original result;
a later recovery does not promote it to a successful equip.

`equipment-offhand-native.test.ts` uses the actual pinned Mineflayer inventory
plugin on 1.20.6 and 1.21.1, including named item data, full inventories, retained
items and selected hotbar, rejection and no replay. Its simulated server reproduces the
cursor-swap failure mode; production acceptance requires a separate live equip
and fresh post-operation inventory read.

Protocol implementation reference:
[PrismarineJS window click handling](https://github.com/PrismarineJS/prismarine-windows/blob/master/lib/Window.js),
[MCProtocolLib offhand action](https://github.com/GeyserMC/MCProtocolLib/blob/master/protocol/src/main/java/org/geysermc/mcprotocollib/protocol/data/game/inventory/MoveToHotbarAction.java),
and [Minepacks shortcut protection](https://github.com/GeorgH93/Minepacks/blob/de3be4a46814ac83580a0edbbadbba7b6456d26f/Minepacks/src/at/pcgamingfreaks/Minepacks/Bukkit/Listener/ItemShortcut.java).

## Bounded live validation

On 2026-10-20, a new native-queue request after a fresh Java 1.21.1 inventory
read equipped a stored trident and restored the original shield. Both exchanges
used mode 2/button 40; each changed only source slot 22 and offhand slot 45 and
received a matching server confirmation. After the round trip all inventory
slots, counts, selected hotbar and empty cursor matched the pre-test snapshot.
The old unknown operation was not replayed. This validates the new exchange
path on that live connection, not the exact cause of earlier unrecorded stack
mismatches, autonomous decision quality or long-term survival.

## Container transfers and stable conflicts

When using native deposit and withdrawal helpers, hold the window open
through the last click. Compare the expected final contents of every
touched slot and the cursor with the latest server frame. A native error
still fails the transfer even if part of the move reached the server.
Read back both inventories before planning any remainder.

For an eligible move with a settled native call, a fresh full frame in the
same window and a matching empty cursor, a persistent slot disagreement
can settle early. Each relevant update restarts the quiet interval, bounded
between 350 and 1500 ms based on ping. Reconciliation returns `rollback`,
credits no success and sends no retry. Missing full frames or uncertain
cursor contents retain the full confirmation deadline. A late matching
update within the interval can still confirm the original operation.
