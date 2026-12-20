"""Local iw fixtures only. Never inspect or operate a host radio."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from backend import panel, server
from backend.app import create_app

SCAN = dict(iface='wlan0', phy='phy0', type='managed', radio_id='02:00:00:00:00:01', frequencies=[2412, 5180])
MON = dict(iface='wlanpi1', phy='phy1', type='monitor', radio_id='02:00:00:00:00:02', frequencies=[2412])
AP = '04:00:00:00:00:ab'
LINK = f'Connected to {AP.upper()} (on wlan0)\n\tSSID: Test\\x20LAN\n\tfreq: 2412\n\tsignal: -52 dBm\n'
SCAN_TEXT = 'BSS 00:11:22:33:44:55(on wlan0)\n\tfreq: 2412\n\tsignal: -42.00 dBm\n\tSSID: Other\n'
CAL = dict(reference='Reference meter A', reference_dbm=-60, measured_dbm=-55)


class RadioTests(unittest.TestCase):
    def setUp(self):
        self.radios = [SCAN, MON]
        self.enterContext(patch.dict(os.environ, WIPI_PANEL_SOCKET=''))
        self.enterContext(patch.object(server, 'SCAN_IFACE_ENV', 'wlan0'))
        self.enterContext(patch.object(server, 'MON_IFACE_ENV', 'wlanpi1'))
        self.enterContext(patch.object(server, 'inspect_wifi_radios', return_value=self.radios))
        self.enterContext(patch('backend.app.inspect_wifi_radios', return_value=self.radios))
        self.nm = self.enterContext(patch.object(server, '_unmanaged', return_value=True))
        self.enterContext(patch.object(server.MonitorEngine, 'start'))
        self.run = self.enterContext(patch.object(subprocess, 'run', side_effect=self.local))
        self.proc = self.enterContext(patch.object(subprocess, 'Popen')).return_value
        self.proc.returncode = 0
        self.proc.communicate.return_value = SCAN_TEXT, ''
        self.links = {'wlan0': 'Not connected.\n'}
        self.engine = server.ScannerEngine(server.MonitorEngine())
        self.engine.interval = 0.02
        self.addCleanup(self.engine.stop)

    def local(self, args, **kwargs):
        if args[-1] == 'link':
            return subprocess.CompletedProcess(args, 0, self.links[args[2]], '')
        return subprocess.CompletedProcess(args, 0, '', '')

    def test_passive_scans_only_selected_band_without_probes(self):
        self.engine.configure('passive', '2.4')
        self.engine.start()
        scan = self.engine.wait_next(0, 1)
        self.assertIsNotNone(scan)
        self.assertEqual(scan['aps'][0]['source'], 'passive')
        self.assertIsNone(scan['associated_bssid'])
        self.engine.stop()
        for call in subprocess.Popen.call_args_list:
            args = call.args[0]
            self.assertEqual(args[-1], 'passive')
            self.assertIn('2412', args)
            self.assertNotIn('5180', args)
            self.assertNotIn('ssid', args)
        self.engine.monitor.start.assert_not_called()

    def test_refusal_or_association_never_falls_back_to_active(self):
        self.engine.configure('passive', 'auto')
        for link in (LINK, ''):
            self.links['wlan0'] = link
            with self.assertRaises(ValueError):
                self.engine.start()
            subprocess.Popen.assert_not_called()
        self.links['wlan0'] = 'Not connected.\n'
        self.proc.returncode = 1
        self.proc.communicate.return_value = SCAN_TEXT, 'Operation not supported'
        self.engine.start()
        self.assertIsNone(self.engine.wait_next(0, 1))
        self.assertIn('passive', self.engine.last_error.lower())
        self.assertFalse(self.engine.scan_active)
        subprocess.Popen.assert_called_once()
        self.assertEqual(subprocess.Popen.call_args.args[0][-1], 'passive')

    def test_passive_abort_is_not_a_valid_empty_survey(self):
        # iw reports an aborted kernel scan on stdout with a successful exit code.
        self.engine.configure('passive', 'auto')
        self.proc.communicate.return_value = 'scan aborted!\n', ''
        self.engine.start()
        self.assertIsNone(self.engine.wait_next(0, 1))
        self.assertFalse(self.engine.history)
        self.assertFalse(self.engine.scan_active)
        self.assertTrue(panel.dashboard(self.engine, self.engine.monitor)['error'])

    def test_monitor_without_association_does_not_invent_a_scan(self):
        self.engine.configure('monitor', 'auto')
        self.engine.start()
        self.assertFalse(self.engine.scan_active)
        self.assertIsNone(self.engine.wait_next(0, 1))
        self.assertFalse(panel.dashboard(self.engine, self.engine.monitor)['link_sampling'])
        subprocess.Popen.assert_not_called()

    def test_monitor_walk_reports_real_link_and_invalidates_on_disconnect(self):
        self.nm.return_value = False
        self.links['wlan0'] = LINK
        self.engine.configure('monitor', 'auto')
        self.engine.start()
        scan = self.engine.wait_next(0, 1)
        self.assertIsNotNone(scan)
        self.assertEqual(scan['associated_bssid'], AP)
        self.assertEqual(scan['interface'], 'wlan0')
        dashboard = panel.dashboard(self.engine, self.engine.monitor)
        self.assertTrue(dashboard['link_sampling'])
        self.assertEqual(dashboard['rssi'], -52)
        self.assertNotIn(AP, str(dashboard))
        ap, = scan['aps']
        self.assertEqual((ap['source'], ap['rssi_dbm'], ap['ssid'], ap['channel']), ('link', -52, 'Test LAN', 1))
        self.assertEqual((ap['wifi_gen'], ap['security'], ap['width_mhz'], ap['freq_mhz']), ('Unknown', 'Unknown', 0, 2412))
        self.links['wlan0'] = 'Not connected.\n'
        with self.engine.cond:
            self.assertTrue(self.engine.cond.wait_for(lambda: self.engine.last_error, timeout=1))
        self.assertFalse(self.engine.get_latest()['scan_id'])
        self.assertIsNone(self.engine.get_latest()['associated_bssid'])
        self.links['wlan0'] = LINK.replace(AP.upper(), '02:AA:BB:CC:DD:EE')
        self.assertEqual(self.engine.wait_next(scan['scan_id'], 1)['associated_bssid'], '02:aa:bb:cc:dd:ee')
        subprocess.Popen.assert_not_called()
        self.assertFalse(any('set' in c.args[0] for c in self.run.call_args_list))

    def test_association_cannot_come_from_scanner_or_monitor_phy(self):
        self.engine.client_interface = 'wlan2'
        self.links['wlan2'] = LINK.replace('wlan0', 'wlan2')
        for phy in ('phy0', 'phy1', 'phy2'):
            self.radios[:] = [SCAN, MON, dict(SCAN, iface='wlan2', phy=phy)]
            self.engine.start()
            scan = self.engine.wait_next(0, 1)
            self.assertEqual(scan['associated_bssid'], AP if phy == 'phy2' else None)
            self.assertNotEqual(scan['aps'][0]['bssid'], AP)
            self.engine.stop()

    def test_monitor_calibration_keeps_raw_readings_and_noise(self):
        import time
        monitor = self.engine.monitor
        monitor.radio_id = MON['radio_id']
        monitor.calibrations[MON['radio_id']] = dict(CAL, offset_db=-5, by='owner', at=1800000000)
        monitor.events.append((time.monotonic(), 1, 0, False, AP, None, False, -54, -92))
        for _ in range(2):
            _, aps = monitor.snapshot()
            self.assertEqual(aps[AP]['mon_rssi_dbm'], -59)
            self.assertEqual(aps[AP]['mon_rssi_raw_dbm'], -54)
            self.assertEqual(aps[AP]['mon_snr_db'], 33)
            self.assertEqual(aps[AP]['mon_calibration']['reference'], CAL['reference'])

    def test_calibration_restart_and_passive_test_interlock(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        auth = dict(username='owner', password='local-test-only-password')
        headers = {'X-WiPi': '1'}
        engines = []
        def make_engine(monitor):
            engine = server.ScannerEngine(monitor)
            engines.append(engine)
            return engine
        self.enterContext(patch('backend.app.ScannerEngine', side_effect=make_engine))
        self.enterContext(patch('backend.app.measurements.interfaces', return_value=[{'name': 'eth0'}]))
        url = '/api/calibrations/' + SCAN['radio_id']
        with TestClient(create_app(folder), headers=headers) as client:
            code = (folder / 'setup-code').read_text().strip()
            self.assertEqual(client.post('/api/setup', json={**auth, 'code': code}).status_code, 200)
            self.assertEqual(client.put(url, json=dict(CAL, measured_dbm=-95)).status_code, 422)
            self.assertEqual(client.put(url, json=CAL).status_code, 200)
            settings = {'target': '192.168.1.10', 'interface': 'eth0'}
            self.assertEqual(client.put('/api/settings', json=settings).status_code, 200)
        with TestClient(create_app(folder), headers=headers) as client:
            self.assertEqual(client.post('/api/login', json=auth).status_code, 200)
            engine = engines[-1]
            start = '/api/radios/start?approved=true&expected_mode=passive'
            self.assertEqual(client.post(start).status_code, 409)
            subprocess.Popen.assert_not_called()
            configure = '/api/radios/configure?mode='
            options = client.get('/api/radios/options').json()
            self.assertEqual(options['passive'], ['auto', '2.4', '5'])
            self.assertEqual(options['monitor'], ['auto', '2.4'])
            self.assertEqual(client.post(configure + 'passive&band=6').status_code, 409)
            response = client.post(configure + 'passive')
            self.assertEqual(response.status_code, 200)
            self.assertEqual((response.json()['mode'], response.json()['band']), ('passive', 'auto'))
            subprocess.Popen.assert_not_called()
            self.assertEqual(client.post(start + '&expected_band=5').status_code, 409)
            self.assertEqual(client.post(start).status_code, 200)
            self.assertEqual(client.post(configure + 'scan').status_code, 409)
            with patch('backend.app.measurements.measure', new_callable=AsyncMock) as measure:
                self.assertEqual(client.post('/api/test').status_code, 409)
                measure.assert_not_awaited()
            snapshot = client.get('/api/scan?fresh=true').json()
            ap = snapshot['aps'][0]
            self.assertEqual(ap['rssi_raw_dbm'], -42)
            self.assertEqual(ap['calibration']['by'], 'owner')
            self.assertEqual(ap['calibration']['offset_db'], -5)
            self.assertEqual(snapshot['strongest_rssi'], -47)
            self.assertEqual(client.put(url, json=CAL).status_code, 409)
            self.assertEqual(client.delete(url).status_code, 409)
            client.post('/api/radios/stop')
            self.assertEqual(client.delete(url).status_code, 200)
            self.assertNotIn(SCAN['radio_id'], client.get('/api/settings').json()['calibrations'])
            self.assertEqual(client.post(configure + 'scan&band=5').json()['band'], '5')

            async def in_flight(*args):
                with self.assertRaisesRegex(ValueError, 'active test'):
                    engine.configure('passive', 'auto')
                raise RuntimeError('test cancelled')

            with patch('backend.app.measurements.measure', side_effect=in_flight) as measure:
                self.assertEqual(client.post('/api/test').status_code, 409)
                measure.assert_awaited_once()
            engine.configure('passive', 'auto')
