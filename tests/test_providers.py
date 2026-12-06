import json
import os
import tempfile
import unittest
import urllib.request
from unittest import mock

from pewpew import lookups, providers, server
from pewpew.geo import Geo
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


class FakeStore:
    def __init__(self, cached=None):
        self.cached, self.put_args, self.get_args = cached, None, None

    def get(self, kind, key, ttl):
        self.get_args = (kind, key, ttl)
        return self.cached

    def put(self, kind, key, value):
        self.put_args = (kind, key, value)


def fake_pdb(path, timeout=30):
    if path.startswith("netfac?"):
        return {"data": NETFAC}
    return {"data": FAC}


class ProvidersTest(unittest.TestCase):
    def test_offline_never_fetches(self):
        with mock.patch.object(lookups.PeeringDB, "get", side_effect=AssertionError("network")):
            p = providers.Providers(FakeStore(), offline=True)
            self.assertIsNone(p.load())
            g = p.get()
        self.assertEqual(g["providers"], {})
        self.assertFalse(g["loading"])

    def test_fresh_cache_skips_network_and_ttl_is_long(self):
        store = FakeStore({"16509": {"name": "x", "facilities": []}})
        with mock.patch.object(lookups.PeeringDB, "get", side_effect=AssertionError("network")):
            p = providers.Providers(store)
            p.load()
        self.assertEqual(store.get_args, ("providers", "v1", providers.TTL))
        self.assertGreaterEqual(providers.TTL, 14 * 86400)
        self.assertIn("16509", p.get()["providers"])
        self.assertIn("PeeringDB", p.get()["attribution"])

    def test_fetch_and_store(self):
        store = FakeStore()
        with mock.patch.object(lookups.PeeringDB, "get", side_effect=fake_pdb) as g:
            d = providers.Providers(store).load()
        self.assertEqual(len(d["16509"]["facilities"]), 2)
        self.assertEqual(store.put_args[:2], ("providers", "v1"))
        self.assertIn("local_asn__in=", g.call_args_list[0].args[0])
        self.assertIn("id__in=1,2,3", g.call_args_list[1].args[0])

    def test_fac_requests_are_chunked(self):
        rows = [{"local_asn": 16509, "fac_id": i} for i in range(1, 1101)]
        calls = []

        def pdb(path, timeout=30):
            calls.append(path)
            return {"data": rows} if path.startswith("netfac") else {"data": []}
        with mock.patch.object(lookups.PeeringDB, "get", side_effect=pdb):
            providers.fetch()
        self.assertEqual(len(calls), 1 + 3)

    def test_errors_not_cached_and_reported(self):
        store = FakeStore()
        p = providers.Providers(store)
        with mock.patch.object(lookups.PeeringDB, "get", side_effect=lookups.LookupError_("rate-limited")):
            self.assertIsNone(p.load())
        self.assertIsNone(store.put_args)
        self.assertIn("peeringdb", p.errors)
        g = p.get()
        self.assertTrue(g["loading"])
        self.assertEqual(g["providers"], {})

    def test_empty_answer_not_cached(self):
        store = FakeStore()
        with mock.patch.object(lookups.PeeringDB, "get", return_value={"data": []}):
            self.assertIsNone(providers.Providers(store).load())
        self.assertIsNone(store.put_args)

    def test_run_retries_slowly_after_failure(self):
        p = providers.Providers(FakeStore())
        sleeps = []

        def sleep(s):
            sleeps.append(s)
            raise KeyboardInterrupt
        with mock.patch.object(lookups.PeeringDB, "get", side_effect=OSError("down")), \
                mock.patch.object(providers.time, "sleep", sleep):
            with self.assertRaises(KeyboardInterrupt):
                p.run(every=10, retry=99)
        self.assertEqual(sleeps, [99])  # waits out the retry interval; no tight loop


class EndpointTest(unittest.TestCase):
    def test_api_providers(self):
        import threading
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        store = Store(os.path.join(tmp.name, "p.sqlite"))
        state = server.State(Geo(None, None), store, set(), "192.168.1.1", {"udp": set(), "tcp_self": set()})

        class H(server.Handler):
            pass
        H.state, H.lookups, H.auth, H.allowed_hosts = state, lookups.Lookups(Geo(None, None), store, offline=True, shodan=False), None, None
        H.info = {"source": "test", "mode": "test", "retention": 86400, "exporters": {}}
        H.providers = providers.Providers(FakeStore({"16509": {"name": "Amazon (AWS)", "facilities": []}}))
        H.providers.load()
        httpd = server.QuietServer(("127.0.0.1", 0), H)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        base = f"http://127.0.0.1:{httpd.server_address[1]}"
        with urllib.request.urlopen(base + "/api/providers", timeout=5) as r:
            body = json.loads(r.read())
        self.assertEqual(body["providers"]["16509"]["name"], "Amazon (AWS)")
        self.assertIn("PeeringDB", body["attribution"])
        H.providers = None  # --offline / --demo: no worker, still a valid empty answer
        with urllib.request.urlopen(base + "/api/providers", timeout=5) as r:
            self.assertEqual(json.loads(r.read())["providers"], {})


if __name__ == "__main__":
    unittest.main()
