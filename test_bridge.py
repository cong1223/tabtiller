"""Exercise the real Unix socket and Native Messaging framing in an isolated home."""
import json
import os
from pathlib import Path
import select
import socket
import struct
import subprocess
import sys
import tempfile
import unittest


def frame(message):
    data = json.dumps(message).encode()
    return struct.pack("=I", len(data)) + data


class BridgeTest(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory(dir="/tmp")
        self.addCleanup(home.cleanup)
        state = Path(home.name) / "Library/Application Support/ChromeGroup"
        state.mkdir(parents=True)
        self.sock = str(state / "group.sock")
        self.host = subprocess.Popen(
            [sys.executable, "-c",
             "import group; group.REPLY_TIMEOUT = 0.3; group.DRAIN_TIMEOUT = 1; group.serve()"],
            cwd=Path(__file__).parent, env=dict(os.environ, HOME=home.name),
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)
        self.addCleanup(self.stop)
        self.assertTrue(self.receive()["ready"])

    def stop(self):
        self.host.stdin.close()
        self.host.stdout.close()
        if self.host.poll() is None:
            self.host.terminate()
        self.host.wait(timeout=3)

    def receive(self):
        self.assertTrue(select.select([self.host.stdout], [], [], 2)[0], "No native message")
        header = self.host.stdout.read(4)
        self.assertEqual(len(header), 4, "Bridge exited unexpectedly")
        return json.loads(self.host.stdout.read(struct.unpack("=I", header)[0]))

    def command(self, action):
        client = socket.socket(socket.AF_UNIX)
        self.addCleanup(client.close)
        client.settimeout(2)
        client.connect(self.sock)
        client.sendall(json.dumps({"action":action}).encode() + b"\n")
        self.assertEqual(self.receive()["action"], action)
        return client

    def test_late_reply_cannot_become_next_result(self):
        first = self.command("click")
        self.assertTrue(select.select([first], [], [], 2)[0], "No bounded timeout error")
        self.assertIn("timed out", json.loads(first.recv(4096))["error"].lower())
        self.host.stdin.write(frame({"ok":True}))
        second = self.command("status")
        self.host.stdin.write(frame({"online":True}))
        self.assertEqual(json.loads(second.recv(4096)), {"online":True})

    def test_partial_frame_has_a_deadline(self):
        client = self.command("status")
        self.host.stdin.write(frame({"online":True})[:6])
        self.assertTrue(select.select([client], [], [], 2)[0], "Blocked on partial frame")
        self.assertIn("error", json.loads(client.recv(4096)))
        self.assertEqual(self.host.wait(timeout=3), 0)
        self.assertFalse(Path(self.sock).exists())


if __name__ == "__main__":
    unittest.main()
