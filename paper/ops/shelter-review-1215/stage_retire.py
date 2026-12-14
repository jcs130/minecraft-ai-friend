"""Stage a single retired v1 shelter certificate in a new, offline ledger.

Use a fresh, quiescent source for an actual release. A live read is a dry run
only. No game commands, installation, changes to the input or kit resets.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import time
import uuid


SUBJECT = "shelter_basic"
REASON = "insufficient_shelter_evidence"
LIMIT = 16_777_216  # ProfessionLedger maximum


def require(ok, message):
    if not ok:
        raise ValueError(message)


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "duplicate ledger key")
    return result


def reject_number(_):
    raise ValueError("non-finite number")


def parse(raw):
    return json.loads(raw, object_pairs_hook=unique, parse_constant=reject_number)


def obj(parent, key):
    value = parent.get(key)
    require(isinstance(value, dict), f"missing or invalid {key}")
    return value


def check_certificate(cert, owner, run_id, now):
    require(cert.get("assessmentId") == SUBJECT and cert.get("runId") == run_id,
            "certificate or original run mismatch")
    require(cert.get("state") == "submitted" and cert.get("marketToken") == "",
            "expected a submitted non-market exam")
    proof = obj(obj(cert, "proofs"), "shelter")
    require(proof.get("policy") == "bed_and_roof_v1" and proof.get("ready") is True,
            "only a v1 bed-and-roof pass may be retired")
    require(proof.get("actorUuid") == owner and proof.get("runId") == run_id,
            "shelter proof belongs to a different actor or run")
    require(obj(obj(cert, "measurements"), "houseChecks") == proof,
            "measurement and proof disagree")
    submitted = cert.get("submittedAt")
    start, observed = cert.get("startedAt"), proof.get("observedAt")
    require(all(type(t) is int for t in (start, observed, submitted, now))
            and proof.get("startedAt") == start and 0 < start <= observed <= submitted <= now,
            "invalid evidence timeline")
    return submitted


def retire(raw, owner, run_id, now):
    """Return candidate bytes and status. Repeated archived requests preserve exact bytes."""
    for value in (owner, run_id):
        require(str(uuid.UUID(value)) == value and uuid.UUID(value).int != 0, "expected canonical UUID")
    require(len(raw) <= LIMIT, "source ledger too large")
    root = parse(raw.decode("utf-8"))
    require(isinstance(root, dict) and type(root.get("schemaVersion")) is int
            and root["schemaVersion"] == 1, "unsupported ledger")
    obj(root, "uniqueOwners")
    academy = obj(obj(obj(root, "players"), owner), "academy")
    certs = obj(academy, "certificates")
    if "shelterRecheck" in academy:
        archive = obj(academy, "shelterRecheck")
        require(SUBJECT not in certs and archive.get("runId") == run_id
                and archive.get("reason") == REASON, "another retirement or new certificate exists")
        revoked = archive.get("revokedAt")
        require(type(revoked) is int and revoked <= now, "invalid retirement time")
        submitted = check_certificate(obj(archive, "certificate"), owner, run_id, revoked)
        require(archive.get("submittedAt") == submitted, "archive timestamp mismatch")
        require("active" not in academy or obj(academy, "active").get("runId") != run_id,
                "archived run still active")
        return raw, "already_retired"

    cert = obj(certs, SUBJECT)
    submitted = check_certificate(cert, owner, run_id, now)
    if "active" in academy:
        active = obj(academy, "active")
        if active.get("runId") == run_id:
            # Never discard another exam or a conflicting version of this run.
            definition = active.get("definition")
            subject = parse(definition) if isinstance(definition, str) else None
            require(isinstance(subject, dict) and subject.get("id") == SUBJECT,
                    "different active exam")
            expected = {k: v for k, v in cert.items() if k not in ("assessmentId", "version")}
            require({k: v for k, v in active.items() if k != "definition"} == expected,
                    "active record conflicts with submitted proof")
            del academy["active"]
    academy["shelterRecheck"] = {
        "runId": run_id,
        "submittedAt": submitted,
        "revokedAt": now,
        "reason": REASON,
        "certificate": certs.pop(SUBJECT),
    }
    candidate = json.dumps(root, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    require(len(candidate) <= LIMIT, "candidate ledger too large")
    return candidate, "retired"


def stage(source, target, owner, run_id):
    source = source.resolve(strict=True)
    require(source.is_file() and source.stat().st_size <= LIMIT, "invalid source")
    dest = target.resolve()
    require(dest != source and dest.suffix.lower() == ".json", "use a new JSON file")
    require(not any(p.name.casefold() == "plugins" or (p / "server.properties").is_file()
                    for p in dest.parents), "output must be outside the server tree")
    raw = source.read_bytes()
    result, status = retire(raw, owner, run_id, time.time_ns() // 1_000_000)
    require(source.read_bytes() == raw, "source changed while staging")
    # O_EXCL protects existing paths, including hardlinks, from replacement.
    with open(
            target, "xb", opener=lambda path, flags: os.open(path, flags, 0o600)) as handle:
        handle.write(result)
        handle.flush()
        os.fsync(handle.fileno())
    require(target.read_bytes() == result, "staged file readback mismatch")
    return {"status": status, "inputSha256": hashlib.sha256(raw).hexdigest(),
            "outputSha256": hashlib.sha256(result).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--owner", required=True)
    parser.add_argument("--run-id", required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(stage(args.input, args.output, args.owner, args.run_id)))
    except (ValueError, OSError, RecursionError) as exc:
        parser.exit(1, f"staging rejected: {exc}\n")


if __name__ == "__main__":
    main()
