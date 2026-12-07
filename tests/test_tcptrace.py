import unittest

from pewpew.trace import tcptrace as tt


def hop(ttl, ip="", method="udp"):
    return {"ttl": ttl, "ip": ip, "rtt": 1.0 if ip else None, "method": method}


DST = "8.8.4.4"


class ReachTest(unittest.TestCase):
    def test_reached_and_last_ttl(self):
        hops = [hop(1, "9.9.9.1"), hop(2), hop(3, "8.8.4.4")]
        self.assertTrue(tt.reached(hops, DST))
        self.assertEqual(tt.last_ttl(hops), 3)
        self.assertFalse(tt.reached(hops[:2], DST))
        self.assertEqual(tt.last_ttl([hop(1), hop(2)]), 0)
        self.assertEqual(tt.last_ttl([]), 0)
        self.assertTrue(tt.reached([hop(1, "2001:4860:4860:0:0:0:0:8888")], "2001:4860:4860::8888"))   # spelled differently

    def test_retry_only_for_global_destinations_not_reached(self):
        self.assertTrue(tt.needs_retry([hop(1, "9.9.9.1"), hop(2)], DST))
        self.assertTrue(tt.needs_retry([], DST))
        self.assertFalse(tt.needs_retry([hop(1, "9.9.9.1"), hop(2, DST)], DST))
        self.assertFalse(tt.needs_retry([], "192.168.1.5"))
        self.assertFalse(tt.needs_retry([], "198.51.100.7"))   # documentation range: not global
        self.assertFalse(tt.needs_retry([], "nonsense"))


class FurtherTest(unittest.TestCase):
    def test_reaching_the_destination_beats_not(self):
        old = [hop(1, "9.9.9.1"), hop(2, "9.9.9.2"), hop(3, "9.9.9.3"), hop(4)]
        new = [hop(1, "9.9.9.1", "tcp"), hop(2, "9.9.9.2", "tcp")]
        self.assertFalse(tt.further(new, old, DST))          # fewer answers, not there
        self.assertTrue(tt.further(new + [hop(3, DST, "tcp")], old, DST))
        self.assertFalse(tt.further(old, new + [hop(3, DST, "tcp")], DST))

    def test_neither_reached_goes_by_the_last_answer(self):
        old = [hop(1, "9.9.9.1"), hop(2, "9.9.9.2"), hop(3)]
        self.assertTrue(tt.further([hop(1, "9.9.9.1"), hop(2, "9.9.9.2"), hop(3, "9.9.9.3")], old, DST))
        self.assertFalse(tt.further(old, old, DST))
        self.assertFalse(tt.further([], old, DST))


class CombineTest(unittest.TestCase):
    def test_tcp_hops_win_but_udp_answers_fill_where_tcp_was_silent(self):
        old = [hop(1, "9.9.9.1"), hop(2, "9.9.9.2"), hop(3), hop(4)]
        new = [hop(1, "9.9.9.1", "tcp"), hop(2, "", "tcp"), hop(3, "9.9.9.3", "tcp"), hop(4, DST, "tcp")]
        out = tt.combine(new, old, DST)
        self.assertEqual([h["ip"] for h in out], ["9.9.9.1", "9.9.9.2", "9.9.9.3", DST])
        self.assertEqual([h["method"] for h in out], ["udp", "udp", "tcp", "tcp"])
        self.assertIs(out[0], old[0])   # the same object: what the page already showed

    def test_a_different_router_at_the_same_ttl_is_the_tcp_one(self):
        old = [hop(1, "9.9.9.1"), hop(2, "9.9.9.2")]
        new = [hop(1, "9.9.9.1", "tcp"), hop(2, "9.9.9.77", "tcp"), hop(3, DST, "tcp")]
        out = tt.combine(new, old, DST)
        self.assertEqual([h["ip"] for h in out], ["9.9.9.1", "9.9.9.77", DST])

    def test_hops_only_the_old_run_has_are_kept_in_order(self):
        old = [hop(1, "9.9.9.1"), hop(2), hop(3, "9.9.9.3")]
        new = [hop(1, "9.9.9.1", "tcp"), hop(2, "9.9.9.2", "tcp")]
        out = tt.combine(new, old, DST)
        self.assertEqual([h["ttl"] for h in out], [1, 2, 3])

    def test_nothing_is_listed_past_the_destination(self):
        old = [hop(1, "192.0.2.1"), hop(2, "192.0.2.2")] + [hop(n) for n in range(3, 31)]   # UDP ran to the limit
        new = [hop(1, "192.0.2.1", "tcp"), hop(2, "", "tcp"), hop(3, "198.51.100.1", "tcp"), hop(4, "203.0.113.9", "tcp")]
        out = tt.combine(new, old, "203.0.113.9")
        self.assertEqual([h["ttl"] for h in out], [1, 2, 3, 4])
        self.assertEqual(out[-1]["ip"], "203.0.113.9")

    def test_upto_leaves_a_trace_that_did_not_reach_alone(self):
        hops = [hop(1, "192.0.2.1"), hop(2), hop(3, "198.51.100.1"), hop(4)]
        self.assertEqual(tt.upto(hops, "203.0.113.9"), hops)          # another address answering is not the destination
        self.assertEqual(tt.upto(hops, "198.51.100.1"), hops[:3])
        self.assertEqual(tt.upto([hop(1, "2001:db8:0:0::9"), hop(2)], "2001:db8::9"), [hop(1, "2001:db8:0:0::9")])


class ArgsTest(unittest.TestCase):
    def test_arguments_by_system(self):
        self.assertEqual(tt.args(4, 443, "darwin"), ["-P", "tcp", "-p", "443", "-e"])
        self.assertIsNone(tt.args(6, 443, "darwin"))
        self.assertEqual(tt.args(4, 80, "linux"), ["-T", "-p", "80"])
        self.assertEqual(tt.args(6, 80, "linux"), ["-T", "-p", "80"])

    def test_unusable_only_when_refused_without_a_hop(self):
        self.assertEqual(tt.unusable([hop(1, "9.9.9.1")], 1), "")
        self.assertEqual(tt.unusable([], 0), "")           # ran to the end and nothing answered: usable, just no luck
        self.assertEqual(tt.unusable([], -9), "")          # killed by us
        self.assertIn("privileges", tt.unusable([], 1, "You do not have enough\nprivileges to use this traceroute method."))
        self.assertIn("status 2", tt.unusable([], 2, ""))


if __name__ == "__main__":
    unittest.main()
