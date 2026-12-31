#!/usr/bin/env python3
"""Local-only bridge for Chrome on macOS."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import select
import shlex
import socket
import struct
import sys

ROOT = Path(__file__).resolve().parent
EXT = ROOT / "extension"
NAME = "local.chrome_group.bridge"
HOME = Path.home()
STATE = HOME / "Library/Application Support/ChromeGroup"
HOST = STATE / "launch"
MANIFEST = HOME / "Library/Application Support/Google/Chrome/NativeMessagingHosts" / (NAME + ".json")
SOCK = str(STATE / "group.sock")
COMMAND = HOME / ".local/bin/tabtiller"
LEGACY = [COMMAND.with_name(alias) for alias in ("chrome-group", "codex-tabs")]
PUBLIC_KEY = base64.b64decode(json.loads((EXT / "manifest.json").read_text())["key"], validate=True)
EXT_ID = hashlib.sha256(PUBLIC_KEY).hexdigest()[:32].translate(
    str.maketrans("0123456789abcdef", "abcdefghijklmnop"))


def manifest():
    return dict(name=NAME, description="Chrome Group local bridge", path=str(HOST),
                type="stdio", allowed_origins=[f"chrome-extension://{EXT_ID}/"])


def install(remove=False):
    if MANIFEST.exists() and json.loads(MANIFEST.read_text()) != manifest():
        sys.exit("Another installation owns this connection. No changes made.")
    script = ROOT / "group.py"
    ours = COMMAND.is_symlink() and COMMAND.resolve() == script
    if remove:
        if ours:
            COMMAND.unlink()
        for alias in LEGACY:
            if alias.is_symlink() and alias.resolve() == script:
                alias.unlink()
        MANIFEST.unlink(missing_ok=True)
        HOST.unlink(missing_ok=True)
        return
    if not ours and (COMMAND.is_symlink() or COMMAND.exists()):
        sys.exit(f"Existing command left unchanged at {COMMAND}")
    COMMAND.parent.mkdir(parents=True, exist_ok=True)
    if not ours:
        COMMAND.symlink_to(script)
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    HOST.write_text("#!/bin/sh\nexec " + shlex.join([sys.executable, str(ROOT / "group.py"), "serve"]) + "\n")
    HOST.chmod(0o700)
    MANIFEST.write_text(json.dumps(manifest()))
    print(EXT, EXT_ID, sep="\n")


def send(message):
    data = json.dumps(message).encode()
    sys.stdout.buffer.write(struct.pack("=I", len(data)) + data)
    sys.stdout.buffer.flush()


def serve():
    import fcntl
    with (STATE / "lock").open("a") as lock, socket.socket(socket.AF_UNIX) as server:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        Path(SOCK).unlink(missing_ok=True)
        server.bind(SOCK)
        server.listen(8)
        send({"ready": True})
        try:
            while True:
                readable, _, _ = select.select([server, sys.stdin.buffer], [], [])
                if sys.stdin.buffer in readable:
                    break
                conn, _ = server.accept()
                with conn:
                    conn.settimeout(3)
                    try:
                        msg = json.loads(conn.makefile("rb").readline(16384))
                        if not isinstance(msg, dict) or msg.get("action") not in ("open", "status", "start", "finish", "cancel", "click", "fill"):
                            continue
                        send({key:msg.get(key) for key in ("action","url","selector","value")})
                        if not select.select([sys.stdin.buffer], [], [], 8)[0]:
                            break
                        header = sys.stdin.buffer.read(4)
                        if len(header) != 4:
                            break
                        size, = struct.unpack("=I", header)
                        if size > 1048576:
                            break
                        conn.sendall(sys.stdin.buffer.read(size))
                    except (ValueError, OSError):
                        continue
        finally:
            Path(SOCK).unlink(missing_ok=True)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["install", "uninstall", "open", "status", "start", "finish", "cancel", "click", "fill", "serve"])
    parser.add_argument("url", nargs="?", metavar="URL_OR_TAB_ID")
    parser.add_argument("selector", nargs="?")
    parser.add_argument("value", nargs="?")
    args = parser.parse_args()
    if args.action in ("fill","click") and not args.selector:
        parser.error("Provide a selector.")
    if args.action == "fill" and args.value is None:
        parser.error("Provide a text or option value.")
    if len(json.dumps(vars(args))) >= 16383:
        parser.error("Command too long.")
    if args.action in ("install", "uninstall"):
        return install(args.action == "uninstall")
    if args.action == "serve":
        return serve()
    if args.action == "open" and (not args.url or len(json.dumps(args.url)) > 16000):
        parser.error("Provide a valid URL.")
    if args.action in ("start", "finish", "cancel", "click", "fill") and not (args.url or "").isdigit():
        parser.error("Provide the task tab ID returned by open.")
    if args.action in ("start", "finish", "cancel", "click", "fill"):
        if request({"action":"status"}).get("version") in (None, "0.3.0"):
            sys.exit("Reload TabTiller in chrome://extensions/ to enable task status.")
    print(json.dumps(request(vars(args))))


def request(message):
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(12)
        try:
            client.connect(SOCK)
        except OSError:
            sys.exit("Disconnected. Load the extension and click Connect in the popup.")
        client.sendall(json.dumps(message).encode() + b"\n")
        data = client.makefile("rb").read()
        if not data:
            sys.exit("Connection lost. Check the group before retrying.")
        result = json.loads(data)
        if "error" in result:
            sys.exit(result["error"])
        return result


if __name__ == "__main__":
    main()
