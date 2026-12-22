import hashlib
import hmac
import json
import os
import re
import shutil
import signal
import subprocess
import threading
import time
import urllib.request
import zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path('/var/lib/hyt-runner')
IMAGES = Path('/opt/hyt-runner/images')
# gVisor mode: the game runs in runsc (systrap, no KVM needed) from an unpacked guest tree.
ROOTFS = Path('/opt/hyt-runner/rootfs')
GVISOR = Path('/etc/hyt-runner-gvisor')
RUNSC = Path('/usr/bin/runsc')
SANDBOX_STATUS = Path('/var/lib/hyt-sandbox/status')
SANDBOX_UNIT = 'hyt-sandbox.service'
LIMIT = 512 << 20
MISSING_PROFILE = 'Нет образа для этой версии игры и загрузчика'
TOKEN = ''
LOCK = threading.Lock()
ACTIVE = None
FAILURES = {
    b'HYT_GAME_MEMORY': 'Игра исчерпала память. Проверьте запуск с лимитом Java 5 ГиБ.',
    b'HYT_GAME_JAVA': 'Несовместимая версия Java. Сверьте требования модов и загрузчика.',
    b'HYT_GAME_DUPLICATE': 'Загрузчик нашёл дубликаты модов. Оставьте одну версию каждого мода.',
    b'HYT_GAME_DEPENDENCY': 'Не хватает зависимости или несовместимы версии модов. Проверьте зависимости в Studio.',
    b'HYT_GAME_MIXIN': 'Ошибка Mixin. Проверьте совместимость модов, меняющих одинаковые части игры.',
    b'HYT_GAME_DISPLAY': 'Не удалось создать окно игры. Нужна проверка графического окружения стенда.',
    b'HYT_GAME_EXIT': 'Игра закрылась до завершения проверки. Проверьте журнал локального запуска.',
}


def progress(pack, stage):
    tmp = pack.with_suffix('.next')
    tmp.write_text(stage, encoding='utf8')
    tmp.replace(pack.with_suffix('.stage'))


def queue():
    pending = sorted(ROOT.glob('*.pack'), key=lambda p: (p != ACTIVE, p.stat().st_mtime))
    jobs = []
    for pack in pending:
        stage = 'В очереди'
        if pack == ACTIVE:
            try:
                stage = pack.with_suffix('.stage').read_text(encoding='utf8')
            except FileNotFoundError:
                stage = 'Подготовка'
        jobs.append(dict(digest=pack.stem, stage=stage, active=pack == ACTIVE,
                         bytes=pack.stat().st_size, position=len(jobs)+1))
    return jobs


def monitor(command):
    with LOCK:
        flag = ROOT / 'paused'
        if command == 'pause':
            flag.touch()
        elif command == 'resume':
            flag.unlink(missing_ok=True)
        elif command != 'status':
            return 400, b''
        problems = blockers()
        info = dict(ready=not problems, blockers=problems, paused=flag.exists(), jobs=queue(),
                    profiles=profiles(),
                    free=shutil.disk_usage(ROOT).free, capacity=4,
                    load=round(os.getloadavg()[0], 2) if hasattr(os, 'getloadavg') else None)
        return 200, json.dumps(info).encode()


def acceleration(marker=Path('/etc/hyt-runner-tcg')):
    if marker.is_file():
        cpu = marker.read_text().strip() or 'max'
        if cpu not in ('max', 'Nehalem'):
            return []
        return ['-accel', 'tcg,thread=multi', '-cpu', cpu]
    if os.access('/dev/kvm', os.R_OK | os.W_OK):
        return ['-accel', 'kvm', '-cpu', 'host']
    return []


def gvisor(marker=None):
    return (marker or GVISOR).exists()


def rootfs_ready(path):
    return path.is_dir() and not path.is_symlink() and (path / 'opt/hyt-guest/bin/python').exists()


def image_ready(name):
    return rootfs_ready(ROOTFS / name) if gvisor() else has_data(IMAGES / (name+'.qcow2'))


def profiles():
    candidates = ((p.name for p in ROOTFS.glob('*')) if gvisor()
                  else (p.stem for p in IMAGES.glob('*.qcow2')))
    return sorted(name for name in candidates
                  if re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,210}', name) and image_ready(name))


def cached_result(path):
    try:
        raw = path.read_bytes()
        result = json.loads(raw)
    except FileNotFoundError:
        return None
    if result.get('passed') is False and result.get('report') == MISSING_PROFILE:
        # An absent runtime says nothing about the pack. Retry old records too,
        # without touching real game failures or treating them as successful.
        name = result.get('profile')
        if not name or (re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,210}', name) and image_ready(name)):
            return None
    return raw


def has_data(path):
    try:
        return path.is_file() and path.stat().st_size > 0
    except OSError:
        return False


def blockers():
    problems = []
    if Path('/etc/hyt-runner-clamav').exists():
        db = Path('/var/lib/clamav')
        if not shutil.which('clamscan') or not all(
                any(has_data(p) for p in db.glob(name + '.c[vl]d'))
                for name in ('main', 'daily')):
            problems.append('Недоступен ClamAV или отсутствуют базы main и daily')
    if gvisor():
        if not RUNSC.exists():
            problems.append('Недоступна песочница gVisor')
        if not any(rootfs_ready(p) for p in ROOTFS.glob('*')):
            problems.append('Нет подготовленного образа Minecraft')
    else:
        if not acceleration() or not shutil.which('qemu-system-x86_64'):
            problems.append('Недоступна виртуальная машина QEMU')
        if not any(has_data(p) for p in IMAGES.glob('*.qcow2')):
            problems.append('Нет подготовленного образа Minecraft')
    if shutil.disk_usage(ROOT).free < 30 << 30:
        problems.append('На диске нужно не менее 30 ГиБ свободного места')
    if threading.active_count() <= 1:
        problems.append('Обработчик очереди остановлен')
    return problems


def ready():
    return not blockers()


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def cdn_url(url):
    prefix = 'https://edge.forgecdn.net/files/'
    return 'https://mediafilez.forgecdn.net/files/' + url[len(prefix):] if url.startswith(prefix) else url


def download(item, target):
    url, = item['downloads']
    if not re.fullmatch(r'https://(?:cdn\.modrinth\.com/data/|(?:edge|mediafilez)\.forgecdn\.net/files/\d+/\d+/)[^\s?#\\]+', url):
        raise ValueError('source')
    # edge.forgecdn.net always answers 302 to the same path on mediafilez; redirects stay disabled.
    url = cdn_url(url)
    left = item['fileSize']
    sha = hashlib.sha512()
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)
    with opener.open(url, timeout=30) as src:
        while left:
            chunk = src.read(min(left, 65536))
            if not chunk:
                raise ValueError('short')
            sha.update(chunk)
            target.write(chunk)
            left -= len(chunk)
        if src.read(1) or sha.hexdigest() != item['hashes']['sha512'].lower():
            raise ValueError('hash')


def template(pack):
    with zipfile.ZipFile(pack) as z:
        entry = z.getinfo('modrinth.index.json')
        if entry.file_size > 8 << 20:
            raise ValueError('index')
        index = json.loads(z.read(entry))
    deps = dict(index['dependencies'])
    game = deps.pop('minecraft')
    name = '-'.join([game] + [k+'-'+v for k, v in deps.items()])
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,210}', name):
        raise ValueError('version')
    return name, index['files']


def launch(pack):
    if Path('/etc/hyt-runner-clamav').exists():
        progress(pack, 'Антивирусная проверка архива')
        scan = subprocess.run(['/usr/bin/clamscan', '--no-summary', '--max-filesize=512M',
                               '--max-scansize=2600M', '--alert-exceeds-max=yes', str(pack)],
                              stdout=subprocess.DEVNULL, timeout=300)
        if scan.returncode == 1:
            return 'ClamAV отклонил архив или достигнут предел сканирования. Нужна ручная проверка.'
        if scan.returncode != 0:
            return 'Антивирусная проверка недоступна'
    progress(pack, 'Подготовка образа Minecraft')
    name, files = template(pack)
    image = ROOTFS / name if gvisor() else IMAGES / (name+'.qcow2')
    if not image_ready(name):
        return MISSING_PROFILE
    disk = ROOT / 'input.raw'
    with disk.open('wb') as out:
        out.write(pack.stat().st_size.to_bytes(8, 'big'))
        with pack.open('rb') as src:
            shutil.copyfileobj(src, out)
        total = 0
        for i, item in enumerate(files):
            progress(pack, f'Загрузка файлов {i+1} из {len(files)}')
            size = item['fileSize']
            if type(size) != int or size <= 0 or total+size > 16 << 30:
                raise ValueError('limit')
            total += size
            download(item, out)
        out.write(bytes(-out.tell() % 512))
    if gvisor():
        progress(pack, 'Запуск Minecraft в песочнице')
        return sandbox_launch(name)
    progress(pack, 'Запуск Minecraft в виртуальной машине')
    accel = acceleration()
    if not accel:
        return 'Нет доступного режима виртуализации'
    cmd = ['qemu-system-x86_64', '-nodefaults', *accel,
           '-m', '7168', '-smp', '4', '-nic', 'none', '-display', 'none',
           '-monitor', 'none', '-serial', 'stdio', '-no-reboot',
           '-drive', f'file={image},format=qcow2,if=virtio,snapshot=on',
           '-drive', f'file={disk},format=raw,if=virtio,readonly=on']
    with subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          env={'PATH': '/usr/bin:/bin', 'TMPDIR': str(ROOT)}) as vm:
        try:
            while line := vm.stdout.readline(4096):
                result = verdict(line.strip())
                if result is not None:
                    return result
        finally:
            vm.kill()
    return 'Запуск игры не подтверждён'


def verdict(marker):
    if marker == b'HYT_GAME_READY':
        return ''
    if marker.startswith(b'HYT_GAME_ERROR_'):
        return 'Ошибка подготовки Minecraft на стенде. Сообщите модератору.'
    return FAILURES.get(marker)


def sandbox_status(nonce, path=None):
    """Markers of this job from the root helper, or None while it has not picked the job up."""
    try:
        lines = (path or SANDBOX_STATUS).read_bytes().split(b'\n')
    except FileNotFoundError:
        return None
    if lines[0] != b'HYT_JOB ' + nonce.encode():
        return None
    return [line for line in lines[1:] if line]


def systemctl(verb):
    return subprocess.run(['/usr/bin/systemctl', verb, SANDBOX_UNIT], stdin=subprocess.DEVNULL,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60).returncode


def sandbox_launch(name, poll=1.0):
    nonce = os.urandom(16).hex()
    request = ROOT / 'sandbox.request'
    tmp = request.with_suffix('.next')
    tmp.write_bytes((name + '\n' + nonce + '\n').encode('ascii'))
    tmp.replace(request)
    try:
        if systemctl('start'):
            return 'Песочница gVisor не запустилась'
        idle = 0
        while True:
            markers = sandbox_status(nonce)
            for marker in markers or []:
                result = verdict(marker)
                if result is not None:
                    return result
            if markers is None:
                idle += 1
                if idle > 120 / max(poll, .05):
                    return 'Песочница gVisor не приняла задание'
            elif systemctl('is-active'):
                # The helper ended without a verdict (killed hard): re-read once, then give up.
                for marker in sandbox_status(nonce) or []:
                    result = verdict(marker)
                    if result is not None:
                        return result
                return FAILURES[b'HYT_GAME_EXIT']
            time.sleep(poll)
    finally:
        systemctl('stop')
        request.unlink(missing_ok=True)


def launch_timeout(accel):
    # Nehalem uses software emulation. The regular KVM limit remains unchanged.
    return 2700 if accel == ['-accel', 'tcg,thread=multi', '-cpu', 'Nehalem'] else 1200


def process(pack):
    dest = pack.with_suffix('.json')
    try:
        # Separate process group bounds both downloads and VM runtime.
        child = subprocess.Popen(['/usr/bin/python3', __file__, str(pack)],
                                 start_new_session=True, stdout=subprocess.PIPE,
                                 env={'PATH': '/usr/bin:/bin'})
        try:
            output, _ = child.communicate(timeout=1200 if gvisor() else launch_timeout(acceleration()))
            error = output.decode().strip() if child.returncode == 0 else 'Ошибка подготовки или запуска'
            if not output:
                error = 'Нет ответа стенда'
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait()
            if gvisor():
                systemctl('stop')
            error = 'Истекло время проверки'
        passed = error == 'OK'
        tmp = dest.with_suffix('.tmp')
        result = dict(digest=pack.stem, passed=passed,
                      report='Тестовый запуск пройден' if passed else error)
        if error == MISSING_PROFILE:
            result['profile'], _ = template(pack)
        tmp.write_text(json.dumps(result))
        with LOCK:
            tmp.replace(dest)
            pack.unlink()
            pack.with_suffix('.stage').unlink(missing_ok=True)
    finally:
        (ROOT / 'input.raw').unlink(missing_ok=True)


def worker():
    global ACTIVE
    while True:
        for result in ROOT.glob('*.json'):
            if time.time()-result.stat().st_mtime > 86400:
                result.unlink()
        with LOCK:
            if not (ROOT / 'paused').exists():
                ACTIVE = min(ROOT.glob('*.pack'), key=lambda p: p.stat().st_mtime, default=None)
        if ACTIVE:
            try:
                process(ACTIVE)
            except Exception:
                # Surface a failed worker to systemd instead of leaving a dead queue.
                os._exit(1)
            finally:
                ACTIVE = None
        time.sleep(2)


class API(BaseHTTPRequestHandler):
    def handle_job(self):
        if not hmac.compare_digest(self.headers.get('Authorization', '').encode(), b'Bearer '+TOKEN.encode()):
            return 401, b''
        if self.path == '/auth' and self.command == 'GET':
            return 204, b''
        if self.path == '/health' and self.command == 'GET':
            return (200 if ready() else 503), b''
        if self.path == '/queue' and self.command == 'GET':
            return monitor('status')
        if self.path in ('/queue/pause', '/queue/resume') and self.command == 'POST':
            return monitor(self.path.split('/')[-1])
        if self.command == 'POST':
            return 404, b''
        match = re.fullmatch('/jobs/([0-9a-f]{64})', self.path)
        if not match:
            return 404, b''
        digest = match[1]
        pack = ROOT / (digest+'.pack')
        result = pack.with_suffix('.json')
        if self.command == 'GET':
            with LOCK:
                raw = cached_result(result)
                if raw is not None:
                    return 200, raw
                for job in queue():
                    if job['digest'] == digest:
                        if not job['active'] and (ROOT / 'paused').exists():
                            job['stage'] = 'Очередь на паузе'
                        return 202, json.dumps(job).encode()
                return 404, b''
        size = self.headers.get('Content-Length', '')
        if not re.fullmatch('[0-9]{1,9}', size) or not 0 < int(size) <= LIMIT:
            return 413, b''
        if pack.exists() or cached_result(result) is not None:
            return 202, b''
        if not ready() or len(list(ROOT.glob('*.pack'))) >= 4:
            return 503, b''
        tmp = pack.with_suffix('.part')
        try:
            sha = hashlib.sha256()
            left = int(size)
            with tmp.open('wb') as out:
                while left:
                    data = self.rfile.read(min(65536, left))
                    if not data:
                        return 400, b''
                    sha.update(data)
                    out.write(data)
                    left -= len(data)
            if sha.hexdigest() != digest:
                return 422, b''
            tmp.replace(pack)
            return 202, b''
        finally:
            tmp.unlink(missing_ok=True)

    def do_GET(self):
        self.connection.settimeout(45)
        status, data = self.handle_job()
        self.send_response(status)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    do_PUT = do_GET
    do_POST = do_GET


if __name__ == '__main__':
    import sys
    if len(sys.argv) == 2:
        print(launch(Path(sys.argv[1])) or 'OK')
    else:
        TOKEN = (Path(os.environ['CREDENTIALS_DIRECTORY']) / 'token').read_text().strip()
        if not re.fullmatch('[a-f0-9]{64}', TOKEN):
            raise ValueError('token')
        for stale in [*ROOT.glob('*.part'), ROOT/'input.raw', ROOT/'sandbox.request']:
            stale.unlink(missing_ok=True)
        threading.Thread(target=worker, daemon=True).start()
        HTTPServer(('127.0.0.1', 8789), API).serve_forever()
