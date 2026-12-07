import os
import tempfile
import time
import unittest

import pewpath

from pewpew import state
from pewpew.api import places as api_places
from pewpew.geoip.geo import Geo
from pewpew.lookup import suggest
from pewpew.lookup.lookups import Lookups
from pewpew.store import Store


def hop(ip, name, asn=64500, as_name="EXAMPLE-NET Example Networks", weight=1000, path="a", geo=None):
    return {"ip": ip, "name": name, "asn": asn, "as_name": as_name, "weight": weight, "path": path,
            "evidence": {"geo": geo if geo is not None else {"cc": "US"}, "asn": asn, "name": name}}


def host(ip, asn, nbytes, first=1e9, name="N"):
    return {"ip": ip, "asn": asn, "as_name": name, "bytes": nbytes, "first": first}


class NameTest(unittest.TestCase):
    def test_local_and_own_names_are_dropped(self):
        for n in ("nas.local", "printer.lan", "host.home.arpa", "localhost", "not a name", "", "a.b"):
            self.assertEqual(suggest.public_name(n, "8.8.8.9"), "", n)
        self.assertEqual(suggest.public_name("9-9-9-5.example.net", "8.8.8.9", own={"9.9.9.5"}), "")

    def test_digits_of_the_peers_own_address_are_masked(self):
        self.assertEqual(suggest.public_name("8-8-8-9.dyn.Example.NET.", "8.8.8.9"), "n-n-n-n.dyn.example.net")

    def test_pattern(self):
        self.assertEqual(suggest.pattern_of("ae1.cr2.fra1.example.net"), "*.example.net")
        self.assertEqual(suggest.pattern_of("gw.example.co.uk"), "*.example.co.uk")
        self.assertEqual(suggest.pattern_of("example.net"), "")


class TokenTest(unittest.TestCase):
    def test_site_looking_names(self):
        self.assertEqual(suggest.site_tokens("ae1.cr2.fra1.example.net"), [])   # an airport code pewpath knows
        self.assertEqual(suggest.site_tokens("gw.usnyc3-vip.example.net"), ["usnyc3"])
        self.assertEqual(suggest.site_tokens("ashburnxx.example.net"), ["ashburnxx"])
        self.assertEqual(suggest.site_tokens("r1.site-12.example.net"), ["site-12"])
        self.assertEqual(suggest.site_tokens("gw.zzq9.example.co.uk"), ["zzq9"])

    def test_ordinary_names_have_no_token(self):
        for n in ("xe-0-1.br1.example.net", "core-ge0.example.net", "ae12.cr3.example.net", "mail.example.net",
                  "static.example.net", "host-3.example.net", "frankfurt.example.net"):
            self.assertEqual(suggest.site_tokens(n), [], n)

    def test_registered_domain_is_not_a_token(self):
        self.assertEqual(suggest.site_tokens("gw.zzq9.example.net"), ["zzq9"])
        self.assertEqual(suggest.site_tokens("router.abc12.net"), [])


class ThresholdTest(unittest.TestCase):
    def test_buckets_are_coarse(self):
        self.assertEqual([suggest.share_bucket(x) for x in (0.5, 0.07, 0.03, 0.015, 0.005, 0.0001)],
                         ["10%+", "5-10%", "2-5%", "1-2%", "0.1-1%", ""])

    def test_entity_threshold(self):
        self.assertTrue(suggest.entity_wanted(0.02, 1))
        self.assertTrue(suggest.entity_wanted(0.0, 10))
        self.assertFalse(suggest.entity_wanted(0.019, 9))


class NameItemsTest(unittest.TestCase):
    def test_only_unresolved_site_looking_names_ranked_by_traffic(self):
        hops = [hop("8.8.8.1", "ashburnxx.example.net", weight=10, path="a"),
                hop("8.8.8.2", "r1.site-12.example.org", weight=500, path="b"),
                hop("8.8.8.3", "xe-0-1.br1.example.net", weight=9999),              # ordinary name
                hop("8.8.8.4", "cr1.sttlwa01.example.net", weight=9999),            # a code pewpath knows
                hop("8.8.8.5", "", weight=9999),                                    # no name
                hop("8.8.8.1", "ashburnxx.example.net", weight=10, path="c")]
        out = suggest.name_items(hops)
        self.assertEqual([(e["name"], e["weight"], len(e["paths"])) for e in out],
                         [("r1.site-12.example.org", 500, 1), ("ashburnxx.example.net", 20, 2)])

    def test_private_own_local_and_residential_style_names_are_skipped(self):
        hops = [hop("192.168.1.5", "r1.site-12.example.net"), hop("8.8.8.9", "r1.site-12.example.net"),
                hop("8.8.4.4", "nas.site-1.local"), hop("8.8.8.6", "8-8-8-6.site-1.example.net")]
        out = suggest.name_items(hops, own={"8.8.8.9"})
        self.assertEqual(out, [])

    def test_capped(self):
        hops = [hop("8.8.8.%d" % i, "gw.site-%d.example.net" % i) for i in range(1, 60)]
        self.assertEqual(len(suggest.name_items(hops, limit=suggest.MAX_NAMES)), suggest.MAX_NAMES)


class EntityItemsTest(unittest.TestCase):
    def test_large_unknown_networks_only(self):
        hosts = [host("8.8.8.1", 64500, 800), host("8.8.8.2", 64500, 100),           # 90% of traffic, unknown
                 host("8.8.4.4", 64501, 10),                                          # small
                 host("9.9.9.1", 64502, 10, name="SMALL")]
        hosts += [host("1.1.1.%d" % i, 64503, 0) for i in range(1, 11)]               # many hosts, no traffic
        out = suggest.entity_items(hosts, 1000, now=1e9 + 3 * 86400)
        self.assertEqual([(e["asn"], e["size"], e["hosts"], e["seen_days"]) for e in out],
                         [(64500, "10%+", 2, 3), (64503, "", 10, 3)])

    def test_networks_pewpath_knows_are_left_out(self):
        h = pewpath.hints.Hints()
        h.provider_asns[64500] = "Example Cloud"
        out = suggest.entity_items([host("8.8.8.1", 64500, 900), host("8.8.4.4", 64501, 100)], 1000, hints=h)
        self.assertEqual([e["asn"] for e in out], [64501])


class BuildTest(unittest.TestCase):
    def test_shape_and_no_addresses(self):
        data = {"total": 1000.0, "hosts": [host("8.8.8.1", 64500, 900)],
                "hops": [hop("8.8.4.4", "ashburnxx.example.net", weight=500)]}
        out = suggest.build(data)
        self.assertEqual(set(out), {"names", "entities"})
        n, e = out["names"][0], out["entities"][0]
        self.assertEqual((n["kind"], n["size"], n["tokens"]), ("name", "10%+", ["ashburnxx"]))
        self.assertEqual((e["kind"], e["asn"], e["size"]), ("entity", 64500, "10%+"))
        text = repr(out)
        for ip in ("8.8.8.1", "8.8.4.4"):
            self.assertNotIn(ip, text)
        self.assertNotIn("share", repr(n))
        self.assertNotIn("bytes", text)


class GatherTest(unittest.TestCase):
    def test_gather_reads_hosts_and_saved_traces_and_builds_names(self):
        with tempfile.TemporaryDirectory() as d:
            store = Store(os.path.join(d, "s.sqlite"))
            geo = Geo(None, None)
            st = state.State(geo, store, {"192.168.1.10"}, "192.168.1.1", {"udp": set(), "tcp_self": set()})
            st.ingest({"ts": 1e9, "len": 100, "src": "192.168.1.10", "dst": "93.184.216.34", "smac": "", "vendor": "",
                       "proto": "TLSv1.3", "info": "", "sport": 50000, "dport": 443, "sni": "", "dhcp_name": "",
                       "answers": (), "qname": "", "tr": "tcp"})
            hops = [{"ttl": 1, "ip": "192.168.1.1", "private": True, "name": "gw.lan", "geo": None, "rtt": 1.0},
                    {"ttl": 2, "ip": "8.8.8.77", "private": False, "name": "ashburnxx.example.net", "asn": 64500,
                     "as_name": "EXAMPLE-NET", "geo": {"cc": "US"}, "rtt": 9.0}]
            store.save_trace({"ip": "93.184.216.34", "started": time.time(), "finished": time.time(), "status": "done", "hops": hops})
            lk = Lookups(geo, store, offline=True, shodan=False)
            data = suggest.gather(st, lk, api_places.place_evidence)
            self.assertEqual([h["ip"] for h in data["hosts"]], ["93.184.216.34"])   # not the LAN host
            self.assertEqual([h["ip"] for h in data["hops"]], ["8.8.8.77"])         # not the private hop
            self.assertEqual(data["hops"][0]["weight"], data["total"])
            self.assertEqual([n["name"] for n in suggest.build(data)["names"]], ["ashburnxx.example.net"])
