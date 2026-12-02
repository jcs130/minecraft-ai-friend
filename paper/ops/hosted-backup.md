# Cold backups with hosted NPCs

The normal `manage-server.ps1 Backup` action can drain the hosted NPC writers before saving and stopping the game. Configure it on the host with `hosted-backup.private.json` in the operations directory. The private file contains references to the installed service files and never contains a token.

| Field | Value |
| --- | --- |
| `schema` | `1` |
| `controllerPort` | External Cortico daemon's loopback port |
| `roleId` | The existing external controller's stable role ID in the shared roster |
| `python` | Absolute path to the hosted environment's Python executable with MCP installed |
| `seat` | Absolute path to the external Cortico daemon's existing private seat binding |
| `sharedHold` | Absolute path to the shared supervisor's existing maintenance pause file |
| `supervisor` | Absolute path to the shared supervisor's coordination status |
| `sharedHealth` | Absolute path to the shared NPC service's health status |

Install the two helpers alongside the operations script. The operations host already has a shared `maintenance-flow.lock`. The backup takes its byte-range lock in addition to the normal manager lock. Apply the manager diff to the deployed manager if it has local lifecycle hooks.

For an online backup, the game must still be available while the external loop acknowledges the pause and drains its work. The shared supervisor holds new NPC starts and the shared actors continue polling their existing request IDs until their in-flight work reaches a terminal state. The manager waits for the old shared wrapper and service to exit. It verifies the same native UUID and fence and checks the latest hosted transport's outstanding IDs. The readback does not dispatch gameplay or update ledgers. A blocked native receipt is evidence that native execution stopped and cannot establish gameplay success.

If any active original result remains unknown or the drain times out, the backup skips game shutdown and releases its own shared hold while verifying the original controller is safe to resume. An operator's existing loop pause is preserved. A cold-copy failure still follows normal game restart and hosted recovery. When the game cannot be restarted, the shared hold and external pause remain for inspection.

After a successful game restart, the manager removes only the hold it acquired. The existing shared supervisor admits the registered body and refreshes its MCP session. The same external Cortico process then recovers control. The manager waits for the original native body and fence plus shared service health before lifting its external pause. If recovery cannot be confirmed, inspect the manager log and confirm the original seat and its requests before resuming. Preserve original request IDs.

The setup applies to the scheduled cold backup path. Check the actual installed script, the supervisor and bridge versions, and the private profile in an isolated rollout before enabling it on the production host.
