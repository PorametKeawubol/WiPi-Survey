"""Active tests against the single server-configured IPv4 peer on Linux."""

import asyncio
import json
import math
import os
import re
import subprocess
import threading
import time
from ipaddress import IPv4Address
from pathlib import Path

_busy = threading.Lock()


def _run(args: list[str], timeout: int) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        args,
        check=False,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        env={**os.environ, "LC_ALL": "C"},
    )


def interfaces() -> list[dict]:
    """List Linux Ethernet and Wi-Fi links, including disconnected interfaces."""
    try:
        result = _run(["ip", "-j", "address", "show"], 2)
        if result.returncode:
            return []
        links = json.loads(result.stdout)
    except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError):
        return []

    devices = []
    for link in links:
        if link.get("link_type") != "ether":
            continue
        name = link["ifname"]
        path = Path("/sys/class/net") / name
        flags = link.get("flags", [])
        devices.append(
            {
                "name": name,
                "ipv4": next(
                    (
                        addr["local"]
                        for addr in link.get("addr_info", [])
                        if addr["family"] == "inet"
                    ),
                    None,
                ),
                "wireless": (path / "wireless").exists()
                or (path / "phy80211").exists(),
                "up": "UP" in flags and "LOWER_UP" in flags,
            }
        )
    return devices


def _probe(args: list[str], timeout: int) -> str:
    try:
        result = _run(args, timeout)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"{args[0]} timed out") from exc
    except OSError as exc:
        raise RuntimeError(f"{args[0]} could not start") from exc
    # iputils returns 1 for a completed test without echo replies.
    if result.returncode and not (args[0] == "ping" and result.returncode == 1):
        raise RuntimeError(f"{args[0]} failed (exit {result.returncode})")
    return result.stdout


def _throughput(text: str) -> float:
    try:
        report = json.loads(text)
        rate = report["end"]["sum_received"]["bits_per_second"]
        if (
            "error" in report
            or type(rate) not in (int, float)
            or not math.isfinite(rate)
            or rate < 0
        ):
            raise ValueError
        return rate / 1_000_000
    except (ValueError, KeyError, TypeError, OverflowError) as exc:
        raise RuntimeError("iperf3 returned no valid receiver rate") from exc


def _measure(target: str, interface: str) -> dict:
    devices = interfaces()
    device = next((item for item in devices if item["name"] == interface), None)
    if not device or not device["up"] or not device["ipv4"]:
        raise ValueError("Select an active interface with an IPv4 address")
    if any(item["ipv4"] == target for item in devices):
        raise ValueError("The test endpoint must be a separate host")

    result = {
        "timestamp": time.time(),
        "target": target,
        "interface": interface,
        "latency_ms": None,
        "loss_pct": None,
        "throughput_mbps": None,
    }
    errors = []
    try:
        ping = _probe(
            [
                "ping",
                "-4",
                "-n",
                "-I",
                interface,
                "-c",
                "5",
                "-i",
                "0.25",
                "-W",
                "1",
                "-w",
                "4",
                target,
            ],
            5,
        )
        loss = re.search(r"(\d+(?:\.\d+)?)% packet loss", ping)
        avg = re.search(
            r"^rtt min/avg/max/mdev = [\d.]+/(\d+(?:\.\d+)?)/", ping, re.MULTILINE
        )
        if loss and float(loss[1]) <= 100:
            result["loss_pct"] = float(loss[1])
        if avg and math.isfinite(float(avg[1])):
            result["latency_ms"] = float(avg[1])
        if result["latency_ms"] is None or result["loss_pct"] is None:
            errors.append(
                "ping: no replies"
                if result["loss_pct"] == 100
                else "ping: incomplete statistics"
            )
    except RuntimeError as exc:
        errors.append(str(exc))

    try:
        # Binding just the source IP does not force egress on a dual-homed Pi.
        report = _probe(
            [
                "iperf3",
                "-4",
                "-c",
                target,
                "-B",
                device["ipv4"],
                "--bind-dev",
                interface,
                "--connect-timeout",
                "2000",
                "-t",
                "5",
                "-J",
            ],
            10,
        )
        result["throughput_mbps"] = _throughput(report)
    except RuntimeError as exc:
        errors.append(str(exc))

    if errors:
        result["error"] = "; ".join(errors)
        if all(
            result[key] is None for key in ("latency_ms", "loss_pct", "throughput_mbps")
        ):
            raise RuntimeError(result["error"])
    return result


def _exclusive(target: str, interface: str) -> dict:
    # The worker owns the lock even if its HTTP request is cancelled mid-probe.
    if not _busy.acquire(blocking=False):
        raise RuntimeError("A network test is already running")
    try:
        return _measure(target, interface)
    finally:
        _busy.release()


async def measure(target: str, interface: str) -> dict:
    """Caller must supply the authorized settings, never a request-body destination."""
    address = IPv4Address(target)
    if (
        address.is_unspecified
        or address.is_loopback
        or address.is_multicast
        or address.is_reserved
        or address.packed[0] == 0
    ):
        raise ValueError("Select a unicast IPv4 test endpoint")
    return await asyncio.to_thread(_exclusive, str(address), interface)
