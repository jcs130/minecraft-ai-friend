"""One local Simple Voice Chat CHECK_V1 ping, without joining the game or sending audio.

https://modrepo.de/minecraft/voicechat/wiki/server_setup#testing-from-the-command-line
https://github.com/henkelmax/svc-cli-utils/blob/master/src/port_checker.rs
"""
import json
import socket
import struct
import time
import uuid


def ping():
    check = uuid.UUID("58bc9ae9-c7a8-45e4-a11c-efbb67199425").bytes
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.settimeout(2)
        sock.bind(("127.0.0.1", 0))
        sock.connect(("127.0.0.1", 24633))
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
    try:
        print(json.dumps({"ok": True, "udp": 24633, "ping_ms": ping()}))
    except (OSError, ValueError) as error:
        print(json.dumps({"ok": False, "udp": 24633, "error": str(error)}))
        raise SystemExit(1)
