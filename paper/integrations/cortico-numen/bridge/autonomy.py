"""Local gate only. Never calls a game operation or reconciles a receipt."""


def idle_owned_body(owns, actions, skills, journal, body_id):
    if not owns() or actions or skills.busy:
        return False
    current = skills.state()
    if current.get("status") != "idle" and (
        current.get("terminal") is not True or current.get("status") not in {"completed", "failed", "rejected", "cancelled"}
    ):
        return False
    # Inspect only the current head. Historical unknowns stay in the journal
    # and must still be checked by their original IDs before any related work.
    head = journal.db.execute("SELECT id FROM dispatch WHERE body=? ORDER BY rowid DESC LIMIT 1",
                              (body_id,)).fetchone()
    if not head:
        return True
    receipt = journal.receipt(body_id, head[0])
    return bool(receipt and receipt.terminal is True and receipt.status not in {"accepted", "unknown", "pending"})
