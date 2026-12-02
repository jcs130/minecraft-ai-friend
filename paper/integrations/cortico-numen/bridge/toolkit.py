"""Render a reviewed Lua toolkit function with typed arguments for the native sandbox."""
from functools import lru_cache
from hashlib import sha256
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent.parent / "toolkit"
MANIFEST = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
METHODS = frozenset(MANIFEST["methods"])
FIELD = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


def lua_value(value):
    if type(value) is bool:
        return "true" if value else "false"
    if type(value) is int:
        return str(value)
    if isinstance(value, str) and all(ord(c) >= 32 or c in "\b\f\n\r\t" for c in value):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list):
        return "{" + ",".join(lua_value(v) for v in value) + "}"
    if isinstance(value, dict) and all(isinstance(k, str) and FIELD.fullmatch(k) for k in value):
        return "{" + ",".join(f"[{lua_value(k)}]={lua_value(v)}" for k, v in sorted(value.items())) + "}"
    raise ValueError("invalid_lua_toolkit_argument")


@lru_cache(maxsize=len(METHODS))
def method_source(name):
    if name not in METHODS:
        raise ValueError("lua_toolkit_method_not_registered")
    data = (ROOT / f"{name}.lua").read_bytes()
    if sha256(data).hexdigest() != MANIFEST["methods"][name]["sha256"]:
        raise ValueError("lua_toolkit_method_integrity_mismatch")
    return data.decode("utf-8").rstrip()


def program(name, arguments):
    source = method_source(name)
    return f"local method = (function()\n{source}\nend)()\nreturn method(numen_hosted, {lua_value(arguments)})\n"


def at(arguments):
    return {axis: arguments[axis] for axis in "xyz"}
