"""Prepare an offline Forge layer using only files declared by the tested installer.

The optional FTB smoke pack is separate from the layer. The game launched for a real
submission must never inherit the test mods, player data, configs or launcher accounts.
"""
import argparse
import hashlib
import json
import re
import zipfile
from pathlib import Path


MC = '1.20.1'
FORGE = '47.4.28'
VERSION = f'{MC}-forge-{FORGE}'
DEPS = {'minecraft': MC, 'forge': FORGE}
INSTALLER_SHA256 = 'd615397a6b2f1e99d4b454e2db2b4ca2e94be91d5e0243c8c7e023d965db39e7'
# Forge's generated client patch only contains replaced classes. Its client
# launch handler also loads unchanged classes from the remapped Mojang client.
SRG_SHA256 = 'e2e940fe7ca0a9fba5a5c11ad2cf3e2f7df91bbf51d12af22cdde7af18adc344'
FTB = {
    'architectury-9.2.14-forge.jar': '218b471d0b8a1f6cda14cfc1beb9eeb0df54304500acc6c5613d9b88ec65d9af',
    'ftb-library-forge-2001.2.13.jar': '41810281b65336265cae2c88412022d02f2f0a3f28c66a06173d86f98acf14a7',
    'ftb-quests-forge-2001.4.22.jar': '9ea9d159a78a2724cfe0457b024680fdb52a2126eff9cfa5280a30578f647a68',
    'ftb-teams-forge-2001.3.2.jar': 'b1cb4d82ea9f137a87e12a7aaf3329619294b56f7d70337dfd557a76e10b6e07',
}


def checked(path, expected, algorithm='sha256'):
    data = path.read_bytes()
    if hashlib.new(algorithm, data).hexdigest() != expected:
        raise ValueError(f'Checksum mismatch for {path.name}')
    return data


def libraries(version, installer):
    if version['id'] != VERSION or version['inheritsFrom'] != MC:
        raise ValueError('Different Forge version')
    entries = {}
    for lib in version['libraries'] + [
        item for item in installer['libraries']
        if item['name'].startswith('net.minecraftforge:') and f':{MC}-{FORGE}' in item['name']
    ]:
        item = lib['downloads']['artifact']
        entries[item['path']] = item['sha1']
    mcp = installer['data']['MCP_VERSION']['client'].strip("'")
    for name, key in [
        (f'net/minecraft/client/{MC}-{mcp}/client-{MC}-{mcp}-extra.jar', 'MC_EXTRA_SHA'),
        (f'net/minecraftforge/forge/{MC}-{FORGE}/forge-{MC}-{FORGE}-client.jar', 'PATCHED_SHA'),
    ]:
        entries[name] = installer['data'][key]['client'].strip("'")
    return entries


def build(home, output):
    import io
    jar = home/'cache/installers'/f'forge-{MC}-{FORGE}-installer.jar'
    with zipfile.ZipFile(io.BytesIO(checked(jar, INSTALLER_SHA256))) as archive:
        version = json.loads(archive.read('version.json'))
        installer = json.loads(archive.read('install_profile.json'))
    files = libraries(version, installer)
    with zipfile.ZipFile(output, 'x', compression=zipfile.ZIP_DEFLATED) as out:
        out.writestr(f'versions/{VERSION}/{VERSION}.json', json.dumps(version))
        for name, digest in sorted(files.items()):
            if not re.fullmatch(r'[\w.+-]+(?:/[\w.+-]+)+\.jar', name) or '..' in name.split('/'):
                raise ValueError('Bad library path')
            out.writestr('libraries/'+name, checked(home/'libraries'/name, digest, 'sha1'))
        mcp = installer['data']['MCP_VERSION']['client'].strip("'")
        srg = f'libraries/net/minecraft/client/{MC}-{mcp}/client-{MC}-{mcp}-srg.jar'
        out.writestr(srg, checked(home/srg, SRG_SHA256))
    print(f'{VERSION}, {len(files)+1} verified libraries')


def smoke_pack(mods, output):
    index = dict(name='FTB smoke', versionId='1', formatVersion=1, game='minecraft',
                 dependencies=DEPS, files=[])
    with zipfile.ZipFile(output, 'x', compression=zipfile.ZIP_DEFLATED) as out:
        out.writestr('modrinth.index.json', json.dumps(index))
        for name, digest in FTB.items():
            out.writestr('overrides/mods/'+name, checked(mods/name, digest))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('home', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--test-mods', type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    build(args.home, args.output/'layer.zip')
    if args.test_mods:
        smoke_pack(args.test_mods, args.output/'smoke.mrpack')
    for name in ['layer.zip', 'smoke.mrpack'] if args.test_mods else ['layer.zip']:
        data = (args.output/name).read_bytes()
        print(name, len(data), hashlib.sha256(data).hexdigest())
