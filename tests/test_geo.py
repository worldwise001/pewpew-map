import os
import tempfile
import unittest

from pewpew import geo
from pewpew.geo import MMDB, Geo, find_dbs, is_anycast
from tests.helpers import build_mmdb, city


class MMDBTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)

    def path(self, name):
        return os.path.join(self.dir.name, name)

    def test_record_sizes_and_ip_versions(self):
        entries = [("81.2.69.0/24", city(51.5, -0.1, "GB", "United Kingdom", "London", 20)),
                   ("89.160.20.112/28", city(58.4, 15.6, "SE", "Sweden", "Linköping", 50))]
        for rs in (24, 28, 32):
            for ipv in (4, 6):
                with self.subTest(record_size=rs, ip_version=ipv):
                    db = MMDB(build_mmdb(self.path(f"c{rs}{ipv}.mmdb"), entries, record_size=rs, ip_version=ipv))
                    r = db.get("81.2.69.160")
                    self.assertEqual(r["city"]["names"]["en"], "London")
                    self.assertAlmostEqual(r["location"]["latitude"], 51.5)
                    self.assertEqual(db.get("89.160.20.120")["country"]["iso_code"], "SE")
                    self.assertIsNone(db.get("10.0.0.1"))

    def test_ipv6_lookup_and_types(self):
        rec = {"s": "x", "i": 70000, "neg": -5, "f": 1.5, "b": True, "l": [1, "two"], "big": 2 ** 40}
        db = MMDB(build_mmdb(self.path("v6.mmdb"), [("2001:db8::/32", rec)]))
        r = db.get("2001:db8::1")
        self.assertEqual(r, rec)
        self.assertIsNone(db.get("2001:db9::1"))

    def test_bad_file(self):
        p = self.path("junk.mmdb")
        with open(p, "wb") as fh:
            fh.write(b"not a database")
        with self.assertRaises(ValueError):
            MMDB(p)

    def test_corrupt_database_means_no_data_not_a_crash(self):
        from unittest import mock
        bad = mock.Mock()
        bad.get.side_effect = IndexError("mmap index out of range")
        self.assertEqual(Geo(bad, None).lookup("93.184.216.34"), {})
        loop = mock.Mock()
        loop.get.side_effect = RecursionError
        self.assertEqual(Geo(None, loop).lookup("93.184.216.34"), {})

    def test_geo_lookup_city_country_and_anycast(self):
        c = MMDB(build_mmdb(self.path("city.mmdb"), [
            ("81.2.69.0/24", city(51.5, -0.1, "GB", "United Kingdom", "London", 20)),
            ("8.8.8.0/24", city(37.751, -97.822, "US", "United States", None, 1000)),
            ("5.5.5.0/24", {"country": {"iso_code": "DE", "names": {"en": "Germany"}}}),
        ]))
        a = MMDB(build_mmdb(self.path("asn.mmdb"), [
            ("81.2.69.0/24", {"autonomous_system_number": 64500, "autonomous_system_organization": "Example"})],
            db_type="GeoLite2-ASN"))
        g = Geo(c, a)
        london = g.lookup("81.2.69.1")
        self.assertEqual((london["city"], london["cc"], london["asn"]), ("London", "GB", 64500))
        dns = g.lookup("8.8.8.8")  # anycast: GeoIP's Kansas centroid is dropped
        self.assertEqual(dns["anycast"], "google-dns")
        self.assertNotIn("lat", dns)
        de = g.lookup("5.5.5.5")   # country only -> centre of the country, flagged as such
        self.assertEqual(de["loc_src"], "country")
        self.assertEqual((de["lat"], de["lon"]), geo.COUNTRY_CENTER["DE"])
        self.assertIs(g.lookup("81.2.69.1"), london)  # cached
        self.assertIn("GeoLite2-City", g.describe())
        self.assertEqual(Geo(None, None).lookup("1.2.3.4"), {})

    def test_find_dbs(self):
        cp = build_mmdb(self.path("GeoLite2-City.mmdb"), [("1.0.0.0/8", city(1, 2, "AU", "Australia"))])
        ap = build_mmdb(self.path("my-asn.mmdb"), [("1.0.0.0/8", {"autonomous_system_number": 1})],
                        db_type="GeoLite2-ASN")
        junk = self.path("junk.mmdb")
        open(junk, "wb").close()
        c, a = find_dbs([junk, ap], here=self.dir.name)
        self.assertEqual([db.path for db in c], [cp])
        self.assertEqual(a.path, ap)

    def test_find_dbs_keeps_every_city_database_once(self):
        c1 = build_mmdb(self.path("GeoLite2-City.mmdb"), [("1.0.0.0/8", city(1, 2, "AU", "Australia"))])
        c2 = build_mmdb(self.path("other-city.mmdb"), [("1.0.0.0/8", city(1, 2, "AU", "Australia"))])
        c, a = find_dbs([c2, c1, c2], here=self.dir.name)   # c1 is also found in `here`
        self.assertEqual([db.path for db in c], [c2, c1])
        self.assertIsNone(a)

    def test_several_city_databases_vote(self):
        def db(name, lat, lon, cc, cty, rad=20):
            return MMDB(build_mmdb(self.path(name), [("81.2.69.0/24", city(lat, lon, cc, cc, cty, rad))]))
        one = db("a.mmdb", 51.5, -0.1, "GB", "London")
        near = db("b.mmdb", 51.9, 0.3, "GB", "Chelmsford")        # ~50 km away: agrees
        far = db("c.mmdb", 40.7, -74.0, "US", "New York")         # an ocean away: disagrees
        g = Geo([one, near]).lookup("81.2.69.1")
        self.assertEqual((g["city"], g["radius"], [v["db"] for v in g["geo_votes"]]), ("London", 20, ["a.mmdb", "b.mmdb"]))
        g = Geo([one, far]).lookup("81.2.69.1")
        self.assertEqual(g["city"], "London")                      # the first database still sets the fix...
        self.assertGreaterEqual(g["radius"], 500)                  # ...but it is no longer precise: country-level
        self.assertEqual(len(g["geo_votes"]), 2)
        solo = Geo(one).lookup("81.2.69.1")                        # exactly one database works as before
        self.assertEqual((solo["radius"], len(solo["geo_votes"])), (20, 1))
        self.assertEqual(Geo([one, far]).describe().count("GeoLite2-City"), 2)

    def test_a_database_that_does_not_know_the_address_does_not_vote(self):
        one = MMDB(build_mmdb(self.path("a.mmdb"), [("81.2.69.0/24", city(51.5, -0.1, "GB", "United Kingdom", "London", 20))]))
        none = MMDB(build_mmdb(self.path("b.mmdb"), [("5.5.5.0/24", city(1, 1, "DE", "Germany", "Berlin", 20))]))
        g = Geo([none, one]).lookup("81.2.69.1")
        self.assertEqual((g["city"], len(g["geo_votes"])), ("London", 1))

    def test_is_anycast(self):
        self.assertEqual(is_anycast("104.16.132.229"), "cloudflare")
        self.assertEqual(is_anycast("2606:4700::1111"), "cloudflare")
        self.assertIsNone(is_anycast("3.3.3.3"))
        self.assertIsNone(is_anycast("nonsense"))


if __name__ == "__main__":
    unittest.main()
