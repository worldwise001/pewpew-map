import io
import json
import os
import tempfile
import threading
import unittest
import urllib.request
from unittest import mock

from pewpew import lookups, probable, providers, refresh, server
from pewpew.geo import Geo
from pewpew.store import Store

FAC = [{"id": 1, "name": "Frankfurt DC", "city": "Frankfurt", "country": "DE", "latitude": 50.1, "longitude": 8.7}]
NETFAC = [{"local_asn": 16509, "fac_id": 1}]
PDB = {"ix": [{"id": 10, "name": "Example-IX", "city": "Frankfurt", "country": "DE"}], "ixlan": [{"id": 100, "ix_id": 10}],
       "ixpfx": [{"ixlan_id": 100, "prefix": "192.0.2.0/25"}], "netixlan": [{"asn": 64500, "ix_id": 10, "ipaddr4": "192.0.2.5", "ipaddr6": None}]}
AWS = {"prefixes": [{"ip_prefix": "198.51.100.0/24", "service": "EC2", "region": "eu-central-1"},
                    {"ip_prefix": "100.64.0.0/24", "service": "EC2", "region": "eu-central-1"}]}   # 100.64/10 is "remote" to pewpew


def loaded():
    r = refresh.Refresher(None, [providers.SOURCE, *probable.SOURCES], offline=False)
    r.built[providers.SOURCE.name] = providers.build({"netfac": NETFAC, "fac": FAC})
    r.built[probable.EXCHANGES.name] = probable.build_exchanges(PDB)
    r.built[probable.CLOUD.name] = probable.build_cloud({"aws": AWS})
    return r


class SourcesTest(unittest.TestCase):
    def test_exchange_fetch_uses_the_shared_gate_and_builds(self):
        calls = []

        def pdb(path, timeout=30):
            calls.append(path)
            return {"data": PDB[path.split("?")[0]]}
        with mock.patch.object(lookups.PeeringDB, "get", side_effect=pdb):
            raw = probable.fetch_exchanges()
        self.assertEqual(len(calls), 4)
        self.assertEqual(probable.build_exchanges(raw).at("192.0.2.9").name, "Example-IX")

    def test_empty_exchange_answer_is_a_failure(self):
        with mock.patch.object(lookups.PeeringDB, "get", return_value={"data": []}):
            with self.assertRaises(ValueError):
                probable.fetch_exchanges()

    def test_cloud_fetch_and_build(self):
        def urlopen(req, timeout=0):
            u = req.full_url
            if "amazonaws" in u:
                body = json.dumps(AWS)
            elif u.endswith(".json"):
                body = json.dumps({"prefixes": []})
            else:
                body = "192.0.2.0/24,DE,DE-HE,Frankfurt,\n"
            r = io.BytesIO(body.encode())
            r.__enter__ = lambda s=r: s
            r.__exit__ = lambda *a: None
            return r
        with mock.patch.object(urllib.request, "urlopen", urlopen):
            raw = probable.fetch_cloud()
        built = probable.build_cloud(raw)
        self.assertEqual(sorted(raw), sorted(probable.CLOUD_URLS))
        self.assertEqual([c.lookup("198.51.100.1")["region"] for c in built if c.lookup("198.51.100.1")], ["eu-central-1"])

    def test_cloud_fetch_failure_raises(self):
        with mock.patch.object(urllib.request, "urlopen", side_effect=OSError("down")):
            with self.assertRaisesRegex(ValueError, "aws"):
                probable.fetch_cloud()

    def test_sources_use_the_default_week(self):
        for s in probable.SOURCES:
            self.assertEqual(s.ttl, refresh.DEFAULT_TTL)


class DescribeTest(unittest.TestCase):
    def test_bundle_with_nothing_loaded(self):
        r = refresh.Refresher(None, [providers.SOURCE, *probable.SOURCES])
        b = probable.bundle(r)
        self.assertEqual((b.facilities, b.exchanges, b.cloud), (None, None, ()))
        self.assertEqual(probable.bundle(None).cloud, ())

    def test_host(self):
        host = {"ip": "198.51.100.5", "kind": "remote", "asn": {"asn": 16509, "name": "AMAZON-02"}, "names": ["x.example.net"], "hostname": "",
                "geo": {"lat": 50.11, "lon": 8.68, "radius": 20, "city": "Frankfurt", "cc": "DE"}}
        f = probable.describe_host(host, loaded())
        self.assertEqual(f["provider"]["value"], "Amazon Web Services")
        self.assertEqual(f["cloud"]["value"]["region"], "eu-central-1")
        self.assertEqual(f["datacenter"]["value"][0]["name"], "Frankfurt DC")
        self.assertIsNone(probable.describe_host({"ip": "192.168.1.5", "kind": "lan"}, loaded()))
        self.assertIsNone(probable.describe_host(None, loaded()))

    def test_host_without_data_still_names_the_provider_from_the_asn(self):
        f = probable.describe_host({"ip": "192.0.2.200", "kind": "remote", "asn": {"asn": 13335, "name": ""}}, None)
        self.assertEqual(f["provider"]["value"], "Cloudflare")
        self.assertNotIn("datacenter", f)

    def test_exchange_host(self):
        f = probable.describe_host({"ip": "192.0.2.5", "kind": "remote", "asn": {"asn": 64500, "name": ""}}, loaded())
        self.assertEqual(f["exchange"]["value"]["name"], "Example-IX")

    def test_hops_routes_and_trace_get_a_provider_and_nothing_else(self):
        hops = [{"ip": "198.51.100.5", "asn": 16509, "as_name": "AMAZON-02", "name": ""}, {"ip": "10.0.0.1", "private": True},
                {"ip": "203.0.113.9", "asn": 64999, "name": "a.example.net"}, {"ip": "", "name": ""}]
        probable.annotate_hops(hops, loaded())
        self.assertEqual(hops[0]["provider"], {"value": "Amazon Web Services", "confidence": "high"})
        self.assertNotIn("provider", hops[1])
        self.assertNotIn("provider", hops[2])
        self.assertEqual(set(hops[0]), {"ip", "asn", "as_name", "name", "provider"})
        routes = {"192.0.2.1": {"path": [[0, 0]], "hops": [[{"ip": "198.51.100.5", "asn": 14618}]]}}
        probable.annotate_routes(routes, None)
        self.assertEqual(routes["192.0.2.1"]["hops"][0][0]["provider"]["value"], "Amazon Web Services")
        t = probable.annotate_trace({"hops": [{"ip": "198.51.100.5", "asn": 16509}]}, None)
        self.assertIn("provider", t["hops"][0])
        self.assertEqual(probable.annotate_trace({"status": "none"}, None), {"status": "none"})


class EndpointTest(unittest.TestCase):
    def test_api_host_carries_probable(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        store = Store(os.path.join(tmp.name, "p.sqlite"))
        state = server.State(Geo(None, None), store, {"192.168.1.10"}, "192.168.1.1", {"udp": set(), "tcp_self": set()})
        state.ingest({"ts": 1e9, "len": 100, "src": "192.168.1.10", "dst": "100.64.0.5", "smac": "", "vendor": "", "proto": "TLSv1.3", "info": "",
                      "sport": 50000, "dport": 443, "sni": "", "dhcp_name": "", "answers": (), "qname": "", "tr": "tcp"})

        class H(server.Handler):
            pass
        H.state, H.lookups, H.auth, H.allowed_hosts = state, lookups.Lookups(Geo(None, None), store, offline=True, shodan=False), None, None
        H.info = {"source": "test", "mode": "test", "retention": 86400, "exporters": {}}
        H.refresher = loaded()
        httpd = server.QuietServer(("127.0.0.1", 0), H)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        base = f"http://127.0.0.1:{httpd.server_address[1]}"
        with urllib.request.urlopen(base + "/api/host?ip=100.64.0.5", timeout=5) as r:
            body = json.loads(r.read())
        self.assertEqual(body["probable"]["cloud"]["value"]["region"], "eu-central-1")
        with urllib.request.urlopen(base + "/api/host?ip=192.168.1.10", timeout=5) as r:
            self.assertIsNone(json.loads(r.read())["probable"])
        H.refresher = None   # --offline / --demo
        with urllib.request.urlopen(base + "/api/host?ip=100.64.0.5", timeout=5) as r:
            self.assertIsInstance(json.loads(r.read())["probable"], dict)


if __name__ == "__main__":
    unittest.main()
