"""Local gate only. Never calls a game operation or reconciles a receipt."""


def idle_owned_body(owns, actions, skills, journal, body_id, *, checked_columns=(), stopped_parent=None,
                    verified_return=None):
    if not owns() or actions or skills.busy:
        return False
    current = skills.state()
    if current.get("status") != "idle" and (
        current.get("terminal") is not True or current.get("status") not in {"completed", "failed", "rejected", "cancelled"}
    ):
        if (not stopped_parent or current.get("status") != "unknown" or current.get("terminal") is not False
                or current.get("request_id") != stopped_parent):
            return False
    # Inspect only the current head. Historical unknowns stay in the journal
    # and must still be checked by their original IDs before any related work.
    head = journal.db.execute("SELECT id FROM dispatch WHERE body=? ORDER BY rowid DESC LIMIT 1",
                              (body_id,)).fetchone()
    if not head:
        return True
    receipt = journal.receipt(body_id, head[0])
    # This is a local precondition only. The caller must still verify every
    # outstanding column under a current native sample and the same lease.
    if (verified_return and head[0] == verified_return and receipt and receipt.verb == "command"
            and receipt.status == "accepted" and receipt.terminal is False):
        # Only evidence from the same run can release occupancy. Its effect is still
        # unverified and GoalAttempts permanently excludes the original goal.
        return True
    if head[0] in checked_columns and receipt and receipt.status == "unknown":
        return True
    return bool(receipt and receipt.terminal is True and receipt.status not in {"accepted", "unknown", "pending"})
