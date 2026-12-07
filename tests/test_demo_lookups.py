import time
import unittest
from unittest import mock

from pewpew.packets import demo, demoworld, netaddr
from pewpew.store import Store
from pewpew.trace import customtrace, tcptrace

HOME = (43.65, -79.38)


def lookups(seed=7):
    store = Store(":memory:")
    return demo.DemoLookups(demo.DemoGeo(None, None), store, seed=seed), store


class DemoLookupsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        netaddr.set_demo(True)
        cls.lk, cls.store = lookups()
        demo.seed_traces(cls.store, time.time())
        cls.w = demoworld.world()

    @classmethod
    def tearDownClass(cls):
        netaddr.set_demo(False)

    def test_every_destination_has_a_saved_route_with_history(self):
        latest = {ip for ip, _, _ in self.store.latest_traces(0)}
        self.assertEqual(latest, {d.ip for d in self.w.dests})
        self.assertGreater(len(self.store.trace_history(self.w.dests[2].ip)), 1)

    def test_saved_traces_have_the_probe_method_and_a_mix_of_endings(self):
        reached = tcp = 0
        for ip, _, hops in self.store.latest_traces(0):
            self.assertLessEqual(len(hops), demoworld.MAX_TTL)
            self.assertTrue({h["method"] for h in hops} <= {"udp", "tcp"})
            if tcptrace.reached(hops, ip):
                reached += 1
                tcp += any(h["method"] == "tcp" for h in hops)
                self.assertTrue(8 <= max(h["ttl"] for h in hops if h["ip"]) <= 20, ip)
        self.assertGreater(reached, 30)
        self.assertGreater(tcp, 5)   # some only got there with TCP probes
        self.assertLess(reached, len(self.w.dests))   # and some never did

    def test_routes_are_placed_with_home_in_toronto(self):
        routes = self.lk.routes(max_age=10 ** 9, origin=HOME)
        self.assertEqual(len(routes), len(self.w.dests))
        placed = sum(bool(r.get("path")) for r in routes.values())
        self.assertGreater(placed, len(routes) * 0.9)
        d = self.w.by_name["objects.example-cloud.net"]
        pts = routes[d.ip]["path"]
        self.assertGreater(len(pts), 2)
        self.assertAlmostEqual(pts[-1][1], 39.04, delta=0.5)   # ends in Ashburn

    def test_saved_hops_carry_names_networks_and_the_unannounced_blocks(self):
        d = self.w.by_name["objects.example-cloud.net"]
        hops = self.store.last_trace(d.ip)["hops"]
        acc = [h for h in hops if h["ip"] in {r.ip for r in self.w.access}]
        self.assertEqual(len(acc), 3)
        self.assertTrue(all("asn" not in h for h in acc[:2]))
        self.assertEqual(acc[2]["as_name"], "Example Telecom")
        self.assertTrue(acc[2]["name"].startswith("bdr1.tor."))
        self.assertTrue(any(h.get("as_change") for h in hops))   # the border to transit, transit to the cloud

    def test_nothing_leaves_the_machine(self):
        boom = AssertionError("the demo touched the network or ran a program")
        with mock.patch("urllib.request.urlopen", side_effect=boom), mock.patch("socket.getaddrinfo", side_effect=boom), \
                mock.patch("subprocess.Popen", side_effect=boom), mock.patch("subprocess.run", side_effect=boom):
            self.assertEqual(self.lk.rdns_cached(self.w.dests[0].ip), self.w.dests[0].name)
            self.assertTrue(self.lk.asn_for([self.w.dests[0].ip, "203.0.113.200", "192.0.2.10"]))
            self.assertIn("geo", self.lk.ip_info(self.w.dests[0].ip))
            self.assertEqual(self.lk.asn_details(64502)["asn"], 64502)
            self.assertEqual(self.lk.ix_prefixes(), {4: [], 6: []})
            hops, _tried = demo.run_trace(self.w, self.w.dests[5].ip, demoworld.rng_for(1))
            self.assertTrue(hops)

    def test_trace_tool_runs_every_method_against_the_world_and_pings(self):
        d = next(x for x in self.w.dests if x.outcome == "tcp")
        with mock.patch.object(demo.DemoLookups, "HOP_DELAY", 0), mock.patch.object(customtrace, "REVEAL_GAP", 0.0), \
                mock.patch.object(customtrace, "PING_SPACE", 0.0), \
                mock.patch.object(demo.DemoLookups, "_ping_once", lambda s, ip, v, count=3, timeout=12: 1.5):
            res, code = customtrace.start(self.lk, customtrace.Gate(), {"target": d.name}, resolver=self.lk.resolver)
            self.assertEqual((code, res["ip"]), (200, d.ip))
            t = None
            for _ in range(400):
                t = self.lk.custom_trace(d.ip, origin=HOME)
                if t["status"] != "running" and t.get("hops") and not t.get("pinging"):
                    break
                time.sleep(0.05)
        self.assertEqual(t["status"], "done")
        self.assertEqual({p["method"]: p["reached"] for p in t["probes"]}, {"udp": False, "tcp": True, "icmp": False})
        self.assertEqual([i for i, h in enumerate(t["hops"]) if h["ip"] == d.ip], [len(t["hops"]) - 1])   # ends at the destination
        self.assertEqual(t["hops"][-1]["methods"], ["tcp"])
        self.assertTrue(any(h.get("pings") for h in t["hops"]))
        self.assertIn(["udp", "tcp", "icmp"], [h["methods"] for h in t["hops"]])

    def test_the_resolver_never_uses_real_dns(self):
        _res, code = customtrace.start(self.lk, customtrace.Gate(), {"target": "no-such-host.example.net"}, resolver=self.lk.resolver)
        self.assertEqual(code, 400)

    def test_home_is_toronto_whatever_the_machine(self):
        me = demo.DemoPops().whereami()
        self.assertEqual((me["lat"], me["lon"], me["city"]), (43.65, -79.38, "Toronto"))
        g = demo.DemoGeo(None, None).lookup(self.w.dests[0].ip)
        self.assertEqual(g["city"], self.w.dests[0].city)


if __name__ == "__main__":
    unittest.main()
