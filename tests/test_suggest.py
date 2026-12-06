import json
import os
import tempfile
import time
import unittest

from pewpew import server, suggest
from pewpew.geo import Geo
from pewpew.lookups import Lookups
from pewpew.store import Store


def cand(ip, name="", asn=64500, as_name="EXAMPLE-NET Example Networks", geo=None):
    geo = geo if geo is not None else {"cc": "US"}
    return {"ip": ip, "name": name, "asn": asn, "as_name": as_name, "evidence": {"geo": geo, "asn": asn, "name": name or None}}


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


class BuildTest(unittest.TestCase):
    def test_groups_by_network_and_pattern_ranked_by_count(self):
        cs = [cand("8.8.8.%d" % i, "r%d.core.example.net" % i) for i in range(1, 4)]
        cs += [cand("9.9.9.1", "x.other.example.org", 64501, "OTHER-NET")]
        out = suggest.build(cs)
        self.assertEqual([(g["asn"], g["pattern"], g["count"]) for g in out],
                         [(64500, "*.example.net", 3), (64501, "*.example.org", 1)])
        self.assertEqual(out[0]["samples"], ["r1.core.example.net", "r2.core.example.net", "r3.core.example.net"])
        self.assertIn("not placed (country only)", out[0]["reasons"])

    def test_placed_hosts_are_not_suggestions(self):
        geo = {"cc": "DE", "lat": 50.11, "lon": 8.68, "radius": 20, "city": "Frankfurt"}
        out = suggest.build([cand("8.8.8.9", "ae1.cr2.fra1.example.net", geo=geo)])
        self.assertFalse([g for g in out if "not placed (country only)" in g["reasons"]])

    def test_private_own_and_duplicate_addresses_are_skipped(self):
        cs = [cand("192.168.1.5", "nas.example.net"), cand("10.0.0.1"), cand("127.0.0.1"), cand("fe80::1"),
              cand("8.8.8.50", "me.example.net"), cand("not-an-ip"), cand("8.8.8.9", "a.example.net"),
              cand("8.8.8.9", "a.example.net")]
        out = suggest.build(cs, own={"8.8.8.50"})
        self.assertEqual([(g["count"], g["samples"]) for g in out], [(1, ["a.example.net"])])

    def test_a_named_record_beats_an_unnamed_one_and_nameless_unknowns_are_dropped(self):
        out = suggest.build([cand("8.8.8.9", ""), cand("8.8.8.9", "a.example.net"), cand("8.8.4.4", "", 0, "")])
        self.assertEqual([(g["pattern"], g["count"]) for g in out], [("*.example.net", 1)])

    def test_capped(self):
        cs = [cand("8.8.8.%d" % i, asn=64600 + i, as_name="N%d" % i) for i in range(1, 80)]
        self.assertEqual(len(suggest.build(cs, limit=suggest.MAX_GROUPS)), suggest.MAX_GROUPS)

    def test_nothing_private_in_the_output(self):
        out = json.dumps(suggest.build([cand("8.8.8.9", "8-8-8-9.dyn.example.net")]))
        self.assertNotIn("8.8.8.9", out)
        self.assertNotIn("8-8-8-9", out)
        self.assertEqual(set(suggest.build([cand("8.8.8.9")])[0]), {"asn", "network", "pattern", "count", "samples", "reasons"})


class GatherTest(unittest.TestCase):
    def test_gather_reads_hosts_and_saved_traces(self):
        with tempfile.TemporaryDirectory() as d:
            store = Store(os.path.join(d, "s.sqlite"))
            geo = Geo(None, None)
            st = server.State(geo, store, {"192.168.1.10"}, "192.168.1.1", {"udp": set(), "tcp_self": set()})
            st.ingest({"ts": 1e9, "len": 100, "src": "192.168.1.10", "dst": "93.184.216.34", "smac": "", "vendor": "",
                       "proto": "TLSv1.3", "info": "", "sport": 50000, "dport": 443, "sni": "", "dhcp_name": "",
                       "answers": (), "qname": "", "tr": "tcp"})
            hops = [{"ttl": 1, "ip": "192.168.1.1", "private": True, "name": "gw.lan", "geo": None, "rtt": 1.0},
                    {"ttl": 2, "ip": "8.8.8.77", "private": False, "name": "core1.example.net", "asn": 64500,
                     "as_name": "EXAMPLE-NET", "geo": {"cc": "US"}, "rtt": 9.0}]
            store.save_trace({"ip": "93.184.216.34", "started": time.time(), "finished": time.time(), "status": "done", "hops": hops})
            lk = Lookups(geo, store, offline=True, shodan=False)
            ips = {c["ip"] for c in suggest.gather(st, lk, server.place_evidence)}
            self.assertEqual(ips, {"93.184.216.34", "8.8.8.77"})   # not the LAN host, not the private hop
            out = suggest.build(suggest.gather(st, lk, server.place_evidence))
            self.assertIn("*.example.net", [g["pattern"] for g in out])
