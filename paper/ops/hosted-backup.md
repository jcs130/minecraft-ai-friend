# Cold backups with hosted NPCs

The scheduled `manage-server.ps1 ScheduledBackup` action drains hosted NPC writers before saving and stopping the game when a host profile is configured. Store `hosted-backup.private.json` in the operations directory. The private file contains references to the installed service files and never contains a token.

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

Install the two helpers alongside the operations script. The operations host already has a shared `maintenance-flow.lock`. The scheduled action takes its byte-range lock in addition to the normal manager lock. Coordinated release callers that hold the shared lock and have already stopped the game continue to call `Backup`. Apply the manager diff to the deployed manager if it has local lifecycle hooks. A hosted installation should invoke `ScheduledBackup -RequireHostedBackupProfile` in its scheduled task or wrapper. It then fails explicitly if the private profile goes missing. Other hosts can use `ScheduledBackup` with the original unhosted backup behavior.

For an online backup, the game must still be available while the external loop acknowledges the pause and drains its work. The manager uses its existing player and challenge checks before and after the drain. The shared supervisor holds new NPC starts and the shared actors continue polling their existing request IDs until their in-flight work reaches a terminal state. The manager waits for the old shared wrapper and service to exit. It verifies the same native UUID and fence and checks the latest hosted transport's outstanding IDs. The readback does not dispatch gameplay or update ledgers. A blocked native receipt is evidence that native execution stopped and cannot establish gameplay success.

### Shared pause marker and independent controller

When the external seat and the shared supervisor use the same pause path, update the Cortico bridge first. Both \`bridge/hosted.py\` and \`bridge/recovery.py\` must be active in the same release. Confirm that the old process is gone and the original body has an active harness fence before installing the matching manager and backup helper. Preserve local manager hooks.

The manager atomically publishes its existing operation marker. A manual pause still releases the native body. During a scheduled cold backup the bridge closes action intake and keeps the original session. It waits for pending actions and skill sequences, checks the same boot and epoch with a native heartbeat, and writes a short-lived receipt scoped to this operation beside the hold. No raw boot values or credentials are included. A replacement bridge cannot attach while the marker is present.

The manager checks the exact operation, body, idle flag and epoch and requires a receipt no older than ten seconds. It independently checks the original controller and game processes, shared shutdown, paused idle loop, native harness fence, pending work and terminal original receipts. It repeats those checks after the last player and challenge checks. An old bridge, a stale receipt or a changed epoch blocks the stop. Never use a plain backup to work around a failed drain.

Isolation tests cover the paused bridge, the manager state machine, and loss of ownership between checks. A simulated stop and start cannot confirm a real login or client delivery. Record live checks separately and keep each release plan inactive until the coordinated window.

Before changing a writer, the manager persists `hosted-backup-intent.json` with the operation ID, original process IDs, UUID, original pause state and phase. An unfinished record blocks another scheduled attempt. If the manager exits abruptly or the pause acknowledgement is lost, inspect that record, the live process identities and the original receipts before reconciling. The next invocation does not claim a previous hold or repeat its pause request.

If an active original result remains unknown or the drain times out while the original controller is available, the backup skips game shutdown and releases its own shared hold while verifying it is safe to resume. An already paused loop remains paused. If the configured external Cortico listener is absent, the scheduled backup logs a specific refusal and skips the stop rather than overriding an operator stop. A cold-copy failure still follows normal game restart and hosted recovery. When the game cannot be restarted, the shared hold and external pause remain for inspection.

After a successful game restart, the manager removes only the hold it acquired. The existing shared supervisor admits the registered body and refreshes its MCP session. The same external Cortico process then recovers control. The manager waits for the original native body and fence plus shared service health before lifting its external pause. If recovery cannot be confirmed, inspect the manager log and confirm the original seat and its requests before resuming. Preserve original request IDs.

The setup applies to the scheduled cold backup path. Check the actual installed script, the supervisor and bridge versions, and the private profile in an isolated rollout before enabling it on the production host.
