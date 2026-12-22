"""Inside the disposable Linux guest only: a VM booted from the image or a gVisor sandbox."""
import json
import os
import shutil
import subprocess
import time
import zipfile
from pathlib import Path

GAME = Path('/home/player/game')
# The gVisor sandbox has no serial port or second disk: the helper passes the input file
# read-only and reads markers from standard output.
SANDBOX = os.environ.get('HYT_SANDBOX') == '1'
INPUT = '/input.raw' if SANDBOX else '/dev/vdb'


def copy(src, dest, length):
    while length:
        data = src.read(min(length, 65536))
        if not data:
            raise EOFError
        dest.write(data)
        length -= len(data)


def target(name):
    path = (GAME/name).resolve()
    if not path.is_relative_to(GAME) or path == GAME:
        raise ValueError('path')
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def install(disk):
    with open('/tmp/test.mrpack', 'wb') as archive:
        copy(disk, archive, int.from_bytes(disk.read(8), 'big'))
    with zipfile.ZipFile('/tmp/test.mrpack') as z:
        index = json.loads(z.read('modrinth.index.json'))
        if index['dependencies'] != json.loads(Path('/etc/hyt-deps.json').read_text()):
            raise ValueError('wrong image')
        for entry in z.infolist():
            if entry.filename.startswith('overrides/') and not entry.is_dir():
                with z.open(entry) as src, target(entry.filename[10:]).open('xb') as out:
                    shutil.copyfileobj(src, out)
        for item in index['files']:
            with target(item['path']).open('xb') as out:
                copy(disk, out, item['fileSize'])


def failure(line):
    line = line.lower()
    for code, patterns in {
        'MEMORY': (b'outofmemoryerror', b'could not reserve enough space'),
        'JAVA': (b'unsupportedclassversionerror', b'unsupported class file major version'),
        'DUPLICATE': (b'duplicate mods found', b'duplicatemodsexception'),
        'DEPENDENCY': (b'missing mandatory dependencies', b'incompatible mod set', b'incompatible mods found'),
        'MIXIN': (b'mixinapplyerror', b'mixintransformererror'),
        'DISPLAY': (b'glfw error', b'failed to create window'),
    }.items():
        if any(pattern in line for pattern in patterns):
            return code
    return None


def host_write(data):
    if SANDBOX:
        os.write(1, data)
        return
    with open('/dev/ttyS0', 'wb', buffering=0) as serial:
        serial.write(data)


def signal_host(code):
    host_write(('\nHYT_GAME_'+code+'\n').encode())


def diagnostic_mode():
    if SANDBOX:
        return os.environ.get('HYT_DIAGNOSTIC') == '1'
    serial_id = Path('/sys/class/dmi/id/product_serial')
    return serial_id.exists() and serial_id.read_text().strip() == 'HYT_VANILLA_TEST'


def test():
    signal_host('BOOT')
    import minecraft_launcher_lib as mc
    with open(INPUT, 'rb') as disk:
        install(disk)
    # Avoid rewriting thousands of unchanged asset inodes on the snapshot.
    subprocess.run(['/usr/bin/find', str(GAME), '!', '-user', 'player',
                    '-exec', '/usr/bin/chown', '-h', 'player:player', '{}', '+'], check=True)
    version = Path('/etc/hyt-version').read_text().strip()
    signal_host('COMMAND')
    cmd = mc.command.get_minecraft_command(version, str(GAME), {
        'username': 'Runner', 'uuid': '00000000000040008000000000000001',
        'token': 'offline', 'executablePath': '/usr/bin/java',
        'jvmArguments': ['-Xmx5G', '-Xms512M', '-XX:TieredStopAtLevel=1', '-XX:ActiveProcessorCount=2']})
    diagnostic = diagnostic_mode()
    signal_host('START')
    with open('/tmp/game.log', 'wb') as log:
        proc = subprocess.Popen(['/usr/sbin/runuser', '-u', 'player', '--', '/usr/bin/xvfb-run', '-a', *cmd],
                                cwd=GAME, stdout=log, stderr=subprocess.STDOUT,
                                env={'PATH': '/usr/bin:/bin', 'LIBGL_ALWAYS_SOFTWARE': '1',
                                     'ALSOFT_DRIVERS': 'null'})
        with open('/tmp/game.log', 'rb') as output:
            reason = None
            while True:
                line = output.readline(8192)
                if not line:
                    if proc.poll() is not None:
                        if diagnostic:
                            output.seek(max(0, output.tell()-4096))
                            host_write(b'\nHYT_LOG\n'+output.read(4096)+b'\n')
                        signal_host(reason or 'EXIT')
                        return
                    time.sleep(.25)
                    continue
                reason = failure(line) or reason
                if diagnostic and (b'INFO' in line or b'ERROR' in line):
                    host_write(b'HYT_VANILLA '+line[:240].rstrip()+b'\n')
                if b'Sound engine started' in line and b'Render thread' in line:
                    time.sleep(45)
                    if proc.poll() is None:
                        signal_host('READY')
                        return


if __name__ == '__main__':
    try:
        test()
    except Exception as exc:
        import traceback
        frame = traceback.extract_tb(exc.__traceback__)[-1]
        signal_host(f'ERROR_{type(exc).__name__}_{Path(frame.filename).name}_{frame.lineno}')
        raise
    finally:
        if not SANDBOX:
            subprocess.run(['systemctl', 'poweroff'])
