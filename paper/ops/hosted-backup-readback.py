"""Read the bound Numen body and its outstanding original requests for cold backup."""
import argparse
import asyncio
import json
import re
import sqlite3
from contextlib import asynccontextmanager, closing
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from mcp import ClientSession
from mcp.client import streamable_http


@asynccontextmanager
async def connect(url: str, headers: dict):
    legacy = getattr(streamable_http, "streamablehttp_client", None)
    if legacy:
        async with legacy(url, headers=headers) as streams:
            yield streams
        return
    import httpx2

    async with httpx2.AsyncClient(headers=headers, follow_redirects=False, trust_env=False) as http:
        async with streamable_http.streamable_http_client(url, http_client=http) as streams:
            yield streams


def pending_originals(directory: Path, body: str) -> list[str]:
    path = directory / "hosted-tasks.sqlite3"
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)) as database:
        database.execute("PRAGMA query_only=ON")
        # Older transport generations remain in the ledger for historical
        # readback. Drain only the most recent connection's outstanding work.
        rows = database.execute(
            "SELECT id FROM calls WHERE body=? AND epoch=(SELECT epoch FROM calls WHERE body=? "
            "ORDER BY rowid DESC LIMIT 1) AND status IN ('accepted','unknown') ORDER BY rowid LIMIT 33",
            (body, body),
        ).fetchall()
    if len(rows) > 32 or any(not re.fullmatch(r"[A-Za-z0-9_.:-]{1,96}", row[0]) for row in rows):
        raise ValueError("outstanding_originals_unbounded")
    return [row[0] for row in rows]


async def sample(seat: dict, drain: bool) -> dict:
    body, owner = str(UUID(seat["bodyId"])), str(UUID(seat["ownerId"]))
    url = urlsplit(seat["endpoint"])
    if (url.scheme, url.hostname, url.path) != ("http", "127.0.0.1", "/mcp") or (
        url.username is not None or url.query or url.fragment
    ):
        raise ValueError("protected_loopback_required")
    key_file = Path(seat["tokenFile"])
    journal = Path(seat["journalDirectory"])
    if not key_file.is_absolute() or not journal.is_absolute():
        raise ValueError("absolute_private_paths_required")
    args = {"companion": body, "expectedOwner": owner, "expectedName": seat["name"],
            "serverId": seat["serverId"], "boot": str(uuid4()), "epoch": 0}
    headers = {"Authorization": "Bearer " + key_file.read_text(encoding="utf-8-sig").strip()}
    async with asyncio.timeout(8), connect(seat["endpoint"], headers) as streams:
        async with ClientSession(*streams[:2]) as session:
            await session.initialize()

            async def read(op, **values):
                response = await session.call_tool("hosted_body", {**args, "op": op, **values})
                if getattr(response, "is_error", getattr(response, "isError", False)):
                    return {}
                structured = getattr(response, "structured_content", getattr(response, "structuredContent", None))
                if isinstance(structured, dict):
                    return structured
                if len(response.content) == 1 and response.content[0].type == "text":
                    return json.loads(response.content[0].text)
                return {}

            facts = await read("facts")
            if facts.get("roleUuid") != body or facts.get("bodyKind") != "numen":
                raise ValueError("original_body_unavailable")
            result = {key: facts.get(key) for key in ("roleUuid", "ready", "fenced", "mode", "epoch", "workPending")}
            if drain and facts.get("workPending") is False:
                originals = pending_originals(journal, body)
                receipts = []
                for request in originals:
                    receipt = await read("result", id=request)
                    state = receipt.get("state") if receipt.get("id") == request else None
                    receipts.append({"id": request, "state": state})
                result["originalReceipts"] = receipts
            return result


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("seat", type=Path)
    cli.add_argument("--drain", action="store_true")
    arguments = cli.parse_args()
    try:
        seat = json.loads(arguments.seat.read_text(encoding="utf-8-sig"))
        print(json.dumps(asyncio.run(sample(seat, arguments.drain))))
    except Exception as error:
        # Transport exception text can include authentication or native data.
        print(json.dumps({"errorType": type(error).__name__}))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
