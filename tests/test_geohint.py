import unittest

from pewpew import geohint
from pewpew.geohint import city_lookup, from_hostname, is_coarse


class HostnameTest(unittest.TestCase):
    def city(self, name, cc=None):
        p, _ = from_hostname(name, cc)
        return p and p["city"]

    def test_airport_codes(self):
        self.assertEqual(self.city("po4.yto20-0100-0002-01sw.ntwk.msn.net"), "Toronto")
        self.assertEqual(self.city("be40.br03.nyc06.as3491.net"), "New York")
        self.assertEqual(self.city("ae1025.pr04.lga1.tfbnw.net"), "New York")

    def test_clli_and_words(self):
        self.assertEqual(self.city("ae-1.r20.sttlwa01.us.bb.gin.ntt.net"), "Seattle")
        self.assertEqual(from_hostname("akamai_bx08-toroonxnzb9.net.bell.ca")[1], "CLLI code")
        self.assertEqual(self.city("if-bundle-8-2.qcore2.av2-amsterdam.as6453.net"), "Amsterdam")

    def test_bare_codes_need_country(self):
        # "chi-bb2" alone is too weak; with a matching country it's accepted
        self.assertIsNone(self.city("chi-bb2-link.ip.twelve99.net"))
        self.assertEqual(self.city("chi-bb2-link.ip.twelve99.net", "US"), "Chicago")
        self.assertIsNone(self.city("chi-bb2-link.ip.twelve99.net", "SE"))
        # Akamai's "icn" is a network name, not Seoul; the numbered "for01" wins
        self.assertEqual(self.city("ae5.r01.for01.icn.netarch.akamai.com"), "Fortaleza")
        # numbered short city codes are site codes and stand alone (Hurricane Electric's Toronto)
        self.assertEqual(self.city("port-channel1.core2.tor1.he.net"), "Toronto")
        self.assertIsNone(self.city("tor.example.net"))

    def test_hurricane_electric_site_codes(self):
        # HE names its sites with its own codes (ash = Ashburn, fmt = Fremont) next to airport codes
        from pewpew import hints
        hints.load()
        self.assertEqual(self.city("100ge0-36.core1.ash1.he.net"), "Ashburn")
        self.assertEqual(self.city("core2.fmt2.he.net"), "Fremont")
        self.assertEqual(self.city("core1.fra1.he.net"), "Frankfurt")
        self.assertIsNone(self.city("ash1.example.net"))

    def test_registrable_domain_ignored_and_misc(self):
        self.assertIsNone(self.city("www.paris.com"))   # the domain itself says nothing about location
        self.assertEqual(from_hostname(""), (None, None))
        self.assertEqual(from_hostname(None), (None, None))

    def test_city_lookup_and_coarse(self):
        self.assertEqual(city_lookup("San Francisco")["cc"], "US")
        self.assertEqual(city_lookup("st. louis", "US")["city"], "St. Louis")
        self.assertIsNone(city_lookup("Toronto", "US"))
        self.assertTrue(is_coarse(None))
        self.assertTrue(is_coarse({"lat": 37.7, "lon": -97.8, "radius": 1000, "city": ""}))
        self.assertFalse(is_coarse({"lat": 43.6, "lon": -79.4, "radius": 20, "city": "Toronto"}))

    def test_gazetteer_sane(self):
        for name, cc, lat, lon, *_ in geohint.PLACES:
            self.assertTrue(-90 <= lat <= 90 and -180 <= lon <= 180, name)
            self.assertEqual(len(cc), 2, name)


if __name__ == "__main__":
    unittest.main()
