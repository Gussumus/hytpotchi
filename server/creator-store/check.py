import hashlib
import urllib.request
import urllib.error
from pathlib import Path

data = b"creator-store-test" * 10000
base = "https://hytpotchi.hugitorch.ru/creator-store/parts/qa/"
url = base + hashlib.sha256(data).hexdigest()
headers = {"Authorization": "Bearer " + Path("/etc/hyt-store.key").read_text().strip()}
def call(method, target=url, payload=None, auth=headers):
    try:
        with urllib.request.urlopen(urllib.request.Request(target, payload, auth, method=method), timeout=12) as res:
            return res.status, res.read(), res.headers.get("Content-Length")
    except urllib.error.HTTPError as error:
        return error.code, b"", None

assert call("GET",auth={})[0] == 403
assert call("PUT",payload=data)[0] == 204
assert call("HEAD")[2] == str(len(data))
assert call("GET",auth={**headers,"Range":"bytes=5-22"})[:2] == (206,data[5:23])
assert call("PUT",payload=b"invalid")[0] == 422
assert call("GET")[1] == data
print("HTTPS store OK")
