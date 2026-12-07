"""The saved traces follow the placement rules: hop_places, names from the reverse-DNS cache, a dated backup, a stamp."""
import glob
import json
import os
import tempfile
import time
import unittest

from pewpew.geoip.geo import Geo
from pewpew.lookup import lookups
from pewpew.lookup.lookups import Lookups
from pewpew.store import Store
from pewpew.trace import replace_saved


class ReplaceSavedTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = os.path.join(self.tmp.name, "s.sqlite")
        self.store = Store(self.path)
        # our own `sites` rule over a documentation prefix: an ISP block GeoIP puts at its registrant's address
        rule = os.path.join(self.tmp.name, "sites.json")
        with open(rule, "w") as fh:
            json.dump({"sites": [{"prefix": ["192.0.2.0/24"], "hq": {"city": "Ottawa", "cc": "CA"},
                                  "cities": [{"city": c, "cc": "CA"} for c in ("Toronto", "Montreal")]}]}, fh)
        hints = lookups.pewpath.load([rule])
        if not getattr(hints, "sites", None):
            self.skipTest("the installed pewpath has no `sites` hints (a published release before them)")
        self.lk = Lookups(Geo(None, None), self.store, offline=True, shodan=False, hints=hints)
        self.lk.where = lambda: {"lat": 43.65, "lon": -79.38}
        ott = {"lat": 45.34, "lon": -75.58, "radius": 25, "cc": "CA", "city": "Ottawa"}
        self.hops = [{"ttl": 1, "ip": "198.51.100.1", "name": "", "rtt": 0.6, "private": False, "asn": 64500,
                      "geo": {"lat": 43.65, "lon": -79.38, "radius": 20, "cc": "CA", "city": "Toronto"}},
                     {"ttl": 2, "ip": "192.0.2.102", "name": "", "rtt": 3.0, "private": False, "asn": None, "geo": dict(ott)}]
        self.store.save_trace({"ip": "203.0.113.50", "started": time.time(), "finished": time.time(), "status": "done", "hops": self.hops})

    def replacer(self, **kw):
        return replace_saved.Replacer(self.store, self.lk, delay=0, pause=0, home_wait=0.01, log=lambda m: None, **kw)

    def places(self):
        return self.store.db.execute("SELECT ttl, ip, city, via, conf, probable, radius_km, stamp FROM hop_places ORDER BY ttl").fetchall()

    def test_a_pass_writes_the_places_the_rules_give_with_the_stamp(self):
        r = self.replacer()
        self.assertTrue(r.run_once())
        rows = self.places()
        self.assertEqual([(x[1], x[2]) for x in rows], [("198.51.100.1", "Toronto"), ("192.0.2.102", "Toronto")])
        unannounced = rows[1]
        self.assertEqual((unannounced[3], unannounced[4], unannounced[5], unannounced[6]), ("asn", "low", 1, 40.0))
        self.assertEqual({x[7] for x in rows}, {r.stamp})
        self.assertEqual(self.store.state_get("stamp"), r.stamp)
        st = r.status()
        self.assertEqual((st["state"], st["done"], st["total"]), ("current", 1, 1))

    def test_it_is_idempotent_and_runs_again_only_when_the_stamp_changes(self):
        r = self.replacer()
        self.assertTrue(r.run_once())
        before = self.places()
        self.assertFalse(r.run_once())                      # same rules: nothing to do
        self.assertEqual(self.places(), before)
        r2 = self.replacer()
        r2.stamp = r.stamp + "x"                            # new pewpath, hints or logic
        self.assertTrue(r2.run_once())
        self.assertEqual({x[7] for x in self.places()}, {r2.stamp})
        self.assertEqual(len(self.places()), 2)             # replaced, not duplicated
        self.assertTrue(self.replacer(force=True).run_once())   # --replace-saved

    def test_the_stamp_follows_what_decides_placement(self):
        a = replace_saved.rules_stamp()
        extra = os.path.join(self.tmp.name, "mine.json")
        with open(extra, "w") as fh:
            json.dump({"hostname": []}, fh)
        b = replace_saved.rules_stamp([extra])
        with open(extra, "w") as fh:
            json.dump({"hostname": [], "asn": {}}, fh)
        self.assertEqual(len({a, b, replace_saved.rules_stamp([extra])}), 3)
        self.assertEqual(replace_saved.rules_stamp(), a)

    def test_a_dated_copy_is_made_before_the_first_pass_and_not_again(self):
        r = self.replacer()
        r.run_once()
        def found():
            return [p for p in glob.glob(self.path + ".pre-*") if not p.endswith(("-wal", "-shm"))]
        copies = found()
        self.assertEqual(len(copies), 1)
        self.assertEqual(r.status()["backup"], os.path.basename(copies[0]))
        copy = Store(copies[0])
        self.assertEqual(len(copy.trace_rows()), 1)         # a usable database
        self.assertEqual(copy.db.execute("SELECT COUNT(*) FROM hop_places").fetchone()[0], 0)   # taken before the rows were written
        r2 = self.replacer(force=True)
        r2.run_once()
        self.assertEqual(found(), copies)   # one for these rules is enough

    def test_a_name_the_reverse_dns_cache_has_goes_into_the_row_and_nothing_else_does(self):
        self.store.put("rdns", "192.0.2.102", {"name": "core1-toronto.example.net"})
        self.replacer().run_once()
        raw = json.loads(self.store.trace_rows()[0][4])
        self.assertEqual(raw[1]["name"], "core1-toronto.example.net")
        self.assertNotIn("place", raw[1])                   # placement is never written into the evidence
        self.assertEqual(raw[1]["geo"]["city"], "Ottawa")

    def test_a_failing_batch_leaves_the_database_as_it_was(self):
        r = self.replacer()
        real = self.store.db.executemany

        class Boom:
            def __init__(self, db):
                self.db = db

            def __getattr__(self, n):
                return getattr(self.db, n)

            def executemany(self, *a):
                raise RuntimeError("disk")
        self.store.db = Boom(self.store.db)
        with self.assertRaises(RuntimeError):
            r.run_once()
        self.store.db = self.store.db.db
        self.assertEqual(real, self.store.db.executemany)
        self.assertEqual(self.places(), [])
        self.assertIsNone(self.store.state_get("stamp"))    # not marked done: it runs again
        self.assertTrue(self.replacer().run_once())

    def test_it_waits_for_this_machines_location_rather_than_place_without_a_home(self):
        self.lk.where = lambda: None
        r = self.replacer()
        self.assertFalse(r.run_once())
        self.assertEqual(self.places(), [])
        self.assertTrue(self.replacer(force=True).run_once())   # forced: placed without a home


if __name__ == "__main__":
    unittest.main()
