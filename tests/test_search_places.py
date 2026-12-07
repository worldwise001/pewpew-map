"""Search by the place the rules gave hops: Store.search_places and /api/search/places (documentation addresses)."""
import json
import time
import unittest

from pewpew import store as store_mod
from pewpew.store import Store
from tests.test_http import OpenServerTest


def row(ttl, ip, city, cc, via="asn", conf="low", probable=0, radius=None):
    return (ttl, ip, city, cc, 43.65, -79.38, via, conf, probable, radius, "how", "stamp")


def fill(s):
    """Three routes: two through Toronto (one hop probable), one through Montreal and Cork."""
    now = time.time()
    soft = dict(probable=1, radius=40.0)
    plan = {"203.0.113.1": [row(1, "198.51.100.1", "Toronto", "CA", "geoip", "high"), row(2, "198.51.100.2", "Toronto", "CA", **soft)],
            "203.0.113.2": [row(1, "198.51.100.2", "Toronto", "CA", **soft), row(2, "198.51.100.3", "Montréal", "CA", "name", "high")],
            "203.0.113.3": [row(1, "198.51.100.4", "Cork", "IE", "name", "high"), row(2, "198.51.100.5", None, None, "unplaced")]}
    for i, (dst, rows) in enumerate(plan.items()):
        tid = s.save_trace({"ip": dst, "started": now + i, "finished": now + i, "status": "done", "hops": [{"ttl": r[0], "ip": r[1]} for r in rows]})
        s.apply_replaced([(tid, None, rows)])


class SearchPlacesTest(unittest.TestCase):
    def setUp(self):
        self.s = Store(":memory:")
        fill(self.s)

    def cities(self, *a, **kw):
        return [(p["city"], p["hops"], p["routes"], p["probable"]) for p in self.s.search_places(*a, **kw)]

    def test_a_city_matches_exact_then_prefix_then_inside_ignoring_case_and_accents(self):
        self.assertEqual(self.cities("toronto"), [("Toronto", 3, 2, 2)])
        self.assertEqual(self.cities("MONTREAL"), [("Montréal", 1, 1, 0)])
        self.assertEqual(self.cities("mont"), [("Montréal", 1, 1, 0)])
        self.assertEqual(self.cities("ork"), [("Cork", 1, 1, 0)])
        self.assertEqual(self.cities("zzz"), [])
        self.assertEqual(self.cities("to")[0][0], "Toronto")   # prefix: two letters match a prefix only, not the inside of a name

    def test_a_two_letter_country_code_lists_its_places(self):
        self.assertEqual({c[0] for c in self.cities("ie")}, {"Cork"})
        self.assertEqual({c[0] for c in self.cities("CA")}, {"Toronto", "Montréal"})

    def test_via_and_probable_filter_the_hops_and_combine_with_a_city(self):
        self.assertEqual(sorted(self.cities("", ["name"])), [("Cork", 1, 1, 0), ("Montréal", 1, 1, 0)])
        self.assertEqual(self.cities("", [], True), [("Toronto", 2, 2, 2)])
        self.assertEqual(self.cities("toronto", ["geoip"]), [("Toronto", 1, 1, 0)])
        self.assertEqual(self.cities("cork", ["asn"]), [])
        self.assertEqual(self.cities("", ["bogus"]), self.cities(""))   # an unknown via is ignored

    def test_unplaced_hops_have_no_city_and_destinations_are_the_routes_they_sit_on(self):
        self.assertNotIn(None, [p["city"] for p in self.s.search_places("")])
        t = self.s.search_places("toronto")[0]
        self.assertEqual(sorted(t["dests"]), ["203.0.113.1", "203.0.113.2"])
        self.assertEqual(self.s.search_places("toronto", dests=1)[0]["dests"], ["203.0.113.2"])   # newest route first, capped

    def test_results_are_capped(self):
        for i in range(12):
            tid = self.s.save_trace({"ip": f"203.0.113.{10 + i}", "started": time.time(), "finished": time.time(), "status": "done", "hops": []})
            self.s.apply_replaced([(tid, None, [row(1, f"198.51.100.{20 + i}", f"Town{i:02d}", "CA")])])
        self.assertEqual(len(self.s.search_places("town")), 8)
        self.assertEqual(len(self.s.search_places("town", cities=3)), 3)

    def test_fold(self):
        self.assertEqual(store_mod.fold(" Montréal "), "montreal")
        self.assertEqual(store_mod.fold(None), "")

    def test_the_indexes_exist(self):
        names = {r[1] for r in self.s.db.execute("PRAGMA index_list(hop_places)")}
        self.assertTrue({"hop_places_city", "hop_places_via", "hop_places_probable"} <= names)


class SearchPlacesHTTPTest(OpenServerTest):
    def test_the_endpoint_returns_places_and_ignores_junk(self):
        fill(self.state.store)
        code, _, body = self.get("/api/search/places?q=tor")
        self.assertEqual(code, 200)
        self.assertEqual([p["city"] for p in json.loads(body)["places"]], ["Toronto"])
        code, _, body = self.get("/api/search/places?probable=1&via=asn,bogus")
        self.assertEqual([(p["city"], p["probable"]) for p in json.loads(body)["places"]], [("Toronto", 2)])
        self.assertEqual(json.loads(self.get("/api/search/places?q=" + "x" * 500)[2])["places"], [])


if __name__ == "__main__":
    unittest.main()
