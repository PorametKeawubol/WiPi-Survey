import asyncio
import json
import os
import shutil
import threading
import time
from collections import deque
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from . import calibration, measurements, panel
from .models import Account, Alignment, Credentials, FieldTime, Settings, Setup, Survey
from .server import MonitorEngine, ScannerEngine, inspect_wifi_radios
from .store import Store

WEB = Path(__file__).resolve().parents[1] / "frontend" / "dist"
COOKIE = "wipi_session"


def create_app(directory: Path | None = None, *, radios=True):
    store = Store(directory or Path(os.getenv("WIPI_HOME", "/var/lib/wifi-survey")))
    monitor = MonitorEngine()
    monitor.calibrations = calibration.load(store)
    engine = ScannerEngine(monitor)
    engine.interval = store.settings().interval
    started = time.monotonic()

    radio_lock = threading.Lock()

    @asynccontextmanager
    async def lifetime(app):
        path = os.getenv("WIPI_PANEL_SOCKET")
        try:
            if path:
                control = panel.handler(engine, monitor, store, radio_lock, start_radios, stop_radios)
                async with await asyncio.start_unix_server(control, path, limit=64):
                    yield
            else:
                yield
        finally:
            await run_in_threadpool(engine.stop)

    app = FastAPI(lifespan=lifetime, docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def protect(request: Request, call_next):
        if request.method not in ("GET", "HEAD"):
            origin = request.headers.get("origin")
            if request.headers.get("x-wipi") != "1" or (
                origin and origin != str(request.base_url).rstrip("/")
            ):
                return JSONResponse({"detail": "Request origin not allowed"}, 403)
            length = request.headers.get("content-length", "0")
            limit = {"/api/surveys": 50 * 1024**2, "/api/alignment": 1024**2}.get(
                request.url.path, 8192
            )
            if (
                not length.isdigit()
                or int(length) > limit
                or "transfer-encoding" in request.headers
            ):
                return JSONResponse({"detail": "Request too large"}, 413)
        response = await call_next(request)
        response.headers["Cache-Control"] = (
            "no-store" if request.url.path.startswith("/api/") else "no-cache"
        )
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; "
            "worker-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'"
        )
        return response

    @app.exception_handler(RequestValidationError)
    async def validation(request, exc):
        error = exc.errors()[0]
        field = ".".join(map(str, error["loc"][1:]))
        return JSONResponse({"detail": f"{field}: {error['msg']}"}, 422)

    def signed_in(request: Request):
        user = store.user(request.cookies.get(COOKIE))
        if not user:
            raise HTTPException(401, "Sign in required")
        return user

    authenticated = Depends(signed_in)

    def writer(user=authenticated):
        if user["role"] == "viewer":
            raise HTTPException(403, "Surveyor role required")
        return user

    def admin(user=authenticated):
        if user["role"] != "admin":
            raise HTTPException(403, "Administrator role required")
        return user

    administrator = Depends(admin)
    surveyor = Depends(writer)
    attempts = deque()
    login_lock = threading.Lock()

    def login(data, request, response):
        with login_lock:
            now = time.monotonic()
            while attempts and attempts[0] < now - 60:
                attempts.popleft()
            if len(attempts) >= 12:
                raise HTTPException(429, "Too many attempts. Wait a minute.")
            attempts.append(now)
            if isinstance(data, Setup):
                store.account(data, "admin", first=True)
            token, user = store.authenticate(data)
            attempts.pop()
        response.set_cookie(
            COOKIE,
            token,
            max_age=43200,
            secure=request.url.scheme == "https",
            httponly=True,
            samesite="strict",
        )
        return user

    @app.get("/api/session")
    def session(request: Request):
        return {
            "user": store.user(request.cookies.get(COOKIE)),
            "setup": store.setup_code.exists(),
        }

    @app.post("/api/setup")
    def setup(data: Setup, request: Request, response: Response):
        return login(data, request, response)

    @app.post("/api/login")
    def sign_in(data: Credentials, request: Request, response: Response):
        return login(data, request, response)

    @app.post("/api/logout")
    def logout(request: Request, response: Response):
        store.logout(request.cookies.get(COOKIE, ""))
        response.delete_cookie(COOKIE)
        return {"ok": True}

    @app.get("/api/users")
    def users(user=administrator):
        with store.connect() as db:
            return [
                dict(r)
                for r in db.execute("SELECT username,role FROM users ORDER BY username")
            ]

    @app.post("/api/users")
    def create_user(data: Account, user=administrator):
        store.account(data, data.role)
        return {"username": data.username, "role": data.role}

    @app.delete("/api/users/{name}")
    def delete_user(name: str, user=administrator):
        if name == user["username"]:
            raise HTTPException(409, "Cannot delete your own account")
        with store.connect() as db:
            if not db.execute("DELETE FROM users WHERE username=?", (name,)).rowcount:
                raise HTTPException(404, "Account not found")
        return {"ok": True}

    @app.get("/api/health")
    def health(user=authenticated):
        return engine.health()

    @app.post("/api/clock")
    def field_clock(data: FieldTime, user=administrator):
        with radio_lock:
            if engine.running:
                raise HTTPException(409, "Stop collection before syncing survey time.")
            engine.sync_clock(data.unix)
            return engine.health()

    @app.get("/api/radios/options")
    def radio_options(user=authenticated):
        return engine.options() if radios else {}

    @app.post("/api/radios/configure")
    def configure_radios(mode: str, band: str = "auto", user=surveyor):
        if not radios:
            raise HTTPException(409, "Radios unavailable.")
        with radio_lock:
            try:
                engine.configure(mode, band)
            except ValueError as exc:
                raise HTTPException(409, str(exc)) from exc
            return engine.health()

    @app.post("/api/radios/start")
    def start_radios(approved: bool, user=surveyor, expected_mode: str | None = None,
                     expected_band: str | None = None):
        if not approved:
            raise HTTPException(403, "Site approval is required before scanning.")
        if not radios:
            raise HTTPException(409, "Radios unavailable.")
        with radio_lock:
            if ((expected_mode is not None and expected_mode != engine.mode)
                    or (expected_band is not None and expected_band != engine.band)):
                raise HTTPException(409, "Radio mode or band changed. Check settings and approve again.")
            if not engine.running:
                if os.path.exists("/run/wipi-network/busy"):
                    raise HTTPException(409, "Network configuration in progress.")
                try:
                    engine.client_interface = store.settings().interface
                    engine.start()
                except ValueError as exc:
                    raise HTTPException(409, str(exc)) from exc
        return engine.health()

    @app.post("/api/radios/stop")
    def stop_radios(user=surveyor):
        with radio_lock:
            engine.stop()
            return engine.health()

    @app.get("/api/monitor")
    def monitor_data(user=authenticated):
        summary, stations = monitor.snapshot(
            {a["bssid"]: a["ssid"] for a in engine.get_latest()["aps"]}
        )
        return {"monitor": summary, "bssids": stations}

    @app.get("/api/scan")
    def scan(fresh: bool = False, user=authenticated):
        if not engine.scan_active:
            raise HTTPException(503, engine.last_error or "No scan or connected client. Check radio mode and site permission.")
        current = engine.get_latest()
        if fresh:
            current = engine.wait_next(current["scan_id"], engine.interval + 16) if radios else None
        if (
            not engine.scan_active
            or not current
            or not current["scan_id"]
            or not 0 <= current["age_ms"] <= (engine.interval + 16) * 1000
        ):
            raise HTTPException(503, engine.last_error or "No fresh scan available")
        return current

    @app.get("/api/history")
    def history(user=authenticated):
        with engine.lock:
            return list(engine.history)

    @app.get("/api/stream")
    async def stream(request: Request, user=authenticated):
        async def events():
            last = 0
            paused = False
            while await run_in_threadpool(store.user, request.cookies[COOKIE]):
                if not engine.scan_active:
                    if not paused:
                        yield "event: paused\ndata: {}\n\n"
                        paused = True
                    else:
                        yield ": keepalive\n\n"
                    await asyncio.sleep(2)
                    continue
                paused = False
                current = await run_in_threadpool(engine.wait_next, last, 10)
                if current and engine.scan_active:
                    last = current["scan_id"]
                    yield f"event: scan\ndata: {json.dumps(current)}\n\n"
                else:
                    yield ": keepalive\n\n"
                await asyncio.sleep(0)

        return StreamingResponse(
            events(),
            media_type="text/event-stream",
            headers={"X-Accel-Buffering": "no"},
        )

    @app.get("/api/surveys")
    def surveys(user=authenticated):
        with store.connect() as db:
            return {
                "surveys": [
                    json.loads(r[0])
                    for r in db.execute(
                        "SELECT info FROM surveys ORDER BY updated DESC"
                    )
                ]
            }

    @app.get("/api/alignment")
    def alignment(sid: str, revision: int, user=authenticated):
        return store.alignment(sid, revision)

    @app.post("/api/alignment")
    def align(data: Alignment, sid: str, revision: int, user=surveyor):
        return store.alignment(sid, revision, data)

    @app.get("/api/surveys/{sid}")
    def survey(sid: str, user=authenticated):
        with store.connect() as db:
            row = db.execute("SELECT body FROM surveys WHERE id=?", (sid,)).fetchone()
        if not row:
            raise HTTPException(404, "Survey not found")
        return Response(row[0], media_type="application/json")

    @app.post("/api/surveys")
    def save(data: Survey, user=surveyor):
        return store.save(data, engine.now())

    @app.delete("/api/surveys/{sid}")
    def delete(sid: str, revision: int, user=surveyor):
        with store.connect() as db:
            if not db.execute(
                "DELETE FROM surveys WHERE id=? AND revision=?", (sid, revision)
            ).rowcount:
                raise HTTPException(409, "Survey changed or was already removed")
        return {"ok": True}

    @app.get("/api/settings")
    def settings(user=authenticated):
        disk = shutil.disk_usage(store.path.parent)
        return {
            **store.settings().model_dump(),
            "interfaces": measurements.interfaces(),
            "radios": inspect_wifi_radios(),
            "calibrations": monitor.calibrations.copy(),
            "passive": engine.mode == "passive",
            "uptime": int(time.monotonic() - started),
            "free": disk.free,
            "total": disk.total,
        }

    @app.put("/api/settings")
    def configure(data: Settings, user=administrator):
        if data.interface and data.interface not in {
            entry["name"] for entry in measurements.interfaces()
        }:
            raise HTTPException(422, "Interface not found")
        with store.connect() as db:
            db.execute(
                "INSERT OR REPLACE INTO config VALUES (1,?)", (data.model_dump_json(),)
            )
        engine.interval = data.interval
        return data

    @app.put("/api/calibrations/{radio}")
    def calibrate(radio: str, data: calibration.Reference, user=administrator):
        with radio_lock:
            if engine.running:
                raise HTTPException(409, "Stop collection before adjusting calibration.")
            if not any(r.get("radio_id") == radio for r in inspect_wifi_radios()):
                raise HTTPException(409, "Radio not present. Refresh the device list.")
            profile = {**data.model_dump(), "offset_db": data.offset,
                       "by": user["username"], "at": engine.now()}
            calibration.save(store, radio, profile)
            monitor.calibrations[radio] = profile
            return profile

    @app.delete("/api/calibrations/{radio}")
    def clear_calibration(radio: str, user=administrator):
        with radio_lock:
            if engine.running:
                raise HTTPException(409, "Stop collection before clearing calibration.")
            if radio not in monitor.calibrations:
                raise HTTPException(404, "Calibration not found.")
            calibration.save(store, radio, None)
            del monitor.calibrations[radio]
            return {"ok": True}

    @app.get("/api/tests")
    def test_history(user=authenticated):
        with store.connect() as db:
            return [
                json.loads(row[0])
                for row in db.execute(
                    "SELECT body FROM tests ORDER BY id DESC LIMIT 100"
                )
            ]

    def reserve_test():
        # Serialize the mode check with both panel selection and web start.
        # Never hold the emergency stop lock during a network measurement.
        with radio_lock:
            if engine.mode == "passive":
                raise HTTPException(409, "Active tests are disabled in passive mode.")
            if engine.test_running:
                raise HTTPException(409, "A network test is already running.")
            config = store.settings()
            if not config.target or not config.interface:
                raise HTTPException(
                    409,
                    "Configure the approved iPerf3 server and interface in Settings first",
                )
            engine.test_running = True
            return config

    async def measure():
        config = await run_in_threadpool(reserve_test)
        try:
            return await measurements.measure(config.target, config.interface)
        except (ValueError, RuntimeError) as exc:
            raise HTTPException(409, str(exc)) from exc
        finally:
            engine.test_running = False

    @app.post("/api/test")
    async def network_test(user=surveyor):
        # A cancelled request must not permit switching to passive while the
        # measurement worker still owns an active subprocess.
        result = await asyncio.shield(measure())
        result["timestamp"] = engine.now()
        with store.connect() as db:
            db.execute("INSERT INTO tests(body) VALUES (?)", (json.dumps(result),))
            db.execute("DELETE FROM tests WHERE id <= (SELECT MAX(id)-500 FROM tests)")
        return result

    if WEB.is_dir():
        app.mount("/", StaticFiles(directory=WEB, html=True))
    return app
