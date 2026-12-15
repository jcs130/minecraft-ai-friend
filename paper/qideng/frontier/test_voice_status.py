"""Exercise only fake sockets. No server, network, microphone or test account required."""
from pathlib import Path
import socket
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import voice_status


class VoiceStatus(unittest.TestCase):
    def verify_address(self, host, family, endpoint):
        with patch.object(socket,"socket") as factory:
            sock=factory.return_value.__enter__.return_value
            sock.recv.side_effect=lambda size:sock.send.call_args.args[0][-24:]
            self.assertGreaterEqual(voice_status.ping(host),0)
            factory.assert_called_once_with(family,socket.SOCK_DGRAM)
            sock.bind.assert_called_once_with((endpoint[0],0,*endpoint[2:]))
            sock.connect.assert_called_once_with(endpoint)
            sock.send.assert_called_once()
            payload=sock.send.call_args.args[0]
            self.assertEqual(len(payload),42)
            self.assertEqual(payload[:18].hex(),"ff58bc9ae9c7a845e4a11cefbb6719942518")

    def test_ipv4(self):
        self.verify_address("127.0.0.1",socket.AF_INET,("127.0.0.1",24633))

    def test_ipv6(self):
        self.verify_address("::1",socket.AF_INET6,("::1",24633,0,0))

    def test_mapped(self):
        self.verify_address("::ffff:127.0.0.1",socket.AF_INET,("127.0.0.1",24633))

    def test_bind_must_succeed_first(self):
        with patch.object(socket,"socket") as factory:
            sock=factory.return_value.__enter__.return_value
            sock.bind.side_effect=OSError("not configured")
            with self.assertRaises(OSError):
                voice_status.ping("192.0.2.1")
            sock.connect.assert_not_called()
            sock.send.assert_not_called()

    def test_reject_before_resolution(self):
        with patch.object(socket,"getaddrinfo") as resolver:
            for value in ("localhost","example.org","0.0.0.0","::","ff02::1","224.0.0.1",
                          "::ffff:224.0.0.1","255.255.255.255"):
                with self.subTest(value=value),self.assertRaises(ValueError):
                    voice_status.ping(value)
            resolver.assert_not_called()

    def test_wrong_echo(self):
        with patch.object(socket,"socket") as factory:
            sock=factory.return_value.__enter__.return_value
            sock.recv.return_value=bytes(24)
            with self.assertRaises(ValueError):
                voice_status.ping()


if __name__=="__main__":
    unittest.main()
