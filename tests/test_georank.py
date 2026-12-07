import os
import tempfile
import unittest
from unittest import mock

from pewpew.geo import MMDB, Geo, age_text, rank_sources, source_label, source_weight
from tests.helpers import build_mmdb, city

DAY = 86400
NOW = 1_800_000_000


class WeightTest(unittest.TestCase):
    def test_files_fade_with_age_and_floor_at_a_tie_breaker(self):
        w = [source_weight("mmdb", d * DAY) for d in (0, 30, 31, 100, 200, 364, 365, 900)]
        self.assertEqual((w[0], w[1]), (1.0, 1.0))
        self.assertEqual(w, sorted(w, reverse=True))                 # never rises with age
        self.assertEqual((w[-1], w[-2]), (0.05, 0.05))
        self.assertGreater(w[5], 0.05)
        self.assertEqual(source_weight("mmdb", None), 0.25)         # no date at all: in between
        self.assertEqual(source_weight("mmdb", -5 * DAY), 1.0)      # a build date in the future is just new

    def test_live_answers_outrank_files_until_their_ttl_then_fall_below_a_fresh_one(self):
        ttl = 30 * DAY
        self.assertEqual(source_weight("api", 0, ttl), 2.0)
        self.assertAlmostEqual(source_weight("api", ttl, ttl), 1.1)
        self.assertGreater(source_weight("api", ttl, ttl), source_weight("mmdb", 0))      # still above a new file at the TTL
        self.assertLess(source_weight("api", ttl + DAY, ttl), source_weight("mmdb", 0))   # below it once expired
        self.assertLess(source_weight("api", 10 * ttl, ttl), source_weight("api", 2 * ttl, ttl))
        self.assertGreaterEqual(source_weight("api", 10 ** 9 * DAY, ttl), 0.05)

    def test_ranking_orders(self):
        c = [{"kind": "mmdb", "i": 0, "weight": 0.1}, {"kind": "mmdb", "i": 1, "weight": 1.0},
             {"kind": "api", "i": 2, "weight": 2.0}, {"kind": "mmdb", "i": 3, "weight": 1.0, "ipinfo": True}]
        self.assertEqual([x["i"] for x in rank_sources(c)], [2, 3, 1, 0])               # live, then fresh (IPinfo file on a tie), then old
        self.assertEqual([x["i"] for x in rank_sources(c, "file")], [0, 1, 3, 2])       # as given, the API last
        self.assertEqual([x["i"] for x in rank_sources(c, "api")], [2, 0, 1, 3])

    def test_age_and_label_text(self):
        self.assertEqual([age_text(s) for s in (None, 100, DAY, 9 * DAY, 100 * DAY, 800 * DAY)],
                         ["age unknown", "today", "1 day", "9 days", "3 months", "2 years"])
        self.assertEqual(source_label("api", "", 2 * DAY), "IPinfo (live, 2 days)")
        self.assertEqual(source_label("mmdb", "GeoLite2-City", 14 * 30.4 * DAY), "GeoLite2-City (built 14 months ago)")
        self.assertEqual(source_label("mmdb", "GeoLite2-City", 100), "GeoLite2-City (built today)")


class FreshnessTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def db(self, name, lat, lon, cty, age_days, **kw):
        p = build_mmdb(os.path.join(self.tmp.name, name), [("203.0.113.0/24", city(lat, lon, "XL", "Exampleland", cty, 20))],
                       build_epoch=NOW - int(age_days * DAY), **kw)
        return MMDB(p)

    def test_built_comes_from_metadata_then_the_file_time(self):
        d = self.db("a.mmdb", 1, 2, "A", 5)
        self.assertEqual(d.built, NOW - 5 * DAY)
        d.meta = {}                                                 # no build_epoch: the file's own time
        with mock.patch("os.path.getmtime", return_value=1234.9):
            self.assertEqual(d.built, 1234)
        with mock.patch("os.path.getmtime", side_effect=OSError):
            self.assertIsNone(d.built)
        d.meta = {"build_epoch": "soon"}
        with mock.patch("os.path.getmtime", return_value=99):
            self.assertEqual(d.built, 99)

    def test_the_newer_file_sets_the_place_whatever_the_order_given(self):
        old = self.db("old.mmdb", 40.7, -74.0, "Oldtown", 300)
        new = self.db("new.mmdb", 50.0, 8.0, "Newtown", 10)
        for dbs in ([old, new], [new, old]):
            r = Geo(dbs, clock=lambda: NOW).lookup("203.0.113.5")
            self.assertEqual((r["city"], r["geo_fix"]), ("Newtown", "new (built 10 days ago)"), [d.path for d in dbs])
            self.assertEqual([v["db"] for v in r["geo_votes"]], ["new.mmdb", "old.mmdb"])
        r = Geo([old, new], order="file", clock=lambda: NOW).lookup("203.0.113.5")
        self.assertEqual(r["city"], "Oldtown")

    def test_a_stale_file_that_disagrees_does_not_blur_a_fresh_one(self):
        fresh = self.db("fresh.mmdb", 50.0, 8.0, "Newtown", 10)
        stale = self.db("stale.mmdb", 40.7, -74.0, "Oldtown", 500)
        r = Geo([stale, fresh], clock=lambda: NOW).lookup("203.0.113.5")
        self.assertEqual((r["city"], r["radius"]), ("Newtown", 20))
        self.assertEqual([v["weight"] for v in r["geo_votes"]], [1.0, 0.05])
        two_fresh = self.db("f2.mmdb", 40.7, -74.0, "Oldtown", 20)
        r = Geo([two_fresh, fresh], clock=lambda: NOW).lookup("203.0.113.5")    # both fresh and far apart: imprecise
        self.assertGreaterEqual(r["radius"], 500)

    def test_when_every_file_is_stale_they_still_agree_or_disagree_among_themselves(self):
        a = self.db("a.mmdb", 50.0, 8.0, "A", 600)
        b = self.db("b.mmdb", 40.7, -74.0, "B", 700)
        self.assertGreaterEqual(Geo([a, b], clock=lambda: NOW).lookup("203.0.113.5")["radius"], 500)

    def test_a_file_with_no_date_is_ranked_between(self):
        undated = self.db("undated.mmdb", 40.7, -74.0, "Undated", 0)
        undated.meta = {}
        with mock.patch("os.path.getmtime", side_effect=OSError):
            old = self.db("old.mmdb", 50.0, 8.0, "Old", 500)
            r = Geo([old, undated], clock=lambda: NOW).lookup("203.0.113.5")
        self.assertEqual((r["city"], r["geo_votes"][0]["weight"], r["geo_votes"][0]["age_days"]), ("Undated", 0.25, None))

    def test_describe_lists_age_role_and_the_api(self):
        old = self.db("GeoLite2-City.mmdb", 40.7, -74.0, "Oldtown", 420)
        new = self.db("other.mmdb", 50.0, 8.0, "Newtown", 3)
        text = Geo([old, new], clock=lambda: NOW).describe()
        self.assertIn("built 2025-11-", text)
        self.assertIn("13 months ago; vote)", text)
        self.assertIn("3 days ago; sets the place)", text)
        by_file = Geo([old, new], order="file", clock=lambda: NOW).describe()
        self.assertIn("13 months ago; sets the place)", by_file)       # as given: the first file sets it
        self.assertIn("3 days ago; vote)", by_file)


if __name__ == "__main__":
    unittest.main()
