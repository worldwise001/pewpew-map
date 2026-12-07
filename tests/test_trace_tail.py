"""A saved trace that lists rows past its destination is shown and used without them; the row in the database is left as it was."""
import json
import os
import tempfile
import time
import unittest

from pewpew.store import Store

DST = "203.0.113.9"


def hop(ttl, ip="", rtt=None):
    return {"ttl": ttl, "ip": ip, "rtt": rtt if rtt else (float(ttl) if ip else None), "method": "udp", "private": False}


class SavedTailTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store = Store(os.path.join(tmp.name, "t.sqlite"))
        # as an older version saved it: the destination at hop 2, silent rows after it, and one late reply
        self.raw = json.dumps([hop(1, "192.0.2.1"), hop(2, DST), hop(3), hop(4, "198.51.100.1", 0.5), hop(5)])
        self.store.db.execute("INSERT INTO traces (ip, started, finished, status, hops) VALUES (?, ?, ?, 'done', ?)",
                              (DST, time.time(), time.time(), self.raw))

    def test_every_read_stops_at_the_destination(self):
        ttls = lambda hops: [h["ttl"] for h in hops]
        self.assertEqual(ttls(self.store.last_trace(DST)["hops"]), [1, 2])
        self.assertEqual(ttls(self.store.latest_traces(0)[0][2]), [1, 2])
        self.assertEqual(ttls(self.store.trace_runs(DST)[0]["hops"]), [1, 2])
        self.assertEqual(self.store.trace_history(DST)[0]["hop_count"], 2)
        self.assertNotIn("198.51.100.1", self.store.min_rtts())
        self.assertEqual(self.store.trace_rows()[0][4], self.raw)   # not rewritten

    def test_a_new_trace_is_saved_without_the_tail(self):
        self.store.save_trace({"ip": DST, "started": time.time() + 1, "status": "done", "hops": json.loads(self.raw)})
        self.assertEqual(len(json.loads(self.store.trace_rows()[0][4])), 2)


if __name__ == "__main__":
    unittest.main()
