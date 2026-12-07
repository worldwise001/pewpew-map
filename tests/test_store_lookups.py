import os
import sqlite3
import tempfile
import time
import unittest
from unittest import mock

from pewpew.geoip.geo import Geo
from pewpew.lookup import lookups
from pewpew.lookup import registry as lookup_registry
from pewpew.lookup import trace as lookup_trace
from pewpew.lookup.lookups import Lookups, valid_ip
from pewpew.store import Store


class StoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.s = Store(os.path.join(self.tmp.name, "s.sqlite"))

    def test_cache_and_ttl(self):
        self.s.put("rdns", "1.1.1.1", {"name": "one.one.one.one"})
        self.assertEqual(self.s.get("rdns", "1.1.1.1", 60)["name"], "one.one.one.one")
        self.assertIsNone(self.s.get("rdns", "1.1.1.1", -1))
        self.assertIsNone(self.s.get("rdns", "2.2.2.2", 60))

    def test_traces(self):
        now = time.time()
        for i, status in enumerate(("done", "done", "error")):
            self.s.save_trace({"ip": "9.9.9.9", "started": now + i, "finished": now + i, "status": status,
                               "hops": [{"ttl": 1, "ip": "10.0.0.1"}]})
        self.assertEqual(self.s.last_trace("9.9.9.9")["status"], "error")
        latest = self.s.latest_traces(now - 10)
        self.assertEqual(len(latest), 1)
        self.assertEqual(latest[0][1], now + 1)   # newest *finished* trace
        self.assertEqual(len(self.s.trace_history("9.9.9.9")), 3)
        self.assertIsNone(self.s.last_trace("8.8.8.8"))

    def test_hits_upsert_range_prune(self):
        b = int(time.time()) // 60 * 60
        row = (b, "10.0.0.1", "1.1.1.1", "tls", "tcp", "enc", 0, "out", 443, 2, 200)
        self.s.add_hits([row])
        self.s.add_hits([row])
        rows = self.s.query_hits(b - 60)
        self.assertEqual(rows[0][8:10], (4, 400))
        self.assertEqual(self.s.hits_range()[2], 1)
        self.s.add_hits([(b - 10 * 86400,) + row[1:]])
        self.s.prune(86400)
        self.assertEqual(self.s.hits_range()[2], 1)

    def test_prune_ages_out_old_traces(self):
        now = time.time()
        for ago in (0, 40 * 86400):
            self.s.save_trace({"ip": "9.9.9.9", "started": now - ago, "finished": now - ago, "status": "done", "hops": []})
        self.s.prune(86400)
        self.assertEqual(len(self.s.trace_history("9.9.9.9")), 1)

    def test_failed_batch_does_not_wedge_the_connection(self):
        b = int(time.time()) // 60 * 60
        good = (b, "10.0.0.1", "1.1.1.1", "tls", "tcp", "enc", 0, "out", 443, 2, 200)
        with self.assertRaises(sqlite3.IntegrityError):   # NOT NULL violation halfway through the batch
            self.s.add_hits([good, (b, None, "1.1.1.1", "tls", "tcp", "enc", 0, "out", 443, 2, 200)])
        self.assertEqual(self.s.hits_range()[2], 0)   # rolled back as a whole
        self.s.add_hits([good])                       # and the next write still works (no open transaction)
        self.assertEqual(self.s.hits_range()[2], 1)

    def test_meta(self):
        self.s.upsert_meta([{"ip": "1.1.1.1", "kind": "remote", "names": ["x"]}])
        self.assertEqual(self.s.get_meta(["1.1.1.1", "2.2.2.2"])["1.1.1.1"]["names"], ["x"])


class LookupsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = Store(os.path.join(self.tmp.name, "l.sqlite"))
        self.lk = Lookups(Geo(None, None), self.store, offline=True, shodan=False)


    def ping_lookups(self, **kw):
        return Lookups(Geo(None, None), self.store, offline=False, shodan=False, ping=True, **kw)

    def test_ping_is_opt_in_cached_for_a_day_and_never_for_private_addresses(self):
        out = "round-trip min/avg/max/stddev = 12.250/13.100/14.900/0.9 ms\n"
        ok = mock.Mock(stdout=out)
        off = Lookups(Geo(None, None), self.store, offline=False, shodan=False)
        self.assertIn("error", off.ping("93.184.216.34"))                       # not asked for: no probe
        lk = self.ping_lookups()
        with mock.patch.object(lookup_trace.subprocess, "run", return_value=ok) as run, \
                mock.patch.object(lookups.shutil, "which", return_value="/sbin/ping"):
            self.assertIn("error", lk.ping("192.168.1.1"))
            self.assertIn("error", lk.ping("nonsense"))
            first = lk.ping("93.184.216.34")
            self.assertEqual((first["rtt"], first["cached"]), (12.25, False))   # the fastest of the replies
            again = lk.ping("93.184.216.34")                                    # a day: no second probe
            self.assertEqual((again["rtt"], again["cached"]), (12.25, True))
            self.assertEqual(run.call_count, 1)
            self.assertEqual(lk.ping("93.184.216.35"), {"pending": True})      # a second host too soon: wait
        self.assertIn("93.184.216.34", lk.tracing_targets())                   # so the probe stays off the map

    def test_a_ping_with_no_reply_is_cached_too_and_probes_are_spaced(self):
        lk = self.ping_lookups()
        with mock.patch.object(lookup_trace.subprocess, "run", return_value=mock.Mock(stdout="100% packet loss")) as run, \
                mock.patch.object(lookups.shutil, "which", return_value="/sbin/ping"):
            self.assertIsNone(lk.ping("93.184.216.34")["rtt"])
            self.assertEqual(lk.ping("93.184.216.36"), {"pending": True})        # too soon after the last probe
            self.assertTrue(lk.ping("93.184.216.34")["cached"])
            self.assertEqual(run.call_count, 1)

    def test_offline_never_pings(self):
        lk = Lookups(Geo(None, None), self.store, offline=True, shodan=False, ping=True)
        self.assertFalse(lk.ping_enabled)
        self.assertFalse(lk.capabilities()["ping"])

    def test_offline_behaviour(self):
        self.assertFalse(self.lk.capabilities()["online"])
        self.assertIn("offline", self.lk.asn_details(13335)["error"])
        self.assertEqual(self.lk.rdns_cached("1.1.1.1"), "")
        self.assertIsNone(self.lk.registry_place("1.1.1.1"))
        self.assertIn("disabled", self.lk.shodan("1.1.1.1")["error"])
        self.assertEqual(self.lk.ip_info("bogus"), {"error": "bad ip"})
        self.assertIn("private", self.lk.ip_info("10.0.0.1")["note"])
        self.assertEqual(self.lk.trace("1.2.3.4")["status"], "none")
        self.assertIsNone(valid_ip("nope"))

    def test_concurrent_traces_are_capped(self):
        self.lk.offline = False
        with mock.patch.object(self.lk, "_run_trace"):   # nothing actually runs, so they all stay "running"
            results = [self.lk.start_trace(f"198.51.100.{i}") for i in range(lookups.MAX_TRACES + 3)]
        self.assertEqual(sum(bool(r.get("ok")) for r in results), lookups.MAX_TRACES)
        self.assertIn("too many", results[-1]["error"])
        self.assertEqual(self.lk.start_trace("198.51.100.0"), {"ok": True})   # one already running is not an error

    def test_hop_lines(self):
        t = {"ip": "1.1.1.1", "hops": []}
        with mock.patch("threading.Thread"):
            for line in ("traceroute to 1.1.1.1 (1.1.1.1), 30 hops max",
                         " 1  192.168.1.1  1.234 ms", " 2  *", " 3  4.69.140.1  9.8 ms"):
                self.lk._hop_line(t, line)
        self.assertEqual([h["ttl"] for h in t["hops"]], [1, 2, 3])
        self.assertTrue(t["hops"][0]["private"])
        self.assertEqual((t["hops"][2]["ip"], t["hops"][2]["rtt"]), ("4.69.140.1", 9.8))
        self.assertEqual(t["hops"][1]["ip"], "")
        self.assertEqual({h["method"] for h in t["hops"]}, {"udp"})   # how each hop was found travels with it

    def _fake_traceroute(self):
        path = os.path.join(self.tmp.name, "traceroute")
        with open(path, "w") as fh:
            fh.write("#!/bin/sh\necho ' 1  192.0.2.1  1.234 ms'\necho ' 2  198.51.100.7  5.5 ms'\n")
        os.chmod(path, 0o755)
        self.lk.tool4 = path

    def _run_fake_trace(self):
        t = self.lk.running["198.51.100.99"] = {"ip": "198.51.100.99", "status": "running", "hops": [],
                                                 "started": time.time(), "finished": None, "error": ""}
        self.lk._run_trace(t, 4, 30)
        return t

    def test_trace_is_finished_even_if_enrichment_blows_up(self):
        self._fake_traceroute()
        with mock.patch.object(self.lk, "asn_for", side_effect=AttributeError("odd upstream reply")):
            self._run_fake_trace()
        self.assertEqual(self.lk.running, {})   # not stuck "running" (re-tracing blocked, probes excluded forever)
        saved = self.store.last_trace("198.51.100.99")
        self.assertEqual((saved["status"], len(saved["hops"])), ("done", 2))

    def test_saved_trace_waits_for_router_names(self):
        self._fake_traceroute()

        def slow_name(ip):
            time.sleep(0.3)
            return "r-" + ip
        with mock.patch.object(self.lk, "rdns_cached", side_effect=slow_name):
            self._run_fake_trace()
        self.assertEqual([h["name"] for h in self.store.last_trace("198.51.100.99")["hops"]],
                         ["r-192.0.2.1", "r-198.51.100.7"])

    def test_a_running_trace_is_placed_when_it_is_read(self):
        # HE's core3.tor2 router: GeoIP says Florida (HE's registered address), the name says Toronto
        hop = {"ttl": 3, "ip": "216.66.24.130", "name": "",
               "geo": {"lat": 26.139, "lon": -80.121, "radius": 5, "cc": "US", "city": "Fort Lauderdale"}}
        with mock.patch.object(self.lk, "rdns_cached", return_value="hundredgige0-0-0-7.core3.tor2.he.net"):
            self.lk._hop_name(hop)
        self.assertEqual(hop["geo"]["city"], "Fort Lauderdale")   # the tracer only records the name
        self.lk.running["216.66.24.130"] = {"ip": "216.66.24.130", "status": "running", "hops": [hop]}
        self.addCleanup(self.lk.running.pop, "216.66.24.130", None)
        got = self.lk.trace("216.66.24.130")["hops"][0]
        self.assertEqual(got["geo"]["city"], "Toronto")
        self.assertTrue(got["geo_src"].startswith("hint"))   # a named Hurricane Electric site code
        self.assertEqual(got["place"]["how"][0][:13], "name: Toronto")
        self.assertEqual(hop["geo"]["city"], "Fort Lauderdale")   # the live hop is not changed by reading it

    def test_served_hops_carry_todays_fix_not_the_one_saved_with_the_trace(self):
        # saved when GeoLite2 put this router in Canada at country level; the databases and IPinfo now say Montreal
        old = {"lat": 56.0, "lon": -96.0, "radius": 1000, "cc": "CA", "country": "Canada"}
        new = {"lat": 45.50, "lon": -73.57, "radius": 25, "cc": "CA", "city": "Montreal", "geo_src_name": "IPinfo"}
        hop = {"ttl": 9, "ip": "93.184.216.7", "name": "", "rtt": 8.0, "private": False, "geo": old, "geo_src": "geoip"}
        gone = {"ttl": 10, "ip": "93.184.216.8", "name": "", "rtt": 20.0, "private": False,
                "geo": {"lat": 43.65, "lon": -79.38, "radius": 20, "cc": "CA", "city": "Toronto"}, "geo_src": "geoip"}
        self.store.save_trace({"ip": "198.51.100.78", "started": time.time(), "finished": time.time(), "status": "done",
                               "hops": [hop, gone]})
        answers = {"93.184.216.7": new}
        with mock.patch.object(self.lk.geo, "lookup", side_effect=lambda ip: answers.get(ip, {})) as look:
            hops = self.lk.trace("198.51.100.78")["hops"]
            self.assertEqual((hops[0]["geo"]["city"], hops[0]["geo"]["radius"]), ("Montreal", 25))
            self.assertEqual(hops[1]["geo"]["city"], "Toronto")        # nothing found now: what was saved stays
            look.assert_any_call("93.184.216.7")
            self.assertAlmostEqual(self.lk.routes()["198.51.100.78"]["path"][0][1], 45.5, places=1)
        self.assertEqual(new["city"], "Montreal")                    # the shared answer is not written to
        self.assertEqual(self.store.last_trace("198.51.100.78")["hops"][0]["geo"]["lat"], 56.0)   # reading rewrites nothing

    # AS577 below is covered by a `sites` rule in pewpath's packaged hints
    def isp_trace(self, dst, **hop):
        ott = {"lat": 45.34, "lon": -75.58, "radius": 100, "cc": "CA", "city": "Ottawa"}
        tor = {"lat": 43.65, "lon": -79.38, "radius": 20, "cc": "CA", "city": "Toronto"}
        hops = [{"ttl": 1, "ip": "198.51.100.1", "name": "", "rtt": 0.6, "private": False, "asn": 64500, "geo": dict(tor), "geo_src": "geoip"},
                {"ttl": 4, "ip": "93.184.216.1", "name": "", "rtt": 2.0, "private": False, "asn": 577, "geo": dict(tor), "geo_src": "geoip"},
                {"ttl": 5, "ip": "93.184.216.2", "name": "", "rtt": 4.6, "private": False, "asn": 577, "geo": dict(ott), "geo_src": "geoip", **hop}]
        self.store.save_trace({"ip": dst, "started": time.time(), "finished": time.time(), "status": "done", "hops": hops})

    def test_the_chain_and_full_path_follow_the_placed_hop_not_its_geoip_record(self):
        # pewpath put the third hop "at the best prior hop" (no listed site in ping range); its stored GeoIP record says Ottawa
        self.isp_trace("198.51.100.90")
        real = lookups.pewpath.place_path

        def placed(hops, **kw):
            out = real(hops, **kw)
            for h in out["hops"]:
                if h["ip"] == "93.184.216.2":
                    h["place"] = {"value": {"via": "traceroute", "at": [-79.38, 43.65], "city": None, "cc": None},
                                  "confidence": "low", "how": ["no known site within ping range", "placed at best prior hop"]}
            return out
        with mock.patch.object(lookups.pewpath, "place_path", side_effect=placed):
            r = self.lk.routes(origin=(43.65, -79.38))["198.51.100.90"]
        self.assertEqual([c.get("city") for c in r["chain"]], ["Toronto", "Toronto", "Toronto"])   # the previous hop's city, not Ottawa
        self.assertNotIn([-75.58, 45.34], r["full"])
        self.assertEqual({tuple(p) for p in r["full"]}, {(-79.38, 43.65)})

    def test_a_geo_radius_that_is_not_a_number_does_not_stop_a_trace_being_placed(self):
        # a fix from a source that gives no radius used to carry "" and pewpath compared it with a number
        self.isp_trace("198.51.100.93")
        hops = self.store.last_trace("198.51.100.93")["hops"]
        for h in hops:
            h["geo"]["radius"] = ""
            h["geo"]["geo_votes"] = [{"lat": h["geo"]["lat"], "lon": h["geo"]["lon"], "radius": "", "weight": 2.0, "kind": "live", "chosen": True}]
        out = self.lk._replace(hops)
        self.assertEqual(len(out["hops"]), 3)
        self.assertIsNotNone(out["path"])

    def test_a_hop_pewpath_calls_unplaced_has_no_city_and_no_point(self):
        self.isp_trace("198.51.100.91")
        real = lookups.pewpath.place_path

        def placed(hops, **kw):
            out = real(hops, **kw)
            for h in out["hops"]:
                if h["ip"] == "93.184.216.2":
                    h["place"] = {"value": {"via": "unplaced", "at": None, "city": None, "cc": "CA"}, "confidence": "low", "how": ["x"]}
            return out
        with mock.patch.object(lookups.pewpath, "place_path", side_effect=placed):
            r = self.lk.routes()["198.51.100.91"]
        self.assertNotIn("city", r["chain"][2])
        self.assertEqual(r["chain"][2]["cc"], "CA")
        self.assertNotIn([-75.58, 45.34], r["full"])

    def test_a_saved_trace_through_a_sites_network_with_home_in_toronto_draws_no_ottawa_point(self):
        """Needs a pewpath with `sites` hints (a network's interconnect cities)."""
        hints = lookups.pewpath.load([])
        if not getattr(hints, "sites", None):
            self.skipTest("the installed pewpath has no `sites` hints (a published release before them)")
        lk = Lookups(Geo(None, None), self.store, offline=True, shodan=False, hints=hints)
        self.isp_trace("198.51.100.92")
        r = lk.routes(origin=(43.65, -79.38))["198.51.100.92"]
        self.assertNotIn([-75.58, 45.34], r["full"])                       # pewpew's own line follows the placement
        self.assertEqual([c.get("city") for c in r["chain"]][-1], "Toronto")
        self.assertNotIn([-75.58, 45.34], r["path"])                # nor does the path pewpath drew, re-drawn from the placement
        self.assertEqual(len(self.lk.trace("198.51.100.92")["hops"]), 3)

    def test_without_a_home_from_the_page_the_machines_measured_location_anchors_a_sites_rule(self):
        """/api/routes is called without lat/lon until the user sets home; a sites network's hops then had no anchor and every path was empty."""
        hints = lookups.pewpath.load([])
        if not getattr(hints, "sites", None):
            self.skipTest("the installed pewpath has no `sites` hints (a published release before them)")
        lk = Lookups(Geo(None, None), self.store, offline=True, shodan=False, hints=hints)
        ott = {"lat": 45.34, "lon": -75.58, "radius": 25, "cc": "CA", "city": "Ottawa"}

        def hops():
            return [{"ttl": 4, "ip": "93.184.216.1", "name": "", "rtt": 2.0, "private": False, "asn": 577, "geo": dict(ott), "geo_src": "geoip"}]
        h = hops()
        lk._replace(h)
        self.assertEqual(h[0]["place"]["value"]["via"], "unplaced")           # nothing to anchor the hop: honestly unplaced
        lk.where = lambda: {"lat": 43.65, "lon": -79.38, "src": "public IP"}   # this machine, as pops.whereami measures it
        h = hops()
        lk._replace(h)
        self.assertEqual((h[0]["place"]["value"]["via"], h[0]["place"]["value"]["city"]), ("asn", "Toronto"))
        lk.where = lambda: None                                               # no measurement yet: as before
        h = hops()
        lk._replace(h)
        self.assertEqual(h[0]["place"]["value"]["via"], "unplaced")

    def test_the_least_reply_time_over_all_runs_judges_a_hop_but_its_shown_time_stays(self):
        """A router answering in 4 ms in one run cannot be Montreal in another run that happened to see 20 ms."""
        hints = lookups.pewpath.load([])
        if not getattr(hints, "sites", None):
            self.skipTest("the installed pewpath has no `sites` hints (a published release before them)")
        lk = Lookups(Geo(None, None), self.store, offline=True, shodan=False, hints=hints)
        ott = {"lat": 45.34, "lon": -75.58, "radius": 25, "cc": "CA", "city": "Ottawa"}

        def run(dst, rtt):
            hops = [{"ttl": 2, "ip": "93.184.216.7", "name": "", "rtt": rtt, "private": False, "asn": 577, "geo": dict(ott), "geo_src": "geoip"},
                    {"ttl": 3, "ip": "93.184.216.8", "name": "", "rtt": rtt + 1, "private": False, "asn": 577, "geo": dict(ott), "geo_src": "geoip"}]
            self.store.save_trace({"ip": dst, "started": time.time(), "finished": time.time(), "status": "done", "hops": hops})
            return hops
        run("198.51.100.94", 4.0)
        slow = run("198.51.100.95", 20.0)
        self.assertEqual(self.store.min_rtts()["93.184.216.8"], 5.0)
        lk._hist = (0.0, {})
        cities = [lk.place_path(slow, [-79.38, 43.65])["hops"][i]["place"]["value"]["city"] for i in (0, 1)]
        self.assertEqual(cities, ["Toronto", "Toronto"])
        out = lk.place_path(slow, [-79.38, 43.65])["hops"]
        self.assertEqual([h["rtt"] for h in out], [20.0, 21.0])               # what the table shows is what the run measured
        self.assertEqual(slow[0]["rtt"], 20.0)                                 # and the caller's hops are not changed
        # without the history the same run puts the first hop out at Montreal
        lk._hist = (time.time() + 10 ** 6, {})
        far = lk.place_path(slow, [-79.38, 43.65])["hops"][0]["place"]["value"]["city"]
        self.assertEqual(far, "Montreal")

    def test_every_naming_pattern_follows_the_sites_rule_not_the_ottawa_registry_address(self):
        """The network's own routers and interconnect ports have no site code and GeoIP says Ottawa."""
        hints = lookups.pewpath.load([])
        if not getattr(hints, "sites", None):
            self.skipTest("the installed pewpath has no `sites` hints (a published release before them)")
        lk = Lookups(Geo(None, None), self.store, offline=True, shodan=False, hints=hints)
        ott = {"lat": 45.34, "lon": -75.58, "radius": 25, "cc": "CA", "city": "Ottawa", "loc_src": "ipinfo"}
        tor = {"lat": 43.65, "lon": -79.38, "radius": 20, "cc": "CA", "city": "Toronto"}
        sites = {"Toronto", "Montreal", "Ashburn", "Chicago", "New York", "Seattle"}

        def hop(ttl, ip, rtt, asn=577, **kw):
            return {"ttl": ttl, "ip": ip, "name": "", "rtt": rtt, "private": False, "asn": asn, "geo": dict(ott), "geo_src": "geoip", **kw}
        patterns = {"interconnect netname": {"owner": "EXAMPLE-ICN21"}, "block netname": {"owner": "EXAMPLENET-5"},
                    "an as name": {"as_name": "EXAMPLENET - Example Net, CA"}, "no name at all": {},
                    "a name without a site": {"name": "core9.example.net"}}
        for label, extra in patterns.items():
            hops = [{"ttl": 1, "ip": "203.0.113.1", "name": "", "rtt": 0.6, "private": False, "asn": 64500, "geo": dict(tor), "geo_src": "geoip"},
                    hop(2, "203.0.113.7", 12.0, **extra)]
            out = lk._replace(hops, (43.65, -79.38))
            v = hops[1]["place"]["value"]
            self.assertNotEqual(hops[1].get("geo", {}).get("city"), "Ottawa", label)
            self.assertIn(v["via"], ("asn", "traceroute", "unplaced"), label)
            if v["via"] == "asn":
                self.assertIn(v["city"], sites, label)
            self.assertNotIn([-75.58, 45.34], (out["path"] or {}).get("path", []), label)

    def test_a_real_site_code_in_a_name_wins_and_another_networks_name_is_left_alone(self):
        hints = lookups.pewpath.load([])
        if not getattr(hints, "sites", None):
            self.skipTest("the installed pewpath has no `sites` hints (a published release before them)")
        lk = Lookups(Geo(None, None), self.store, offline=True, shodan=False, hints=hints)
        ott = {"lat": 45.34, "lon": -75.58, "radius": 25, "cc": "CA", "city": "Ottawa"}
        named = {"ttl": 3, "ip": "203.0.113.8", "name": "cache-bx08-toroonxx00.example.net", "rtt": 5.0, "private": False,
                 "asn": 577, "geo": dict(ott), "geo_src": "geoip"}
        cdn = {"ttl": 4, "ip": "203.0.113.9", "name": "bell-chi.example.net", "rtt": 30.0, "private": False, "asn": 64500,
               "geo": {"lat": 41.88, "lon": -87.63, "radius": 20, "cc": "US", "city": "Chicago"}, "geo_src": "geoip"}
        lk._replace([named, cdn], (43.65, -79.38))
        self.assertEqual((named["place"]["value"]["via"], named["geo"]["city"]), ("name", "Toronto"))   # the name's site code wins
        self.assertNotIn("sites", " ".join(cdn["place"]["how"]).lower())   # a look-alike word in another network's name does not bring in the rule
        self.assertEqual(cdn["geo"]["city"], "Chicago")

    def test_one_trace_pewpath_cannot_place_does_not_stop_the_others(self):
        import io
        from contextlib import redirect_stderr
        real = lookups.pewpath.place_path
        tor = {"lat": 43.65, "lon": -79.38, "radius": 20, "cc": "CA", "city": "Toronto"}
        for dst, ttl in (("198.51.100.81", 1), ("198.51.100.82", 2), ("198.51.100.83", 3)):
            hop = {"ttl": ttl, "ip": "198.51.100.%d" % (ttl + 8), "name": "", "rtt": 5.0, "private": False, "geo": dict(tor), "geo_src": "geoip"}
            self.store.save_trace({"ip": dst, "started": time.time(), "finished": time.time(), "status": "done", "hops": [hop]})

        def flaky(hops, **kw):
            if hops and hops[0]["ttl"] == 2:
                raise IndexError("list index out of range")   # what the report showed, with an address-free message
            return real(hops, **kw)
        err = io.StringIO()
        with mock.patch.object(lookups.pewpath, "place_path", side_effect=flaky), redirect_stderr(err):
            routes = self.lk.routes()
            again = self.lk.routes()
            served = self.lk.trace("198.51.100.82")
        self.assertEqual(set(routes), {"198.51.100.81", "198.51.100.82", "198.51.100.83"})
        self.assertEqual(len(routes["198.51.100.81"]["path"]), 1)         # the others are placed as usual
        self.assertEqual(routes["198.51.100.82"]["path"], [])             # the bad one is served unplaced, with its chain
        self.assertEqual(len(routes["198.51.100.82"]["chain"]), 1)
        self.assertEqual(again.keys(), routes.keys())
        self.assertEqual(served["hops"][0]["geo"]["city"], "Toronto")     # a read of it still answers with the stored hop
        lines = [x for x in err.getvalue().splitlines() if x]
        self.assertEqual(len(lines), 1)                                   # rate limited: one line, however many reads
        self.assertIn("IndexError", lines[0])
        self.assertNotIn("198.51.100", lines[0])

    def test_a_running_trace_hop_is_refreshed_on_copies(self):
        hop = {"ttl": 3, "ip": "93.184.216.9", "name": "", "geo": {"lat": 56.0, "lon": -96.0, "radius": 1000, "cc": "CA"}}
        new = {"lat": 45.50, "lon": -73.57, "radius": 25, "cc": "CA", "city": "Montreal"}
        self.lk.running["198.51.100.79"] = {"ip": "198.51.100.79", "status": "running", "hops": [hop]}
        self.addCleanup(self.lk.running.pop, "198.51.100.79", None)
        with mock.patch.object(self.lk.geo, "lookup", return_value=new):
            got = self.lk.trace("198.51.100.79")["hops"][0]
        self.assertEqual(got["geo"]["city"], "Montreal")
        self.assertEqual(hop["geo"]["radius"], 1000)                 # the tracer's own hop is untouched

    def test_saved_hops_are_placed_again_with_current_rules(self):
        # saved by older rules: a strong name (tor2) left on a precise GeoIP fix for HE's registered address
        hop = {"ttl": 8, "ip": "216.66.24.130", "name": "hundredgige0-0-0-7.core3.tor2.he.net", "rtt": 7.1, "private": False,
               "geo_src": "geoip", "geo": {"lat": 26.139, "lon": -80.1214, "radius": 5, "cc": "US", "city": "Fort Lauderdale"}}
        self.store.save_trace({"ip": "198.51.100.77", "started": time.time(), "finished": time.time(), "status": "done", "hops": [hop]})
        h = self.lk.trace("198.51.100.77")["hops"][0]
        self.assertEqual(h["geo"]["city"], "Toronto")
        self.assertTrue(h["geo_src"].startswith("hint"))
        path = self.lk.routes()["198.51.100.77"]["path"]
        self.assertAlmostEqual(path[0][1], 43.65, places=1)

    def test_saved_hops_the_round_trip_times_rule_out_are_unplaced(self):
        tor = {"lat": 43.65, "lon": -79.38, "radius": 20, "cc": "CA", "city": "Toronto"}
        jkt = {"lat": -6.21, "lon": 106.84, "radius": 20, "cc": "ID", "city": "Jakarta"}
        hops = [{"ttl": 8, "ip": "198.51.100.8", "rtt": 7.0, "name": "", "geo": tor, "geo_src": "geoip"},
                {"ttl": 9, "ip": "198.51.100.9", "rtt": 21.9, "name": "", "geo": jkt, "geo_src": "geoip"}]
        self.store.save_trace({"ip": "198.51.100.78", "started": time.time(), "finished": time.time(), "status": "done", "hops": hops})
        got = self.lk.trace("198.51.100.78")["hops"]
        self.assertEqual([h["geo_src"] for h in got], ["geoip", "rtt"])
        self.assertEqual(len(self.lk.routes()["198.51.100.78"]["path"]), 1)

    def test_full_path_keeps_every_hop_that_the_dot_path_merges(self):
        near = lambda lat, lon: {"lat": lat, "lon": lon, "radius": 20, "cc": "US", "city": "X"}
        hops = [{"ttl": 12, "ip": "198.51.100.12", "rtt": 5.0, "name": "", "geo": near(37.55, -121.99), "geo_src": "geoip"},
                {"ttl": 13, "ip": "198.51.100.13", "rtt": 5.5, "name": "", "geo": near(37.79, -122.24), "geo_src": "geoip"},
                {"ttl": 14, "ip": "198.51.100.14", "rtt": 6.0, "name": "", "geo": near(37.35, -121.96), "geo_src": "geoip"}]
        self.store.save_trace({"ip": "198.51.100.81", "started": time.time(), "finished": time.time(), "status": "done", "hops": hops})
        r = self.lk.routes()["198.51.100.81"]
        self.assertEqual(len(r["path"]), 1)           # one dot, three routers
        self.assertEqual(len(r["full"]), 3)           # but the line goes through all three, in order
        self.assertEqual([p[1] for p in r["full"]], [37.55, 37.79, 37.35])

    def test_routes_carry_every_answering_hop_for_the_home_graph(self):
        tor = {"lat": 43.65, "lon": -79.38, "radius": 20, "cc": "CA", "city": "Toronto"}
        hops = [{"ttl": 1, "ip": "192.0.2.1", "rtt": 0.5, "name": "router.example.net", "private": True, "geo": None},
                {"ttl": 2, "ip": "198.51.100.40", "rtt": 5.0, "name": "", "owner": "EXAMPLE-NET1", "private": False, "geo": None},
                {"ttl": 3, "ip": "", "rtt": None, "name": "", "geo": None},
                {"ttl": 4, "ip": "198.51.100.41", "rtt": 7.0, "name": "", "asn": 64500, "as_name": "EXAMPLE-ISP", "private": False,
                 "geo": tor, "geo_src": "geoip"}]
        self.store.save_trace({"ip": "198.51.100.83", "started": time.time(), "finished": time.time(), "status": "done", "hops": hops})
        chain = self.lk.routes()["198.51.100.83"]["chain"]
        self.assertEqual([h["ip"] for h in chain], ["192.0.2.1", "198.51.100.40", "198.51.100.41"])   # the silent hop is not listed
        self.assertEqual(chain[0]["private"], True)
        self.assertEqual(chain[1], {"ttl": 2, "ip": "198.51.100.40", "owner": "EXAMPLE-NET1"})   # unannounced and unplaced, still there
        self.assertEqual((chain[2]["asn"], chain[2]["city"], chain[2]["cc"]), (64500, "Toronto", "CA"))
        none = [{"ttl": 1, "ip": "", "rtt": None, "name": "", "geo": None}]
        self.store.save_trace({"ip": "198.51.100.84", "started": time.time(), "finished": time.time(), "status": "done", "hops": none})
        self.assertEqual(self.lk.routes()["198.51.100.84"]["chain"], [])

    def test_a_finished_trace_that_placed_nothing_is_still_a_route(self):
        hops = [{"ttl": n, "ip": "", "rtt": None, "name": "", "geo": None} for n in range(1, 31)]   # 30 hops, no replies
        self.store.save_trace({"ip": "198.51.100.82", "started": time.time(), "finished": time.time(), "status": "done", "hops": hops})
        r = self.lk.routes()["198.51.100.82"]
        self.assertEqual((r["path"], r["full"], r["tail"]), ([], [], 30))   # the map joins it to home directly

    def test_saved_hops_carry_a_confidence_and_routes_pass_it_on(self):
        tor = {"lat": 43.65, "lon": -79.38, "radius": 20, "cc": "CA", "city": "Toronto"}
        hops = [{"ttl": 1, "ip": "198.51.100.1", "rtt": 1.0, "name": "", "geo": dict(tor), "geo_src": "geoip"},
                {"ttl": 2, "ip": "198.51.100.2", "rtt": 2.0, "name": "ae1.yto20.example.net", "geo": dict(tor), "geo_src": "geoip"},
                {"ttl": 3, "ip": "198.51.100.3", "rtt": 3.0, "name": "", "geo": dict(tor, loc_src="cloud"), "geo_src": "geoip"}]
        self.store.save_trace({"ip": "198.51.100.79", "started": time.time(), "finished": time.time(), "status": "done", "hops": hops})
        got = self.lk.trace("198.51.100.79")["hops"]
        self.assertEqual([h["geo_conf"] for h in got], ["low", "high", "high"])
        self.assertEqual([h["geo_conf"] for h in self.lk.routes()["198.51.100.79"]["hops"][0]], ["low", "high", "high"])

    def test_origin_rejects_a_hop_too_far_for_its_reply_time(self):
        lon = {"lat": 51.5, "lon": -0.13, "radius": 20, "cc": "GB", "city": "London"}
        sea = {"lat": 47.6, "lon": -122.3, "radius": 20, "cc": "US", "city": "Seattle"}
        hops = [{"ttl": 1, "ip": "198.51.100.1", "rtt": 5.0, "name": "", "geo": lon, "geo_src": "geoip"},
                {"ttl": 2, "ip": "198.51.100.2", "rtt": 100.0, "name": "", "geo": sea, "geo_src": "geoip"}]
        self.store.save_trace({"ip": "198.51.100.80", "started": time.time(), "finished": time.time(), "status": "done", "hops": hops})
        self.assertEqual([h["geo_src"] for h in self.lk.trace("198.51.100.80")["hops"]], ["geoip", "geoip"])
        got = self.lk.trace("198.51.100.80", origin=(37.77, -122.42))["hops"]
        self.assertEqual([h["geo_src"] for h in got], ["rtt", "geoip"])
        self.assertEqual(len(self.lk.routes(origin=(37.77, -122.42))["198.51.100.80"]["path"]), 1)
        self.assertEqual(self.lk.origin_from({"lat": "37.7", "lon": "-122.4"}), (37.7, -122.4))
        for bad in ({}, {"lat": "x", "lon": "1"}, {"lat": "95", "lon": "1"}, {"lat": "1"}):
            self.assertIsNone(self.lk.origin_from(bad))

    def test_routes_merge_and_skip_coarse(self):
        hop = lambda ttl, ip, name, geo: {"ttl": ttl, "ip": ip, "name": name, "geo": geo, "rtt": 12.0 if ttl == 5 else 1.0}
        self.store.save_trace({"ip": "93.184.216.34", "started": time.time(), "finished": time.time(), "status": "done",
                               "hops": [hop(1, "10.0.0.1", "", None),
                                        hop(2, "4.0.0.1", "ae1.yyz01.example.net", {"cc": "CA", "radius": 1000,
                                                                                    "lat": 56, "lon": -106}),
                                        hop(3, "4.0.0.2", "ae2.yyz01.example.net", {"cc": "CA"}),
                                        hop(4, "4.0.0.3", "", {"lat": 37.75, "lon": -97.8, "radius": 1000, "cc": "US"}),
                                        hop(5, "4.0.0.4", "", {"lat": 40.7, "lon": -74.0, "radius": 20, "cc": "US",
                                                               "city": "New York"})]})
        r = self.lk.routes()["93.184.216.34"]
        self.assertEqual(len(r["path"]), 2)                          # Toronto (2 routers), New York
        self.assertEqual([h["ttl"] for h in r["hops"][0]], [2, 3])
        self.assertEqual(r["hops"][1][0]["city"], "New York")
        self.assertTrue(self.lk.traced_recently("93.184.216.34"))

    def test_vcard_address_and_registry_place(self):
        ent = {"roles": ["registrant"], "vcardArray": ["vcard", [
            ["fn", {}, "text", "Example Org"],
            ["adr", {"label": "1 Main St\nSeattle\nWA\n98101\nUnited States"}, "text", ["", "", "", "", "", "", ""]]]]}
        self.assertIn("Seattle", Lookups._vcard(ent)["adr"])
        online = Lookups(Geo(None, None), self.store, offline=False, shodan=False)
        with mock.patch.object(lookup_registry, "_http_json", return_value={"handle": "NET-1", "country": "US", "entities": [ent]}):
            self.assertEqual(online.registry_place("4.0.0.9")["city"], "Seattle")
        with mock.patch.object(lookup_registry, "_http_json", return_value={"handle": "NET-2", "entities": []}):
            self.assertIsNone(online.registry_place("4.0.0.10"))

    def test_asn_cymru_and_relationship(self):
        online = Lookups(Geo(None, None), self.store, offline=False, shodan=False)
        rows = [["13335", "1.1.1.1", "1.1.1.0/24", "US", "arin", "2010-07-14", "CLOUDFLARENET - Cloudflare, Inc., US"]]
        with mock.patch.object(lookup_registry, "cymru_bulk", return_value=rows) as cb:
            self.assertEqual(online.asn_for(["1.1.1.1", "10.0.0.1"])["1.1.1.1"]["asn"], 13335)
            online.asn_for(["1.1.1.1"])          # cached: no second whois round-trip
            self.assertEqual(cb.call_count, 1)
        with mock.patch.object(online, "asn_details", return_value={"neighbours": {"all": {"174": "left", "64500": "right"}}}):
            self.assertEqual(online.relationship(13335, 174), "upstream")
            self.assertEqual(online.relationship(13335, 64500), "downstream")
            self.assertEqual(online.relationship(13335, 1), "not adjacent")


if __name__ == "__main__":
    unittest.main()
