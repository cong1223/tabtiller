#!/usr/bin/env python3
"""Local-only bridge for Chrome on macOS."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import select
import shlex
import socket
import struct
import sys
import time

REPLY_TIMEOUT = 20
DRAIN_TIMEOUT = 5
TIMEOUT_ERROR = "Command timed out. The result is unknown. Check the page before retrying."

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


STORE_ID = "hnadlgebdmkpdaabncfnhkmhjmikjgeb"


def manifest(ids=(EXT_ID, STORE_ID)):
    return dict(name=NAME, description="Chrome Group local bridge", path=str(HOST),
                type="stdio", allowed_origins=[f"chrome-extension://{item}/" for item in ids])


def install(remove=False):
    if MANIFEST.exists() and json.loads(MANIFEST.read_text()) not in (manifest(), manifest((EXT_ID,))):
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


def staged_media(host, name):
    if not isinstance(host, str) or not re.fullmatch(r"[a-z0-9-]+(?:[.][a-z0-9-]+)+", host):
        raise ValueError("Specify the exact HTTPS hostname.")
    if not isinstance(name, str) or Path(name).name != name or name.startswith(".") or name.lower().split(".")[-1] not in ("mp4", "mov", "webm", "png", "jpg", "jpeg", "webp"):
        raise ValueError("Use a staged media filename without directories.")
    path = HOME.resolve() / "TabTillerUploads" / host / name
    if path.resolve() != path or not path.is_file() or path.stat().st_nlink != 1:
        raise ValueError("Place a regular media file in ~/TabTillerUploads/HOST/.")
    return str(path)


def relay_reply(conn):
    """Consume exactly one Native Messaging frame, including any late reply."""
    deadline = time.monotonic() + REPLY_TIMEOUT
    frame = bytearray()
    total = None
    timed_out = False
    while total is None or len(frame) < total:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not select.select([sys.stdin], [], [], remaining)[0]:
            if timed_out:
                # There are no request IDs. Reset the channel if it cannot drain.
                raise EOFError
            timed_out = True
            deadline = time.monotonic() + DRAIN_TIMEOUT
            try:
                conn.sendall(json.dumps({"error": TIMEOUT_ERROR}).encode())
            except OSError:
                pass  # A client may already have gone away. Still drain its reply.
            conn.close()
            continue
        chunk = os.read(sys.stdin.fileno(), (total or 4) - len(frame))
        if not chunk:
            raise EOFError
        frame.extend(chunk)
        if len(frame) == 4:
            size, = struct.unpack("=I", frame)
            if not 0 < size <= 1048576:
                raise EOFError
            total = 4 + size
    if not timed_out:
        conn.sendall(frame[4:])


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
                readable, _, _ = select.select([server, sys.stdin], [], [])
                if sys.stdin in readable:
                    break
                conn, _ = server.accept()
                with conn:
                    conn.settimeout(3)
                    try:
                        msg = json.loads(conn.makefile("rb").readline(16384))
                        if not isinstance(msg, dict) or msg.get("action") not in ("open", "status", "start", "finish", "cancel", "click", "fill", "frames", "controls", "check", "upload"):
                            continue
                        payload = {key:msg.get(key) for key in ("action","url","selector","value","document","host")}
                        if msg["action"] == "upload":
                            try:
                                payload["value"] = staged_media(payload["host"], payload["value"])
                            except (ValueError, OSError, RuntimeError):
                                conn.sendall(b'{"error":"Invalid staged media file or hostname."}')
                                continue
                        send(payload)
                        relay_reply(conn)
                    except EOFError:
                        break
                    except (ValueError, OSError):
                        continue
        finally:
            Path(SOCK).unlink(missing_ok=True)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["install", "uninstall", "open", "status", "start", "finish", "cancel", "click", "fill", "serve", "frames", "controls", "check", "upload"])
    parser.add_argument("url", nargs="?", metavar="URL_OR_TAB_ID")
    parser.add_argument("selector", nargs="?")
    parser.add_argument("value", nargs="?")
    parser.add_argument("--document", help="Exact document ID returned by frames")
    parser.add_argument("--host", help="Destination HTTPS hostname for upload")
    args = parser.parse_args()
    if args.action in ("upload", "check") and (not args.selector or not args.value):
        parser.error("Provide a selector and value.")
    if args.action == "upload" and not (args.host and args.document):
        parser.error("Upload requires --host and --document.")
    if args.document and args.action not in ("upload","fill","click","check","controls"):
        parser.error("This command does not accept --document.")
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
    if args.action in ("start", "finish", "cancel", "click", "fill", "frames", "controls", "check", "upload") and not (args.url or "").isdigit():
        parser.error("Provide the task tab ID returned by open.")
    if args.action in ("start", "finish", "cancel", "click", "fill", "frames", "controls", "check", "upload"):
        version = request({"action":"status"}).get("version")
        if (args.action in ("upload","controls","frames","check") or args.document) and (not version or tuple(map(int,version.split("."))) < (0,6,0)):
            sys.exit("Reload TabTiller 0.6.0 or later before using this command.")
        if version in (None, "0.3.0"):
            sys.exit("Reload TabTiller in chrome://extensions/ to enable task status.")
    print(json.dumps(request(vars(args))))


def request(message):
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(REPLY_TIMEOUT + DRAIN_TIMEOUT + 5)
        try:
            client.connect(SOCK)
        except OSError:
            sys.exit("Disconnected. Load the extension and click Connect in the side panel.")
        try:
            client.sendall(json.dumps(message).encode() + b"\n")
            with client.makefile("rb") as stream:
                data = stream.read()
        except socket.timeout:
            sys.exit(TIMEOUT_ERROR)
        except OSError:
            sys.exit("Connection lost. Check the group before retrying.")
        if not data:
            sys.exit("Connection lost. Check the group before retrying.")
        result = json.loads(data)
        if "error" in result:
            sys.exit(result["error"])
        return result


if __name__ == "__main__":
    main()
