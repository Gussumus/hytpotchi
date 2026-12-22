"""Root helper: runs one guest.py smoke test inside gVisor (runsc, systrap, no network).

Started only as hyt-sandbox.service. The unprivileged runner writes REQUEST and INPUT into its
own state directory and starts the unit through polkit. Everything it writes is untrusted:
the helper validates the request, moves the input out of the runner's reach before use and
reports back only short HYT_ markers through STATUS.
"""
import json
import os
import re
import shutil
import signal
import stat
import subprocess
import sys
import threading
from pathlib import Path

RUNNER = Path('/var/lib/hyt-runner')
REQUEST = RUNNER / 'sandbox.request'
INPUT = RUNNER / 'input.raw'
WORK = Path('/var/lib/hyt-sandbox')
STATUS = WORK / 'status'
CONSOLE = WORK / 'console.log'
ROOTFS = Path('/opt/hyt-runner/rootfs')
GUEST = Path('/opt/hyt-runner/guest.py')
STATE = '/run/hyt-runsc'
NAME = 'hyt-job'
LIMIT = 1200
CONSOLE_LIMIT = 1 << 20
MARKER = re.compile(rb'HYT_GAME_[A-Za-z0-9_.]{1,120}')
FINAL = re.compile(rb'HYT_GAME_(READY|EXIT|MEMORY|JAVA|DUPLICATE|DEPENDENCY|MIXIN|DISPLAY|ERROR_[A-Za-z0-9_.]+)')
CAPS = ['CAP_CHOWN', 'CAP_DAC_OVERRIDE', 'CAP_FOWNER', 'CAP_SETUID', 'CAP_SETGID', 'CAP_KILL', 'CAP_AUDIT_WRITE']


def parse_request(text):
    """Return (image name, nonce) or raise ValueError."""
    lines = text.split('\n')
    if len(lines) < 2 or len(text) > 512:
        raise ValueError('request')
    name, nonce = lines[0], lines[1]
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,210}', name) or name in ('.', '..'):
        raise ValueError('name')
    if not re.fullmatch(r'[0-9a-f]{32}', nonce):
        raise ValueError('nonce')
    return name, nonce


def rootfs(name, base=ROOTFS):
    path = base / name
    if path.is_symlink() or not path.is_dir() or path.resolve().parent != base.resolve():
        raise ValueError('rootfs')
    if not (path / 'opt/hyt-guest/bin/python').exists():
        raise ValueError('rootfs')
    return path


def take_input(src=INPUT, dest=WORK / 'input.raw', owner=None):
    """Move the runner's file out of its directory, then check what was moved."""
    dest.unlink(missing_ok=True)
    os.rename(src, dest)  # rename never follows a symlink at src
    info = os.lstat(dest)
    if owner is None:
        import pwd
        owner = pwd.getpwnam('hyt-runner').pw_uid
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != owner:
        dest.unlink()
        raise ValueError('input')
    os.chown(dest, 0, 0)
    os.chmod(dest, 0o600)
    return dest


def spec(root, data, diagnostic=False):
    env = ['PATH=/usr/bin:/bin', 'HOME=/root', 'HYT_SANDBOX=1']
    if diagnostic:
        env.append('HYT_DIAGNOSTIC=1')
    return dict(
        ociVersion='1.0.0', hostname='localhost',
        root=dict(path=str(root), readonly=False),
        process=dict(user=dict(uid=0, gid=0), cwd='/', env=env,
                     args=['/opt/hyt-guest/bin/python', '/opt/hyt-guest/guest.py'],
                     capabilities={k: CAPS for k in ('bounding', 'effective', 'permitted')},
                     rlimits=[dict(type='RLIMIT_NOFILE', hard=65536, soft=65536)]),
        mounts=[
            dict(destination='/proc', type='proc', source='proc'),
            dict(destination='/dev', type='tmpfs', source='tmpfs', options=['nosuid', 'mode=755']),
            dict(destination='/dev/shm', type='tmpfs', source='shm', options=['nosuid', 'nodev', 'size=256m']),
            dict(destination='/sys', type='sysfs', source='sysfs', options=['ro', 'nosuid', 'nodev']),
            dict(destination='/input.raw', type='bind', source=str(data), options=['rbind', 'ro']),
            dict(destination='/opt/hyt-guest/guest.py', type='bind', source=str(GUEST), options=['rbind', 'ro']),
        ],
        linux=dict(namespaces=[dict(type=t) for t in ('pid', 'network', 'ipc', 'uts', 'mount')]))


def write_status(lines):
    tmp = STATUS.with_suffix('.tmp')
    tmp.write_bytes(b''.join(line+b'\n' for line in lines))
    os.chmod(tmp, 0o644)
    tmp.replace(STATUS)


def runsc(*args, **kw):
    return subprocess.run(['/usr/bin/runsc', '--root', STATE, *args], **kw)


def cleanup():
    runsc('kill', NAME, 'KILL', stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    runsc('delete', '-force', NAME, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    shutil.rmtree(WORK / 'bundle', ignore_errors=True)
    (WORK / 'input.raw').unlink(missing_ok=True)


def stopped(status):
    """systemd stops the unit (time limit, memory, manual stop): tell the runner at once."""
    cleanup()
    if not any(FINAL.fullmatch(m) for m in status):
        write_status(status + [b'HYT_GAME_EXIT'])
    sys.exit(0)


def main():
    WORK.mkdir(mode=0o711, exist_ok=True)
    os.chmod(WORK, 0o711)
    cleanup()
    try:
        with open(REQUEST, 'rb', opener=lambda p, f: os.open(p, f | os.O_NOFOLLOW)) as req:
            name, nonce = parse_request(req.read(513).decode('ascii'))
    finally:
        REQUEST.unlink(missing_ok=True)
    status = [b'HYT_JOB ' + nonce.encode()]
    write_status(status)
    try:
        root = rootfs(name)
        data = take_input()
    except (ValueError, OSError):
        write_status(status + [b'HYT_GAME_ERROR_request'])
        return
    bundle = WORK / 'bundle'
    bundle.mkdir(mode=0o700)
    diagnostic = name == '1.20.1' and Path('/etc/hyt-sandbox-diagnostic').exists()
    (bundle / 'config.json').write_text(json.dumps(spec(root, data, diagnostic)))
    cmd = ['/usr/bin/runsc', '--root', STATE, '--platform=systrap', '--network=none',
           f'--overlay2=root:dir={WORK},size=24g', 'run', '--bundle', str(bundle), NAME]
    with open(CONSOLE, 'wb') as console, \
            subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT) as box:
        os.chmod(CONSOLE, 0o600)
        signal.signal(signal.SIGTERM, lambda *_: stopped(status))
        # Killing the container closes stdout, so a silent guest cannot hold the loop.
        watchdog = threading.Timer(LIMIT, cleanup)
        watchdog.daemon = True
        watchdog.start()
        written = 0
        try:
            while line := box.stdout.readline(4096):
                if written < CONSOLE_LIMIT:
                    console.write(line)
                    written += len(line)
                marker = line.strip()
                if MARKER.fullmatch(marker):
                    status.append(marker)
                    write_status(status)
                    if FINAL.fullmatch(marker):
                        break
        finally:
            watchdog.cancel()
            cleanup()
            box.kill()
    if not any(FINAL.fullmatch(m) for m in status):
        write_status(status + [b'HYT_GAME_EXIT'])


if __name__ == '__main__':
    main()
