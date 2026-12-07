"""The Trace tool's pings to each hop are pewpew's own traffic, so they stay off the map."""
import os
import tempfile
import unittest

from pewpew.geoip.geo import Geo
from pewpew.lookup.lookups import Lookups
from pewpew.store import Store
from pewpew.trace import customtrace

R2 = "198.51.100.2"


class HopPingTest(unittest.TestCase):
    def test_a_pinged_hop_counts_as_our_own_traffic(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        lk = Lookups(Geo(None, None), Store(os.path.join(tmp.name, "h.sqlite")), offline=True, shodan=False)
        lk._ping_once = lambda ip, v, count=3, timeout=12: 2.0
        t = {"ping_n": 0, "pinging": 1}
        customtrace._ping_hop(lk, t, {"ip": R2, "pings": []}, 4, sleep=lambda s: None)
        self.assertIn(R2, lk.tracing_targets())


if __name__ == "__main__":
    unittest.main()
