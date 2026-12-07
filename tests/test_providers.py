import json
import os
import tempfile
import unittest
import urllib.request
from unittest import mock

from pewpew import server
from pewpew import state as state_mod
from pewpew.api import web
from pewpew.geoip.geo import Geo
from pewpew.lookup import lookups
from pewpew.reference import providers, refresh
from pewpew.store import Store

NETFAC = [
    {"local_asn": 16509, "fac_id": 2}, {"local_asn": 16509, "fac_id": 1}, {"local_asn": 16509, "fac_id": 1},
    {"local_asn": 13335, "fac_id": 1}, {"local_asn": 13335, "fac_id": 3},   # 3 has no coordinates
    {"local_asn": 99999, "fac_id": 1},                                     # not a curated provider
]
FAC = [
    {"id": 1, "name": "Zeta DC", "city": "Ashburn", "country": "US", "latitude": 39.04321, "longitude": -77.48765},
    {"id": 2, "name": "Alpha DC", "city": "Dublin", "country": "IE", "latitude": 53.3, "longitude": -6.2},
    {"id": 3, "name": "Nowhere", "latitude": None, "longitude": None},
]


class CompactTest(unittest.TestCase):
    def test_compact(self):
        d = providers.compact(NETFAC, FAC)
        self.assertEqual(sorted(d), ["13335", "16509"])
        self.assertEqual(d["16509"]["name"], "Amazon (AWS)")
        fs = d["16509"]["facilities"]
        self.assertEqual([f["name"] for f in fs], ["Alpha DC", "Zeta DC"])  # sorted, deduped
        self.assertEqual(fs[1], {"name": "Zeta DC", "city": "Ashburn", "cc": "US", "lat": 39.043, "lon": -77.488,
                                 "url": "https://www.peeringdb.com/fac/1"})
        self.assertEqual(len(d["13335"]["facilities"]), 1)  # the unlocated facility is dropped

    def test_compact_empty(self):
        self.assertEqual(providers.compact([], []), {})
        self.assertEqual(providers.compact([{"local_asn": 16509, "fac_id": 9}], FAC), {})

    def test_curated_list_is_sane(self):
        for asn, name in providers.PROVIDERS.items():
            self.assertIsInstance(asn, int)
            self.assertTrue(name)


def fake_pdb(path, timeout=30):
    return {"data": NETFAC} if path.startswith("netfac?") else {"data": FAC}


class Clock:
    t = 1e6

    def __call__(self):
        return self.t


class FakeStore:
    def __init__(self, rows=None):
        self.rows, self.put_args = rows or {}, None

    def get(self, kind, key, ttl):
        r = self.rows.get((kind, key))
        return {**r, "_fetched": Clock.t} if r else None

    def put(self, kind, key, value):
        self.put_args = (kind, key, value)
        self.rows[(kind, key)] = value


def refresher(store=None, offline=False):
    return refresh.Refresher(store or FakeStore(), [providers.SOURCE], clock=Clock(), sleep=lambda s: None, offline=offline,
                             rng=type("R", (), {"uniform": staticmethod(lambda a, b: a)})())


class SourceTest(unittest.TestCase):
    def test_source_registration(self):
        self.assertEqual((providers.SOURCE.name, providers.SOURCE.ttl), ("peeringdb-providers", refresh.DEFAULT_TTL))
        self.assertEqual(refresh.DEFAULT_TTL, 7 * 86400)

    def test_fetch_build_and_store_raw(self):
        r = refresher()
        with mock.patch.object(lookups.PeeringDB, "get", side_effect=fake_pdb) as g:
            r.tick()
        built = r.get("peeringdb-providers")
        self.assertEqual(len(built["providers"]["16509"]["facilities"]), 2)
        self.assertEqual(built["facilities"].by_asn(16509)[0].name, "Alpha DC")  # the pewpath dataset, ready for Phase 2
        kind, key, value = r.store.put_args
        self.assertEqual((kind, key), ("source", "peeringdb-providers:v1"))
        self.assertEqual(sorted(value["raw"]), ["fac", "netfac"])  # raw rows kept, so a pewpath upgrade can reinterpret
        self.assertIn("local_asn__in=", g.call_args_list[0].args[0])
        self.assertIn("id__in=1,2,3", g.call_args_list[1].args[0])

    def test_fresh_cache_skips_network(self):
        store = FakeStore({("source", "peeringdb-providers:v1"): {"raw": {"netfac": NETFAC, "fac": FAC}}})
        with mock.patch.object(lookups.PeeringDB, "get", side_effect=AssertionError("network")):
            r = refresher(store)
            r.tick()
        self.assertIn("16509", providers.payload(r)["providers"])
        self.assertIn("PeeringDB", providers.payload(r)["attribution"])

    def test_fac_requests_are_chunked(self):
        rows = [{"local_asn": 16509, "fac_id": i} for i in range(1, 1101)]
        calls = []

        def pdb(path, timeout=30):
            calls.append(path)
            return {"data": rows} if path.startswith("netfac") else {"data": [FAC[0]]}
        with mock.patch.object(lookups.PeeringDB, "get", side_effect=pdb):
            providers.fetch()
        self.assertEqual(len(calls), 1 + 3)

    def test_errors_and_empty_answers_are_failures(self):
        for side in ({"side_effect": lookups.LookupError_("rate-limited")}, {"return_value": {"data": []}}):
            store = FakeStore()
            r = refresher(store)
            with mock.patch.object(lookups.PeeringDB, "get", **side):
                r.tick()
            self.assertIsNone(store.put_args)
            self.assertFalse(r.status()[0]["ok"])
            p = providers.payload(r)
            self.assertEqual((p["providers"], p["loading"]), ({}, True))
            self.assertTrue(p["errors"])

    def test_offline_payload(self):
        p = providers.payload(refresher(offline=True))
        self.assertEqual((p["providers"], p["loading"]), ({}, False))
        self.assertEqual(providers.payload(None)["providers"], {})

    def test_compact_empty_and_curated_list(self):
        self.assertEqual(providers.compact([], []), {})
        self.assertEqual(providers.compact([{"local_asn": 16509, "fac_id": 9}], FAC), {})
        for asn, name in providers.PROVIDERS.items():
            self.assertIsInstance(asn, int)
            self.assertTrue(name)


class EndpointTest(unittest.TestCase):
    def test_api_providers(self):
        import threading
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        store = Store(os.path.join(tmp.name, "p.sqlite"))
        state = state_mod.State(Geo(None, None), store, set(), "192.168.1.1", {"udp": set(), "tcp_self": set()})

        class H(server.Handler):
            pass
        H.state, H.lookups, H.auth, H.allowed_hosts = state, lookups.Lookups(Geo(None, None), store, offline=True, shodan=False), None, None
        H.info = {"source": "test", "mode": "test", "retention": 86400}
        H.refresher = refresher(FakeStore({("source", "peeringdb-providers:v1"): {"raw": {"netfac": NETFAC, "fac": FAC}}}))
        H.refresher.tick()
        httpd = web.QuietServer(("127.0.0.1", 0), H)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        base = f"http://127.0.0.1:{httpd.server_address[1]}"
        with urllib.request.urlopen(base + "/api/providers", timeout=5) as r:
            body = json.loads(r.read())
        self.assertEqual(body["providers"]["16509"]["name"], "Amazon (AWS)")
        with urllib.request.urlopen(base + "/api/info", timeout=5) as r:
            src = json.loads(r.read())["sources"]
        self.assertEqual([x["name"] for x in src], ["peeringdb-providers"])
        self.assertTrue(src[0]["ok"])
        self.assertIn("PeeringDB", body["attribution"])
        H.refresher = None  # --offline / --demo: no worker, still a valid empty answer
        with urllib.request.urlopen(base + "/api/providers", timeout=5) as r:
            self.assertEqual(json.loads(r.read())["providers"], {})


if __name__ == "__main__":
    unittest.main()
