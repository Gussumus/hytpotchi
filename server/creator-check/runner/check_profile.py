"""Verify the runner over loopback. Accept only the dedicated, checked FTB smoke pack."""
import argparse
import hashlib
import http.client
import io
import json
import os
import time
import zipfile
from pathlib import Path

from forge_profile import DEPS, FTB, VERSION
from stage_forge import validate_smoke


def catalog_pack(pack):
    """Same four JARs, through both official CDNs, with a tiny local override."""
    validate_smoke(pack)
    prefixes = {
        'architectury-9.2.14-forge.jar': 'https://cdn.modrinth.com/data/lhGA9TYQ/versions/1MKTLiiG/',
        'ftb-library-forge-2001.2.13.jar': 'https://edge.forgecdn.net/files/8226/927/',
        'ftb-quests-forge-2001.4.22.jar': 'https://edge.forgecdn.net/files/8078/538/',
        'ftb-teams-forge-2001.3.2.jar': 'https://edge.forgecdn.net/files/7499/810/',
    }
    files = []
    with zipfile.ZipFile(pack) as source:
        for name in sorted(FTB):
            body = source.read('overrides/mods/'+name)
            hashes = dict(sha1=hashlib.sha1(body).hexdigest(), sha512=hashlib.sha512(body).hexdigest())
            files.append(dict(path='mods/'+name, downloads=[prefixes[name]+name],
                              hashes=hashes, fileSize=len(body), env=dict(client='required',server='required')))
    index = dict(name='FTB catalog QA', versionId='1', formatVersion=1, game='minecraft',
                 dependencies=DEPS, files=files)
    raw = io.BytesIO()
    with zipfile.ZipFile(raw, 'w', compression=zipfile.ZIP_DEFLATED) as out:
        out.writestr('modrinth.index.json', json.dumps(index))
        out.writestr('overrides/config/market_qa.toml', 'test = true\n')
    return raw.getvalue()


def request(method, path, body=None):
    token = (Path(os.environ['CREDENTIALS_DIRECTORY'])/'token').read_text().strip()
    conn = http.client.HTTPConnection('127.0.0.1', 8789, timeout=60)
    try:
        conn.request(method, path, body, {'Authorization': 'Bearer '+token})
        response = conn.getresponse()
        data = response.read()
        if response.status not in (200, 202):
            raise RuntimeError(f'Runner returned HTTP {response.status}')
        return response.status, json.loads(data) if data else {}
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--test-pack', type=Path)
    parser.add_argument('--from-catalog', action='store_true')
    args = parser.parse_args()
    _, status = request('GET', '/queue')
    print('Profiles', status.get('profiles'), 'ready', status['ready'],
          'paused', status['paused'], 'jobs', len(status['jobs']), flush=True)
    if not status['ready'] or VERSION not in status.get('profiles', []):
        raise RuntimeError('Profile unavailable')
    if not args.test_pack:
        return
    if status['jobs'] or status['paused']:
        raise RuntimeError('Queue in use')
    validate_smoke(args.test_pack)
    data = catalog_pack(args.test_pack) if args.from_catalog else args.test_pack.read_bytes()
    print('Archive bytes', len(data), flush=True)
    digest = hashlib.sha256(data).hexdigest()
    path = '/jobs/'+digest
    request('PUT', path, data)
    last = None
    start = time.monotonic()
    while time.monotonic()-start < 1300:
        code, result = request('GET', path)
        if result.get('digest') != digest:
            raise RuntimeError('Unexpected test result')
        if code == 200:
            print('Result', result.get('report'), 'elapsed seconds', round(time.monotonic()-start))
            if result.get('passed') is not True:
                raise RuntimeError('FTB smoke failed')
            return
        if result.get('stage') != last:
            last = result.get('stage')
            print(last, flush=True)
        time.sleep(5)
    raise TimeoutError('No verdict')


if __name__ == '__main__':
    main()

