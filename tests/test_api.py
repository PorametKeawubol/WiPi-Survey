import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app


class FieldWorkflow(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name)
        self.app = create_app(self.path, radios=False)
        self.client = TestClient(self.app, headers={"X-WiPi": "1"})
        self.client.__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)
        self.auth = {"username": "owner", "password": "local-test-only-password"}
        code = (self.path / "setup-code").read_text().strip()
        self.assertEqual(
            self.client.post(
                "/api/setup", json={**self.auth, "code": code}
            ).status_code,
            200,
        )
        self.item = {
            "id": "floor1",
            "name": "baseline",
            "project": "North",
            "site": "Home",
            "building": "HQ",
            "floor": "1",
            "width": 5,
            "height": 4,
            "revision": 0,
            "points": [],
            "walls": [],
            "doors": [],
            "windows": [],
        }

    def test_revision_prevents_overwrite_and_stale_delete(self):
        save = lambda item: self.client.post("/api/surveys", json=item)
        first = save(self.item).json()
        self.assertEqual(first["revision"], 1)
        self.assertEqual(save(self.item).status_code, 409)
        first["name"] = "after"
        self.assertEqual(save(first).json()["revision"], 2)
        self.assertEqual(
            self.client.delete("/api/surveys/floor1?revision=1").status_code, 409
        )
        self.assertEqual(self.client.get("/api/surveys/floor1").json()["name"], "after")
        self.assertEqual(
            self.client.delete("/api/surveys/floor1?revision=2").status_code, 200
        )
        self.assertEqual(self.client.get("/api/surveys/floor1").status_code, 404)

    def test_design_revision_keeps_zone_scope_and_association(self):
        from backend.panel_progress import _percent

        def room(name, left, right, exclude=False):
            return dict(name=name, exclude=exclude, users=20, devices=2,
                        concurrency=0.5, mbps=5, thresholds={"rssi": -63},
                        polygon=[dict(x=x, z=z) for x, z in
                                 [(left, 0), (right, 0), (right, 1), (left, 1)]])

        mac = "00:11:22:33:44:55"
        ap = dict(id="r1", model="Office", x=1, z=0, height=3, power=15,
                  gain=4, azimuth=0, tilt=0, beamwidth=360, band="5",
                  channel=36, width=40, price=300, enabled=True)
        plan = dict(height=3.5, slab=18, ownership={mac: "mine"}, active=0,
                    scenarios=[{"name": "A", "aps": [ap]}],
                    areas=[room("Lift", 2, 4, True), room("Office", 0, 4)])
        point = dict(id="p1", x=0.25, z=0.25, timestamp=1800000000,
                     scan_id=2, aps=[], associated_bssid=mac)
        item = dict(self.item, height=1, design=plan, points=[point])
        url = "/api/surveys"
        self.assertEqual(self.client.post(url, json=item).status_code, 200)
        saved = self.client.get(url + "/floor1").json()
        self.assertEqual(saved["points"][0]["associated_bssid"], mac)
        self.assertEqual(saved["design"]["scenarios"][0]["aps"], [ap])
        self.assertEqual(saved["design"]["areas"][1]["thresholds"]["rssi"], -63)
        self.assertEqual(_percent(saved), 100)
        saved["points"][0]["x"] = 2
        self.assertEqual(_percent(saved), 0)
        saved["design"]["active"] = 1
        self.assertEqual(self.client.post(url, json=saved).status_code, 422)
        self.assertEqual(self.client.get(url + "/floor1").json()["revision"], 1)

    def test_shared_alignment_survives_restart_without_changing_surveys(self):
        url = "/api/alignment?sid=floor1&revision=1"
        for item in [self.item, {**self.item, "floor": "2", "id": "upstairs"},
                     {**self.item, "site": "South", "id": "elsewhere"}]:
            self.assertEqual(self.client.post("/api/surveys", json=item).status_code, 200)
        initial = {"revision": 0, "floors": []}
        self.assertEqual(self.client.get(url).json(), initial)
        lower = {"floor": "1", "x": 0, "z": 0, "rotation": 0}
        upper = {"floor": "2", "x": -5.5, "z": 2, "rotation": 90}
        layout = {"revision": 0, "floors": [lower, upper]}
        for rows, status in [([lower, lower], 422), ([lower], 409),
                             ([lower, {**upper, "rotation": 400}], 422)]:
            self.assertEqual(self.client.post(url, json={**layout, "floors": rows}).status_code, status)
        saved = {**layout, "revision": 1}
        self.assertEqual(self.client.post(url, json=layout).json(), saved)
        self.assertEqual(self.client.post(url, json=layout).status_code, 409)
        self.assertEqual(self.client.get("/api/surveys/floor1").json()["revision"], 1)
        with TestClient(create_app(self.path, radios=False)) as reopened:
            reopened.cookies.update(self.client.cookies)
            self.assertEqual(reopened.get(url.replace("floor1", "upstairs")).json(), saved)
            self.assertEqual(reopened.get(url.replace("floor1", "elsewhere")).json(), initial)
        self.assertEqual(self.client.get(url.replace("revision=1", "revision=2")).status_code, 409)

    def test_offline_clock_anchor_drives_report_timestamps_not_session_expiry(self):
        import time
        from datetime import datetime

        url = "/api/clock"
        reference = time.time() + 90000
        self.assertEqual(self.client.post(url, json={"unix": 0}).status_code, 422)
        initial = self.client.get("/api/health").json()
        self.assertFalse(initial["field_clock"])
        synced = self.client.post(url, json={"unix": reference}).json()
        self.assertTrue(synced["field_clock"])
        self.assertAlmostEqual(synced["server_time"], reference, delta=3)
        saved = self.client.post("/api/surveys", json=self.item).json()
        self.assertAlmostEqual(datetime.fromisoformat(saved["updated_at"]).timestamp(), reference, delta=3)
        self.assertEqual(self.client.get("/api/session").json()["user"]["role"], "admin")

    def test_oui_distinguishes_registered_local_and_unknown_radios(self):
        from backend.server import parse_iw_scan

        with patch("backend.server.OUI_DB", {"001122": "Aruba Networks"}):
            radios = parse_iw_scan("BSS 00:11:22:33:44:55\nBSS 02:11:22:33:44:55\nBSS 04:00:00:00:00:01")
        self.assertEqual({ap["bssid"]: ap["oui_vendor"] for ap in radios}, {
            "00:11:22:33:44:55": "Aruba (HPE)", "02:11:22:33:44:55": None, "04:00:00:00:00:01": None,
        })

    def test_wall_material_and_legacy_barrier_round_trip(self):
        line = {"x1": 1, "z1": 0, "x2": 1, "z2": 3}
        for props in [{"material": "steel"}, {"loss_db": -1}, {"loss_db": 61}]:
            response = self.client.post(
                "/api/surveys", json={**self.item, "walls": [{**line, **props}]}
            )
            self.assertEqual(response.status_code, 422)
        walls = [line, {**line, "x2": 4, "material": "brick", "loss_db": 9.5}]
        self.assertEqual(
            self.client.post("/api/surveys", json={**self.item, "walls": walls}).status_code,
            200,
        )
        saved = self.client.get("/api/surveys/floor1").json()["walls"]
        self.assertEqual(saved[1], walls[1])
        self.assertIsNone(saved[0].get("material"))

    def test_viewer_and_origin(self):
        viewer = {**self.auth, "username": "reader", "role": "viewer"}
        self.assertEqual(self.client.post("/api/users", json=viewer).status_code, 200)
        self.assertEqual(self.client.post("/api/logout").status_code, 200)
        self.assertEqual(self.client.get("/api/scan").status_code, 401)
        self.assertEqual(self.client.post("/api/login", json=viewer).status_code, 200)
        self.assertEqual(
            self.client.post("/api/surveys", json=self.item).status_code, 403
        )
        self.assertEqual(self.client.post("/api/test").status_code, 403)
        self.assertEqual(self.client.post("/api/clock", json={"unix": 1800000000}).status_code, 403)
        self.assertEqual(self.client.post("/api/alignment?sid=floor1&revision=1", json={
            "revision": 0, "floors": [{"floor": "1", "x": 0, "z": 0, "rotation": 0}]
        }).status_code, 403)
        self.assertEqual(self.client.post("/api/radios/start?approved=true").status_code, 403)
        self.assertEqual(self.client.post("/api/radios/stop").status_code, 403)
        self.assertEqual(self.client.get("/api/users").status_code, 403)
        self.assertEqual(
            self.client.post(
                "/api/logout", headers={"Origin": "https://not-ours.invalid"}
            ).status_code,
            403,
        )

    def test_radios_require_explicit_permission_and_hardware(self):
        self.assertFalse(self.client.get("/api/health").json()["scanning"])
        self.assertEqual(self.client.post("/api/radios/start").status_code, 422)
        self.assertEqual(self.client.post("/api/radios/start?approved=true").status_code, 409)
        self.assertFalse(self.client.post("/api/radios/stop").json()["scanning"])
        self.assertEqual(self.client.get("/api/scan").status_code, 503)
        self.assertEqual(self.client.get("/api/history").json(), [])

    def test_start_stop_restart_with_isolated_adapters(self):
        # Exercise the actual worker lifecycle without touching a host radio.
        from subprocess import CompletedProcess

        with (
            tempfile.TemporaryDirectory() as folder,
            patch("backend.server.inspect_wifi_radios", return_value=[
                dict(iface="wlan0", phy="phy0", type="managed", monitor=False, frequencies=[2412, 5180]),
                dict(iface="wlanpi1", phy="phy1", type="monitor", monitor=True, frequencies=[2412]),
            ]),
            patch("backend.server._unmanaged", return_value=True),
            patch("backend.server.ScannerEngine._run_scan", return_value=CompletedProcess([], 0, " ", "")) as scan,
            patch("backend.server.MonitorEngine.start"),
            patch("backend.server.subprocess.run", return_value=CompletedProcess([], 0, " ", "")) as run,
        ):
            path = Path(folder)
            with TestClient(create_app(path), headers={"X-WiPi": "1"}) as client:
                code = (path / "setup-code").read_text().strip()
                self.assertEqual(client.post("/api/setup", json={**self.auth, "code": code}).status_code, 200)
                self.assertEqual(client.post("/api/radios/start?approved=false").status_code, 403)
                self.assertFalse(any("scan" in call.args[0] for call in run.call_args_list))
                scan.assert_not_called()
                previous = 0
                for _ in range(2):
                    self.assertTrue(client.post("/api/radios/start?approved=true").json()["scanning"])
                    self.assertEqual(client.post("/api/clock", json={"unix": 1800000000}).status_code, 409)
                    current = client.get("/api/scan?fresh=true").json()
                    self.assertGreater(current["scan_id"], previous)
                    previous = current["scan_id"]
                    self.assertFalse(client.post("/api/radios/stop").json()["scanning"])
                    self.assertEqual(client.get("/api/scan").status_code, 503)
                    self.assertEqual(client.get("/api/history").json(), [])
                    self.assertFalse(client.get("/api/monitor").json()["monitor"]["active"])

    def test_validation_and_offline(self):
        self.assertEqual(self.client.get("/api/scan?fresh=true").status_code, 503)
        self.assertEqual(self.client.post("/api/test").status_code, 409)
        for update in [
            {"id": "../oops"},
            {"width": -1},
            {"floorplan_jpeg_b64": "not-a-photo"},
        ]:
            self.assertEqual(
                self.client.post(
                    "/api/surveys", json={**self.item, **update}
                ).status_code,
                422,
            )
        self.assertEqual(self.client.get("/api/surveys").json(), {"surveys": []})
