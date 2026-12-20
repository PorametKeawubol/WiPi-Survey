import asyncio
import subprocess
import threading
import unittest
from unittest.mock import patch

from backend import measurements

TARGET = "192.0.2.10"
NIC = {"name": "eth0", "ipv4": "192.0.2.2", "wireless": False, "up": True}
PING = "5 packets transmitted, 4 received, 20% packet loss, time 850ms\nrtt min/avg/max/mdev = 1.0/2.125/4.0/0.5 ms\n"
IPERF = '{"end":{"sum_received":{"bits_per_second":12500000}}}'


def output(text, code=0):
    return subprocess.CompletedProcess([], code, stdout=text, stderr="")


class InterfaceInventory(unittest.TestCase):
    def test_distinguishes_wifi_without_relying_on_device_name(self):
        links = output("""[
            {"link_type":"loopback","ifname":"lo"},
            {"link_type":"ether","ifname":"radio","flags":["UP","LOWER_UP"],
             "addr_info":[{"family":"inet6","local":"::1"},{"family":"inet","local":"192.0.2.3"}]},
            {"link_type":"ether","ifname":"eth0","flags":["UP"]}
        ]""")
        with (
            patch.object(subprocess, "run", return_value=links),
            patch.object(
                measurements.Path,
                "exists",
                lambda path: path.parts[-2:] == ("radio", "phy80211"),
            ),
        ):
            self.assertEqual(
                measurements.interfaces(),
                [
                    {
                        "name": "radio",
                        "ipv4": "192.0.2.3",
                        "wireless": True,
                        "up": True,
                    },
                    {"name": "eth0", "ipv4": None, "wireless": False, "up": False},
                ],
            )


class Measurements(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.inventory = self.enterContext(
            patch.object(measurements, "interfaces", return_value=[NIC])
        )
        self.run = self.enterContext(patch.object(subprocess, "run"))

    async def test_both_probes_bound_to_selected_device(self):
        self.run.side_effect = [output(PING), output(IPERF)]
        result = await measurements.measure(TARGET, "eth0")
        self.assertEqual(result["latency_ms"], 2.125)
        self.assertEqual(result["loss_pct"], 20)
        self.assertEqual(result["throughput_mbps"], 12.5)
        self.assertEqual(result["interface"], "eth0")
        self.assertFalse(result.get("error"))
        ping, iperf = [call.args[0] for call in self.run.call_args_list]
        self.assertEqual(ping[ping.index("-I") + 1], "eth0")
        self.assertEqual(iperf[iperf.index("--bind-dev") + 1], "eth0")
        self.assertEqual(iperf[iperf.index("-B") + 1], NIC["ipv4"])
        self.assertEqual(iperf[iperf.index("-c") + 1], TARGET)

    async def test_no_subprocess_for_invalid_inputs_or_down_device(self):
        for target in (
            "host.example",
            "127.0.0.1",
            "224.0.0.1",
            "0.0.0.0",
            TARGET + ":5202",
            "-h",
        ):
            with self.assertRaises(ValueError):
                await measurements.measure(target, "eth0")
        with self.assertRaises(ValueError):
            await measurements.measure(TARGET, "wlan0")
        for change in ({"ipv4": None}, {"up": False}, {"ipv4": TARGET}):
            self.inventory.return_value = [NIC | change]
            with self.assertRaises(ValueError):
                await measurements.measure(TARGET, "eth0")
        self.run.assert_not_called()

    async def test_total_packet_loss_is_real_not_zero_latency(self):
        self.run.side_effect = [
            output("5 packets transmitted, 0 received, +3 errors, 100% packet loss", 1),
            FileNotFoundError(),
        ]
        result = await measurements.measure(TARGET, "eth0")
        self.assertEqual(result["loss_pct"], 100)
        self.assertIsNone(result["latency_ms"])
        self.assertIsNone(result["throughput_mbps"])
        self.assertIn("iperf3", result["error"])

    async def test_timeout_preserves_other_measurement(self):
        self.run.side_effect = [subprocess.TimeoutExpired("ping", 5), output(IPERF)]
        result = await measurements.measure(TARGET, "eth0")
        self.assertIsNone(result["loss_pct"])
        self.assertIsNone(result["latency_ms"])
        self.assertEqual(result["throughput_mbps"], 12.5)
        self.assertIn("ping", result["error"])

    async def test_failed_or_nonfinite_output_is_not_a_measurement(self):
        for response in (
            output("not JSON"),
            output(IPERF.replace("12500000", "NaN")),
            output(IPERF, 1),
        ):
            self.run.side_effect = [output("", 2), response]
            with self.assertRaises(RuntimeError):
                await measurements.measure(TARGET, "eth0")

    async def test_concurrent_probe_rejected(self):
        entered = asyncio.Event()
        release = threading.Event()
        loop = asyncio.get_running_loop()

        def probe(args, **kwargs):
            if "-I" in args:
                loop.call_soon_threadsafe(entered.set)
                release.wait(3)
                return output(PING)
            return output(IPERF)

        self.run.side_effect = probe
        first = asyncio.create_task(measurements.measure(TARGET, "eth0"))
        try:
            await asyncio.wait_for(entered.wait(), 1)
            with self.assertRaisesRegex(RuntimeError, "already"):
                await measurements.measure(TARGET, "eth0")
        finally:
            release.set()
            await first
