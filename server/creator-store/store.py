import hashlib
import hmac
import os
import re
import shutil
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

root = Path(os.environ["STATE_DIRECTORY"])
secret = "Bearer " + Path(os.environ["CREDENTIALS_DIRECTORY"], "key").read_text().strip()
lock = threading.Lock()
MiB = 1024**2


class Store(BaseHTTPRequestHandler):
    def handle_object(self):
        self.connection.settimeout(90)
        if not hmac.compare_digest(self.headers.get("Authorization", "").encode(), secret.encode()):
            return self.send_error(403)
        match = re.fullmatch(r"/creator-store/(parts|uploads)/([a-zA-Z0-9_-]{1,80})/([a-f0-9]{64}|bundle-[a-f0-9]{64}-[0-9]{1,2})", self.path)
        if not match:
            return self.send_error(404)
        area, owner, name = match.groups()
        if area == "uploads" and name.startswith("bundle-"):
            return self.send_error(400)
        path = root / (area + "." + owner + "." + name)
        if self.command == "PUT":
            size = self.headers.get("Content-Length", "")
            limit = 512 if area == "uploads" else 48 if name.startswith("bundle-") else 3
            if not re.fullmatch("[0-9]{1,9}", size) or not 0 < int(size) <= limit * MiB:
                return self.send_error(413)
            with lock:
                used = user = 0
                for item in root.iterdir():
                    stat = item.stat()
                    if item.name.startswith("tmp") or (item.name.startswith("parts.") and time.time()-stat.st_mtime > 604800):
                        item.unlink()
                        continue
                    used += stat.st_size
                    if item.name.startswith(("parts."+owner+".", "uploads."+owner+".")):
                        user += stat.st_size
                if used+int(size)>5120*MiB or user+int(size)>2048*MiB or shutil.disk_usage(root).free-int(size)<4096*MiB:
                    return self.send_error(507)
                digest = hashlib.sha256()
                left = int(size)
                with tempfile.NamedTemporaryFile(dir=root, delete=False) as out:
                    try:
                        while left:
                            data = self.rfile.read(min(left, 65536))
                            if not data:
                                return self.send_error(400)
                            digest.update(data)
                            out.write(data)
                            left -= len(data)
                        if not name.startswith("bundle-") and digest.hexdigest() != name:
                            return self.send_error(422)
                        out.flush()
                        os.fsync(out.fileno())
                        os.replace(out.name, path)
                    finally:
                        Path(out.name).unlink(missing_ok=True)
            self.send_response(204)
            self.end_headers()
            return
        try:
            stream = path.open("rb")
        except FileNotFoundError:
            return self.send_error(404)
        with stream:
            size = os.fstat(stream.fileno()).st_size
            start, end = 0, size-1
            if "Range" in self.headers:
                span = re.fullmatch(r"bytes=(\d{1,10})-(\d{1,10})", self.headers["Range"])
                if not span:
                    return self.send_error(416)
                start, end = map(int, span.groups())
                if not 0 <= start <= end < size:
                    return self.send_error(416)
                self.send_response(206)
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            else:
                self.send_response(200)
            left = end-start+1
            self.send_header("Content-Length", str(left))
            self.send_header("Cache-Control", "private, no-store")
            self.end_headers()
            if self.command == "GET":
                stream.seek(start)
                while left:
                    data = stream.read(min(left, 65536))
                    if not data:
                        break
                    self.wfile.write(data)
                    left -= len(data)

    do_GET = do_HEAD = do_PUT = handle_object


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 18736), Store).serve_forever()
