"""One local Simple Voice Chat CHECK_V1 ping, without joining the game or sending audio.

https://modrepo.de/minecraft/voicechat/wiki/server_setup#testing-from-the-command-line
https://github.com/henkelmax/svc-cli-utils/blob/master/src/port_checker.rs
"""
import argparse
import ipaddress
import json
import socket
import struct
import time
import uuid


PORT = 24633


def ping(host="127.0.0.1"):
    address = ipaddress.ip_address(host)
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
        address = address.ipv4_mapped
    if address.is_multicast or address.is_unspecified or str(address) == "255.255.255.255":
        raise ValueError("expected a local unicast address")
    family = socket.AF_INET6 if address.version == 6 else socket.AF_INET
    endpoint = socket.getaddrinfo(str(address), PORT, family, socket.SOCK_DGRAM,
                                  socket.IPPROTO_UDP, socket.AI_NUMERICHOST)[0][4]
    check = uuid.UUID("58bc9ae9-c7a8-45e4-a11c-efbb67199425").bytes
    with socket.socket(family, socket.SOCK_DGRAM) as sock:
        sock.settimeout(2)
        # Bind to this exact local interface before sending. Keep the IPv6 zone, if any.
        sock.bind((endpoint[0], 0, *endpoint[2:]))
        sock.connect(endpoint)
        # One fresh challenge, unrelated to any player. Length 24 fits a one-byte VarInt.
        challenge = uuid.uuid4().bytes + struct.pack(">q", time.time_ns() // 1_000_000)
        request = b"\xff" + check + bytes([len(challenge)]) + challenge
        start = time.perf_counter_ns()
        sock.send(request)
        reply = sock.recv(1024)
        elapsed = time.perf_counter_ns() - start
        if reply != challenge:
            raise ValueError("unexpected SVC pong")
        return round(elapsed / 1e6, 2)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--host", default="127.0.0.1", help="local IPv4 or IPv6 literal, including ::1")
    args = parser.parse_args()
    try:
        print(json.dumps({"ok": True, "udp": PORT, "ping_ms": ping(args.host)}))
    except (OSError, ValueError) as error:
        print(json.dumps({"ok": False, "udp": PORT, "error": type(error).__name__}))
        raise SystemExit(1)
