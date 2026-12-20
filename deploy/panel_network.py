"""Blocking WLAN Pi panel actions. Serialize changes; stop surveying before Wi-Fi."""
from contextlib import closing, contextmanager
from dataclasses import dataclass
from ipaddress import IPv4Address, IPv4Interface
from pathlib import Path
import re
import subprocess
import sys
import time
from uuid import uuid4


_NM = 'org.freedesktop.NetworkManager'
_ROOT = '/org/freedesktop/NetworkManager'
_SETTINGS = _ROOT + '/Settings'
_PROPERTIES = 'org.freedesktop.DBus.Properties'
_DEVICE = _NM + '.Device'
_PROFILE = _NM + '.Settings.Connection'
_WIFI = '802-11-wireless'
_WIRELESS = _DEVICE + '.Wireless'
_AP = _NM + '.AccessPoint'
_PSK = 0x100
_ENTERPRISE = 0x200
_SAE = 0x400
_WLAN = 'wlan0'
_VOLATILE = 0x04                 # NMSettingsConnectionFlags
_TEMPORARY = 0x02 | 0x10         # Update2: in-memory, volatile
_TIMEOUT = 45


class NetworkError(RuntimeError):
    """Safe to display on the panel; never forward subprocess or bus messages."""


class _Network:
    def __init__(self, bus, dbus):
        self.bus = bus
        self.dbus = dbus
        self.owner = bus.get_name_owner(_NM)

    def call(self, path, interface, method, signature='', *args):
        return self.bus.call_blocking(self.owner, path, interface, method, signature, args,
                                      timeout=5, byte_arrays=True)

    def get(self, path, interface, prop):
        return self.call(path, _PROPERTIES, 'Get', 'ss', interface, prop)

    def device(self, iface):
        path = self.call(_ROOT, _NM, 'GetDeviceByIpIface', 's', iface)
        if iface == _WLAN and self.get(path, _DEVICE, 'Driver') != 'brcmfmac':
            raise NetworkError('Onboard Wi-Fi not found')
        return path

    def manage(self, device, enabled):
        self.call(device, _PROPERTIES, 'Set', 'ssv', _DEVICE, 'Managed', enabled)
        end = time.monotonic() + 8
        while True:
            state = self.get(device, _DEVICE, 'State')
            if (enabled and 30 <= state <= 100) or (not enabled and state == 10):
                return
            if time.monotonic() >= end:
                raise NetworkError('Wi-Fi not ready')
            time.sleep(0.2)


@contextmanager
def _network():
    import dbus
    from dbus.mainloop import NULL_MAIN_LOOP
    # FPMS dispatches its default GLib loop on a different thread. These calls
    # are synchronous: never register a short-lived worker bus on that loop.
    try:
        with closing(dbus.SystemBus(private=True, mainloop=NULL_MAIN_LOOP)) as bus:
            yield _Network(bus, dbus)
    except dbus.DBusException:
        raise NetworkError('NetworkManager error') from None


def _run(args, message, *, data=b'', timeout=6):
    try:
        subprocess.run(args, input=data, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       timeout=timeout, check=True)
    except (OSError, subprocess.SubprocessError):
        raise NetworkError(message) from None


def _wifi_profile(nm, path, *, profile=None):
    if profile is None:
        profile = nm.call(path, _PROFILE, 'GetSettings')
    conn = profile['connection']
    if (conn['type'] == _WIFI and conn.get('interface-name', _WLAN) == _WLAN
            and profile[_WIFI].get('mode', 'infrastructure') == 'infrastructure'
            and not nm.get(path, _PROFILE, 'Unsaved')):
        return str(conn['uuid']), str(conn['id'])
    return None


def saved_wifi():
    """Return (UUID, display name) pairs, excluding hotspots and temporary joins."""
    with _network() as nm:
        paths = nm.call(_SETTINGS, _NM + '.Settings', 'ListConnections')
        return [item for path in paths if (item := _wifi_profile(nm, path))]


@dataclass(frozen=True)
class WifiChoice:
    ssid: str
    security: str
    strength: int
    saved: tuple


def _choices(access_points, profiles):
    # SSID is case-sensitive. Never merge an open lookalike with a secured AP.
    strongest = {}
    for ap in access_points:
        try:
            ssid = bytes(ap['Ssid']).decode('utf-8')
        except UnicodeDecodeError:
            continue
        if not ssid or not ssid.isprintable():
            continue
        rsn = ap['RsnFlags']
        if rsn & _PSK:
            security = 'WPA2'
        elif rsn & _SAE:
            security = 'WPA3'
        elif (rsn | ap['WpaFlags']) & _ENTERPRISE:
            security = '802.1X'
        elif rsn or ap['WpaFlags'] or ap['Flags'] & 1:
            security = 'Other'
        else:
            security = 'Open'
        key = ssid, security
        strength = int(ap['Strength'])
        if key in strongest and strongest[key].strength >= strength:
            continue
        allowed = {'Open': ('',), 'WPA2': ('wpa-psk', 'sae') if rsn & _SAE else ('wpa-psk',),
                   'WPA3': ('sae',), '802.1X': ('wpa-eap', 'wpa-eap-suite-b-192')}
        saved = tuple(item for raw, method, item in profiles
                      if raw == bytes(ap['Ssid']) and method in allowed.get(security, ()))
        strongest[key] = WifiChoice(ssid, security, strength, saved)
    return sorted(strongest.values(), key=lambda c: (-c.strength, c.ssid, c.security))


def _scan(nm, device):
    before = nm.get(device, _WIRELESS, 'LastScan')
    started = time.clock_gettime(time.CLOCK_BOOTTIME)
    try:
        nm.call(device, _WIRELESS, 'RequestScan', 'a{sv}', {})
    except nm.dbus.DBusException as error:
        # Managing wlan0 may already have triggered NetworkManager's first scan.
        if error.get_dbus_name() != _WIRELESS + '.NotAllowed':
            raise
    end = time.monotonic() + 15
    while nm.get(device, _WIRELESS, 'LastScan') <= before:
        if time.monotonic() >= end:
            raise NetworkError('Scan timed out. Retry.')
        time.sleep(0.25)

    access_points = []
    for path in nm.call(device, _WIRELESS, 'GetAllAccessPoints'):
        try:
            ap = nm.call(path, _PROPERTIES, 'GetAll', 's', _AP)
        except nm.dbus.DBusException as error:
            if error.get_dbus_name() == 'org.freedesktop.DBus.Error.UnknownObject':
                continue
            raise
        if ap['LastSeen'] >= int(started) - 10:
            access_points.append(ap)
    profiles = []
    for path in nm.call(_SETTINGS, _NM + '.Settings', 'ListConnections'):
        profile = nm.call(path, _PROFILE, 'GetSettings')
        saved = _wifi_profile(nm, path, profile=profile)
        if saved:
            security = profile.get(_WIFI + '-security', {})
            profiles.append((bytes(profile[_WIFI]['ssid']), security.get('key-mgmt', ''), saved))
    return _choices(access_points, profiles)


def scan_wifi():
    """Temporarily lend the idle adapter to NM without auto-joining a profile."""
    with _network() as nm:
        device = nm.device(_WLAN)
        if nm.get(device, _DEVICE, 'Managed'):
            return _scan(nm, device)
        automatic = nm.get(device, _DEVICE, 'Autoconnect')
        nm.call(device, _PROPERTIES, 'Set', 'ssv', _DEVICE, 'Autoconnect', False)
        try:
            nm.manage(device, True)
            return _scan(nm, device)
        finally:
            nm.manage(device, False)
            nm.call(device, _PROPERTIES, 'Set', 'ssv', _DEVICE, 'Autoconnect', bool(automatic))


def _activate(nm, device, uuid, password='', temporary_path=None):
    was_managed = nm.get(device, _DEVICE, 'Managed')
    try:
        nm.manage(device, True)
        args = ['/usr/bin/nmcli', '--wait', '35', 'connection', 'up', 'uuid', uuid, 'ifname', _WLAN]
        data = b''
        if password:
            args.extend(('passwd-file', '/dev/stdin'))
            data = b'802-11-wireless-security.psk:' + password.encode() + b'\n'
        _run(args, 'Wi-Fi join failed', data=data, timeout=40)
        if temporary_path:
            # Volatile profiles are removed by NM when the link goes down.
            nm.call(temporary_path, _PROFILE, 'Update2', 'a{sa{sv}}ua{sv}', {}, _TEMPORARY, {})
    except (NetworkError, nm.dbus.DBusException):
        if not was_managed:
            nm.manage(device, False)
        raise


def connect_saved(uuid):
    with _network() as nm:
        path = nm.call(_SETTINGS, _NM + '.Settings', 'GetConnectionByUuid', 's', uuid)
        if not _wifi_profile(nm, path):
            raise NetworkError('Not a saved Wi-Fi client')
        _activate(nm, nm.device(_WLAN), uuid)


def join_wifi(ssid, password='', *, hidden=True, sae=False):
    """Join an explicit SSID for this session. Empty password means open."""
    if not ssid.isprintable() or not 1 <= len(ssid.encode()) <= 32:
        raise NetworkError('SSID: 1-32 bytes')
    if sae and not re.fullmatch(r'[ -~]{1,63}', password):
        raise NetworkError('WPA3: 1-63 ASCII')
    if not sae and password and not re.fullmatch(r'[ -~]{8,63}|[0-9a-fA-F]{64}', password):
        raise NetworkError('WPA2: 8-63 ASCII or 64 hex')
    uuid = str(uuid4())
    with _network() as nm:
        device = nm.device(_WLAN)
        profile = {
            'connection': {'type': _WIFI, 'interface-name': _WLAN, 'autoconnect': False,
                           'id': 'WiPi ' + ssid, 'uuid': uuid},
            _WIFI: {'ssid': nm.dbus.ByteArray(ssid.encode()), 'mode': 'infrastructure',
                    'hidden': hidden},
            'ipv4': {'method': 'auto'},
        }
        if password:
            # Even an unsaved NM keyfile can live under /run. NOT_SAVED and an
            # activation-time agent keep the PSK out of the profile entirely.
            profile[_WIFI + '-security'] = {'key-mgmt': 'sae' if sae else 'wpa-psk', 'proto': ['rsn'],
                                           'psk-flags': nm.dbus.UInt32(2)}
        path = nm.call(_SETTINGS, _NM + '.Settings', 'AddConnectionUnsaved', 'a{sa{sv}}', profile)
        try:
            _activate(nm, device, uuid, password, path)
        except (NetworkError, nm.dbus.DBusException):
            nm.call(path, _PROFILE, 'Delete')
            raise


def disconnect_wifi():
    with _network() as nm:
        device = nm.device(_WLAN)
        if nm.get(device, _DEVICE, 'ActiveConnection') != '/':
            nm.call(device, _DEVICE, 'Disconnect')
        nm.manage(device, False)


def _check_iface(iface):
    if iface not in ('eth0', _WLAN):
        raise NetworkError('Choose eth0 or wlan0')


def _info(nm, device):
    path = nm.get(device, _DEVICE, 'Ip4Config')
    if path == '/':
        return '', '', ''
    info = nm.call(path, _PROPERTIES, 'GetAll', 's', _NM + '.IP4Config')
    addresses = info['AddressData']
    address = '{address}/{prefix}'.format(**addresses[0]) if addresses else ''
    dns = ','.join(server['address'] for server in info['NameserverData'])
    return address, str(info['Gateway']), dns


def ipv4_info(iface):
    """Return the live (address/prefix, gateway, comma-separated DNS) strings."""
    _check_iface(iface)
    with _network() as nm:
        return _info(nm, nm.device(iface))


def _parse_ipv4(address, gateway, dns):
    try:
        ip = IPv4Interface(address) if address else None
        gw = IPv4Address(gateway) if gateway else None
        servers = [IPv4Address(s.strip()) for s in dns.split(',')] if dns else []
    except ValueError:
        raise NetworkError('Invalid IPv4 value') from None
    if ip and ('/' not in address or ip.network.prefixlen == 0):
        raise NetworkError('Use IP/prefix (1-32)')
    if gw and (not ip or gw not in ip.network or gw == ip.ip):
        raise NetworkError('Check gateway subnet')
    for host in (ip.ip if ip else None, gw, *servers):
        if host and (host.is_multicast or host.is_reserved or host.packed[0] == 0):
            raise NetworkError('Invalid IPv4 host')
    if ip:
        for host in (ip.ip, gw):
            if host and (host.is_loopback or (ip.network.prefixlen < 31 and host in
                                              (ip.network.network_address, ip.network.broadcast_address))):
                raise NetworkError('Invalid host or gateway')
    return ip, gw, servers


def _set_ipv4(nm, config, values):
    ip, gw, servers = values
    # Legacy addresses and DNS keys take precedence if sent alongside new keys.
    for key in ('addresses', 'address-data', 'gateway', 'dns', 'dns-data'):
        config.pop(key, None)
    config['method'] = 'manual' if ip else 'auto'
    if ip:
        config['address-data'] = nm.dbus.Array([
            {'address': str(ip.ip), 'prefix': nm.dbus.UInt32(ip.network.prefixlen)}
        ], signature='a{sv}')
    if gw:
        config['gateway'] = str(gw)
        config['never-default'] = False
    config['ignore-auto-dns'] = bool(servers)
    if servers:
        config['dns-data'] = [str(server) for server in servers]


def _restore_session(nm, owner, device, active):
    if nm.owner == owner and nm.get(device, _DEVICE, 'ActiveConnection') == active:
        nm.call(device, _DEVICE, 'Reapply', 'a{sa{sv}}tu', {}, 0, 1)


@dataclass
class IPv4Change:
    deadline: float
    _owner: str
    _device: str
    _active: str
    _profile: str
    _version: int
    _values: tuple
    _checkpoint: str = ''
    _timer: str = ''
    _done: bool = False

    def _arm(self, nm):
        if nm.get(self._profile, _PROFILE, 'Flags') & _VOLATILE:
            # NM checkpoints reactivate the profile, requiring a second PSK.
            # Instead reapply the unchanged profile in place, even if FPMS exits.
            self._timer = 'wipi-rollback-' + uuid4().hex
            _run(['/usr/bin/systemd-run', '--collect', '--unit=' + self._timer,
                  f'--on-active={_TIMEOUT}s', '--timer-property=AccuracySec=1s',
                  sys.executable, str(Path(__file__).resolve()), self._owner, self._device,
                  self._active], 'Cannot arm IP rollback')
        else:
            self._checkpoint = nm.call(_ROOT, _NM, 'CheckpointCreate', 'aouu',
                                       [self._device], _TIMEOUT, 0)

    def _finish(self, nm, keep):
        if self._timer:
            if not keep:
                _restore_session(nm, self._owner, self._device, self._active)
            _run(['/usr/bin/systemctl', 'stop', self._timer + '.timer'], 'IP timer unavailable')
        elif keep:
            nm.call(_ROOT, _NM, 'CheckpointDestroy', 'o', self._checkpoint)
        else:
            results = nm.call(_ROOT, _NM, 'CheckpointRollback', 'o', self._checkpoint)
            if results.get(self._device) != 0:
                raise NetworkError('IP rollback failed')
        self._done = True

    def cancel(self):
        if self._done:
            return
        with _network() as nm:
            if nm.owner != self._owner:
                raise NetworkError('NetworkManager restarted')
            self._finish(nm, False)

    def keep(self):
        if self._done or time.monotonic() >= self.deadline:
            raise NetworkError('IP trial ended')
        with _network() as nm:
            if (nm.owner != self._owner
                    or nm.get(self._device, _DEVICE, 'ActiveConnection') != self._active):
                raise NetworkError('Connection changed')
            profile = nm.call(self._profile, _PROFILE, 'GetSettings')
            _set_ipv4(nm, profile['ipv4'], self._values)
            if time.monotonic() >= self.deadline:
                raise NetworkError('IP trial ended')
            # Update only on explicit keep. No secrets are requested or supplied;
            # NM retains them and the profile's storage type. Reject stale edits.
            nm.call(self._profile, _PROFILE, 'Update2', 'a{sa{sv}}ua{sv}', profile,
                    _TEMPORARY if self._timer else 0, {'version-id': nm.dbus.UInt64(self._version)})
            self._finish(nm, True)


def apply_ipv4(iface, address='', gateway='', dns=''):
    """Trial a static IPv4 CIDR or DHCP (blank address) on the active connection."""
    _check_iface(iface)
    values = _parse_ipv4(address, gateway, dns)
    with _network() as nm:
        device = nm.device(iface)
        if nm.get(device, _DEVICE, 'State') != 100:
            raise NetworkError('Connect ' + iface + ' first')
        active = nm.get(device, _DEVICE, 'ActiveConnection')
        profile = nm.get(active, _NM + '.Connection.Active', 'Connection')
        version = nm.get(profile, _PROFILE, 'VersionId')
        applied, revision = nm.call(device, _DEVICE, 'GetAppliedConnection', 'u', 0)
        if applied.get('ipv4', {}).get('method') not in ('auto', 'manual'):
            raise NetworkError('Not a client IP profile')
        _set_ipv4(nm, applied['ipv4'], values)
        change = IPv4Change(time.monotonic() + _TIMEOUT, nm.owner, device, active,
                            profile, version, values)
        change._arm(nm)
        try:
            nm.call(device, _DEVICE, 'Reapply', 'a{sa{sv}}tu', applied, revision, 1)
            end = time.monotonic() + 15
            while time.monotonic() < end:
                current = _info(nm, device)[0]
                if current and (current == str(values[0]) if address else
                                nm.get(device, _DEVICE, 'Dhcp4Config') != '/'):
                    return change
                time.sleep(0.3)
            raise NetworkError('No IPv4 address')
        except (NetworkError, nm.dbus.DBusException):
            change._finish(nm, False)
            raise


if __name__ == '__main__':
    with _network() as network:
        _restore_session(network, *sys.argv[1:])
