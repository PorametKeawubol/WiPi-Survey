"""Local-only front panel protocol. Do not expose survey or client identifiers."""
import asyncio
import json
import socket
import struct
from collections import defaultdict

from fastapi import HTTPException
from starlette.concurrency import run_in_threadpool

from .panel_progress import latest_progress


def estimated_aps(aps):
    # Same conservative address blocks and channel checks as web groupRadios.
    groups = defaultdict(list)
    count = 0
    for ap in aps:
        mac = ap['bssid'].lower()
        first = int(mac[:2], 16)
        if first & 1 or mac == '00:00:00:00:00:00' or ap['channel'] <= 0 or ap['band'] == 'Unknown':
            count += 1
            continue
        vendor = (ap.get('vendor') or '').strip().lower()
        name = (ap.get('ap_name') or '').strip()
        groups[first & ~2, mac[2:-1], vendor, name].append(ap)
    for (_, _, vendor, name), candidates in groups.items():
        radios = defaultdict(list)
        for ap in candidates:
            radios[ap['band'], ap['channel']].append(ap)
        named = vendor not in ('', 'unknown') and name.lower() not in (
            '', vendor, 'unknown', 'default', 'ap', 'router', 'access point', 'wireless router'
        ) and all(name.lower() not in (a['ssid'].lower(), (a.get('ap_model') or '').strip().lower()) for a in candidates)
        separate = 0
        for members in radios.values():
            ssids = {a['ssid'] for a in members}
            levels = [a['rssi_dbm'] for a in members]
            widths = {a.get('width_mhz') or a.get('channel_width_mhz') for a in members}
            consistent = ('' not in ssids and len(ssids) == len(members) and min(levels) > -100
                          and max(levels) - min(levels) <= 6 and len(widths) == 1)
            separate += 1 if consistent else len(members)
        count += 1 if named and separate == len({band for band, _ in radios}) else separate
    return count


def dashboard(engine, monitor):
    scan = engine.get_latest()
    summary, stations = monitor.snapshot()
    result = {'running': engine.running, 'mode': engine.mode, 'band': engine.band,
              'monitor_active': summary['active'], 'scan_active': engine.scan_active,
              'link_sampling': engine.mode == 'monitor' and engine.scan_active,
              'clients': summary['unique_clients_10s'] if summary['active'] else None,
              'error': bool(engine.last_error), 'aps': None, 'bssids': None, 'rssi': None}
    fresh = scan['scan_id'] and scan['age_ms'] <= (engine.interval + 16) * 1000
    if result['link_sampling'] and fresh:
        # The joined AP is a single client measurement, not an inventory.
        result.update(bssids=len(stations), rssi=scan['strongest_rssi'])
    elif engine.scan_active and fresh:
        result.update(aps=estimated_aps(scan['aps']), bssids=scan['ap_count'], rssi=scan['strongest_rssi'])
    elif not engine.scan_active and summary['active']:
        # A monitor window has no reliable device names for physical grouping.
        levels = [s['mon_rssi_dbm'] for s in stations.values() if s.get('mon_rssi_dbm') is not None]
        result.update(bssids=len(stations), rssi=max(levels, default=None))
    return result


def handler(engine, monitor, store, lock, start, stop):
    def execute(command):
        if command == 'emergency':
            with lock:
                was_running = engine.running
                engine.stop()
                return {'stopped': was_running}
        if command == 'progress':
            return latest_progress(store)
        if command == 'options':
            return {'options': engine.options(), 'mode': engine.mode, 'band': engine.band,
                    'running': engine.running, 'time': engine.now(), 'field': engine.field_clock}
        if command.startswith('select '):
            _, mode, band = command.split()
            with lock:
                if engine.running:
                    return {'error_message': 'Stop radios first'}
                if mode == 'passive' and engine.test_running:
                    return {'error_message': 'Wait for network test'}
                engine.configure(mode, band)
        elif command.startswith('site-approved-start '):
            _, mode, band = command.split()
            start(True, expected_mode=mode, expected_band=band)
        elif command == 'stop':
            stop()
        elif command == 'busy':
            with lock:
                return {'running': engine.running}
        elif command != 'status':
            return {'error_message': 'Invalid command'}
        return dashboard(engine, monitor)

    async def serve(reader, writer):
        try:
            peer = writer.get_extra_info('socket')
            _, uid, _ = struct.unpack('3i', peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
            if uid != 0:
                return
            command = await asyncio.wait_for(reader.readline(), 2)
            if not command.endswith(b'\n'):
                return
            try:
                result = await run_in_threadpool(execute, command[:-1].decode('ascii'))
            except (HTTPException, ValueError):
                result = {'error_message': 'Check mode, band and Wi-Fi link'}
            writer.write(json.dumps(result).encode() + b'\n')
            await writer.drain()
        except (TimeoutError, ConnectionError, ValueError):
            return
        finally:
            writer.close()

    return serve
