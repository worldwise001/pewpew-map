import unittest
from unittest import mock

from pewpew import infra, lookups

RAW = {
    "cables": {"features": [
        {"geometry": {"type": "MultiLineString", "coordinates": [[[-70.123, 41.0], [-70.123, 41.0], [-5.0, 50.0]], [[1, 1]]]},
         "properties": {"name": "Test Atlantic", "color": "#ff0000"}},
        {"geometry": {"type": "LineString", "coordinates": [[0, 0], [1, 1]]}, "properties": {"name": "Short"}},
        {"geometry": {}, "properties": {"name": "Empty"}},
    ]},
    "landings": {"features": [{"geometry": {"coordinates": [-70.1234, 41.5678]}, "properties": {"name": "Shirley, NY"}}]},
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
        self.assertEqual(atl["lines"], [[[-70.12, 41.0], [-5.0, 50.0]]])  # rounded, deduped, 1-point line dropped
        self.assertEqual(d["cables"][1]["color"], "#38bdf8")
        self.assertEqual(d["landings"], [[-70.12, 41.57, "Shirley, NY"]])
        self.assertEqual([x["name"] for x in d["ixps"]], ["Equinix Ashburn"])  # tiny / unlocated IXs dropped
        self.assertEqual((d["ixps"][0]["lat"], d["ixps"][0]["lon"]), (39.0, -77.5))  # at its busiest facility
        self.assertEqual([f["name"] for f in d["facilities"]], ["Big DC", "Small DC"])
        self.assertEqual(d["facilities"][0]["url"], "https://www.peeringdb.com/fac/1")
        self.assertIn("TeleGeography", d["attribution"])

    def test_compact_empty(self):
        d = infra.compact({})
        self.assertEqual((d["cables"], d["ixps"], d["facilities"]), ([], [], []))


class FakeStore:
    def __init__(self, cached=None):
        self.cached, self.put_args = cached, None

    def get(self, kind, key, ttl):
        return self.cached

    def put(self, kind, key, value):
        self.put_args = (kind, key, value)


class InfraTest(unittest.TestCase):
    def test_offline(self):
        i = infra.Infra(offline=True)
        self.assertIsNone(i.load())
        g = i.get()
        self.assertFalse(g["loading"])
        self.assertEqual(g["cables"], [])

    def test_cached(self):
        i = infra.Infra(FakeStore({"cables": [1], "ixps": [], "facilities": [], "landings": []}))
        i.load()
        self.assertEqual(i.get()["cables"], [1])

    def test_fetch_and_store(self):
        store = FakeStore()
        orig = infra._get
        infra._get = lambda url: RAW[next(k for k, u in infra.URLS.items() if u == url)]
        try:
            d = infra.Infra(store).load()
        finally:
            infra._get = orig
        self.assertEqual(len(d["ixps"]), 1)
        self.assertEqual(store.put_args[0], "infra")

    def test_fetch_errors_not_cached(self):
        store = FakeStore()
        orig = infra._get

        def flaky(url):
            if "peeringdb" in url:
                raise OSError("down")
            return RAW["cables"] if "cable-geo" in url else RAW["landings"]
        infra._get = flaky
        try:
            i = infra.Infra(store)
            d = i.load()
        finally:
            infra._get = orig
        self.assertEqual(len(d["cables"]), 2)
        self.assertIsNone(store.put_args)  # partial data isn't cached for a week
        self.assertIn("fac", i.errors)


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
        with mock.patch.object(lookups, "_http_json", fake), mock.patch.dict("os.environ", {"PEERINGDB_API_KEY": "k"}), \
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
