import hashlib
import hmac
import json
import secrets
import sqlite3
import time
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

from fastapi import HTTPException

from .models import Alignment, Settings, Survey


def password_hash(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(
        password.encode(), salt=salt, n=2**15, r=8, p=3, maxmem=64 * 1024**2
    )


class Store:
    def __init__(self, directory: Path):
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path = directory / "survey.sqlite3"
        self.setup_code = directory / "setup-code"
        with self.connect() as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS users (username TEXT PRIMARY KEY, role TEXT, salt BLOB, digest BLOB);
                CREATE TABLE IF NOT EXISTS sessions (token BLOB PRIMARY KEY, username TEXT REFERENCES users ON DELETE CASCADE, expires REAL);
                CREATE TABLE IF NOT EXISTS surveys (id TEXT PRIMARY KEY, revision INTEGER, created TEXT, updated TEXT, info TEXT, body TEXT);
                CREATE TABLE IF NOT EXISTS alignments (
                    project TEXT, site TEXT, building TEXT, revision INTEGER, floors TEXT,
                    PRIMARY KEY (project, site, building)
                );
                CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY, body TEXT);
                CREATE TABLE IF NOT EXISTS tests (id INTEGER PRIMARY KEY, body TEXT);
            """)
            if (
                not db.execute("SELECT 1 FROM users").fetchone()
                and not self.setup_code.exists()
            ):
                self.setup_code.write_text(secrets.token_urlsafe(18) + "\n")
                self.setup_code.chmod(0o600)

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path, timeout=8)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA foreign_keys=ON")
            with db:
                yield db
        finally:
            db.close()

    def account(self, data, role, first=False):
        salt = secrets.token_bytes(16)
        digest = password_hash(data.password, salt)
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if first:
                if db.execute("SELECT 1 FROM users").fetchone():
                    raise HTTPException(409, "Setup is complete")
                if not hmac.compare_digest(
                    data.code.encode(), self.setup_code.read_bytes().strip()
                ):
                    raise HTTPException(403, "Invalid setup code")
            try:
                db.execute(
                    "INSERT INTO users VALUES (?,?,?,?)",
                    (data.username, role, salt, digest),
                )
            except sqlite3.IntegrityError:
                raise HTTPException(409, "Username already in use") from None
        if first:
            self.setup_code.unlink(missing_ok=True)

    def authenticate(self, data):
        with self.connect() as db:
            row = db.execute(
                "SELECT * FROM users WHERE username=?", (data.username,)
            ).fetchone()
        derived = password_hash(data.password, row["salt"] if row else bytes(16))
        if not row or not hmac.compare_digest(row["digest"], derived):
            raise HTTPException(401, "Invalid username or password")
        token = secrets.token_urlsafe(32)
        with self.connect() as db:
            db.execute("DELETE FROM sessions WHERE expires<=?", (time.time(),))
            db.execute(
                "INSERT INTO sessions VALUES (?,?,?)",
                (
                    hashlib.sha256(token.encode()).digest(),
                    data.username,
                    time.time() + 43200,
                ),
            )
        return token, {"username": data.username, "role": row["role"]}

    def user(self, token):
        if not token:
            return None
        with self.connect() as db:
            row = db.execute(
                """SELECT username, role FROM sessions JOIN users USING(username)
                                WHERE token=? AND expires>?""",
                (hashlib.sha256(token.encode()).digest(), time.time()),
            ).fetchone()
        return dict(row) if row else None

    def logout(self, token):
        with self.connect() as db:
            db.execute(
                "DELETE FROM sessions WHERE token=?",
                (hashlib.sha256(token.encode()).digest(),),
            )

    def settings(self):
        with self.connect() as db:
            row = db.execute("SELECT body FROM config WHERE id=1").fetchone()
        return Settings.model_validate_json(row[0]) if row else Settings()

    def alignment(self, sid: str, revision: int, update: Alignment | None = None):
        # A building has a separate revision so alignment never rewrites survey snapshots.
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE" if update else "BEGIN")
            source = db.execute(
                "SELECT revision,info FROM surveys WHERE id=?", (sid,)
            ).fetchone()
            if not source or source["revision"] != revision:
                raise HTTPException(409, "Survey changed. Reload before aligning floors.")
            info = json.loads(source["info"])
            key = (info["project"], info["site"], info["building"])
            saved = db.execute(
                "SELECT revision,floors FROM alignments WHERE project=? AND site=? AND building=?",
                key,
            ).fetchone()
            version = saved["revision"] if saved else 0
            if update is None:
                return {"revision": version, "floors": json.loads(saved["floors"]) if saved else []}
            existing = {
                row[0] for row in db.execute(
                    """SELECT DISTINCT json_extract(info, '$.floor') FROM surveys
                       WHERE json_extract(info, '$.project')=? AND json_extract(info, '$.site')=?
                       AND json_extract(info, '$.building')=?""",
                    key,
                )
            }
            if version != update.revision or existing != {row.floor for row in update.floors}:
                raise HTTPException(409, "Floors or alignment changed. Reload before saving.")
            floors = [row.model_dump() for row in update.floors]
            db.execute(
                "INSERT OR REPLACE INTO alignments VALUES (?,?,?,?,?)",
                (*key, version + 1, json.dumps(floors)),
            )
            return {"revision": version + 1, "floors": floors}

    def save(self, survey: Survey, timestamp: float):
        now = datetime.fromtimestamp(timestamp, UTC).isoformat()
        data = survey.model_dump(exclude_unset=False)
        if data["design"] is None:
            del data["design"]
        if not data["floorplan_jpeg_b64"]:
            del data["floorplan_jpeg_b64"]
        for point in data["points"]:
            if point["test"] is None:
                del point["test"]
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute(
                "SELECT revision,created FROM surveys WHERE id=?", (survey.id,)
            ).fetchone()
            if (row["revision"] if row else 0) != survey.revision:
                raise HTTPException(
                    409, "Survey changed or was deleted. Reload before saving."
                )
            data.update(
                revision=survey.revision + 1,
                created_at=row["created"] if row else now,
                updated_at=now,
            )
            info = {
                k: v
                for k, v in data.items()
                if k
                not in ("points", "floorplan_jpeg_b64", "walls", "windows", "doors", "design")
            }
            info.update(point_count=len(survey.points), wall_count=len(survey.walls))
            db.execute(
                "INSERT OR REPLACE INTO surveys VALUES (?,?,?,?,?,?)",
                (
                    survey.id,
                    data["revision"],
                    data["created_at"],
                    now,
                    json.dumps(info),
                    json.dumps(
                        data, ensure_ascii=False, separators=(",", ":"), allow_nan=False
                    ),
                ),
            )
        return data
