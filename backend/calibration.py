"""Reference calibration is keyed by the PHY's permanent address, not wlan/phy numbering."""
import json
import re
from pathlib import Path

from pydantic import Field, model_validator

from .models import Label, Record


class Reference(Record):
    reference: Label
    reference_dbm: float = Field(ge=-120, le=0)
    measured_dbm: float = Field(ge=-120, le=0)

    @property
    def offset(self) -> float:
        return round(self.reference_dbm - self.measured_dbm, 2)

    @model_validator(mode="after")
    def plausible(self):
        if abs(self.offset) > 20:
            raise ValueError("RSSI offset must be between -20 and +20 dB")
        return self


def radio_id(phy: str) -> str | None:
    try:
        mac = (Path('/sys/class/ieee80211') / phy / 'macaddress').read_text().strip().lower()
    except OSError:
        return None
    if re.fullmatch(r'[0-9a-f][02468ace](?::[0-9a-f]{2}){5}', mac) and mac != '00:00:00:00:00:00':
        return mac
    return None


def load(store) -> dict[str, dict]:
    with store.connect() as db:
        db.execute('CREATE TABLE IF NOT EXISTS calibrations (radio TEXT PRIMARY KEY, body TEXT NOT NULL)')
        return {radio: json.loads(body) for radio, body in db.execute('SELECT radio, body FROM calibrations')}


def save(store, radio: str, profile: dict | None):
    with store.connect() as db:
        if profile is None:
            db.execute('DELETE FROM calibrations WHERE radio=?', (radio,))
        else:
            db.execute('INSERT OR REPLACE INTO calibrations VALUES (?,?)', (radio, json.dumps(profile)))


def apply(row: dict, radio: str | None, profile: dict | None, prefix: str = ''):
    key = prefix + 'rssi_dbm'
    raw = row[key]
    row[prefix + 'radio_id'] = radio
    row[prefix + 'rssi_raw_dbm'] = raw
    if profile is not None and raw is not None:
        row[key] = round(raw + profile['offset_db'], 2)
        row[prefix + 'calibration'] = profile
