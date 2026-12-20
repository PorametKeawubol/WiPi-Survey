"""Network actions live under FPMS Network, independent of the web service."""
import time
from functools import partial
from pathlib import Path

import panel_network as net
from panel_screen import item, text


def overview(page):
    rows = []
    for iface in ('eth0', 'wlan0'):
        address, gateway, _ = net.ipv4_info(iface)
        rows.extend((iface, address or 'No IPv4', f'GW {gateway or "-"}'))
    page.lines(*rows)


def confirm(page, action, description, label='Apply'):
    page.choose([('Cancel', lambda: page.notice('Cancelled')), (label, action)], header=description)


def after_apply(page, change):
    def finish(keep):
        page.wait(change.keep if keep else change.cancel,
                  lambda _: page.notice('IP saved' if keep else 'IP reverted'))

    page.choose([('Revert', lambda: finish(False)), ('Keep IP', lambda: finish(True))])
    draw = page.view
    key = page.press

    def remaining():
        return int(change.deadline - time.monotonic())

    def refresh():
        if remaining() <= 0:
            page.notice('Timeout. Check current IP.')
            page.view()
        else:
            draw()
            text(2, 60, f'Revert in {remaining()}s')

    def choose(direction):
        if direction == 'left':
            finish(False)
        elif remaining() > 0:
            key(direction)
        return True

    page.view, page.press = refresh, choose


def ipv4(page, iface):
    current, gateway, dns = net.ipv4_info(iface)

    def apply(*values):
        page.wait(partial(net.apply_ipv4, iface, *values), partial(after_apply, page))

    def manual():
        def address_entered(address):
            if not address:
                page.notice('Enter IP/prefix')
                return

            def gateway_entered(gw):
                def dns_entered(servers):
                    confirm(page, partial(apply, address, gw, servers), address, 'Apply static IP')
                page.edit('DNS (optional)', dns_entered, numeric=True, value=dns)
            page.edit('GW (optional)', gateway_entered, numeric=True, value=gateway)
        page.edit('IPv4 / prefix', address_entered, numeric=True, value=current)

    page.choose([('DHCP', lambda: confirm(page, apply, 'Switch to DHCP?')), ('Static IP', manual)],
                header=current or 'No IP')


def wifi_task(page, control, work, done=None):
    def guarded():
        # The server checks this marker under its start lock. Take it before
        # checking the current state, including when the web service is down.
        marker = Path('/run/wipi-network/busy')
        marker.touch(exist_ok=False)
        try:
            try:
                if control('busy')['running']:
                    raise RuntimeError('Stop survey first')
            except (FileNotFoundError, ConnectionRefusedError):
                pass
            return work()
        finally:
            marker.unlink()

    page.wait(guarded, done or (lambda _: overview(page)))


def network_entries(control):
    def find(page):
        page.title = 'Find Wi-Fi'

        def scan():
            page.title = 'Find Wi-Fi'
            wifi_task(page, control, net.scan_wifi, results)
            page.lines('Scanning...', 'Please wait')

        def results(choices):
            page.title = 'Find Wi-Fi'
            page.expiry = None
            rows = [(f'{c.strength:3}% {c.ssid}', partial(select, c, choices)) for c in choices]
            rows.append(('Scan again', scan))
            page.choose(rows, header=f'{len(choices)} networks' if choices else 'None found')

        def select(choice, choices):
            page.title = choice.security + f' {choice.strength}%'
            ssid = choice.ssid

            def request(work):
                confirm(page, partial(wifi_task, page, control, work), ssid, 'Connect')
                page.expiry = time.monotonic() + 60

            def password(value):
                if not value:
                    page.notice('Password required')
                    return
                request(partial(net.join_wifi, ssid, value, hidden=False,
                                sae=choice.security == 'WPA3'))

            actions = [('Use ' + name, partial(request, partial(net.connect_saved, uuid)))
                       for uuid, name in choice.saved]
            if choice.security in ('WPA2', 'WPA3'):
                actions.append(('Enter password', lambda: page.edit(
                    'Password', password, secret=True, limit=64)))
            elif choice.security == 'Open':
                actions.append(('Join open Wi-Fi', lambda: request(
                    partial(net.join_wifi, ssid, hidden=False))))
            actions.append(('Back to list', partial(results, choices)))
            page.choose(actions, header=[ssid[:18], ssid[18:]] if len(ssid) > 18 else ssid,
                        footer='OK: Select' if len(actions) > 1 else 'Profile required')

        confirm(page, scan, 'Site approved?', 'Scan now')
    def saved(page):
        def select(uuid, label):
            confirm(page, partial(wifi_task, page, control, partial(net.connect_saved, uuid)),
                    label, 'Join + scan')
        page.choose([(label, partial(select, uuid, label)) for uuid, label in net.saved_wifi()])

    def join(page):
        def enter(ssid):
            if not ssid:
                page.notice('SSID required')
                return

            def request(password):
                task = partial(net.join_wifi, ssid, password)
                confirm(page, partial(wifi_task, page, control, task), ssid, 'Join + scan')
                page.expiry = time.monotonic() + 60

            page.choose([('WPA2 Personal', lambda: page.edit('Password', request, secret=True, limit=64)),
                         ('Open network', lambda: request(''))], header=ssid)
        page.edit('SSID', enter, limit=32)

    def disconnect(page):
        confirm(page, partial(wifi_task, page, control, net.disconnect_wifi), 'Release wlan0?', 'Disconnect')

    return [item('IP status', overview),
            {'name': 'IP Setup', 'action': [item('Ethernet IPv4', lambda p: ipv4(p, 'eth0')),
                                            item('Wi-Fi IPv4', lambda p: ipv4(p, 'wlan0'))]},
            {'name': 'Wi-Fi', 'action': [item('Find Wi-Fi', find), item('Saved networks', saved),
                                          item('Join network', join),
                                          item('Disconnect', disconnect)]}]
