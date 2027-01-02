# Dynamic companion holds

This is an opt-in host admission rule. It grants no control or game permissions. An offline
owner or a temporary handoff does not by itself create a hold.

## Registration

1. Identify each deliberately stopped role in an approved, complete health baseline. Keep
   the authenticated discovery record from the same server and original assignment.
   Match the role ID, character UUID and body UUID to the original owner. A name, a directory,
   an empty roster and a previous health row alone cannot establish ownership. If the
   original assignment is missing or ambiguous, leave the operation blocked.
2. Verify that the role was already stopped and released, with no open work, dialogue or
   unknown receipts. Drain normally, require the terminal health snapshot from the same
   process and confirm exit. Keep a cold backup. Only change the registry while offline.
3. In a private staging copy create `stateDirectory/stopped-roles.json` in UTF-8 without BOM.
   Use lowercase canonical UUIDs and the exact discovery keys. Keep all rows in one document.
   The following shows the shape only. Substitutions must come from the original evidence.

```json
{
  "schema": 1,
  "serverId": "<configured server>",
  "roles": [
    {
      "id": "<existing guide_ or maid_ role key>",
      "bodyId": "<body UUID>",
      "characterId": "<character UUID>",
      "ownerId": "<original owner UUID>"
    }
  ]
}
```

4. Put the independently reviewed lowercase SHA-256 of the file bytes in the service
   settings as `stoppedRolesSha256`. Preserve both files in every compatible recovery
   copy. The digest binds the roster to trusted settings. It does not authenticate whoever
   can replace both files. Keep the settings, source evidence and manifest private.
5. Test normal startup and a cold restore separately. Check the stopped identities have
   zero binds, actions and model calls. Every other seat must match its approved identity
   and control mode, including any externally occupied seat.

The service rejects a missing half of the pair, a changed digest, invalid role keys,
duplicate identities, a different server and conflicting static assignments. The registry
reserves prior social bodies and existing or proposed resident assignments. Discovery
skips exact matches before attaching a host. A partial identity collision is excluded
and reported as `conflict`. A read failure reports `unavailable`. The original in-memory
holds remain in force. A new owner or a new body requires separate review.

## Read-only comparison

Run the checker against local snapshots using the same supported host package. Pass
the reviewed pin independently of the captured health file. The roster is the original
authenticated native body response, including the stopped identities.

```sh
python -m agent_mc_harness.check_stopped_roles \
  --state "$RECOVERY_STATE" --server-id "$SERVER_ID" --sha256 "$APPROVED_PIN" \
  --roster "$ORIGINAL_ROSTER" --baseline "$BEFORE" --shutdown "$DRAINED" --recovered "$AFTER"
```

The command returns aggregate counts or a nonzero exit. An unstarted seat has no runtime
row. The report carries `stoppedRoles` with schema, digest, count and status. Require
`verified`, then compare the exact union of the pinned holds and live rows against the
approved baseline. Equal totals alone are insufficient. A later restart may use an already
registered baseline only when its held digest matches throughout and its complete membership
has been independently confirmed. Hosts without positive external lease evidence cannot
verify an externally occupied seat. A closing or failed seat never qualifies.

The comparison covers identity and local shutdown evidence only. Independently verify the
expected inventory, source and freshness of every snapshot, other live owner assignments,
service version, actual process exit, current native leases and idle state. Run all existing
player, maintenance, world, lock and rollback checks before considering a release.

## Rollback and release

Keep the same reviewed holds on cold restore and verify all restored files before starting.
If the previous host lacks hold support, keep the supervisor paused until a compatible
build is available. Starting that host can rebind an inactive body. Do not remove both
files to make a check pass. To authorize a release, review the new roster offline and update
its pin together with it. An explicitly reviewed empty list removes the last hold.
