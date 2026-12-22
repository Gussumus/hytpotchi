import hashlib
import http.client
import json
import tempfile
import threading
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import runner
import guest


class TestRunner(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        runner.ROOT = Path(tmp.name)
        runner.TOKEN = 'test'
        self.server = runner.HTTPServer(('127.0.0.1', 0), runner.API)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.digest = hashlib.sha256(b'pack').hexdigest()

    def test_tcg_cpu_selection(self):
        marker = runner.ROOT / 'tcg'
        marker.touch()
        self.assertEqual(runner.acceleration(marker)[-1], 'max')
        self.assertEqual(runner.launch_timeout(runner.acceleration(marker)), 1200)
        self.assertEqual(runner.launch_timeout(['-accel','kvm','-cpu','host']), 1200)
        marker.write_text('Nehalem\n')
        self.assertEqual(runner.acceleration(marker), ['-accel', 'tcg,thread=multi', '-cpu', 'Nehalem'])
        self.assertEqual(runner.launch_timeout(runner.acceleration(marker)), 2700)
        marker.write_text('unknown')
        self.assertEqual(runner.acceleration(marker), [])

    def test_empty_image_is_not_ready(self):
        image = runner.ROOT / '1.20.1.qcow2'
        image.touch()
        with patch.object(runner, 'IMAGES', runner.ROOT), \
                patch.object(runner, 'GVISOR', runner.ROOT / 'no-gvisor'):
            status, body = runner.monitor('status')
            self.assertEqual(status, 200)
            self.assertFalse(json.loads(body)['ready'])
            self.assertIn('Нет подготовленного образа Minecraft', json.loads(body)['blockers'])
            image.write_bytes(b'fixture')
            self.assertNotIn('Нет подготовленного образа Minecraft', runner.blockers())

    def request(self, data=None, token='test'):
        conn = http.client.HTTPConnection(*self.server.server_address, timeout=3)
        conn.request('GET' if data is None else 'PUT', '/jobs/'+self.digest, data,
                     {'Authorization': 'Bearer '+token})
        res = conn.getresponse()
        body = res.read()
        conn.close()
        return res.status, body

    def test_queue(self):
        self.assertEqual(self.request(token='wrong')[0], 401)
        self.assertEqual(self.request()[0], 404)
        with patch.object(runner, 'ready', return_value=False):
            self.assertEqual(self.request(b'pack')[0], 503)
        with patch.object(runner, 'ready', return_value=True):
            self.assertEqual(self.request(b'fake')[0], 422)
            self.assertFalse(list(runner.ROOT.iterdir()))
            self.assertEqual(self.request(b'pack')[0], 202)
            self.assertEqual(self.request(b'pack')[0], 202)
            self.assertEqual(self.request()[0], 202)
        pack, = runner.ROOT.glob('*.pack')
        self.assertEqual(pack.read_bytes(), b'pack')
        pack.with_suffix('.json').write_text(json.dumps({'passed': False}))
        self.assertEqual(json.loads(self.request()[1]), {'passed': False})

    def test_files(self):
        with patch.object(guest, 'GAME', runner.ROOT):
            with self.assertRaises(ValueError):
                guest.target('../escape')
        with self.assertRaises(EOFError):
            guest.copy(BytesIO(b'x'), BytesIO(), 2)
        with self.assertRaises(ValueError):
            runner.download({'downloads':['https://example.org/file']}, BytesIO())

    def test_missing_profile_recovers_after_installing_forge(self):
        profile = '1.20.1-forge-47.4.28'
        marker = runner.ROOT / 'gvisor'
        marker.touch()
        result = runner.ROOT / (self.digest+'.json')
        error = dict(digest=self.digest, passed=False, report=runner.MISSING_PROFILE)
        with patch.object(runner, 'ROOTFS', runner.ROOT), patch.object(runner, 'GVISOR', marker):
            result.write_text(json.dumps(error))
            self.assertEqual(self.request()[0], 404)  # legacy record without the profile
            result.write_text(json.dumps(dict(error, profile=profile)))
            self.assertEqual(self.request()[0], 200)
            self.assertEqual(runner.profiles(), [])
            for name in ['1.20.1', profile, '.building']:
                py = runner.ROOT / name / 'opt/hyt-guest/bin/python'
                py.parent.mkdir(parents=True)
                py.touch()
            self.assertEqual(runner.profiles(), ['1.20.1', profile])
            self.assertEqual(self.request()[0], 404)
            with patch.object(runner, 'ready', return_value=True):
                self.assertEqual(self.request(b'pack')[0], 202)
                self.assertEqual(self.request()[0], 202)
            result.write_text(json.dumps(dict(error, report='Игра закрылась')))
            self.assertEqual(json.loads(self.request()[1])['report'], 'Игра закрылась')

    def test_guest_launch_environment(self):
        import sys
        from types import SimpleNamespace
        from unittest.mock import mock_open
        mc = SimpleNamespace(command=SimpleNamespace(get_minecraft_command=lambda *args: ['java']))
        with patch.dict(sys.modules, {'minecraft_launcher_lib': mc}), \
                patch.object(guest, 'signal_host'), patch.object(guest, 'install'), \
                patch.object(guest.subprocess, 'run'), patch.object(Path, 'read_text', return_value='1.20.1'), \
                patch('builtins.open', mock_open()), \
                patch.object(guest.subprocess, 'Popen', side_effect=RuntimeError('stop')) as popen:
            with self.assertRaisesRegex(RuntimeError, 'stop'):
                guest.test()
            self.assertEqual(popen.call_args.args[0][:5], [
                '/usr/sbin/runuser', '-u', 'player', '--', '/usr/bin/xvfb-run'])
            self.assertEqual(popen.call_args.kwargs['env']['ALSOFT_DRIVERS'], 'null')

    def test_control(self):
        def control(command):
            conn = http.client.HTTPConnection(*self.server.server_address, timeout=3)
            conn.request('POST', '/queue/'+command, headers={'Authorization':'Bearer test'})
            res = conn.getresponse()
            body = json.loads(res.read())
            conn.close()
            return body
        with patch.object(runner, 'ready', return_value=True):
            self.request(b'pack')
            state = control('pause')
            self.assertTrue(state['paused'])
            self.assertEqual(state['jobs'][0]['position'], 1)
            self.assertIn('паузе', json.loads(self.request()[1])['stage'])
            self.assertFalse(control('resume')['paused'])
            pack = runner.ROOT / (self.digest+'.pack')
            with patch.object(runner, 'ACTIVE', pack):
                runner.progress(pack, 'Загрузка файлов 2 из 4')
                self.assertEqual(json.loads(self.request()[1])['stage'], 'Загрузка файлов 2 из 4')

    def test_gvisor_blockers(self):
        marker = runner.ROOT / 'gvisor'
        marker.touch()
        tree = runner.ROOT / 'rootfs'
        (tree / '1.20.1').mkdir(parents=True)
        with patch.object(runner, 'GVISOR', marker), patch.object(runner, 'ROOTFS', tree), \
                patch.object(runner, 'RUNSC', marker):
            self.assertIn('Нет подготовленного образа Minecraft', runner.blockers())
            self.assertNotIn('Недоступна виртуальная машина QEMU', runner.blockers())
            python = tree / '1.20.1/opt/hyt-guest/bin/python'
            python.parent.mkdir(parents=True)
            python.touch()
            self.assertNotIn('Нет подготовленного образа Minecraft', runner.blockers())
            with patch.object(runner, 'RUNSC', runner.ROOT / 'missing'):
                self.assertIn('Недоступна песочница gVisor', runner.blockers())

    def test_sandbox_status_and_launch(self):
        status = runner.ROOT / 'status'
        self.assertIsNone(runner.sandbox_status('ab', status))
        status.write_bytes(b'HYT_JOB other\nHYT_GAME_READY\n')
        self.assertIsNone(runner.sandbox_status('ab', status))
        status.write_bytes(b'HYT_JOB ab\nHYT_GAME_BOOT\n')
        self.assertEqual(runner.sandbox_status('ab', status), [b'HYT_GAME_BOOT'])
        self.assertIsNone(runner.verdict(b'HYT_GAME_BOOT'))
        self.assertEqual(runner.verdict(b'HYT_GAME_READY'), '')
        self.assertIn('модератору', runner.verdict(b'HYT_GAME_ERROR_ValueError_guest.py_41'))
        self.assertIn('Mixin', runner.verdict(b'HYT_GAME_MIXIN'))

        calls = []

        def helper(verb):
            calls.append(verb)
            if verb == 'start':
                name, nonce = (runner.ROOT / 'sandbox.request').read_text().split()
                self.assertEqual(name, '1.20.1')
                status.write_bytes(f'HYT_JOB {nonce}\nHYT_GAME_START\nHYT_GAME_DEPENDENCY\n'.encode())
            return 0
        with patch.object(runner, 'SANDBOX_STATUS', status), patch.object(runner, 'systemctl', helper):
            self.assertIn('зависимост', runner.sandbox_launch('1.20.1', poll=0))
        self.assertEqual(calls, ['start', 'stop'])
        self.assertFalse((runner.ROOT / 'sandbox.request').exists())
        with patch.object(runner, 'systemctl', return_value=1):
            self.assertIn('не запустилась', runner.sandbox_launch('1.20.1', poll=0))

        def killed(verb):
            if verb == 'start':
                name, nonce = (runner.ROOT / 'sandbox.request').read_text().split()
                status.write_bytes(f'HYT_JOB {nonce}\nHYT_GAME_START\n'.encode())
            return 3 if verb == 'is-active' else 0
        with patch.object(runner, 'SANDBOX_STATUS', status), patch.object(runner, 'systemctl', killed):
            self.assertIn('закрылась', runner.sandbox_launch('1.20.1', poll=0))

    def test_sandbox_stop_reports_exit(self):
        import sandbox
        written = []
        with patch.object(sandbox, 'cleanup'), patch.object(sandbox, 'write_status', written.append):
            with self.assertRaises(SystemExit):
                sandbox.stopped([b'HYT_JOB x', b'HYT_GAME_START'])
            with self.assertRaises(SystemExit):
                sandbox.stopped([b'HYT_JOB x', b'HYT_GAME_READY'])
        self.assertEqual(written, [[b'HYT_JOB x', b'HYT_GAME_START', b'HYT_GAME_EXIT']])

    def test_sandbox_helper(self):
        import sandbox
        self.assertEqual(sandbox.parse_request('1.20.1\n' + 'a'*32 + '\n'), ('1.20.1', 'a'*32))
        for bad in ('../etc\n' + 'a'*32, '1.20.1\nnonce', '1.20.1', '..\n' + 'a'*32):
            with self.assertRaises(ValueError):
                sandbox.parse_request(bad)
        base = runner.ROOT / 'rootfs'
        (base / '1.20.1/opt/hyt-guest/bin').mkdir(parents=True)
        with self.assertRaises(ValueError):
            sandbox.rootfs('1.20.1', base)
        (base / '1.20.1/opt/hyt-guest/bin/python').touch()
        self.assertEqual(sandbox.rootfs('1.20.1', base), base / '1.20.1')
        with self.assertRaises(ValueError):
            sandbox.rootfs('missing', base)
        config = sandbox.spec(base / '1.20.1', runner.ROOT / 'input.raw')
        self.assertEqual([n['type'] for n in config['linux']['namespaces']],
                         ['pid', 'network', 'ipc', 'uts', 'mount'])
        self.assertIn('HYT_SANDBOX=1', config['process']['env'])
        self.assertNotIn('HYT_DIAGNOSTIC=1', config['process']['env'])
        binds = {m['destination']: m['options'] for m in config['mounts'] if m['type'] == 'bind'}
        self.assertEqual(set(binds), {'/input.raw', '/opt/hyt-guest/guest.py'})
        self.assertTrue(all('ro' in options for options in binds.values()))
        self.assertTrue(sandbox.MARKER.fullmatch(b'HYT_GAME_ERROR_ValueError_guest.py_41'))
        self.assertFalse(sandbox.MARKER.fullmatch(b'HYT_GAME_READY; rm -rf /'))
        self.assertTrue(sandbox.FINAL.fullmatch(b'HYT_GAME_READY'))
        self.assertFalse(sandbox.FINAL.fullmatch(b'HYT_GAME_BOOT'))

    @unittest.skipUnless(hasattr(__import__('os'), 'chown'), 'POSIX ownership checks')
    def test_sandbox_takes_only_plain_input(self):
        import os
        import sandbox
        src = runner.ROOT / 'input.raw'
        dest = runner.ROOT / 'taken.raw'
        src.write_bytes(b'data')
        owner = src.stat().st_uid
        with patch.object(os, 'chown'):
            self.assertEqual(sandbox.take_input(src, dest, owner), dest)
        self.assertFalse(src.exists())
        self.assertEqual(dest.read_bytes(), b'data')
        src.write_bytes(b'data')
        with self.assertRaises(ValueError):
            sandbox.take_input(src, dest, owner + 1)
        self.assertFalse(dest.exists())

    def test_guest_sandbox_markers(self):
        with patch.object(guest, 'SANDBOX', True), patch.object(guest.os, 'write') as write:
            guest.signal_host('READY')
            write.assert_called_once_with(1, b'\nHYT_GAME_READY\n')
        with patch.object(guest, 'SANDBOX', True), patch.dict(guest.os.environ, {'HYT_DIAGNOSTIC': '1'}):
            self.assertTrue(guest.diagnostic_mode())

    def test_curseforge_edge_is_fetched_without_redirect(self):
        self.assertEqual(runner.cdn_url('https://edge.forgecdn.net/files/4567/890/create-1.20.1.jar'),
                         'https://mediafilez.forgecdn.net/files/4567/890/create-1.20.1.jar')
        same = 'https://cdn.modrinth.com/data/AANobbMI/versions/x/sodium.jar'
        self.assertEqual(runner.cdn_url(same), same)

    def test_diagnostics(self):
        self.assertEqual(guest.failure(b'java.lang.OutOfMemoryError'), 'MEMORY')
        self.assertEqual(guest.failure(b'Duplicate mods found'), 'DUPLICATE')
        self.assertEqual(guest.failure(b'Missing mandatory dependencies'), 'DEPENDENCY')
        self.assertIsNone(guest.failure(b'normal log'))
