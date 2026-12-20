#!/usr/bin/env python3
"""
WiPi Survey Server (2D / 3D + AP Deep Inspector + Client Vendor Tracker)
Zero-dependency Python 3 server providing:
  - Radio 1 (unmanaged wlan0): Band-selectable `iw scan -u` + Deep Beacon IE Inspector:
      Vendor (OUI + sibling BSSID match), Model (WPS/Cisco IE), Streams (NxN), Max PHY Mbps,
      802.11k / 802.11v / 802.11r, PMF (802.11w), BSS Color, Basic Rates, DTIM, Beacon Interval,
      Country, Physical AP Multi-SSID Grouping, CCI/ACI Audit Warnings, QBSS Load & Station Count
  - Radio 2 (Monitor-capable USB radio, auto-hotplug detected): True Monitor Mode raw Radiotap + 802.11
      sniffer -> Per-Channel & Per-BSSID Retry %, Frame Rates, AND Live Client Table (MAC, Vendor OUI,
      Randomized MAC detection, Data vs Probe classification, RSSI, Associated AP)
  - Used by the authenticated web service in backend.app.
"""

import collections
import os
import re
import socket
import struct
import subprocess
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

from . import calibration

SCAN_IFACE_ENV = os.environ.get("SURVEY_SCAN_IFACE", "")
MON_IFACE_ENV = os.environ.get("SURVEY_MON_IFACE", "")
SCAN_INTERVAL_SEC = float(os.environ.get("SURVEY_INTERVAL", "0.5"))
IW_BIN = "/usr/sbin/iw" if os.path.exists("/usr/sbin/iw") else "iw"

RADIOTAP_FIELDS = [
    (0, 8, 8),   # TSFT
    (1, 1, 1),   # Flags
    (2, 1, 1),   # Rate
    (3, 2, 4),   # Channel (freq, flags)
    (4, 2, 2),   # FHSS
    (5, 1, 1),   # dBm Antenna Signal
    (6, 1, 1),   # dBm Antenna Noise
]


def load_oui_db() -> dict[str, str]:
    db: dict[str, str] = {}
    nmap_path = Path("/usr/share/nmap/nmap-mac-prefixes")
    if nmap_path.exists():
        try:
            for line in nmap_path.read_text(encoding="utf-8", errors="ignore").splitlines():
                if not line or line.startswith("#") or len(line) < 8:
                    continue
                parts = line.split(None, 1)
                if len(parts) == 2 and len(parts[0]) == 6:
                    db[parts[0].upper()] = parts[1].strip()
        except Exception:
            pass
    if not db:
        oui_path = Path("/usr/share/ieee-data/oui.txt")
        if oui_path.exists():
            try:
                for line in oui_path.read_text(encoding="utf-8", errors="ignore").splitlines():
                    if "(base 16)" in line:
                        parts = line.split("(base 16)", 1)
                        k = parts[0].strip().upper()
                        if len(k) == 6:
                            db[k] = parts[1].strip()
            except Exception:
                pass
    return db


OUI_DB = load_oui_db()


def shorten_vendor(name: str) -> str:
    n = name.strip()
    low = n.lower()
    for short, keys in [
        ("Cisco Meraki", ("meraki",)),
        ("Cisco", ("cisco",)),
        ("Huawei", ("huawei",)),
        ("Aruba (HPE)", ("aruba", "hewlett packard enterprise")),
        ("Ubiquiti", ("ubiquiti",)),
        ("TP-Link", ("tp-link",)),
        ("Ruckus", ("ruckus",)),
        ("Juniper Mist", ("mist systems", "juniper")),
        ("Fortinet", ("fortinet",)),
        ("Ruijie", ("ruijie",)),
        ("MikroTik", ("routerboard", "mikrotik")),
        ("Extreme", ("extreme networks", "aerohive")),
        ("ASUS", ("asustek",)),
        ("Netgear", ("netgear",)),
        ("D-Link", ("d-link",)),
        ("Apple", ("apple",)),
        ("Samsung", ("samsung",)),
        ("Intel", ("intel corporate", "intel corp")),
        ("Xiaomi", ("xiaomi",)),
        ("OPPO", ("oppo",)),
        ("Vivo", ("vivo",)),
        ("Google", ("google",)),
        ("Espressif (IoT)", ("espressif",)),
        ("Raspberry Pi", ("raspberry pi",)),
        ("Brother", ("brother",)),
        ("HP", ("hp inc", "hewlett-packard")),
        ("Dell", ("dell",)),
        ("Lenovo", ("lenovo",)),
        ("MediaTek", ("mediatek",)),
        ("Qualcomm", ("qualcomm",)),
        ("Realtek", ("realtek",)),
        ("Broadcom", ("broadcom",)),
    ]:
        if any(k in low for k in keys):
            return short
    return n[:24]


def is_laa_mac(mac: str) -> bool:
    try:
        return (int(mac.replace(":", "")[:2], 16) & 0x02) != 0
    except Exception:
        return False


def lookup_vendor_strict(bssid: str) -> str | None:
    """Strict OUI lookup (exact match or clear ONLY IEEE LAA bit 0x02 — zero random XOR false positives!)."""
    clean = bssid.replace(":", "").upper()
    if len(clean) < 6:
        return None
    prefix = clean[:6]
    if prefix in OUI_DB:
        return shorten_vendor(OUI_DB[prefix])
    try:
        b0 = int(prefix[:2], 16)
        if b0 & 0x02:
            un_laa = f"{b0 & 0xFC:02X}{prefix[2:6]}"
            if un_laa in OUI_DB:
                return shorten_vendor(OUI_DB[un_laa])
    except ValueError:
        pass
    return None


def lookup_client_vendor(mac: str) -> tuple[str, bool]:
    """Identify client device manufacturer from MAC OUI, flagging Randomized/Private MACs cleanly."""
    clean = mac.replace(":", "").upper()
    if len(clean) < 6:
        return "Unknown", False
    prefix = clean[:6]
    if prefix in OUI_DB:
        return shorten_vendor(OUI_DB[prefix]), False
    if is_laa_mac(mac):
        return "Private / Random MAC (iOS/Android/Win)", True
    return "Unknown Vendor", False


def calc_max_phy_mbps(wifi_gen: str, width_mhz: int, nss: int) -> int | None:
    if nss <= 0:
        nss = 1
    w = width_mhz if width_mhz in (20, 40, 80, 160, 320) else 20
    table = {
        "Legacy":   {20: 54.0},
        "Wi-Fi 4":  {20: 72.2,  40: 150.0},
        "Wi-Fi 5":  {20: 86.7,  40: 200.0, 80: 433.3, 160: 866.7},
        "Wi-Fi 6":  {20: 143.4, 40: 286.8, 80: 600.5, 160: 1201.0},
        "Wi-Fi 6E": {20: 143.4, 40: 286.8, 80: 600.5, 160: 1201.0},
        "Wi-Fi 7":  {20: 172.1, 40: 344.1, 80: 720.6, 160: 1441.2, 320: 2882.4},
    }
    row = table.get(wifi_gen)
    if not row:
        return None
    per_ss = row.get(w) or row.get(max(k for k in row if k <= w), 54.0)
    return int(round(per_ss * nss))


def freq_to_channel(freq_mhz: int) -> tuple[str, int]:
    if 2412 <= freq_mhz <= 2472:
        return "2.4GHz", (freq_mhz - 2407) // 5
    if freq_mhz == 2484:
        return "2.4GHz", 14
    if 5000 <= freq_mhz <= 5895:
        return "5GHz", (freq_mhz - 5000) // 5
    if 5955 <= freq_mhz <= 7115:
        return "6GHz", (freq_mhz - 5950) // 5
    if freq_mhz == 5935:
        return "6GHz", 2
    return "Unknown", 0


def format_mac(b: bytes) -> str:
    return ":".join(f"{x:02x}" for x in b)


def is_unicast_mac(b: bytes) -> bool:
    return len(b) == 6 and (b[0] & 1) == 0 and b != b"\x00\x00\x00\x00\x00\x00"


def parse_radiotap_and_80211(pkt: bytes) -> dict | None:
    if len(pkt) < 12:
        return None
    ver, _pad, rt_len, present = struct.unpack_from("<BBHI", pkt, 0)
    if ver != 0 or rt_len < 8 or rt_len + 2 > len(pkt):
        return None

    off = 8
    first_present = present
    cur_present = present
    while cur_present & 0x80000000:
        if off + 4 > rt_len:
            return None
        cur_present = struct.unpack_from("<I", pkt, off)[0]
        off += 4

    freq_mhz = 0
    rssi_dbm = None
    noise_dbm = None

    for bit, align, size in RADIOTAP_FIELDS:
        if first_present & (1 << bit):
            rem = off % align
            if rem:
                off += align - rem
            if off + size > rt_len:
                break
            if bit == 3:
                freq_mhz = struct.unpack_from("<H", pkt, off)[0]
            elif bit == 5:
                rssi_dbm = struct.unpack_from("<b", pkt, off)[0]
            elif bit == 6:
                noise_dbm = struct.unpack_from("<b", pkt, off)[0]
            off += size

    dot11 = pkt[rt_len:]
    if len(dot11) < 10:
        return None
    fc = struct.unpack_from("<H", dot11, 0)[0]
    ftype = (fc >> 2) & 0x3
    subtype = (fc >> 4) & 0xF
    to_ds = (fc >> 8) & 1
    from_ds = (fc >> 9) & 1
    retry = bool((fc >> 11) & 1)

    bssid = None
    client = None
    is_probe_req = (ftype == 0 and subtype == 4)

    if len(dot11) >= 24 and ftype in (0, 2):
        a1, a2, a3 = dot11[4:10], dot11[10:16], dot11[16:22]
        if ftype == 0:
            if is_unicast_mac(a3):
                bssid = format_mac(a3)
            if is_probe_req and is_unicast_mac(a2):
                client = format_mac(a2)
        elif ftype == 2:
            if to_ds == 0 and from_ds == 1:
                if is_unicast_mac(a2): bssid = format_mac(a2)
                if is_unicast_mac(a1): client = format_mac(a1)
            elif to_ds == 1 and from_ds == 0:
                if is_unicast_mac(a1): bssid = format_mac(a1)
                if is_unicast_mac(a2): client = format_mac(a2)
            elif to_ds == 0 and from_ds == 0:
                if is_unicast_mac(a3): bssid = format_mac(a3)

    return {
        "freq_mhz": freq_mhz, "rssi_dbm": rssi_dbm, "noise_dbm": noise_dbm,
        "ftype": ftype, "subtype": subtype, "retry": retry,
        "bssid": bssid, "client": client, "is_probe_req": is_probe_req,
    }


def unescape_iw_ssid(raw: str) -> str:
    if "\\x" not in raw:
        return raw.strip()
    out = bytearray()
    i = 0
    while i < len(raw):
        if raw[i : i + 2] == "\\x" and i + 4 <= len(raw):
            try:
                out.append(int(raw[i + 2 : i + 4], 16))
                i += 4
                continue
            except ValueError:
                pass
        out.extend(raw[i].encode("utf-8", errors="ignore"))
        i += 1
    try:
        return out.decode("utf-8", errors="replace").replace("\x00", "").strip()
    except Exception:
        return raw.strip()


def parse_cisco_aironet_name(hex_str: str) -> str | None:
    try:
        raw = bytes.fromhex(hex_str.replace(" ", ""))
        if len(raw) >= 12:
            chunk = raw[10:26].split(b"\x00", 1)[0]
            txt = chunk.decode("ascii", errors="ignore").strip()
            if len(txt) >= 2 and all(32 <= ord(c) < 127 for c in txt):
                return txt
    except Exception:
        pass
    return None


def parse_iw_scan(output: str, frequencies: set[int] | None = None) -> list[dict]:
    aps: list[dict] = []
    cur: dict | None = None
    section = ""
    has_ht = has_vht = has_he = has_eht = False
    rsn_auth: set[str] = set()
    rsn_ciphers: set[str] = set()
    has_rsn = has_wpa = has_privacy = False
    ht_width = 20
    vht_width = he_width = eht_width = 0
    sec_offset = ""
    max_nss = 0
    wps_mfr = wps_model = wps_dev = ap_name = ""
    dot11k = dot11v = dot11r = False
    pmf = "Disabled"
    bss_color: int | None = None
    basic_rates: list[float] = []
    all_rates: list[float] = []
    beacon_tus: int | None = None
    dtim_period: int | None = None
    country = ""

    def finalize():
        nonlocal cur
        if not cur:
            return
        freq = cur.get("freq_mhz", 0)
        # The kernel BSS cache can include other bands even for a restricted scan.
        if frequencies is not None and (freq not in frequencies or cur["rssi_dbm"] is None):
            cur = None
            return
        band, derived_ch = freq_to_channel(freq)
        cur["band"] = band
        if not cur.get("channel") and derived_ch:
            cur["channel"] = derived_ch

        width = 20
        if eht_width: width = eht_width
        elif he_width: width = he_width
        elif vht_width: width = vht_width
        elif ht_width == 40 or sec_offset in ("above", "below"): width = 40
        cur["width_mhz"] = width

        if has_eht: gen = "Wi-Fi 7"
        elif has_he: gen = "Wi-Fi 6E" if band == "6GHz" else "Wi-Fi 6"
        elif has_vht: gen = "Wi-Fi 5"
        elif has_ht: gen = "Wi-Fi 4"
        else: gen = "Legacy"
        cur["wifi_gen"] = gen

        auth_upper = {a.upper() for a in rsn_auth}
        if any("FT/" in a or a.startswith("FT-") for a in auth_upper):
            cur["dot11r"] = True
        else:
            cur["dot11r"] = dot11r

        if has_rsn:
            has_sae = any("SAE" in a for a in auth_upper)
            has_psk = any("PSK" in a for a in auth_upper)
            has_eap = any("802.1X" in a or "EAP" in a for a in auth_upper)
            has_owe = any("OWE" in a for a in auth_upper)
            if has_sae and has_psk: sec = "WPA2/WPA3"
            elif has_sae: sec = "WPA3-SAE"
            elif has_eap: sec = "WPA2/3-Enterprise"
            elif has_owe: sec = "OWE"
            elif has_psk: sec = "WPA2-PSK"
            else: sec = "WPA2/WPA3"
        elif has_wpa: sec = "WPA"
        elif has_privacy: sec = "WEP"
        else: sec = "Open"
        cur["security"] = sec
        cur["ciphers"] = sorted(rsn_ciphers)
        cur["akm"] = sorted(rsn_auth)
        cur["dot11k"] = dot11k
        cur["dot11v"] = dot11v
        cur["pmf"] = pmf
        cur["bss_color"] = bss_color
        cur["country"] = country
        cur["beacon_interval_ms"] = round(beacon_tus * 1.024, 1) if beacon_tus else None
        cur["dtim_period"] = dtim_period

        br = sorted(set(basic_rates))
        cur["basic_rates_mbps"] = br
        cur["min_basic_rate_mbps"] = br[0] if br else None
        cur["legacy_rates_enabled"] = any(r in (1.0, 2.0, 5.5, 11.0) for r in br)
        cur["max_phy_mbps"] = calc_max_phy_mbps(gen, width, max_nss if max_nss > 0 else 1)

        prefix = cur["bssid"].replace(":", "")[:6].upper()
        registered = OUI_DB.get(prefix) if not int(prefix[:2], 16) & 3 else None
        cur["oui_vendor"] = shorten_vendor(registered) if registered else None
        strict_v = shorten_vendor(wps_mfr) if wps_mfr else lookup_vendor_strict(cur["bssid"])
        cur["vendor"] = strict_v or "Unknown"
        cur["streams"] = f"{max_nss}x{max_nss}" if max_nss > 0 else ""
        cur["_wps_model"] = wps_model
        cur["ap_name"] = ap_name or wps_dev or ""

        # Physical AP fingerprint: middle 4 bytes of BSSID + band (groups multi-SSID virtual BSSIDs on same physical radio!)
        parts = cur["bssid"].split(":")
        cur["physical_ap_id"] = ":".join(parts[1:5]) + f"@{band}" if len(parts) == 6 else cur["bssid"]

        aps.append(cur)
        cur = None

    bss_re = re.compile(r"^BSS\s+([0-9a-fA-F:]{17})")

    for raw_line in output.splitlines():
        m_bss = bss_re.match(raw_line)
        if m_bss:
            finalize()
            cur = {
                "bssid": m_bss.group(1).lower(),
                "ssid": "",
                "rssi_dbm": None,
                "freq_mhz": 0,
                "band": "Unknown",
                "channel": 0,
                "width_mhz": 20,
                "wifi_gen": "Legacy",
                "security": "Open",
                "vendor": "Unknown",
                "ap_model": "",
                "ap_name": "",
                "streams": "",
                "max_phy_mbps": None,
                "qbss_util_pct": None,
                "qbss_stations": None,
                "tx_power_dbm": None,
                "last_seen_ms": None,
            }
            section = ""
            has_ht = has_vht = has_he = has_eht = False
            rsn_auth = set(); rsn_ciphers = set()
            has_rsn = has_wpa = has_privacy = False
            ht_width = 20; vht_width = he_width = eht_width = 0; sec_offset = ""
            max_nss = 0
            wps_mfr = wps_model = wps_dev = ap_name = ""
            dot11k = dot11v = dot11r = False
            pmf = "Disabled"
            bss_color = None
            basic_rates = []; all_rates = []
            beacon_tus = None; dtim_period = None; country = ""
            continue

        if cur is None:
            continue

        line = raw_line.strip()
        if not line:
            continue

        if raw_line.startswith("\t") and not raw_line.startswith("\t\t") and not raw_line.startswith("\t "):
            if line.startswith("freq:"):
                try: cur["freq_mhz"] = int(float(line.split(":", 1)[1].strip()))
                except ValueError: pass
                section = ""
            elif line.startswith("signal:"):
                signal = re.match(r"signal:\s*(-?\d{1,3}(?:\.\d+)?)\s+dBm", line)
                if signal and -120 <= float(signal[1]) <= 0:
                    cur["rssi_dbm"] = round(float(signal[1]), 1)
                section = ""
            elif line.startswith("SSID:"):
                cur["ssid"] = unescape_iw_ssid(line.split(":", 1)[1].strip())
                section = ""
            elif line.startswith("beacon interval:"):
                m_bi = re.search(r"(\d+)", line)
                if m_bi: beacon_tus = int(m_bi.group(1))
                section = ""
            elif line.startswith("last seen:") and "ms ago" in line:
                m_ms = re.search(r"(\d+)\s*ms ago", line)
                if m_ms: cur["last_seen_ms"] = int(m_ms.group(1))
                section = ""
            elif line.startswith("capability:"):
                if "Privacy" in line: has_privacy = True
                if "RadioMeasure" in line: dot11k = True
                section = ""
            elif line.startswith("Supported rates:") or line.startswith("Extended supported rates:"):
                for tok in line.split(":", 1)[1].split():
                    is_basic = tok.endswith("*")
                    try:
                        val = float(tok.rstrip("*"))
                        all_rates.append(val)
                        if is_basic: basic_rates.append(val)
                    except ValueError:
                        pass
                section = ""
            elif line.startswith("TIM:"):
                m_dt = re.search(r"DTIM Period\s+(\d+)", line)
                if m_dt: dtim_period = int(m_dt.group(1))
                section = ""
            elif line.startswith("Country:"):
                parts = line.split(":", 1)[1].strip().split()
                if parts: country = parts[0]
                section = ""
            elif line.startswith("DS Parameter set: channel"):
                m_ch = re.search(r"channel\s+(\d+)", line)
                if m_ch: cur["channel"] = int(m_ch.group(1))
                section = ""
            elif line.startswith("TPC report:"):
                m_tx = re.search(r"TX power:\s*(-?\d+)", line)
                if m_tx: cur["tx_power_dbm"] = int(m_tx.group(1))
                section = ""
            elif line.startswith("RM enabled capabilities:"):
                dot11k = True; section = ""
            elif line.startswith("Mobility Domain:") or line.startswith("MDIE:"):
                dot11r = True; section = ""
            elif line.startswith("Extended capabilities:"):
                section = "EXT_CAP"
            elif line.startswith("Unknown IE (133):"):
                parsed_name = parse_cisco_aironet_name(line.split(":", 1)[1].strip())
                if parsed_name: ap_name = parsed_name
                section = ""
            elif line.startswith("RSN:"):
                has_rsn = True; section = "RSN"
            elif line.startswith("WPA:"):
                has_wpa = True; section = "WPA"
            elif line.startswith("WPS:"):
                section = "WPS"
            elif line.startswith("HT capabilities:"):
                has_ht = True; section = "HT_CAP"
            elif line.startswith("HT operation:"):
                has_ht = True; section = "HT_OP"
            elif line.startswith("VHT capabilities:") or line.startswith("VHT operation:"):
                has_vht = True; section = "VHT_OP" if "operation" in line else "VHT_CAP"
            elif line.startswith("HE capabilities:") or line.startswith("HE Operation:") or line.startswith("HE operation:"):
                has_he = True; section = "HE_OP" if "peration" in line else "HE_CAP"
            elif line.startswith("EHT capabilities:") or line.startswith("EHT Operation:") or line.startswith("EHT operation:"):
                has_eht = True; section = "EHT_OP" if "peration" in line else "EHT_CAP"
            elif line.startswith("BSS Load:"):
                section = "BSS_LOAD"
            else:
                section = ""
            continue

        if section == "RSN":
            if "Authentication suites:" in line:
                rsn_auth.update(line.split(":", 1)[1].strip().split())
            elif "Pairwise ciphers:" in line:
                rsn_ciphers.update(line.split(":", 1)[1].strip().split())
            elif "Capabilities:" in line:
                if "MFP-required" in line: pmf = "Required"
                elif "MFP-capable" in line and pmf != "Required": pmf = "Capable"
        elif section == "EXT_CAP":
            if "BSS Transition" in line:
                dot11v = True
        elif section == "WPS":
            if "Manufacturer:" in line: wps_mfr = line.split("Manufacturer:", 1)[1].strip()
            elif "Model Number:" in line and not wps_model: wps_model = line.split("Model Number:", 1)[1].strip()
            elif "Model:" in line and "Number" not in line: wps_model = line.split("Model:", 1)[1].strip()
            elif "Device name:" in line: wps_dev = line.split("Device name:", 1)[1].strip()
        elif section == "HT_CAP":
            if "HT RX MCS rate indexes supported:" in line:
                nums = [int(x) for x in re.findall(r"\d+", line) if int(x) < 32]
                if nums: max_nss = max(max_nss, (max(nums) // 8) + 1)
        elif section == "HT_OP":
            if "primary channel:" in line:
                m = re.search(r"primary channel:\s*(\d+)", line)
                if m: cur["channel"] = int(m.group(1))
            elif "secondary channel offset:" in line:
                val = line.split(":", 1)[1].strip().lower()
                if "above" in val: sec_offset = "above"
                elif "below" in val: sec_offset = "below"
            elif "STA channel width:" in line and "any" in line.lower():
                ht_width = 40
        elif section == "VHT_CAP":
            m_st = re.search(r"(\d+)\s+streams:\s*MCS\s+0-", line)
            if m_st: max_nss = max(max_nss, int(m_st.group(1)))
        elif section == "VHT_OP":
            if "channel width:" in line:
                m = re.search(r"channel width:\s*(\d+)", line)
                if m:
                    code = int(m.group(1))
                    if code == 1: vht_width = 80
                    elif code in (2, 3): vht_width = 160
        elif section == "HE_CAP":
            m_st = re.search(r"(\d+)\s+streams:\s*MCS\s+0-", line)
            if m_st: max_nss = max(max_nss, int(m_st.group(1)))
        elif section == "HE_OP":
            if "BSS Color:" in line:
                m_bc = re.search(r"BSS Color:\s*(\d+)", line)
                if m_bc: bss_color = int(m_bc.group(1))
            if "320 MHz" in line: he_width = 320
            elif "160 MHz" in line: he_width = 160
            elif "80 MHz" in line: he_width = max(he_width, 80)
            elif "40 MHz" in line: he_width = max(he_width, 40)
        elif section == "EHT_OP":
            if "320 MHz" in line: eht_width = 320
            elif "160 MHz" in line: eht_width = max(eht_width, 160)
            elif "80 MHz" in line: eht_width = max(eht_width, 80)
        elif section == "BSS_LOAD":
            if "station count:" in line:
                m = re.search(r"station count:\s*(\d+)", line)
                if m: cur["qbss_stations"] = int(m.group(1))
            elif "channel utilisation:" in line or "channel utilization:" in line:
                m = re.search(r"(\d+)\s*/\s*255", line)
                if m: cur["qbss_util_pct"] = round(int(m.group(1)) * 100.0 / 255.0, 1)

    finalize()

    # Second pass: Cross-match virtual BSSIDs (e.g. b6:8b:a9:d2:fc:97 -> ac:8b:a9:d2:fc:96 Ubiquiti) by middle 4 MAC bytes!
    mid4_vendor: dict[str, str] = {}
    for ap in aps:
        if ap["vendor"] != "Unknown":
            parts = ap["bssid"].split(":")
            if len(parts) == 6:
                mid4_vendor[":".join(parts[1:5])] = ap["vendor"]

    # Group physical APs & compute CCI (unique physical APs per channel)
    phys_groups: dict[str, list[dict]] = collections.defaultdict(list)
    ch_phys_aps: dict[tuple[str, int], set[str]] = collections.defaultdict(set)
    for ap in aps:
        if ap["vendor"] == "Unknown":
            parts = ap["bssid"].split(":")
            if len(parts) == 6 and ":".join(parts[1:5]) in mid4_vendor:
                ap["vendor"] = mid4_vendor[":".join(parts[1:5])]
        wps_m = ap.pop("_wps_model", "")
        gen = ap["wifi_gen"]
        st = ap["streams"]
        if wps_m:
            ap["ap_model"] = f"{ap['vendor']} {wps_m}".strip() if ap["vendor"].lower() not in wps_m.lower() else wps_m
        else:
            spec = f"{gen} {st}".strip()
            ap["ap_model"] = f"{ap['vendor']} ({spec})" if ap["vendor"] != "Unknown" else spec

        phys_groups[ap["physical_ap_id"]].append(ap)
        ch_phys_aps[(ap["band"], ap["channel"])].add(ap["physical_ap_id"])

    # Populate co-BSSID counts, CCI/ACI, and health warnings
    for ap in aps:
        siblings = phys_groups[ap["physical_ap_id"]]
        ap["co_bssid_count"] = len(siblings)
        ap["sibling_ssids"] = [s["ssid"] or "<hidden>" for s in siblings]
        cci = max(0, len(ch_phys_aps[(ap["band"], ap["channel"])]) - 1)
        ap["cci_count"] = cci
        aci = (ap["band"] == "2.4GHz" and ap["channel"] not in (1, 6, 11) and ap["channel"] > 0)
        ap["aci_warning"] = aci

        warns = []
        if ap["band"] == "2.4GHz" and ap["legacy_rates_enabled"]:
            warns.append("Legacy 1/2/5.5/11 Mbps basic rates enabled (high beacon airtime overhead)")
        if aci:
            warns.append(f"Non-standard 2.4GHz Ch {ap['channel']} causes Adjacent-Channel Interference (use Ch 1/6/11)")
        if cci >= 3:
            warns.append(f"Co-Channel congestion: {cci + 1} physical APs sharing Ch {ap['channel']}")
        if ap["co_bssid_count"] >= 4:
            warns.append(f"{ap['co_bssid_count']} SSIDs on same physical radio (beacon overhead)")
        if ap["security"] in ("Open", "WEP", "WPA"):
            warns.append(f"Weak/Legacy security ({ap['security']})")
        ap["health_warnings"] = warns

    aps.sort(key=lambda a: a["rssi_dbm"] if a["rssi_dbm"] is not None else -121, reverse=True)
    return aps


def inspect_wifi_radios() -> list[dict]:
    radios = []
    try:
        dev_out = subprocess.run([IW_BIN, "dev"], capture_output=True, text=True, timeout=1, check=True).stdout
        if not dev_out.strip():
            return radios
        list_out = subprocess.run([IW_BIN, "list"], capture_output=True, text=True, timeout=1, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        return radios

    phy_caps: dict[str, dict] = {}
    cur_phy = None
    in_modes = False
    for line in list_out.splitlines():
        m_phy = re.match(r"^Wiphy\s+(phy\d+)", line)
        if m_phy:
            cur_phy = m_phy.group(1)
            phy_caps[cur_phy] = {"monitor": False, "frequencies": set(), "radio_id": calibration.radio_id(cur_phy)}
            in_modes = False
            continue
        if not cur_phy:
            continue
        if "Supported interface modes:" in line:
            in_modes = True
            continue
        if in_modes:
            if line.strip() == "* monitor":
                phy_caps[cur_phy]["monitor"] = True
            elif not line.lstrip().startswith("*"):
                in_modes = False
        m_freq = re.search(r"\*\s+(\d+)(?:\.0+)?\s+MHz\s+\[\d+\]", line)
        if m_freq and "disabled" not in line:
            freq = int(m_freq.group(1))
            if freq_to_channel(freq)[0] != "Unknown":
                phy_caps[cur_phy]["frequencies"].add(freq)

    cur_phy = None
    iface = None
    for line in dev_out.splitlines():
        m_p = re.match(r"^phy#(\d+)", line)
        if m_p:
            cur_phy = f"phy{m_p.group(1)}"
            iface = None
        elif line.strip().startswith("Interface "):
            iface = line.split()[1]
        elif iface and cur_phy in phy_caps and line.strip().startswith("type "):
            caps = phy_caps[cur_phy]
            freqs = sorted(caps["frequencies"])
            channels = [freq_to_channel(f) for f in freqs]
            radios.append({
                "iface": iface, "phy": cur_phy, "type": line.split()[1],
                "radio_id": caps["radio_id"],
                "monitor": caps["monitor"], "frequencies": freqs,
                "bands": sorted({band for band, _ in channels}),
                "channels": sorted({ch for _, ch in channels}),
            })
            iface = None
    return radios


def _unmanaged(iface: str) -> bool:
    # NM_DEVICE_STATE_UNMANAGED is 10, regardless of the system locale.
    try:
        result = subprocess.run(
            ["nmcli", "-g", "GENERAL.STATE", "device", "show", iface],
            capture_output=True, text=True, timeout=1, check=True,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return result.stdout.split()[:1] == ["10"]


def _monitor_device(radios: list[dict]) -> dict | None:
    # wlan1 and wlanpi1 can be two interfaces on one PHY. Never repurpose
    # the station interface or hop a monitor on the onboard Wi-Fi PHY.
    protected = {r["phy"] for r in radios if r["iface"] in ("wlan0", SCAN_IFACE_ENV)}
    return next((r for r in radios if r["type"] == "monitor" and r["phy"] not in protected
                 and (not MON_IFACE_ENV or r["iface"] == MON_IFACE_ENV)
                 and r["frequencies"]), None)


def _devices(radios: list[dict]) -> tuple[dict | None, dict | None]:
    scan_name = SCAN_IFACE_ENV or "wlan0"
    scan = next((r for r in radios if r["iface"] == scan_name and r["type"] == "managed"
                 and r["frequencies"] and _unmanaged(scan_name)), None)
    return scan, _monitor_device(radios)


def _link_output(iface: str) -> str:
    try:
        return subprocess.run([IW_BIN, "dev", iface, "link"], capture_output=True, text=True,
                              timeout=1, check=True).stdout.strip()
    except (OSError, subprocess.SubprocessError, UnicodeError):
        return ""


def _require_idle(iface: str):
    if _link_output(iface) != "Not connected.":
        raise ValueError("Passive survey requires a verified disconnected scan interface.")


def _read_link(iface: str) -> dict | None:
    # This only reads the local station. A strongest AP or an observed data
    # frame is not evidence that this client associated to a particular BSSID.
    text = _link_output(iface)
    match = re.match(r"^Connected to ((?:[a-fA-F0-9]{2}:){5}[a-fA-F0-9]{2})(?:\s|$)", text)
    if not match or not is_unicast_mac(bytes.fromhex(match[1].replace(":", ""))):
        return None
    link = {"bssid": match[1].lower()}
    ssid = re.search(r"^\s*SSID:[ \t]*(.*)$", text, re.MULTILINE)
    freq = re.search(r"^\s*freq:\s*(\d{4})(?:\.0+)?\s*$", text, re.MULTILINE)
    level = re.search(r"^\s*signal:\s*(-?\d{1,3}(?:\.\d+)?)\s*(?:\[[^\n]*\]\s*)?dBm", text, re.MULTILINE)
    if freq and level and -120 <= float(level[1]) <= 0:
        band, channel = freq_to_channel(int(freq[1]))
        if channel:
            link.update(ssid=unescape_iw_ssid(ssid[1]) if ssid else "", freq_mhz=int(freq[1]),
                        band=band, channel=channel, rssi_dbm=float(level[1]), qbss_stations=None,
                        width_mhz=0, wifi_gen="Unknown", security="Unknown")
    return link


def _frequencies(radio: dict, band: str) -> list[int]:
    return [f for f in radio["frequencies"] if band == "auto" or freq_to_channel(f)[0] == band + "GHz"]


class MonitorEngine:
    """True Monitor Mode Radiotap + 802.11 sniffer with Auto-Hotplug & Client Vendor Identification."""

    WINDOW_SEC = 10.0
    CLIENT_WINDOW_SEC = 30.0

    def __init__(self):
        self.lock = threading.Lock()
        self.running = False
        self.active = False
        self.interface: str | None = None
        self.radio_id: str | None = None
        self.calibrations: dict[str, dict] = {}
        self.band = "auto"
        self.frequencies: list[int] = []
        self.channels: list[int] = []
        self.current_channel: int = 0
        self.error: str | None = None
        self.events: collections.deque = collections.deque()
        # Detailed per-client tracking over last 30s
        self.client_records: dict[str, dict] = {}
        self.workers: list[threading.Thread] = []
        self.stopped = threading.Event()

    def start(self, radio: dict, band: str):
        self.band = band
        self._attach(radio)
        self.running = True
        self.stopped.clear()
        for loop in (self._watch_loop, self._hop_loop, self._sniff_loop):
            worker = threading.Thread(target=loop, daemon=True)
            worker.start()
            self.workers.append(worker)

    def stop(self):
        self.running = False
        self.stopped.set()
        for worker in self.workers:
            worker.join()
        self.workers.clear()
        with self.lock:
            self.active = False
            self.interface = None
            self.radio_id = None
            self.frequencies = []
            self.channels = []
            self.current_channel = 0
            self.error = None
            self.events.clear()
            self.client_records.clear()

    def _attach(self, radio: dict):
        iface = radio["iface"]
        frequencies = _frequencies(radio, self.band)
        if not frequencies:
            raise ValueError("Monitor band unavailable.")
        frequencies.sort(key=lambda f: f not in (2412, 2437, 2462))
        try:
            subprocess.run(["ip", "link", "set", iface, "up"], check=True, capture_output=True, timeout=1)
            self._tune(iface, frequencies[0])
        except (OSError, subprocess.SubprocessError) as exc:
            raise ValueError(f"Monitor setup failed: {exc}") from exc
        self.frequencies = frequencies
        self.channels = [freq_to_channel(f)[1] for f in frequencies]
        self.interface = iface
        self.radio_id = radio.get("radio_id")
        self.error = None
        self.active = True

    def _tune(self, iface: str, freq: int):
        # Channel numbers overlap across bands, particularly 2.4 and 6 GHz.
        subprocess.run([IW_BIN, "dev", iface, "set", "freq", str(freq)],
                       capture_output=True, check=True, timeout=1)
        self.current_channel = freq_to_channel(freq)[1]

    def _watch_loop(self):
        """Auto-detect USB monitor adapter plug/unplug dynamically."""
        while not self.stopped.wait(4.0):
            if self.active and self.interface and os.path.exists(f"/sys/class/net/{self.interface}"):
                continue
            self.active = False
            self.interface = None
            self.current_channel = 0
            self.error = "Monitor adapter unplugged."
            with self.lock:
                self.radio_id = None
                self.events.clear()
                self.client_records.clear()
            radio = _monitor_device(inspect_wifi_radios())
            if self.running and radio:
                try:
                    self._attach(radio)
                except ValueError as exc:
                    self.error = str(exc)

    def _hop_loop(self):
        idx = 0
        while self.running:
            iface = self.interface
            freqs = self.frequencies
            if not (self.active and iface and len(freqs) > 1):
                self.stopped.wait(0.5)
                continue
            freq = freqs[idx % len(freqs)]
            if self.stopped.wait(0.28 if freq in (2412, 2437, 2462) else 0.14):
                return
            if self.active and self.interface == iface and self.frequencies is freqs:
                idx += 1
                try:
                    self._tune(iface, freqs[idx % len(freqs)])
                    self.error = None
                except (OSError, subprocess.SubprocessError) as exc:
                    self.error = f"Monitor tuning failed: {exc}"

    def _sniff_loop(self):
        while self.running:
            if not (self.active and self.interface):
                self.stopped.wait(0.5)
                continue
            iface = self.interface
            sock = None
            try:
                sock = socket.socket(socket.AF_PACKET, socket.SOCK_RAW, socket.htons(0x0003))
                sock.bind((iface, 0))
                sock.settimeout(0.15)
                while self.running and self.active and self.interface == iface:
                    try:
                        raw = sock.recv(4096)
                    except socket.timeout:
                        self._prune()
                        continue
                    parsed = parse_radiotap_and_80211(raw)
                    if not parsed:
                        continue
                    now = time.monotonic()
                    band, ch = freq_to_channel(parsed["freq_mhz"])
                    if not parsed["freq_mhz"]:
                        ch = self.current_channel
                    elif self.band != "auto" and band != self.band + "GHz":
                        continue
                    client = parsed["client"]
                    bssid = parsed["bssid"]
                    is_probe = parsed["is_probe_req"]
                    rssi = parsed["rssi_dbm"]
                    retry = parsed["retry"]

                    ev = (now, ch, parsed["ftype"], retry, bssid, client, is_probe, rssi, parsed["noise_dbm"])
                    with self.lock:
                        self.events.append(ev)
                        if len(self.events) > 25000:
                            self.events.popleft()
                        if client:
                            cr = self.client_records.get(client)
                            if cr is None:
                                v_name, is_rand = lookup_client_vendor(client)
                                cr = {
                                    "mac": client,
                                    "vendor": v_name,
                                    "is_random_mac": is_rand,
                                    "type": "Probing" if is_probe else "Associated (Data)",
                                    "bssid": bssid if not is_probe else None,
                                    "channel": ch,
                                    "rssi_dbm": rssi,
                                    "frames": 0,
                                    "retries": 0,
                                    "last_mono": now,
                                }
                                self.client_records[client] = cr
                            cr["frames"] += 1
                            if retry: cr["retries"] += 1
                            cr["last_mono"] = now
                            cr["channel"] = ch
                            if rssi is not None and -110 <= rssi <= 0:
                                cr["rssi_dbm"] = rssi
                            if not is_probe:
                                cr["type"] = "Associated (Data)"
                                if bssid:
                                    cr["bssid"] = bssid
                        self._prune_unlocked(now)
            except Exception as exc:
                self.error = str(exc)
                if not os.path.exists(f"/sys/class/net/{iface}"):
                    self.active = False
                    self.interface = None
                self.stopped.wait(1.5)
            finally:
                if sock:
                    try: sock.close()
                    except Exception: pass

    def _prune_unlocked(self, now: float):
        cutoff = now - self.WINDOW_SEC
        while self.events and self.events[0][0] < cutoff:
            self.events.popleft()
        c_cut = now - self.CLIENT_WINDOW_SEC
        stale = [m for m, cr in self.client_records.items() if cr["last_mono"] < c_cut]
        for m in stale:
            del self.client_records[m]

    def _prune(self):
        with self.lock:
            self._prune_unlocked(time.monotonic())

    def snapshot(self, bssid_to_ssid: dict[str, str] | None = None) -> tuple[dict, dict[str, dict]]:
        self._prune()
        now = time.monotonic()
        with self.lock:
            evs = list(self.events)
            c_list_raw = [dict(v) for v in self.client_records.values()]
            radio_id = self.radio_id
            profile = self.calibrations.get(radio_id)

        bssid_to_ssid = bssid_to_ssid or {}
        total = len(evs)
        retries = probe_reqs = 0
        data_clients: set[str] = set()
        probe_clients: set[str] = set()
        per_ch: dict[str, dict] = {}
        per_bssid: dict[str, dict] = {}

        for _ts, ch, ftype, retry, bssid, client, is_probe, rssi, noise in evs:
            if retry: retries += 1
            if is_probe: probe_reqs += 1
            if client:
                if is_probe: probe_clients.add(client)
                else: data_clients.add(client)

            ck = str(ch)
            cs = per_ch.get(ck)
            if cs is None:
                cs = {"frames": 0, "retries": 0, "mgmt": 0, "ctrl": 0, "data": 0, "clients": set(), "noise_sum": 0, "noise_cnt": 0}
                per_ch[ck] = cs
            cs["frames"] += 1
            if retry: cs["retries"] += 1
            if ftype == 0: cs["mgmt"] += 1
            elif ftype == 1: cs["ctrl"] += 1
            elif ftype == 2: cs["data"] += 1
            if client: cs["clients"].add(client)
            if noise is not None and -120 <= noise <= -40:
                cs["noise_sum"] += noise; cs["noise_cnt"] += 1

            if bssid:
                bs = per_bssid.get(bssid)
                if bs is None:
                    bs = {"frames": 0, "retries": 0, "clients": set(), "rssi_max": None, "noise_sum": 0, "noise_cnt": 0}
                    per_bssid[bssid] = bs
                bs["frames"] += 1
                if retry: bs["retries"] += 1
                if client and not is_probe: bs["clients"].add(client)
                if rssi is not None and -110 <= rssi <= 0:
                    if bs["rssi_max"] is None or rssi > bs["rssi_max"]:
                        bs["rssi_max"] = rssi
                if noise is not None and -120 <= noise <= -40:
                    bs["noise_sum"] += noise; bs["noise_cnt"] += 1

        # Build detailed client list (with Vendor, Random MAC flag, Connected AP SSID!)
        clients_out = []
        clients_by_bssid: dict[str, list[dict]] = collections.defaultdict(list)
        for cr in c_list_raw:
            f = cr["frames"]
            ap_b = cr.get("bssid")
            item = {
                "mac": cr["mac"],
                "vendor": cr["vendor"],
                "is_random_mac": cr["is_random_mac"],
                "type": cr["type"],
                "bssid": ap_b,
                "ap_ssid": bssid_to_ssid.get(ap_b, "") if ap_b else "",
                "channel": cr["channel"],
                "rssi_dbm": cr["rssi_dbm"],
                "frames": f,
                "retry_pct": round(cr["retries"] * 100.0 / f, 1) if f else 0.0,
                "age_sec": round(max(0.0, now - cr["last_mono"]), 1),
            }
            if profile:
                calibration.apply(item, radio_id, profile)
            clients_out.append(item)
            if ap_b:
                clients_by_bssid[ap_b].append(item)
        clients_out.sort(key=lambda c: (c["type"] != "Associated (Data)", -(c["frames"])))

        ch_out = {}
        for ck, cs in sorted(per_ch.items(), key=lambda kv: int(kv[0]) if kv[0].isdigit() else 999):
            f = cs["frames"]
            ch_out[ck] = {
                "frames": f, "retries": cs["retries"],
                "retry_pct": round(cs["retries"] * 100.0 / f, 1) if f else 0.0,
                "mgmt": cs["mgmt"], "ctrl": cs["ctrl"], "data": cs["data"],
                "clients": len(cs["clients"]),
                "noise_dbm": round(cs["noise_sum"] / cs["noise_cnt"], 1) if cs["noise_cnt"] else None,
            }

        bssid_out = {}
        for bssid, bs in per_bssid.items():
            f = bs["frames"]
            noise_avg = round(bs["noise_sum"] / bs["noise_cnt"], 1) if bs["noise_cnt"] else None
            bssid_out[bssid] = {
                "mon_frames": f,
                "mon_retry_pct": round(bs["retries"] * 100.0 / f, 1) if f else 0.0,
                "mon_clients": len(bs["clients"]),
                "mon_client_list": clients_by_bssid.get(bssid, [])[:20],
                "mon_rssi_dbm": bs["rssi_max"],
                "mon_noise_dbm": noise_avg,
            }
            row = bssid_out[bssid]
            calibration.apply(row, radio_id, profile, "mon_")
            level = row["mon_rssi_dbm"]
            row["mon_snr_db"] = round(level - noise_avg, 1) if level is not None and noise_avg is not None else None

        summary = {
            "active": self.active,
            "interface": self.interface,
            "mode": "monitor" if self.active else "unplugged",
            "radio_id": radio_id,
            "calibration": profile,
            "window_sec": self.WINDOW_SEC,
            "client_window_sec": self.CLIENT_WINDOW_SEC,
            "current_channel": self.current_channel,
            "channels": self.channels,
            "total_frames_10s": total,
            "fps": round(total / self.WINDOW_SEC, 1),
            "retry_pct_10s": round(retries * 100.0 / total, 1) if total else 0.0,
            "data_clients_10s": len(data_clients),
            "probe_clients_10s": len(probe_clients),
            "unique_clients_10s": len(data_clients | probe_clients),
            "probe_requests_10s": probe_reqs,
            "per_channel": ch_out,
            "clients": clients_out[:120],
            "error": self.error,
        }
        return summary, bssid_out


class ScannerEngine:
    def __init__(self, monitor: MonitorEngine):
        self.monitor = monitor
        self.lock = threading.Lock()
        self.cond = threading.Condition(self.lock)
        self.running = False
        self.stopped = threading.Event()
        self.scan_id = 0
        self.mode = "full"
        self.band = "auto"
        self.interface = SCAN_IFACE_ENV or "wlan0"
        self.client_interface = ""
        self.link_interface: str | None = None
        self.radio_id: str | None = None
        self.test_running = False
        self._thread: threading.Thread | None = None
        self._scan_process: subprocess.Popen | None = None
        self._scan_frequencies: set[int] = set()
        self._scan_args: list[str] = []
        self.regdomain = self._get_regdomain()
        self.last_error: str | None = None
        self.last_scan: dict = {
            "scan_id": 0, "hostname": socket.gethostname(), "interface": self.interface,
            "timestamp_unix": 0.0, "timestamp_iso": "", "scan_duration_ms": 0,
            "ap_count": 0, "qbss_total_clients": 0,
            "band_counts": {"2.4GHz": 0, "5GHz": 0, "6GHz": 0},
            "channel_counts": {}, "strongest_rssi": None, "monitor": {}, "aps": [],
            "associated_bssid": None,
        }
        self._empty_scan = self.last_scan
        self._field_epoch: float | None = None
        self._scan_at = 0.0
        self.interval = SCAN_INTERVAL_SEC
        self.history = collections.deque(maxlen=180)

    def now(self) -> float:
        # A field reference must survive NTP steps without applying an offset twice.
        epoch = self._field_epoch
        return time.time() if epoch is None else epoch + time.monotonic()

    def sync_clock(self, unix: float):
        self._field_epoch = unix - time.monotonic() if abs(unix - time.time()) > 2 else None

    def _snapshot(self):
        result = dict(self.last_scan)
        result["age_ms"] = round((time.monotonic() - self._scan_at) * 1000) if result["scan_id"] else None
        return result

    @property
    def field_clock(self) -> bool:
        return self._field_epoch is not None

    @property
    def scan_active(self) -> bool:
        if self.mode == "monitor":
            return self.running and self.link_interface is not None
        return self.running and not (self.mode == "passive" and self.last_error)

    @staticmethod
    def _options(scan: dict | None, monitor: dict | None) -> dict[str, list[str]]:
        def bands(radio):
            if not radio:
                return []
            enabled = {freq_to_channel(f)[0] for f in radio["frequencies"]}
            return ["auto"] + [b for b in ("2.4", "5", "6") if b + "GHz" in enabled]

        scan_bands, monitor_bands = bands(scan), bands(monitor)
        return {
            "full": [b for b in scan_bands if b in monitor_bands],
            "scan": scan_bands,
            "passive": scan_bands,
            "monitor": monitor_bands,
        }

    def options(self) -> dict[str, list[str]]:
        return self._options(*_devices(inspect_wifi_radios()))

    def configure(self, mode: str, band: str):
        if self.running:
            raise ValueError("Stop collection before changing mode or band.")
        if mode == "passive" and self.test_running:
            raise ValueError("Wait for the active test to finish.")
        if band not in self.options().get(mode, ()):
            raise ValueError("Mode or band unavailable on the current radios.")
        self.mode, self.band = mode, band

    def _get_regdomain(self) -> str:
        try:
            r = subprocess.run([IW_BIN, "reg", "get"], capture_output=True, text=True, timeout=5)
            m = re.search(r"country\s+([A-Z0-9]{2}):", r.stdout)
            return m.group(1) if m else "UNKNOWN"
        except Exception:
            return "UNKNOWN"

    def _ensure_up(self, iface: str):
        if not _unmanaged(iface):
            raise ValueError(f"{iface} is not available for scanning. Check NetworkManager.")
        try:
            subprocess.run(["ip", "link", "set", iface, "up"], check=True, capture_output=True, timeout=1)
        except (OSError, subprocess.SubprocessError) as exc:
            raise ValueError(f"Cannot bring up {iface}.") from exc

    def _client(self, radios: list[dict], scan: dict | None) -> dict | None:
        # Only the already joined onboard station or the administrator's
        # selected client may supply association. Never query a sibling VIF
        # of a collecting radio, even if it reports type managed.
        protected = {r["phy"] for r in radios if r["type"] == "monitor"}
        if self.mode != "monitor":
            protected.add(scan["phy"])
        candidates = ("wlan0", self.client_interface) if self.mode == "monitor" else (self.client_interface, "wlan0")
        for name in dict.fromkeys(candidates):
            candidate = next((r for r in radios if r["iface"] == name and r["type"] == "managed"
                              and r["phy"] not in protected), None)
            if candidate and _read_link(name):
                return candidate
        return None

    def start(self):
        if self.running:
            return
        if self.mode == "passive" and self.test_running:
            raise ValueError("Wait for the active test to finish.")
        radios = inspect_wifi_radios()
        scan, monitor = _devices(radios)
        if self.band not in self._options(scan, monitor).get(self.mode, ()):
            raise ValueError("Mode or band unavailable on the current radios.")
        self.regdomain = self._get_regdomain()
        client = self._client(radios, scan)
        if self.mode != "monitor":
            self._ensure_up(scan["iface"])
            self.interface = scan["iface"]
            self.radio_id = scan.get("radio_id")
            frequencies = _frequencies(scan, self.band)
            self._scan_frequencies = set(frequencies)
            self._scan_args = [IW_BIN, "dev", self.interface, "scan", "-u", "freq", *map(str, frequencies)]
            if self.mode == "passive":
                _require_idle(self.interface)
                # iw requires passive last. Flush the kernel BSS cache so an
                # earlier active probe response cannot become a passive sample.
                self._scan_args.extend(("flush", "passive"))
        else:
            self.interface = (client or monitor)["iface"]
            self.radio_id = client.get("radio_id") if client else None
        if self.mode in ("full", "monitor"):
            self.monitor.start(monitor, self.band)
        self.link_interface = client["iface"] if client else None
        self.stopped.clear()
        self.running = True
        if self.scan_active:
            self._thread = threading.Thread(target=self._loop, daemon=True)
            self._thread.start()

    def stop(self):
        if not self.running:
            return
        with self.cond:
            self.running = False
            self.stopped.set()
            self.cond.notify_all()
            proc = self._scan_process
            abort = proc is not None and proc.poll() is None
            if abort:
                proc.kill()
        if abort and _unmanaged(self.interface):
            # Killing iw releases our waiter, but the driver may still be scanning.
            try:
                subprocess.run([IW_BIN, "dev", self.interface, "scan", "abort"],
                               capture_output=True, timeout=0.5)
            except (OSError, subprocess.SubprocessError):
                pass
        if self.monitor.running:
            self.monitor.stop()
        if self._thread:
            self._thread.join()
            self._thread = None
        with self.cond:
            self.last_scan = self._empty_scan
            self.link_interface = None
            self.radio_id = None
            self.last_error = None
            self.history.clear()

    def _run_scan(self) -> subprocess.CompletedProcess:
        if not _unmanaged(self.interface):
            raise ValueError(f"{self.interface} is not available for scanning. Check NetworkManager.")
        args = self._scan_args
        if self.mode == "passive":
            _require_idle(self.interface)
            if not args or args[-1] != "passive":
                raise ValueError("Passive scan flag missing.")
        with self.lock:
            if not self.running:
                raise InterruptedError
            proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            self._scan_process = proc
        try:
            try:
                out, err = proc.communicate(timeout=12)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.communicate()
                raise
            return subprocess.CompletedProcess(args, proc.returncode, out, err)
        finally:
            with self.lock:
                self._scan_process = None

    def _loop(self):
        while self.running:
            iface = self.interface
            t0 = time.monotonic()
            try:
                if self.mode == "monitor":
                    link = _read_link(iface)
                    if not link or "rssi_dbm" not in link:
                        raise ValueError("Connected Wi-Fi signal unavailable.")
                    if self.band != "auto" and link["band"] != self.band + "GHz":
                        raise ValueError("Connected Wi-Fi is outside the selected band.")
                    aps = [link]
                    duration_ms = int((time.monotonic() - t0) * 1000)
                else:
                    r = self._run_scan()
                    if not self.running:
                        return
                    if r.returncode or r.stdout.startswith("scan aborted!"):
                        err = (r.stderr or "").strip()
                        if self.mode != "passive" and "Network is down" in err:
                            self._ensure_up(iface)
                            self.stopped.wait(0.5)
                            continue
                        raise ValueError(err or f"iw scan aborted or failed (exit {r.returncode})")
                    duration_ms = int((time.monotonic() - t0) * 1000)
                    aps = parse_iw_scan(r.stdout, self._scan_frequencies)
                    aps = [ap for ap in aps if ap["last_seen_ms"] is None or ap["last_seen_ms"] <= duration_ms + 1000]
                    link = _read_link(self.link_interface) if self.link_interface else None

                profile = self.monitor.calibrations.get(self.radio_id)
                source = "link" if self.mode == "monitor" else "passive" if self.mode == "passive" else "scan"

                bssid_to_ssid = {ap["bssid"]: (ap["ssid"] or "<hidden>") for ap in aps}
                mon_summary, mon_by_bssid = self.monitor.snapshot(bssid_to_ssid)

                qbss_total = 0
                band_counts = {"2.4GHz": 0, "5GHz": 0, "6GHz": 0}
                ch_counts: dict[str, int] = {}
                for ap in aps:
                    ap["source"] = source
                    calibration.apply(ap, self.radio_id, profile)
                    ms = mon_by_bssid.get(ap["bssid"])
                    if ms:
                        ap.update(ms)
                    else:
                        ap["mon_frames"] = 0
                        ap["mon_retry_pct"] = None
                        ap["mon_clients"] = 0
                        ap["mon_client_list"] = []
                        ap["mon_rssi_dbm"] = None
                        ap["mon_noise_dbm"] = None
                        ap["mon_snr_db"] = None
                    if ap["qbss_stations"] is not None:
                        qbss_total += ap["qbss_stations"]
                    b = ap["band"]
                    if b in band_counts: band_counts[b] += 1
                    ch_key = str(ap["channel"])
                    ch_counts[ch_key] = ch_counts.get(ch_key, 0) + 1

                now = self.now()
                with self.cond:
                    if not self.running:
                        return
                    self.scan_id += 1
                    self._scan_at = time.monotonic()
                    self.last_error = None
                    self.last_scan = {
                        "scan_id": self.scan_id,
                        "hostname": socket.gethostname(),
                        "interface": iface,
                        "associated_bssid": link["bssid"] if link else None,
                        "link_interface": self.link_interface,
                        "timestamp_unix": round(now, 3),
                        "timestamp_iso": datetime.fromtimestamp(now, tz=timezone.utc).isoformat(),
                        "scan_duration_ms": duration_ms,
                        "ap_count": len(aps),
                        "qbss_total_clients": qbss_total,
                        "band_counts": band_counts,
                        "channel_counts": ch_counts,
                        "strongest_rssi": aps[0]["rssi_dbm"] if aps else None,
                        "monitor": mon_summary,
                        "aps": aps,
                    }
                    self.history.append({
                        "timestamp": now,
                        "aps": [{key: ap[key] for key in ("ssid", "bssid", "channel", "band", "rssi_dbm")}
                                for ap in aps[:256]],
                    })
                    self.cond.notify_all()
            except Exception as exc:
                with self.cond:
                    self.last_scan = self._empty_scan
                    if self.mode == "passive":
                        self.last_error = f"Passive survey halted: {exc}. Stop and check radio support."
                        self.cond.notify_all()
                        return
                    self.last_error = str(exc)
                    self.cond.notify_all()
                if self.mode != "monitor":
                    self.stopped.wait(1.5)
            self.stopped.wait(self.interval)

    def get_latest(self, wait_fresh: bool = False, timeout: float = 5.0) -> dict:
        with self.cond:
            if wait_fresh and self.scan_active:
                cur_id = self.scan_id
                self.cond.wait_for(lambda: not self.scan_active or self.scan_id > cur_id, timeout=timeout)
            return self._snapshot()

    def wait_next(self, after_id: int, timeout: float = 15.0) -> dict | None:
        with self.cond:
            ok = self.cond.wait_for(lambda: not self.scan_active or self.last_scan["scan_id"] > after_id, timeout=timeout)
            return self._snapshot() if ok and self.scan_active else None

    def health(self) -> dict:
        mon_summary, _ = self.monitor.snapshot()
        interfaces = [r["iface"] for r in inspect_wifi_radios()]
        with self.lock:
            age_ms = round((time.monotonic() - self._scan_at) * 1000) if self.last_scan["scan_id"] else None
            return {
                "server_time": self.now(),
                "field_clock": self.field_clock,
                "status": "degraded" if self.last_error or self.monitor.error else "ok",
                "scanning": self.running,
                "mode": self.mode,
                "band": self.band,
                "scan_active": self.scan_active,
                "hostname": socket.gethostname(),
                "interface": self.interface,
                "monitor_interface": self.monitor.interface,
                "link_interface": self.link_interface,
                "monitor_active": self.monitor.active,
                "monitor_frames_10s": mon_summary["total_frames_10s"],
                "monitor_retry_pct": mon_summary["retry_pct_10s"],
                "monitor_clients_10s": mon_summary["unique_clients_10s"],
                "qbss_total_clients": self.last_scan.get("qbss_total_clients", 0),
                "oui_entries": len(OUI_DB),
                "interfaces": interfaces,
                "regdomain": self.regdomain,
                "scan_id": self.scan_id,
                "ap_count": self.last_scan["ap_count"],
                "band_counts": self.last_scan["band_counts"],
                "last_scan_age_ms": age_ms,
                "scan_duration_ms": self.last_scan["scan_duration_ms"],
                "error": self.last_error or self.monitor.error,
            }


