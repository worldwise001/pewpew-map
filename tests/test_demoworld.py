import ipaddress
import itertools
import re
import unittest

from pewpew.packets import demoworld as dw

DOC = [ipaddress.ip_network(n) for n in ("192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24", "2001:db8::/32")]
NAME = re.compile(r"(^|\.)example(-[a-z]+)?\.(com|net|org)$")


def in_doc(ip):
    a = ipaddress.ip_address(ip)
    return any(a.version == n.version and a in n for n in DOC)


class WorldTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.w = dw.World()

    def test_home_is_downtown_toronto_and_no_more_precise(self):
        self.assertEqual(dw.HOME, (43.65, -79.38))
        self.assertEqual(dw.HOME_CITY, "Toronto")

    def test_every_address_is_from_a_documentation_range_or_the_private_lan(self):
        for ip in self.w.by_ip:
            self.assertTrue(in_doc(ip), ip)
        for d in self.w.dests:
            for r in d.path:
                self.assertTrue(in_doc(r.ip), r.ip)
        self.assertTrue(ipaddress.ip_address(dw.GATEWAY).is_private)

    def test_names_and_operators_are_made_up(self):
        for x in self.w.by_ip.values():
            if x.name:
                self.assertRegex(x.name, NAME, x.name)
        for asn, name, dom, _hq in dw.ORGS.values():
            self.assertTrue(64496 <= asn <= 64511, asn)
            self.assertTrue(name.startswith("Example"), name)
            self.assertRegex(dom, NAME)

    def test_world_is_the_same_every_time(self):
        other = dw.World()
        self.assertEqual([(d.ip, d.name, [r.ip for r in d.path]) for d in self.w.dests],
                         [(d.ip, d.name, [r.ip for r in d.path]) for d in other.dests])

    def test_a_good_trace_is_8_to_20_hops_and_reaches_its_destination(self):
        done = 0
        for d in self.w.dests:
            if d.outcome != "ok":
                continue
            t = self.w.trace(d.ip, dw.rng_for(3), "udp")
            if t[-1][1] == d.ip:
                done += 1
                self.assertTrue(8 <= len(t) <= 20, (d.name, len(t)))
        self.assertGreater(done, 20)

    def test_round_trip_time_fits_the_distance(self):
        for d in self.w.dests:
            t = self.w.trace(d.ip, dw.rng_for(5), "tcp" if d.outcome != "ok" else "udp")
            last = next((h for h in reversed(t) if h[1] == d.ip), None)
            if not last:
                continue
            km = dw.km_between(dw.HOME, dw.city_xy(d.city))
            floor = 0.01 * km * 1.0   # nothing beats the speed of light in fibre in a straight line
            self.assertGreaterEqual(last[2], floor, d.name)
            self.assertLessEqual(last[2], 0.01 * km * 2.0 + 60 + 120, d.name)   # inflation, last mile, a slow reply

    def test_rtt_grows_along_a_path_apart_from_slow_replies(self):
        d = self.w.by_name["objects.example-cloud.net"]
        t = [h for h in self.w.trace(d.ip, dw.rng_for(2)) if h[1]]
        rt = [h[2] for h in t]
        rises = sum(b >= a - 5 for a, b in itertools.pairwise(rt))
        self.assertGreaterEqual(rises, len(rt) - 4)

    def test_outcomes_cover_complete_filtered_and_foggy_traces(self):
        kinds = {"ok": 0, "tcp-fixes": 0, "fog": 0}
        for d in self.w.dests:
            udp = self.w.trace(d.ip, dw.rng_for(1), "udp")
            tcp = self.w.trace(d.ip, dw.rng_for(1), "tcp")
            reached_udp, reached_tcp = udp[-1][1] == d.ip, any(h[1] == d.ip for h in tcp)
            if reached_udp:
                kinds["ok"] += 1
            elif reached_tcp:
                kinds["tcp-fixes"] += 1
            else:
                kinds["fog"] += 1
                self.assertEqual(len(udp), dw.MAX_TTL)   # silence to the hop limit
        self.assertTrue(all(v >= 8 for v in kinds.values()), kinds)

    def test_some_traces_have_gaps_of_one_to_six_silent_hops(self):
        runs = set()
        for d in self.w.dests:
            run = 0
            for _, ip, _ in self.w.trace(d.ip, dw.rng_for(1), "tcp"):
                if ip:
                    if run:
                        runs.add(run)
                    run = 0
                else:
                    run += 1
        self.assertTrue({1, 2, 3} <= runs, runs)
        self.assertLessEqual(max(r for r in runs if r < 10), 6)

    def test_access_chain_has_unannounced_blocks_and_a_named_border_router(self):
        acc = self.w.access
        self.assertIsNone(self.w.asn(acc[0].ip))
        self.assertIsNone(self.w.asn(acc[1].ip))
        self.assertTrue(self.w.owner(acc[0].ip))
        self.assertTrue(self.w.rdns(acc[2].ip).startswith("bdr1.tor."))
        self.assertEqual(self.w.asn(acc[2].ip)["name"], "Example Telecom")
        self.assertEqual(self.w.geo(acc[0].ip)["city"], "Ottawa")   # the registry's address, not where the router is

    def test_a_transatlantic_path_via_halifax_and_cork(self):
        d = self.w.by_name["outlook.example.com"]
        cities = [r.true_city for r in d.path]
        legs = [c for i, c in enumerate(cities) if i == 0 or c != cities[i - 1]]
        self.assertEqual(legs[-5:], ["Toronto", "Montreal", "Halifax", "Cork", "London"][-5:] if len(legs) >= 5 else legs)
        self.assertTrue({"Halifax", "Cork", "London"} <= set(cities))
        self.assertLess(legs.index("Halifax"), legs.index("Cork"))
        self.assertLess(legs.index("Cork"), legs.index("London"))

    def test_passive_ttl_matches_the_hop_count(self):
        from pewpew.packets import hopest
        for d in self.w.dests[:20]:
            est = hopest.hops_from_ttl(self.w.passive_ttl(d.ip, dw.rng_for(1)))
            self.assertLessEqual(abs(est - d.hops), 2, d.name)

    def test_unknown_address_gets_a_stable_stand_in(self):
        a = self.w.trace("203.0.113.250", dw.rng_for(1))
        b = self.w.trace("203.0.113.250", dw.rng_for(1))
        self.assertEqual(a, b)
        self.assertEqual(a[-1][1], "203.0.113.250")

    def test_resolver_knows_only_demo_names(self):
        self.assertEqual(self.w.resolve("www.example.com"), [self.w.by_name["www.example.com"].ip])
        self.assertEqual(self.w.resolve("real-site.invalid"), [])


if __name__ == "__main__":
    unittest.main()
