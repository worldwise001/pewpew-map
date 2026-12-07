import unittest

from pewpew.packets import hopest


class HopsFromTtlTest(unittest.TestCase):
    def test_common_starting_values(self):
        self.assertEqual(hopest.hops_from_ttl(57), 7)     # 64 - 57
        self.assertEqual(hopest.hops_from_ttl(120), 8)    # 128 - 120
        self.assertEqual(hopest.hops_from_ttl(250), 5)    # 255 - 250
        self.assertEqual(hopest.hops_from_ttl(64), 0)
        self.assertEqual(hopest.hops_from_ttl("57"), 7)

    def test_boundaries_between_starting_values(self):
        self.assertIsNone(hopest.hops_from_ttl(65))   # 128 - 65 = 63: not a path length
        self.assertEqual(hopest.hops_from_ttl(100), 28)   # 128 - 100
        self.assertEqual(hopest.hops_from_ttl(129), None)   # 255 - 129 = 126

    def test_odd_values_are_dropped(self):
        self.assertIsNone(hopest.hops_from_ttl(1))        # 63 hops: multicast or a reset TTL
        self.assertEqual(hopest.hops_from_ttl(30), 34)    # implausible but inside the limit: a 32 start would be 2; it stays an estimate
        self.assertIsNone(hopest.hops_from_ttl(0))
        self.assertIsNone(hopest.hops_from_ttl(256))
        self.assertIsNone(hopest.hops_from_ttl(-3))
        self.assertIsNone(hopest.hops_from_ttl(None))
        self.assertIsNone(hopest.hops_from_ttl("x"))


class EstimateTest(unittest.TestCase):
    def test_median_of_recent_packets(self):
        self.assertEqual(hopest.estimate([57, 57, 57]), 7)
        self.assertEqual(hopest.estimate([57, 56, 57, 50, 57]), 7)   # one stray path does not move it
        self.assertEqual(hopest.estimate([57, 56, 55]), 8)           # 7, 8, 9

    def test_needs_enough_usable_samples(self):
        self.assertIsNone(hopest.estimate([]))
        self.assertIsNone(hopest.estimate(None))
        self.assertIsNone(hopest.estimate([57, 57]))
        self.assertIsNone(hopest.estimate([57, 57, 1, 0]))   # the unusable ones do not count
        self.assertEqual(hopest.estimate([57, 57], min_samples=2), 7)


class SuspectTest(unittest.TestCase):
    def test_note_only_when_far_apart(self):
        self.assertIsNone(hopest.trace_suspect(10, 12))
        self.assertIsNone(hopest.trace_suspect(10, 14))   # the limit itself
        self.assertIn("about 20 hops", hopest.trace_suspect(10, 20))
        self.assertIn("hop 30", hopest.trace_suspect(30, 8))
        self.assertIsNone(hopest.trace_suspect(10, None))
        self.assertIsNone(hopest.trace_suspect(None, 10))


class MissingTest(unittest.TestCase):
    def test_missing_hops(self):
        self.assertEqual(hopest.missing_hops(12, 7), 5)
        self.assertIsNone(hopest.missing_hops(7, 7))
        self.assertIsNone(hopest.missing_hops(5, 7))
        self.assertIsNone(hopest.missing_hops(None, 7))
        self.assertIsNone(hopest.missing_hops(9, None))


if __name__ == "__main__":
    unittest.main()
