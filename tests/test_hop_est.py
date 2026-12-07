import os
import tempfile
import unittest

from pewpew import state
from pewpew.geoip.geo import Geo
from pewpew.packets import classify
from pewpew.store import Store
from tests.test_state import rec


class HopEstimateCaptureTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.st = state.State(Geo(None, None), Store(os.path.join(tmp.name, "t.sqlite")), {"192.168.1.10"}, "192.168.1.1",
                               {"udp": set(), "tcp_self": set()}, [])

    def test_ttl_is_read_from_tshark_lines(self):
        vals = dict.fromkeys(classify.FIELDS, "")
        vals.update({"ip.src": "8.8.4.4", "ip.dst": "192.168.1.10", "ip.ttl": "57", "frame.time_epoch": "1700000000.0"})
        self.assertEqual(classify.parse_line("\t".join(vals[f] for f in classify.FIELDS))["ttl"], 57)
        vals.update({"ip.ttl": "", "ipv6.hlim": "120"})
        self.assertEqual(classify.parse_line("\t".join(vals[f] for f in classify.FIELDS))["ttl"], 120)
        vals["ipv6.hlim"] = ""
        self.assertEqual(classify.parse_line("\t".join(vals[f] for f in classify.FIELDS))["ttl"], 0)

    def test_estimate_comes_from_packets_that_arrive_from_the_remote_host(self):
        for ttl in (57, 57, 56, 57):
            self.st.ingest(rec("8.8.4.4", "192.168.1.10", 443, 50000, ttl=ttl))
        h = self.st.hosts["8.8.4.4"]
        self.assertEqual(h.hop_est(), 7)
        self.assertEqual(h.detail()["hop_est"], 7)
        snap = {x["ip"]: x for x in self.st.snapshot()["hosts"]}
        self.assertEqual(snap["8.8.4.4"]["hop_est"], 7)
        self.assertNotIn("hop_est", snap["192.168.1.10"])   # this machine's own packets say nothing about distance

    def test_packets_we_send_and_too_few_packets_give_none(self):
        for _ in range(5):
            self.st.ingest(rec("192.168.1.10", "8.8.4.4", 50000, 443, ttl=64))
        self.assertIsNone(self.st.hosts["8.8.4.4"].hop_est())
        self.assertIsNone(self.st.hosts["8.8.4.4"].ttls)
        self.st.ingest(rec("8.8.4.4", "192.168.1.10", 443, 50000, ttl=57))
        self.assertIsNone(self.st.hosts["8.8.4.4"].hop_est())
        self.assertNotIn("hop_est", self.st.hosts["8.8.4.4"].detail())

    def test_samples_are_bounded(self):
        for _ in range(100):
            self.st.ingest(rec("8.8.4.4", "192.168.1.10", 443, 50000, ttl=57))
        self.assertEqual(len(self.st.hosts["8.8.4.4"].ttls), 15)

    def test_packets_without_a_ttl_are_ignored(self):
        self.st.ingest(rec("8.8.4.4", "192.168.1.10", 443, 50000))
        self.st.ingest(rec("8.8.4.4", "192.168.1.10", 443, 50000, ttl=0))
        self.assertIsNone(self.st.hosts["8.8.4.4"].ttls)


if __name__ == "__main__":
    unittest.main()
