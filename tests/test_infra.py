import json
import random
import unittest
import urllib.error
from unittest import mock

from pewpew.lookup import lookups
from pewpew.lookup import net as lookup_net
from pewpew.reference import infra, refresh

RAW = {
    "cables": {"features": [
        {"geometry": {"type": "MultiLineString", "coordinates": [[[-70.123, 41.57], [-70.123, 41.57], [-5.0, 50.0]], [[1, 1]]]},
         "properties": {"id": "test-atlantic", "name": "Test Atlantic", "color": "#ff0000"}},
        {"geometry": {"type": "LineString", "coordinates": [[0, 0], [1, 1]]}, "properties": {"name": "Short"}},
        {"geometry": {}, "properties": {"name": "Empty"}},
    ]},
    "landings": {"features": [
        {"geometry": {"coordinates": [-70.1234, 41.5678]}, "properties": {"id": "shirley-ny", "name": "Shirley, NY"}},
        {"geometry": {"coordinates": [-5.01, 50.02]}, "properties": {"id": "cornwall", "name": "Porthcurno, United Kingdom"}},
        {"geometry": {"coordinates": [-40.0, 10.0]}, "properties": {"id": "far-away", "name": "Far Away"}},
        {"geometry": {"coordinates": [0.0, 0.0]}, "properties": {"id": "planned", "name": "TBD", "is_tbd": True}},
    ]},
    "fac": {"data": [
        {"id": 1, "name": "Big DC", "city": "Ashburn", "country": "US", "latitude": 39.0, "longitude": -77.5, "net_count": 300, "ix_count": 4},
        {"id": 2, "name": "Small DC", "city": "Reston", "country": "US", "latitude": 38.9, "longitude": -77.3, "net_count": 10},
        {"id": 3, "name": "No coords", "latitude": None, "longitude": None, "net_count": 999},
    ]},
    "ix": {"data": [
        {"id": 10, "name": "Equinix Ashburn", "city": "Ashburn", "country": "US", "net_count": 400},
        {"id": 11, "name": "Tiny IX", "city": "Reston", "country": "US", "net_count": 3},
        {"id": 12, "name": "Nowhere IX", "net_count": 100},
    ]},
    "ixfac": {"data": [{"ix_id": 10, "fac_id": 2}, {"ix_id": 10, "fac_id": 1}, {"ix_id": 11, "fac_id": 2}, {"ix_id": 12, "fac_id": 3}]},
}


class CompactTest(unittest.TestCase):
    def test_compact(self):
        d = infra.compact(RAW)
        names = [c["name"] for c in d["cables"]]
        self.assertEqual(names, ["Test Atlantic", "Short"])  # empty geometry dropped
        atl = d["cables"][0]
        self.assertEqual(atl["lines"], [[[-70.12, 41.57], [-5.0, 50.0]]])  # rounded, deduped, 1-point line dropped
        self.assertEqual(d["cables"][1]["color"], "#38bdf8")
        self.assertEqual([x["id"] for x in d["landings"]], ["shirley-ny", "cornwall", "far-away"])  # TBD dropped
        self.assertEqual((d["landings"][0]["lon"], d["landings"][0]["lat"]), (-70.12, 41.57))
        self.assertEqual([x["name"] for x in d["ixps"]], ["Equinix Ashburn"])  # tiny / unlocated IXs dropped
        self.assertEqual((d["ixps"][0]["lat"], d["ixps"][0]["lon"]), (39.0, -77.5))  # at its busiest facility
        self.assertEqual([f["name"] for f in d["facilities"]], ["Big DC", "Small DC"])
        self.assertEqual(d["facilities"][0]["url"], "https://www.peeringdb.com/fac/1")
        self.assertIn("TeleGeography", d["attribution"])

    def test_compact_empty(self):
        d = infra.compact({})
        self.assertEqual((d["cables"], d["ixps"], d["facilities"], d["landings"]), ([], [], [], []))

    def test_landing_links_are_approximate_and_near_the_route_ends(self):
        d = infra.compact(RAW)
        by = {x["id"]: x for x in d["landings"]}
        self.assertEqual(d["cable_info"][0], {"id": "test-atlantic", "name": "Test Atlantic"})
        self.assertEqual(by["shirley-ny"]["cables"], [0])   # the route starts at it
        self.assertEqual(by["cornwall"]["cables"], [0])     # and ends 3 km from this one
        self.assertEqual(by["far-away"]["cables"], [])      # nothing ends within MATCH_KM
        self.assertEqual(d["cables"][0]["ci"], 0)

    def test_payload_size_stays_small(self):
        raw = {"cables": RAW["cables"], "landings": {"features": [
            {"geometry": {"coordinates": [i % 360 - 180, (i % 150) - 75]}, "properties": {"id": f"lp-{i}", "name": f"Town {i}, Country"}}
            for i in range(1930)]}}
        n = len(json.dumps(infra.compact_cables(raw)["landings"]))
        self.assertLess(n, 1930 * 110)   # about 175 KB for the real 1930 landing points


class InfraSourceTest(unittest.TestCase):
    def test_fetch_builds_overlay(self):
        with mock.patch.object(infra, "_get", lambda url: RAW[next(k for k, u in infra.URLS.items() if u == url)]):
            raw = infra.fetch()
        self.assertEqual(sorted(raw), sorted(infra.URLS))
        self.assertEqual(len(infra.SOURCE.build(raw)["ixps"]), 1)
        self.assertEqual(len(infra.SOURCE_CABLES.build(raw)["cables"]), 2)

    def test_any_failed_part_fails_the_fetch(self):
        def flaky(url):
            if "peeringdb" in url:
                raise OSError("down")
            return RAW["cables"] if "cable-geo" in url else RAW["landings"]
        with mock.patch.object(infra, "_get", flaky):
            with self.assertRaisesRegex(ValueError, "fac"):
                infra.fetch()  # half an overlay is not cached for a week

    def test_sources_and_ttls(self):
        self.assertEqual(infra.SOURCE_CABLES.ttl, 365 * 86400)   # cables change rarely: yearly
        self.assertEqual(infra.SOURCE.ttl, refresh.DEFAULT_TTL)   # PeeringDB stays weekly
        self.assertEqual({s.name for s in infra.SOURCES}, {"cables", "infra"})

    def test_payload_before_and_after_load(self):
        self.assertEqual(infra.payload(None)["cables"], [])
        r = refresh.Refresher(None, infra.SOURCES, offline=True)
        self.assertFalse(infra.payload(r)["loading"])
        r.built["cables"] = infra.compact_cables(RAW)
        r.built["infra"] = infra.compact_peering(RAW)
        p = infra.payload(r)
        self.assertEqual((len(p["cables"]), len(p["ixps"]), len(p["landings"])), (2, 1, 2))   # the landing no cable end is near is left out
        self.assertEqual(p["partial"], [])
        self.assertIn("cables", p["fetched_at"])

    def test_payload_with_details_is_exact_and_cached(self):
        r = refresh.Refresher(None, [*infra.SOURCES, infra.details_source(None)], offline=True)
        r.built["cables"], r.built["infra"] = infra.compact_cables(RAW), infra.compact_peering(RAW)
        r.built["cable-details"] = infra.build_details({"cables": {"test-atlantic": DETAIL}})
        p = infra.payload(r)
        self.assertTrue(p["cable_info"][0]["exact"])
        self.assertIs(infra._merged["out"]["landings"], infra.payload(r) and infra._merged["out"]["landings"])
        self.assertEqual({x["id"]: x["cables"] for x in p["landings"]}, {"shirley-ny": [0], "far-away": [0]})   # cornwall has no cable: not served


DETAIL = {"len": 6605, "rfs": 2018, "planned": False, "owners": "A, B", "landings": ["shirley-ny", "far-away"]}


class DetailsTest(unittest.TestCase):
    def test_merge_replaces_guess_with_exact_list(self):
        base = infra.compact(RAW)
        out = infra.merge(base, {"test-atlantic": DETAIL, "unknown": DETAIL})
        self.assertEqual(out["cable_info"][0], {"id": "test-atlantic", "name": "Test Atlantic", "rfs": 2018, "len": 6605,
                                                "owners": "A, B", "planned": False, "exact": True})
        self.assertEqual([x["cables"] for x in out["landings"]], [[0], [], [0]])
        self.assertEqual(base["landings"][1]["cables"], [0])   # the input is not modified
        self.assertIs(infra.merge(base, {}), base)

    def test_length_parse(self):
        self.assertEqual(infra._length_km("6,605 km"), 6605)
        self.assertIsNone(infra._length_km(None))
        self.assertIsNone(infra._length_km("n/a"))

    def test_trim_keeps_only_what_the_panel_shows(self):
        t = infra._trim({"length": "1,000 km", "rfs_year": 2020, "is_planned": True, "owners": "x" * 500, "notes": "secret",
                         "landing_points": [{"id": "a"}, {"id": "b", "is_tbd": True}, "junk"]})
        self.assertEqual(t, {"len": 1000, "rfs": 2020, "planned": True, "owners": "x" * 160, "landings": ["a"]})


class FakeStore:
    def __init__(self):
        self.d = {}

    def get(self, kind, key, max_age):
        v = self.d.get((kind, key))
        return json.loads(json.dumps(v)) if v else None

    def put(self, kind, key, value):
        self.d[(kind, key)] = json.loads(json.dumps(value))


class CrawlTest(unittest.TestCase):
    def setUp(self):
        self.calls, self.sleeps = [], []
        self.pages = {f"c{i}": {"length": f"{i},000 km", "rfs_year": 2000 + i, "landing_points": [{"id": f"l{i}"}]} for i in range(5)}

    def get(self, url):
        self.calls.append(url)
        if url.endswith("cable/all.json"):
            return [{"id": k, "name": k} for k in self.pages]
        return self.pages[url.rsplit("/", 1)[1][:-5]]

    def run_crawl(self, store, chunk=2):
        return infra.crawl(store, get=self.get, sleep=self.sleeps.append, rng=random.Random(1), chunk=chunk)

    def test_chunks_resume_and_finish(self):
        st = FakeStore()
        for want in ("2/5", "4/5"):
            with self.assertRaises(refresh.Partial) as cm:
                self.run_crawl(st)
            self.assertIn(want, str(cm.exception))
            self.assertGreaterEqual(cm.exception.delay, infra.CRAWL_DELAY[0])
        raw = self.run_crawl(st)
        self.assertEqual(sorted(raw["cables"]), sorted(self.pages))
        self.assertEqual(raw["cables"]["c3"]["landings"], ["l3"])
        self.assertEqual(sum(u.endswith("all.json") for u in self.calls), 1)   # the id list is kept in the checkpoint
        self.assertEqual(len([u for u in self.calls if "/cable/c" in u]), 5)   # nothing fetched twice
        self.assertEqual(st.d[("cable-crawl", "progress")], {})                # finished: checkpoint cleared
        self.assertTrue(all(infra.CRAWL_PAUSE[0] <= s <= infra.CRAWL_PAUSE[1] for s in self.sleeps))   # never faster than 1/s

    def test_error_stops_and_keeps_progress(self):
        st = FakeStore()
        good = self.get

        def flaky(url):
            if url.endswith("c2.json"):
                raise urllib.error.HTTPError(url, 429, "slow down", {}, None)
            return good(url)
        self.get = flaky
        with self.assertRaisesRegex(ValueError, "cable details"):
            self.run_crawl(st, chunk=5)
        self.assertEqual(sorted(st.d[("cable-crawl", "progress")]["done"]), ["c0", "c1"])   # c0, c1 saved; stopped at the 429
        self.assertEqual(len([u for u in self.calls if "/cable/c" in u]), 2)                   # the 429 was the last request

    def test_scheduler_treats_partial_as_progress_not_failure(self):
        now = [1000.0]
        s = refresh.Source("x", lambda: (_ for _ in ()).throw(refresh.Partial("1/9", 600)), lambda r: r)
        r = refresh.Refresher(None, [s], clock=lambda: now[0], rng=random.Random(0))
        self.assertFalse(r.refresh(s))
        st = r.state["x"]
        self.assertEqual((st["fails"], st["error"], st["next"]), (0, "1/9", 1600.0))


class PeeringDBGateTest(unittest.TestCase):
    def setUp(self):
        lookups.PeeringDB.blocked_until = lookups.PeeringDB.last = 0.0

    tearDown = setUp

    def test_429_pauses_everything_and_key_from_env(self):
        seen = {}

        def fake(url, timeout, redact=None, headers=None, on_http_error=None):
            seen.update(url=url, headers=headers)
            err = mock.Mock(code=429, headers={"Retry-After": "120"})
            on_http_error(err)
            raise lookups.LookupError_("HTTP 429")
        with mock.patch.object(lookup_net, "_http_json", fake), mock.patch.dict("os.environ", {"PEERINGDB_API_KEY": "k"}), \
                mock.patch.object(lookups.PeeringDB, "SPACING", 0):
            with self.assertRaises(lookups.LookupError_):
                lookups.PeeringDB.get("ix")
            self.assertEqual(seen["url"], "https://www.peeringdb.com/api/ix")
            self.assertEqual(seen["headers"], {"Authorization": "Api-Key k"})
            seen.clear()
            with self.assertRaisesRegex(lookups.LookupError_, "rate-limited"):
                lookups.PeeringDB.get("fac")
            self.assertEqual(seen, {})  # no request sent while paused


if __name__ == "__main__":
    unittest.main()
