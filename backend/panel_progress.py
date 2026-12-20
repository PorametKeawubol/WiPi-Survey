"""Front-panel summary of the most recently saved survey."""

import json
from math import ceil, floor
from threading import Lock
from weakref import WeakKeyDictionary

from .store import Store


_cache = WeakKeyDictionary()
_lock = Lock()
_RADIUS = 2.0


def _blocked(x, z, dx, dz, walls):
    # Wall corners block; intersections at the scan or cell center do not.
    for x1, z1, wx, wz in walls:
        det = dx * wz - dz * wx
        if not det:
            continue
        rx, rz = x1 - x, z1 - z
        t = (rx * wz - rz * wx) / det
        if 1e-10 < t < 1 - 1e-10:
            u = (rx * dz - rz * dx) / det
            if -1e-10 <= u <= 1 + 1e-10:
                return True
    return False


def _inside(polygon, x, z):
    a = polygon[-1]
    inside = False
    for b in polygon:
        dx, dz = b["x"] - a["x"], b["z"] - a["z"]
        cross = dx * (z - a["z"]) - dz * (x - a["x"])
        if (abs(cross) <= 1e-9 and (x - a["x"]) * (x - b["x"]) <= 0
                and (z - a["z"]) * (z - b["z"]) <= 0):
            return True
        if (a["z"] > z) != (b["z"] > z) and cross / dz > 0:
            inside = not inside
        a = b
    return inside


def _scope(areas, cols, rows, cw, ch):
    # Rasterize only each polygon's bounding box, with exclusions applied last.
    restricted = any(not area["exclude"] for area in areas)
    mask = bytearray([2 if restricted else 0]) * (cols * rows)
    for area in sorted(areas, key=lambda zone: zone["exclude"]):
        polygon = area["polygon"]
        xs = [vertex["x"] for vertex in polygon]
        zs = [vertex["z"] for vertex in polygon]
        columns = range(max(0, floor(min(xs) / cw)), min(cols, floor(max(xs) / cw) + 1))
        for row in range(max(0, floor(min(zs) / ch)), min(rows, floor(max(zs) / ch) + 1)):
            for col in columns:
                if _inside(polygon, (col + 0.5) * cw, (row + 0.5) * ch):
                    mask[row * cols + col] = 2 if area["exclude"] else 0
    return mask


def _percent(survey: dict) -> int:
    """Match frontend/src/completeness.ts at the default two-meter radius."""
    if not survey["points"]:
        return 0
    width, height = survey["width"], survey["height"]
    step = max(0.5, max(width, height) / 200)
    cols, rows = ceil(width / step), ceil(height / step)
    cw, ch = width / cols, height / rows
    areas = (survey.get("design") or {}).get("areas", [])
    exclusions = [area["polygon"] for area in areas if area["exclude"]]
    visited = _scope(areas, cols, rows, cw, ch)
    eligible = visited.count(0)
    if not eligible:
        return 0
    count = 0
    walls = []
    for wall in survey["walls"]:
        x1, z1, x2, z2 = wall["x1"], wall["z1"], wall["x2"], wall["z2"]
        bounds = min(x1, x2), max(x1, x2), min(z1, z2), max(z1, z2)
        walls.append((bounds, (x1, z1, x2 - x1, z2 - z1)))

    for point in survey["points"]:
        x, z = point["x"], point["z"]
        if any(_inside(polygon, x, z) for polygon in exclusions):
            continue
        left, right = x - _RADIUS, x + _RADIUS
        top, bottom = z - _RADIUS, z + _RADIUS
        if right < 0 or bottom < 0 or left > width or top > height:
            continue
        columns = range(max(0, floor(left / cw)), min(cols, floor(right / cw) + 1))
        lines = range(max(0, floor(top / ch)), min(rows, floor(bottom / ch) + 1))
        nearby = [
            segment
            for (xmin, xmax, zmin, zmax), segment in walls
            if xmax >= left and xmin <= right and zmax >= top and zmin <= bottom
        ]
        for row in lines:
            dz = (row + 0.5) * ch - z
            for col in columns:
                i = row * cols + col
                if visited[i]:
                    continue
                dx = (col + 0.5) * cw - x
                if dx * dx + dz * dz > _RADIUS * _RADIUS:
                    continue
                if nearby and _blocked(x, z, dx, dz, nearby):
                    continue
                visited[i] = 1
                count += 1
        if count == eligible:
            return 100
    return 100 * count // eligible


def latest_progress(store: Store) -> dict:
    """Read one consistent snapshot; cache only its identity and panel fields."""
    with _lock:
        with store.connect() as db:
            db.execute("BEGIN")
            row = db.execute(
                "SELECT rowid, id, revision, updated FROM surveys "
                "ORDER BY updated DESC, rowid DESC LIMIT 1"
            ).fetchone()
            if row is None:
                _cache.pop(store, None)
                return {"name": "", "floor": "", "points": 0, "percent": None}
            key = tuple(row)
            cached = _cache.get(store)
            if cached and cached[0] == key:
                return cached[1].copy()
            body = db.execute(
                "SELECT body FROM surveys WHERE rowid=?", (row["rowid"],)
            ).fetchone()[0]

        survey = json.loads(body)
        summary = {
            "name": survey["name"],
            "floor": survey["floor"],
            "points": len(survey["points"]),
            "percent": _percent(survey),
        }
        _cache[store] = key, summary
        return summary.copy()
