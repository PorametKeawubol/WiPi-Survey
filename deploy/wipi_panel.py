"""WLAN Pi FPMS launcher. No changes to the packaged Python modules."""
import json
import shutil
import socket
import ssl
import subprocess
import sys
import time
from datetime import datetime
from functools import partial
from http.client import HTTPException, HTTPSConnection

import qrcode
from fpms import fpms

from network_menu import network_entries
from panel_screen import PanelButton, frame, item

UNIT = 'wifi-survey.service'
TITLE = 'WiPi Survey'
MODES = {'full': 'Full Survey', 'scan': 'Scan Only', 'passive': 'Passive', 'monitor': 'Monitor Only'}
BANDS = {'auto': 'Auto', '2.4': '2.4 GHz', '5': '5 GHz', '6': '6 GHz'}


def control(command):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(20 if command in ('stop', 'emergency') else 6)
        client.connect('/run/wifi-survey/panel.sock')
        client.sendall((command + '\n').encode('ascii'))
        with client.makefile('rb') as stream:
            data = json.loads(stream.readline(8192))
    if 'error_message' in data:
        raise RuntimeError(data['error_message'])
    return data


def web_host():
    links = json.loads(subprocess.check_output(
        ['/usr/sbin/ip', '-j', '-4', 'addr', 'show', 'scope', 'global'], timeout=3))
    addresses = [a['local'] for link in links if link['ifname'] in ('eth0', 'wlan0')
                 for a in link['addr_info']]
    if not addresses:
        raise RuntimeError('No LAN or Wi-Fi IP')
    name = socket.gethostname() + '.local'
    context = ssl.create_default_context(cafile='/etc/wipi/tls.pem')
    # Prefer the sensor IP when its certificate covers it, otherwise use mDNS.
    hosts = [name, *addresses] if len(addresses) > 1 else [*addresses, name]
    for host in hosts:
        conn = HTTPSConnection(host, 8090, timeout=2, context=context)
        try:
            conn.request('GET', '/api/session')
            if conn.getresponse().status == 200:
                return host
        except (OSError, HTTPException):
            continue
        finally:
            conn.close()
    raise RuntimeError('Web not ready. Check Web, TLS and network.')


def qr_connect(page):
    code = qrcode.QRCode(box_size=1, border=4)
    code.add_data(f'https://{web_host()}:8090/')
    code.make(fit=True)
    matrix = code.get_matrix()
    size = 128 // len(matrix)
    pad = (128 - len(matrix) * size) // 2

    def draw():
        pen = fpms.g_vars['draw']
        pen.rectangle((0, 0, 127, 127), fill='white')
        for y, row in enumerate(matrix):
            for x, dark in enumerate(row):
                if dark:
                    x0, y0 = pad + x * size, pad + y * size
                    pen.rectangle((x0, y0, x0 + size - 1, y0 + size - 1), fill='black')
    page.view = draw


def web_action(page, action):
    try:
        subprocess.run(['/bin/systemctl', '--no-block', action, UNIT], check=True, timeout=3)
    except subprocess.SubprocessError:
        page.notice('Web request failed')
    else:
        page.notice('Request sent. Check Status / IP.')


def radio_lines(data):
    scan = 'Error' if data['error'] else 'ON' if data['scan_active'] else 'OFF'
    label = 'Link: ' if data.get('link_sampling') else 'Scan: '
    return [MODES[data['mode']], BANDS[data['band']], label + scan,
            'Monitor: ' + ('ON' if data['monitor_active'] else 'OFF')]


def dashboard():
    data = control('status')
    values = {k: '--' if value is None else value for k, value in data.items()}
    if not data['running']:
        frame('Dashboard', radio_lines(data) + ['Collection off'])
        return
    linked = data.get('link_sampling')
    frame('Dashboard', [f"{MODES[data['mode']]} / {data['band']}",
                        'Client link' if linked else f"AP est.   {values['aps']}", f"BSSIDs    {values['bssids']}",
                        f"{'Link' if linked else 'Peak'}   {values['rssi']} dBm", f"Clients/10s   {values['clients']}",
                        ('Link lost' if linked else 'Scan error') if data['error'] else radio_lines(data)[3]], 'KEY3: Stop')


def progress():
    data = control('progress')
    rows = ['No saved survey'] if data['percent'] is None else [
        'Last saved', data['name'], 'Floor ' + data['floor'], f"Points: {data['points']}",
        f"Covered: {data['percent']}%", 'Radius: 2 m']
    frame('Survey Progress', rows)


def health():
    result = control('options')
    options = result['options']
    synced = subprocess.run(['timedatectl', 'show', '-p', 'NTPSynchronized', '--value'],
                            timeout=2, capture_output=True, text=True).stdout.strip() == 'yes'
    free = shutil.disk_usage('/var/lib/wifi-survey').free / 2**30
    frame('Survey Health', [
        'Scan: ' + ('ready' if options['scan'] else 'busy/missing'),
        'Monitor: ' + ('ready' if options['monitor'] else 'missing'),
        datetime.fromtimestamp(result['time']).strftime('%d %b %Y %H:%M'),
        'Field clock' if result['field'] else 'NTP synced' if synced else 'Check time: no NTP',
        f'Free: {free:.2f} GiB', 'LOW SPACE' if free < 0.5 else 'Storage OK'])


def live(title, draw):
    def load(page):
        page.view = draw
    return item(title, load)


def select(page, *, band=False):
    data = control('options')
    if data['running']:
        page.notice('Stop radios first')
        return
    options, mode = data['options'], data['mode']

    def apply(target, value):
        result = control(f'select {target} {value}')
        page.lines('Selected', *radio_lines(result))

    if band:
        choices = [(BANDS[b], partial(apply, mode, b)) for b in options[mode]]
        header = BANDS[data['band']]
    else:
        choices = [(label, partial(apply, key, 'auto')) for key, label in MODES.items() if options[key]]
        header = MODES[mode]
    if choices:
        page.choose(choices, header='Now: ' + header)
    else:
        page.notice('No compatible radio. Check Wi-Fi or change mode.')


def collect(page, action):
    # Submit the start before reading the next button event, so a queued KEY3
    # cannot overtake it and leave the radio running after the stop.
    page.lines(*radio_lines(control(action)))


def approve(page):
    data = control('status')
    if data['running']:
        page.notice('Already collecting')
        return
    mode, band = data['mode'], data['band']
    page.choose([
        ('Cancel', lambda: page.notice('No changes')),
        ('Site approved', partial(collect, page, f'site-approved-start {mode} {band}')),
    ], header=[MODES[mode], BANDS[band], 'Confirm permission'])


def add_survey(menu):
    for entry in menu:
        apps = entry['action']
        if entry['name'] == 'Network' and not any(a['name'] == 'IP Setup' for a in apps):
            apps.extend(network_entries(control))
        if entry['name'] == 'Apps' and not any(a['name'] == TITLE for a in apps):
            apps.insert(0, {'name': TITLE, 'action': [
                live('Live Dashboard', dashboard),
                item('QR Connect', qr_connect),
                live('Survey Health', health),
                live('Survey Progress', progress),
                live('Radio status', lambda: frame('Radio status', radio_lines(control('status')), 'KEY3: Stop')),
                item('Radio Mode', select),
                item('Band Selection', partial(select, band=True)),
                item('Stop collection', lambda page: collect(page, 'stop')),
                item('Start collection', approve),
                item('Status / IP', lambda page: page.lines('HTTPS port 8090', web_host())),
                item('Start Web', lambda page: web_action(page, 'start')),
                {'name': 'Stop Web', 'action': [
                    item('Confirm stop', lambda page: web_action(page, 'stop')),
                ]},
            ]})
            print('FPMS: Apps > WiPi Survey registered', flush=True)


class ButtonEvents:
    """Intercept physical KEY3 even when the display is asleep. Preserve idle shortcuts."""
    def __init__(self, request):
        self.request = request
        self.last_stop = 0

    def __enter__(self):
        self.request.__enter__()
        return self

    def __exit__(self, *args):
        return self.request.__exit__(*args)

    def wait_edge_events(self, *args):
        return self.request.wait_edge_events(*args)

    def read_edge_events(self):
        for event in self.request.read_edge_events():
            if event.line_offset == fpms.BUTTONS_PINS.get('key3'):
                if time.monotonic() - self.last_stop < 2:
                    continue
                try:
                    if control('emergency')['stopped']:
                        self.last_stop = time.monotonic()
                        fpms.log_to_syslog('WiPi Survey: KEY3 stopped collection')
                        self.notify('Collection stopped')
                        continue
                except (FileNotFoundError, ConnectionRefusedError):
                    pass
                except (OSError, RuntimeError, ValueError):
                    fpms.log_to_syslog('WiPi Survey: KEY3 stop not confirmed')
                    self.notify('Stop unconfirmed')
                    continue
            yield event

    @staticmethod
    def notify(message):
        state = fpms.g_vars
        if state['shutdown_in_progress']:
            return
        if state['screen_cleared']:
            fpms.oled.wakeup()
            state['screen_cleared'] = False
        state['pageSleepCountdown'] = fpms.PAGE_SLEEP
        state['button_press_count'] += 1
        if not state['drawing_in_progress']:
            state['draw'].rectangle((0, 0, 127, 127), fill='black')
            frame('Emergency Stop', [message], 'KEY3')
            fpms.oled.drawImage(state['image'])


def main():
    original = fpms.place_hotspot_menu
    request_lines = fpms.request_button_lines

    def extend(menu, current_mode, confirm):
        original(menu, current_mode, confirm)
        if current_mode == 'classic':
            add_survey(menu)

    def buttons(*args):
        return ButtonEvents(request_lines(*args))

    fpms.Button = PanelButton
    fpms.request_button_lines = buttons
    fpms.place_hotspot_menu = extend
    return fpms.main()


if __name__ == '__main__':
    sys.exit(main())
