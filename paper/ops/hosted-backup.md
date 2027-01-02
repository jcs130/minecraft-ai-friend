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

Before changing a writer, the manager persists `hosted-backup-intent.json` with the operation ID, original process IDs, UUID, original pause state and phase. An unfinished record blocks another scheduled attempt. If the manager exits abruptly or the pause acknowledgement is lost, inspect that record, the live process identities and the original receipts before reconciling. The next invocation does not claim a previous hold or repeat its pause request.

If an active original result remains unknown or the drain times out while the original controller is available, the backup skips game shutdown and releases its own shared hold while verifying it is safe to resume. An already paused loop remains paused. If the configured external Cortico listener is absent, the scheduled backup logs a specific refusal and skips the stop rather than overriding an operator stop. A cold-copy failure still follows normal game restart and hosted recovery. When the game cannot be restarted, the shared hold and external pause remain for inspection.

After a successful game restart, the manager removes only the hold it acquired. The existing shared supervisor admits the registered body and refreshes its MCP session. The same external Cortico process then recovers control. The manager waits for the original native body and fence plus shared service health before lifting its external pause. If recovery cannot be confirmed, inspect the manager log and confirm the original seat and its requests before resuming. Preserve original request IDs.

The setup applies to the scheduled cold backup path. Check the actual installed script, the supervisor and bridge versions, and the private profile in an isolated rollout before enabling it on the production host.

## Reviewed content windows

The optional `reviewed-hosted-drain-v2` flow requires a separately reviewed content handler, a live game and the required host profile. The standard content policy does not authorize this mode. A manager update alone cannot enable it. Keep the existing release and rollback digests and all site-specific lifecycle hooks under review. A queued plan must have one attempt only. Do not schedule retries after cancellation.

The content handler supplies the following callbacks inside the existing maintenance locks.

| Callback | Required evidence |
| --- | --- |
| `New-HostedReleaseWindow`, `Assert-HostedReleaseAdmission` | Verify the plan and single game process. Capture the roster, character and body bindings, epoch, controllers and original active set. Reject an uncertain or pre-paused seat. Require proof that every inactive seat can stay inactive throughout recovery. |
| `Assert-HostedReleaseEnvironment` | Abort on new logins including short visits, human or unresolved participants, work, dialogue, active sessions or unsafe conditions. Preserve the original request IDs. |
| `Test-HostedReleaseDrained` | Require a clean shutdown of all hosted writers with the original bindings. The manager also checks the controller, fresh lease and original native receipts. |
| `Wait-HeldContentWindow`, `Assert-HeldContentWindow` | Hold one operation throughout the full announcement period, refreshing evidence and setting the notice and completion flags only for this window. Recheck the final plan and roster. |
| `Assert-HostedStopBoundary` | Recheck after the save flush, immediately before sending the stop. Preserve transport on a veto. |
| `Close-HostedReleaseWindow`, `Test-HostedReleaseRecovered` | Close observation handles, then verify the restored bindings and original running set before resuming the same controller. |

A cancellation before the first notice stays silent. A veto after a notice sends a cancellation. A lost stop response or an unconfirmed JVM exit leaves the pause and the operation record in place for manual reconciliation. Never infer successful content installation from a completed writer recovery. Verify the cold snapshot, installed bytes and active version separately.

Run `tests/hosted-window.test.ps1`, `tests/hosted-backup.test.ps1` and `tests/server-stop-exit.test.ps1` in separate PowerShell processes. The first suite exercises the scheduled entry and the actual control flow with synthetic services. Also test the reviewed handler with an isolated server, including rollback, joins during the countdown and interruption with an outstanding action.
