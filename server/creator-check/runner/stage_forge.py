"""Linux-only acceptance of a verified offline layer. Does not use the live queue.

Run inside a resource-limited transient unit on the runner. No image becomes
available to players until a dedicated FTB smoke test reaches HYT_GAME_READY.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import uuid
import zipfile
from pathlib import Path

from forge_profile import DEPS, FTB, MC, VERSION, checked


def validate_smoke(path):
    with zipfile.ZipFile(path) as archive:
        files = ['modrinth.index.json', *('overrides/mods/'+name for name in FTB)]
        if sorted(archive.namelist()) != sorted(files):
            raise ValueError('Unexpected smoke pack content')
        manifest = json.loads(archive.read(files[0]))
        if manifest['dependencies'] != DEPS or manifest['files'] != []:
            raise ValueError('Different game profile or external files')
        for name, digest in FTB.items():
            if hashlib.sha256(archive.read('overrides/mods/'+name)).hexdigest() != digest:
                raise ValueError('Unexpected smoke mod')


def install_layer(root, layer):
    game = root/'home/player/game'
    if (game/'mods').exists() and any((game/'mods').iterdir()):
        raise ValueError('The base image already contains mods')
    if json.loads((root/'etc/hyt-deps.json').read_text()) != {'minecraft': MC}:
        raise ValueError('Different base version')
    version_file = f'versions/{VERSION}/{VERSION}.json'
    with zipfile.ZipFile(layer) as archive:
        info = json.loads(archive.read(version_file))
        if info['id'] != VERSION or info['inheritsFrom'] != MC:
            raise ValueError('Wrong runtime')
        for member in archive.infolist():
            name = member.filename
            if name != version_file and not re.fullmatch(r'libraries/(?:[\w.+-]+/)+[\w.+-]+\.jar', name):
                raise ValueError('Unexpected layer entry')
            dest = game/name
            if '..' in name.split('/') or not dest.resolve().is_relative_to(game.resolve()):
                raise ValueError('Invalid destination')
            dest.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
            data = archive.read(member)
            if dest.exists():
                if dest.read_bytes() != data:
                    raise ValueError(f'Base library conflict: {name}')
                continue
            with dest.open('xb') as f:
                f.write(data)
            os.chmod(dest, 0o644)
    for name in ['libraries', f'versions/{VERSION}']:
        subprocess.run(['chown','-R','--reference='+str(game/'versions'),str(game/name)],check=True)
    (root/'etc/hyt-deps.json').write_text(json.dumps(DEPS)+'\n')
    (root/'etc/hyt-version').write_text(VERSION+'\n')


def smoke(work, root, pack):
    sys.path.insert(0, '/opt/hyt-runner')
    import sandbox
    data = work/'input.raw'
    with data.open('xb') as out:
        out.write(pack.stat().st_size.to_bytes(8, 'big'))
        out.write(pack.read_bytes())
        out.write(bytes(-out.tell() % 512))
    bundle = work/'bundle'
    bundle.mkdir()
    (bundle/'config.json').write_text(json.dumps(sandbox.spec(root, data, diagnostic=True)))
    name = 'hyt-ftb-'+uuid.uuid4().hex[:12]
    # runsc keeps a namespace mount for its state until the unit exits.
    # Keep it inside this unit's private runtime directory and mount namespace.
    base = ['/usr/bin/runsc', '--root', os.environ['RUNTIME_DIRECTORY']]
    cmd = [*base, '--platform=systrap', '--network=none', f'--overlay2=root:dir={work},size=8g',
           'run', '--bundle', str(bundle), name]

    def stop():
        subprocess.run([*base, 'kill', name, 'KILL'], capture_output=True, timeout=30)

    ready = False
    with subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT) as proc:
        timer = threading.Timer(1200, stop)
        timer.start()
        try:
            while line := proc.stdout.readline(4096):
                marker = line.strip()
                if sandbox.MARKER.fullmatch(marker):
                    print(marker.decode('ascii'), flush=True)
                    if sandbox.FINAL.fullmatch(marker):
                        ready = marker == b'HYT_GAME_READY'
                        break
                elif any(s in line.lower() for s in [b'ftb', b'error', b'exception', b'failed']):
                    print(line[:320].decode('utf-8', 'replace').rstrip(), flush=True)
        finally:
            timer.cancel()
            stop()
            subprocess.run([*base, 'delete', '-force', name], capture_output=True, timeout=30)
            proc.kill()
    if not ready:
        raise RuntimeError('Smoke test failed. The live runtime list has not changed.')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('layer', type=Path)
    parser.add_argument('sha256')
    parser.add_argument('pack', type=Path)
    parser.add_argument('--activate', action='store_true')
    args = parser.parse_args()
    base = Path('/opt/hyt-runner')
    rootfs = base/'rootfs'
    dest = rootfs/VERSION
    if dest.exists() or dest.is_symlink():
        raise FileExistsError(dest)
    if shutil.disk_usage(base).free < 35 << 30:
        raise OSError('Not enough space to stage a second image')
    checked(args.layer, args.sha256)
    validate_smoke(args.pack)
    with tempfile.TemporaryDirectory(prefix='.forge-', dir=base) as tmp:
        work = Path(tmp)
        stage = work/'root'
        subprocess.run(['cp', '-a', '--reflink=auto', str(rootfs/MC), str(stage)], check=True)
        install_layer(stage, args.layer)
        print('Testing '+VERSION+' separately from the live queue', flush=True)
        smoke(work, stage, args.pack)
        if args.activate:
            if shutil.disk_usage(base).free < 30 << 30 or dest.exists():
                raise RuntimeError('Live runner capacity changed')
            stage.rename(dest)
            print('Ready: '+VERSION)


if __name__ == '__main__':
    main()

