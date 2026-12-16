"""Loopback fixture tests. No server or game account required."""
import io
import struct
import unittest
from unittest.mock import Mock

from client import Client, _varint


def packet(token, pose, flags=0):
    return io.BytesIO(_varint(token) + struct.pack(">ddd24xffI", *pose, flags))


class SpawnTiming(unittest.TestCase):
    def setUp(self):
        self.player = Client(0, "QdOther")
        self.player.phase = "play"
        self.events = []
        self.player._send = lambda code, data=b"": self.events.append((code, data))
        self.spawn = (7.5, 71.0, 6.5, -90.0, 5.0)

    def test_first_ack_waits_before_ready(self):
        def delay(seconds):
            self.assertFalse(self.player._ready.is_set())
            self.assertEqual(self.events, [])
            self.events.append(("wait", seconds))
            return False
        self.player._closing.wait = delay
        self.player._receive(0x49, packet(333, self.spawn))
        self.assertEqual(self.events, [
            ("wait", 0.15),
            (0, _varint(333) + struct.pack(">dddff", *self.spawn)),
            (0x2C, b""),
        ])
        self.assertTrue(self.player._ready.is_set())

    def test_close_cancels_first_ack(self):
        self.player.close()
        self.player._receive(0x49, packet(1, self.spawn))
        self.assertEqual(self.events, [])
        self.assertFalse(self.player._ready.is_set())

    def test_later_relative_teleport_is_immediate(self):
        self.player.pose = self.spawn
        self.player._ready.set()
        self.player._closing.wait = Mock(side_effect=AssertionError("unexpected wait"))
        self.player._receive(0x49, packet(500, (1.0, 72.0, -1.0, 5.0, 0.0), 0b01101))
        expected = (8.5, 72.0, 5.5, -85.0, 0.0)
        self.assertEqual(self.player.pose, expected)
        self.assertEqual(self.events, [(0, _varint(500) + struct.pack(">dddff", *expected))])


if __name__ == "__main__":
    unittest.main()
