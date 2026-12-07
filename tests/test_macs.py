import types
import unittest

from pewpew.packets import macs


def host(mac="", vendor=""):
    return types.SimpleNamespace(mac=mac, vendor=vendor, mac_hist=[], mac_pend=None)


class MacTest(unittest.TestCase):
    def test_private_and_oui(self):
        for first in ("02", "06", "0a", "0E", "1a", "fe"):
            self.assertTrue(macs.is_private(first + ":11:22:33:44:55"), first)
        for first in ("00", "04", "08", "a4", "f0"):
            self.assertFalse(macs.is_private(first + ":11:22:33:44:55"), first)
        self.assertFalse(macs.is_private(""))
        self.assertEqual(macs.oui("A4:83:E7:12:34:56"), "a4:83:e7")
        self.assertEqual(macs.oui("a4-83-e7-12-34-56"), "a4:83:e7")
        self.assertEqual((macs.oui(""), macs.oui("junk"), macs.oui("zz:00:00:00:00:00")), ("", "", ""))

    def test_first_mac_is_learned_and_the_vendor_may_arrive_later(self):
        h = host()
        self.assertIsNone(macs.update(h, "", "Acme", 1))
        self.assertEqual(macs.update(h, "A4:83:E7:00:00:01", "", 10), "set")
        self.assertEqual((h.mac, h.vendor), ("a4:83:e7:00:00:01", ""))
        self.assertIsNone(macs.update(h, "a4:83:e7:00:00:01", "", 11))
        self.assertEqual(macs.update(h, "a4:83:e7:00:00:01", "Acme", 12), "vendor")   # the OUI lookup answered late
        self.assertEqual(h.vendor, "Acme")
        self.assertEqual([(e["first"], e["last"], e["vendor"]) for e in h.mac_hist], [(10, 12, "Acme")])

    def test_a_different_mac_needs_consecutive_sightings(self):
        h = host("aa:00:00:00:00:01", "Old")
        h.mac_hist.append({"mac": h.mac, "vendor": "Old", "first": 1, "last": 1})
        self.assertIsNone(macs.update(h, "bb:00:00:00:00:02", "New", 5))
        self.assertIsNone(macs.update(h, "aa:00:00:00:00:01", "Old", 6))   # the old one again: the candidate is dropped
        self.assertIsNone(macs.update(h, "bb:00:00:00:00:02", "New", 7))
        self.assertIsNone(macs.update(h, "bb:00:00:00:00:02", "New", 8))
        self.assertEqual(macs.update(h, "bb:00:00:00:00:02", "New", 9), "changed")
        self.assertEqual((h.mac, h.vendor), ("bb:00:00:00:00:02", "New"))
        self.assertEqual([e["mac"] for e in h.mac_hist], ["aa:00:00:00:00:01", "bb:00:00:00:00:02"])
        self.assertEqual(h.mac_hist[1]["first"], 9)

    def test_history_is_short_and_a_returning_mac_keeps_its_first_time(self):
        h = host()
        macs.update(h, "02:00:00:00:00:01", "", 1)
        for i in range(2, 8):
            for k in range(macs.CONFIRM):
                macs.update(h, "02:00:00:00:00:%02x" % i, "", 100 * i + k)
        self.assertEqual(len(h.mac_hist), macs.HIST_MAX)
        self.assertEqual(h.mac_hist[-1]["mac"], "02:00:00:00:00:07")
        for k in range(macs.CONFIRM):
            macs.update(h, "02:00:00:00:00:05", "", 1000 + k)
        self.assertEqual([e["mac"][-2:] for e in h.mac_hist], ["04", "06", "07", "05"][-macs.HIST_MAX:])
        self.assertEqual(h.mac_hist[-1]["first"], 502)
        self.assertTrue(all(e["private"] for e in macs.history(h)))

    def test_history_view(self):
        h = host()
        macs.update(h, "a4:83:e7:00:00:01", "Acme", 1)
        (e,) = macs.history(h)
        self.assertEqual((e["oui"], e["vendor"], e["private"], e["first"]), ("a4:83:e7", "Acme", False, 1))


if __name__ == "__main__":
    unittest.main()
