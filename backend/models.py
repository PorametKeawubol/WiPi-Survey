import base64
from ipaddress import IPv4Address
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

Label = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
]
Identifier = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,64}$")]
Role = Literal["admin", "surveyor", "viewer"]


class Record(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)


class FieldTime(Record):
    unix: float = Field(ge=1704067200, lt=4102444800)


class Credentials(Record):
    username: str = Field(pattern=r"^[a-zA-Z0-9_.-]{1,40}$")
    password: str = Field(min_length=12, max_length=256)


class Setup(Credentials):
    code: str = Field(max_length=128)


class Account(Credentials):
    role: Role


class Thresholds(Record):
    rssi: float = Field(-67, ge=-110, le=-20)
    secondary: float = Field(-75, ge=-110, le=-20)
    snr: float = Field(25, ge=0, le=100)
    utilization: float = Field(60, ge=0, le=100)
    throughput: float = Field(25, ge=0, le=100000)
    latency: float = Field(50, gt=0, le=60000)
    loss: float = Field(1, ge=0, le=100)


class Settings(Record):
    thresholds: Thresholds = Field(default_factory=Thresholds)
    target: str = ""
    interface: str = Field("", pattern=r"^[\w.-]{0,32}$")
    interval: float = Field(0.5, ge=0.5, le=30)

    @field_validator("target")
    @classmethod
    def private_peer(cls, value):
        if value:
            ip = IPv4Address(value)
            if (
                not ip.is_private
                or ip.is_loopback
                or ip.is_link_local
                or ip.is_reserved
                or ip.packed[0] == 0
            ):
                raise ValueError(
                    "Use a private LAN address for the authorized test server"
                )
        return value


class FloorPlacement(Record):
    floor: Label
    x: float = Field(ge=-10000, le=10000)
    z: float = Field(ge=-10000, le=10000)
    rotation: float = Field(ge=-180, le=180)


class Alignment(Record):
    revision: int = Field(ge=0)
    floors: list[FloorPlacement] = Field(min_length=1, max_length=1000)

    @field_validator("floors")
    @classmethod
    def unique_floors(cls, rows):
        if len({row.floor for row in rows}) != len(rows):
            raise ValueError("Each floor must appear once")
        return rows


class Segment(Record):
    x1: float
    z1: float
    x2: float
    z2: float
    material: Literal["partition", "glass", "brick", "concrete", "block"] | None = None
    loss_db: float | None = Field(None, ge=0, le=60)


class Measurement(Record):
    timestamp: float
    latency_ms: float | None = Field(ge=0)
    loss_pct: float | None = Field(ge=0, le=100)
    throughput_mbps: float | None = Field(ge=0)
    target: str
    interface: str
    error: str | None = None


class AccessPoint(Record):
    model_config = ConfigDict(extra="allow", allow_inf_nan=False)
    bssid: str = Field(pattern=r"^(?:[A-Fa-f0-9]{2}:){5}[A-Fa-f0-9]{2}$")
    ssid: str
    band: str
    channel: int
    rssi_dbm: float
    mon_client_list: list | None = Field(None, exclude=True)


class Point(Record):
    associated_bssid: str | None = Field(None, pattern=r"^(?:[A-Fa-f0-9]{2}:){5}[A-Fa-f0-9]{2}$")
    id: Identifier
    x: float
    z: float
    timestamp: float
    scan_id: int
    aps: list[AccessPoint] = Field(max_length=1500)
    note: str = Field("", max_length=500)
    test: Measurement | None = None


class Coordinate(Record):
    x: float = Field(ge=0, le=10000)
    z: float = Field(ge=0, le=10000)


class Zone(Record):
    name: Label
    polygon: list[Coordinate] = Field(min_length=3, max_length=512)
    exclude: bool
    users: int = Field(ge=0, le=1000000)
    devices: float = Field(ge=0, le=1000)
    concurrency: float = Field(ge=0, le=1)
    mbps: float = Field(ge=0, le=100000)
    thresholds: Thresholds


class VirtualAP(Coordinate):
    id: Label
    model: Label
    height: float = Field(gt=0, le=500)
    power: float = Field(ge=-50, le=60)
    gain: float = Field(ge=-50, le=60)
    azimuth: float = Field(ge=-360, le=360)
    tilt: float = Field(ge=-180, le=180)
    beamwidth: float = Field(gt=0, le=360)
    band: Literal["2.4", "5", "6"]
    channel: int = Field(ge=1, le=233)
    width: Literal[20, 40, 80, 160, 320]
    enabled: bool
    price: float = Field(ge=0, le=1e10)


class Scenario(Record):
    name: Label
    aps: list[VirtualAP] = Field(max_length=500)


class Design(Record):
    areas: list[Zone] = Field(max_length=500)
    scenarios: list[Scenario] = Field(min_length=1, max_length=50)
    active: int = Field(ge=0)
    height: float = Field(gt=0, le=500)
    slab: float = Field(ge=0, le=150)
    ownership: dict[str, Literal["mine", "neighbor", "unknown"]] = Field(max_length=20000)

    @field_validator("active")
    @classmethod
    def valid_scenario(cls, value, info):
        if value >= len(info.data.get("scenarios", [])):
            raise ValueError("Choose an existing scenario")
        return value


class Survey(Record):
    design: Design | None = None
    id: Identifier
    revision: int = Field(ge=0)
    name: Label
    project: Label
    site: Label
    building: Label
    floor: Label
    width: float = Field(ge=0.1, le=10000)
    height: float = Field(ge=0.1, le=10000)
    floorplan_jpeg_b64: str | None = Field(None, max_length=3_000_000)
    points: list[Point] = Field(max_length=3000)
    walls: list[Segment] = Field(max_length=2000)
    windows: list[Segment] = Field(max_length=2000)
    doors: list[Segment] = Field(max_length=2000)
    thresholds: Thresholds = Field(default_factory=Thresholds)

    @field_validator("floorplan_jpeg_b64")
    @classmethod
    def check_jpeg(cls, value):
        if not value:
            return None
        raw = base64.b64decode(value, validate=True)
        if (
            len(raw) > 2 * 1024 * 1024
            or not raw.startswith(b"\xff\xd8\xff")
            or not raw.endswith(b"\xff\xd9")
        ):
            raise ValueError("A JPEG floor plan up to 2 MiB is required")
        return value
