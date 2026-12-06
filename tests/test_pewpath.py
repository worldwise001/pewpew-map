import unittest

from pewpew import pewpath


def hop(ttl, asn=None, **kw):
    return dict(ttl=ttl, ip=f"192.0.2.{ttl}", asn=asn, **kw)


class SharedExchangesTest(unittest.TestCase):
    NAMES = {1: {"DE-CIX Frankfurt", "AMS-IX", "LINX"}, 2: {"AMS-IX", "DE-CIX Frankfurt"}, 3: set()}

    def guess(self, hops):
        return [h.get("ix_guess") for h in pewpath.annotate_shared_ixs(hops, lambda a: self.NAMES[a])]

    def test_exchanges_both_networks_are_members_of(self):
        self.assertEqual(self.guess([hop(1, 1), hop(2, 1), hop(3, 2), hop(4, 3)]),
                         [None, None, ["AMS-IX", "DE-CIX Frankfurt"], None])   # AS3 is a member of none

    def test_a_hop_on_the_exchange_lan_already_says_where(self):
        self.assertEqual(self.guess([hop(1, 1), hop(2, ix={"name": "AMS-IX"}), hop(3, 2)]), [None, None, None])

    def test_an_earlier_exchange_hop_does_not_carry_over(self):
        hops = [hop(1, 1), hop(2, ix={"name": "LINX"}), hop(3, 2), hop(4, 1), hop(5, 2)]
        self.assertEqual(self.guess(hops)[4], ["AMS-IX", "DE-CIX Frankfurt"])


class HopPlacementTest(unittest.TestCase):
    def test_exchange_hop_is_placed_at_the_exchange_not_its_owners_hq(self):
        h = pewpath.refine_hop_geo(hop(5, 64500, geo={"lat": 37.75, "lon": -97.8, "radius": 1000, "cc": "US"},
                                         ix={"name": "DE-CIX Frankfurt", "city": "Frankfurt", "country": "DE"}))
        self.assertEqual((h["geo"]["city"], h["geo"]["cc"], h["geo_src"]), ("Frankfurt", "DE", "ix"))

    def test_a_precise_fix_on_an_exchange_hop_is_kept(self):
        h = pewpath.refine_hop_geo(hop(5, geo={"lat": 50.1, "lon": 8.7, "radius": 10, "city": "Frankfurt am Main"},
                                         ix={"name": "DE-CIX Frankfurt", "city": "Frankfurt", "country": "DE"}))
        self.assertEqual(h["geo_src"], "geoip")

    def test_a_strong_name_beats_a_precise_but_wrong_geoip_fix(self):
        from pewpew import hints
        hints.load()
        name = "hundredgige0-0-0-7.core3.tor2.he.net"
        lauderdale = {"lat": 26.139, "lon": -80.121, "radius": 5, "cc": "US", "city": "Fort Lauderdale"}
        h = pewpath.refine_hop_geo(hop(9, name=name, geo=dict(lauderdale)))
        self.assertEqual((h["geo"]["city"], h["geo"]["cc"]), ("Toronto", "CA"))
        # agreeing, trusted-source and weak-name cases leave GeoIP alone
        near = {"lat": 43.7, "lon": -79.4, "radius": 5, "cc": "CA", "city": "North York"}
        self.assertEqual(pewpath.refine_hop_geo(hop(9, name=name, geo=dict(near)))["geo_src"], "geoip")
        self.assertEqual(pewpath.refine_hop_geo(hop(9, name=name, geo=dict(lauderdale, loc_src="hint")))["geo_src"], "geoip")
        weak = pewpath.refine_hop_geo(hop(9, name="chi-bb2.example.net", geo=dict(lauderdale)))
        self.assertEqual(weak["geo"]["city"], "Fort Lauderdale")

    def test_he_site_codes(self):
        from pewpew import hints
        hints.load()
        h = pewpath.refine_hop_geo(hop(3, name="100ge0-36.core1.ash1.he.net", geo={"cc": "US", "radius": 1000,
                                                                                    "lat": 37.75, "lon": -97.8}))
        self.assertEqual(h["geo"]["city"], "Ashburn")

    def test_path_counts_the_hops_after_the_last_placed_one(self):
        far = {"lat": 37.75, "lon": -97.8, "radius": 1000, "cc": "US"}      # a centroid: skipped
        ams = {"lat": 52.37, "lon": 4.9, "radius": 20, "city": "Amsterdam", "cc": "NL"}
        r = pewpath.placed_path([hop(1, geo=far), hop(2, geo=ams), hop(3, geo=ams), hop(4), hop(5, geo=far)])
        self.assertEqual((r["tail"], len(r["path"]), [x["ttl"] for x in r["hops"][0]]), (2, 1, [2, 3]))
        self.assertIsNone(pewpath.placed_path([hop(1, geo=far)]))


if __name__ == "__main__":
    unittest.main()
