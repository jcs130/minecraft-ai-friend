"""Local-only Minecraft Java status and ping. No login, query protocol, operator access or voice traffic."""
import argparse
import io
import ipaddress
import json
import os
import re
import socket
import struct
import time

PORT = 25633
PROTOCOL = 777
TITLE = "栖灯云城"
CAPACITY = 16


def varint(n):
    output = bytearray()
    while n >= 128:
        output.append(128 | (n & 127))
        n >>= 7
    output.append(n)
    return bytes(output)


def read_int(src):
    value = 0
    for shift in range(0, 35, 7):
        b = src.read(1)
        if not b:
            raise ValueError("truncated VarInt")
        value |= (b[0] & 127) << shift
        if b[0] < 128 and value < 2**31:
            return value
    raise ValueError("invalid VarInt")


def packet(src, expected):
    size = read_int(src)
    if not 1 <= size <= 131072:
        raise ValueError("invalid response length")
    data = src.read(size)
    if len(data) != size or data[0] != expected:
        raise ValueError("incomplete or unexpected packet")
    return data[1:]


def plain(component):
    if isinstance(component, str):
        return component
    if isinstance(component, list):
        return "".join(plain(item) for item in component)
    if isinstance(component, dict):
        return plain(component.get("text", "")) + plain(component.get("extra", []))
    return ""


def query(host):
    ip = ipaddress.ip_address(host)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    if ip.is_unspecified or ip.is_multicast or str(ip) == "255.255.255.255":
        raise ValueError("specify a local unicast IP address")
    family = socket.AF_INET6 if ip.version == 6 else socket.AF_INET
    address = socket.getaddrinfo(str(ip), PORT, family, socket.SOCK_STREAM,
                                 socket.IPPROTO_TCP, socket.AI_NUMERICHOST)[0][4]
    name = str(ip).split("%")[0].encode("ascii")
    handshake = b"\0" + varint(PROTOCOL) + varint(len(name)) + name + struct.pack(">HB", PORT, 1)
    with socket.socket(family, socket.SOCK_STREAM) as sock:
        sock.settimeout(5)
        # Bind the same source IP before connecting. A non-local IP fails here, before any probe.
        sock.bind((address[0], 0, *address[2:]))
        start = time.perf_counter_ns()
        sock.connect(address)
        sock.sendall(varint(len(handshake)) + handshake + b"\x01\x00")
        with sock.makefile("rb") as src:
            payload = io.BytesIO(packet(src, 0))
            elapsed = time.perf_counter_ns() - start
            length = read_int(payload)
            raw = payload.read()
            if len(raw) != length:
                raise ValueError("status JSON length mismatch")
            nonce = os.urandom(8)
            ping = time.perf_counter_ns()
            sock.sendall(b"\x09\x01" + nonce)
            if packet(src, 1) != nonce:
                raise ValueError("pong mismatch")
            latency = time.perf_counter_ns() - ping

    response = json.loads(raw.decode("utf-8"))
    version = response["version"]
    players = response["players"]
    motd = re.sub("§[0-9A-FK-ORX]", "", plain(response["description"]), flags=re.I).strip()
    return {
        "ok": motd == TITLE and version["protocol"] == PROTOCOL and players["max"] == CAPACITY,
        "motd": motd,
        "version": version.get("name"),
        "protocol": version["protocol"],
        "max_players": players["max"],
        "online": players.get("online"),
        "status_ms": round(elapsed / 1e6, 2),
        "ping_ms": round(latency / 1e6, 2),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--host", default="127.0.0.1", help="local IPv4 or IPv6 literal, including ::1")
    args = parser.parse_args()
    try:
        result = query(args.host)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError) as exc:
        result = {"ok": False, "error": str(exc)}
    print(json.dumps(result, ensure_ascii=False))
    raise SystemExit(0 if result["ok"] else 1)
