import os
import tempfile
import unittest
from unittest import mock

from pewpew.geoip import geo
from pewpew.geoip.geo import MMDB, Geo, find_dbs, is_anycast
from tests.helpers import build_mmdb, city


class MMDBTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        home = mock.patch.object(geo, "DEFAULT_GEOIP_DIR", os.path.join(self.dir.name, "home"))   # not the real one
        home.start()
        self.addCleanup(home.stop)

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

    def test_find_dbs_takes_only_the_newest_dbip_month_from_the_default_folder(self):
        os.mkdir(self.path("home"))
        for month in ("2026-11", "2026-12", "2026-10"):
            build_mmdb(self.path(f"home/dbip-city-lite-{month}.mmdb"), [("1.0.0.0/8", city(1, 2, "AU", "Australia"))],
                       db_type="DBIP-City-Lite")
        c, _ = find_dbs(here=self.path("nowhere"))
        self.assertEqual([os.path.basename(db.path) for db in c if db.path.startswith(self.dir.name)],
                         ["dbip-city-lite-2026-12.mmdb"])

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

    # ---- IPinfo MMDB files: flat records, mapped to the MaxMind shape
    def ipinfo(self, name, rec, db_type="ipinfo_location", net="203.0.113.0/24"):
        return build_mmdb(self.path(name), [(net, rec)], db_type=db_type)

    FLAT = {"network": "203.0.113.0/24", "city": "Springfield", "region": "Exampleshire", "region_code": "EX",
            "country": "Exampleland", "country_code": "xl", "continent": "Europe", "continent_code": "EU",
            "latitude": 50.25, "longitude": 8.5, "timezone": "Etc/UTC", "postal_code": "00000", "radius": 25}

    def test_ipinfo_location_maps_to_a_city_fix_with_its_radius(self):
        path = self.ipinfo("ipinfo_location.mmdb", self.FLAT)
        (db,), asn = find_dbs([path], here=self.dir.name)
        self.assertEqual((db.flavour, db.kind, asn), ("ipinfo", "city", None))
        g = Geo(db).lookup("203.0.113.9")
        self.assertEqual((g["lat"], g["lon"], g["radius"], g["city"], g["cc"], g["country"]),
                         (50.25, 8.5, 25, "Springfield", "XL", "Exampleland"))
        self.assertEqual(g["geo_votes"][0]["db"], "ipinfo_location.mmdb")

    def test_ipinfo_layouts_and_odd_values(self):
        compat = {"Lat": 1.5, "Lng": "2.5", "Country": "XL", "Country_name": "Exampleland", "City": "Town", "Geoname_id": "1"}
        g = Geo(MMDB(self.ipinfo("ipinfo_compat.mmdb", compat))).lookup("203.0.113.1")
        self.assertEqual((g["lat"], g["lon"], g["cc"], g["country"], g["city"]), (1.5, 2.5, "XL", "Exampleland", "Town"))
        self.assertIsNone(g["radius"])                                 # no radius field: nothing invented, and no string for pewpath to compare
        nested = {"geo": {"latitude": 3.0, "longitude": 4.0, "country_code": "XL", "radius": 7}}
        g = Geo(MMDB(self.ipinfo("ipinfo_nested.mmdb", nested))).lookup("203.0.113.1")
        self.assertEqual((g["lat"], g["radius"]), (3.0, 7))
        for bad in ({"latitude": "n/a", "longitude": 1, "country_code": "XL"}, {"latitude": 95, "longitude": 1, "country_code": "XL"}):
            g = Geo(MMDB(self.ipinfo("ipinfo_bad.mmdb", bad))).lookup("203.0.113.1")
            self.assertNotEqual(g.get("lat"), bad["latitude"])             # an unreadable fix is dropped, the country kept
            self.assertEqual(g["cc"], "XL")

    def test_ipinfo_is_recognised_by_name_type_or_record_shape(self):
        by_name = MMDB(self.ipinfo("ipinfo_whatever.mmdb", self.FLAT, db_type="mystery"))
        by_type = MMDB(self.ipinfo("plain.mmdb", self.FLAT, db_type="IPinfo Location"))
        by_shape = MMDB(self.ipinfo("plain2.mmdb", self.FLAT, db_type="mystery"))
        for db in (by_name, by_type, by_shape):
            self.assertEqual((db.flavour, db.kind), ("ipinfo", "city"), db.path)
        plain = MMDB(self.ipinfo("country.mmdb", {"country": {"iso_code": "XL"}}, db_type="GeoIP2-Country"))
        self.assertEqual((plain.flavour, plain.kind), ("maxmind", None))
        unknown = MMDB(self.ipinfo("odd.mmdb", {"foo": 1}, db_type="mystery"))
        self.assertIsNone(unknown.kind)

    def test_ipinfo_asn_fills_the_asn_slot_and_privacy_is_ignored(self):
        a = self.ipinfo("ipinfo_asn.mmdb", {"network": "203.0.113.0/24", "asn": "AS64500", "name": "Example Net",
                                            "domain": "example.net", "type": "isp", "country": "XL"}, db_type="ipinfo_asn")
        priv = self.ipinfo("ipinfo_privacy.mmdb", {"hosting": True, "vpn": False}, db_type="ipinfo_privacy")
        c, asn = find_dbs([priv, a], here=self.dir.name)
        self.assertEqual((c, asn.path), ([], a))
        g = Geo(None, asn).lookup("203.0.113.5")
        self.assertEqual((g["asn"], g["as_name"]), (64500, "Example Net"))
        self.assertEqual(Geo(None, asn).lookup("198.51.100.1"), {})
        junk = MMDB(self.ipinfo("ipinfo_asn2.mmdb", {"asn": "not a number"}, db_type="ipinfo_asn"))
        self.assertEqual(Geo(None, junk).lookup("203.0.113.5"), {})

    def test_ipinfo_is_found_in_the_geoip_folder(self):
        self.ipinfo("ipinfo_location.mmdb", self.FLAT)
        self.ipinfo("ipinfo_extra.mmdb", self.FLAT)
        c, _ = find_dbs([], here=self.dir.name)
        self.assertEqual(sorted(os.path.basename(d.path) for d in c), ["ipinfo_extra.mmdb", "ipinfo_location.mmdb"])

    def test_at_equal_age_an_ipinfo_file_sets_the_place_and_geolite_votes(self):
        mm = build_mmdb(self.path("GeoLite2-City.mmdb"), [("203.0.113.0/24", city(50.0, 8.0, "XL", "Exampleland", "Oldtown", 100))])
        ip = self.ipinfo("ipinfo_location.mmdb", self.FLAT)
        c, _ = find_dbs([mm, ip], here=self.dir.name)
        g = Geo(c, clock=lambda: 1_700_000_000 + 86400).lookup("203.0.113.5")      # both files built 1700000000
        self.assertEqual((g["city"], g["radius"], len(g["geo_votes"])), ("Springfield", 25, 2))
        c, _ = find_dbs([mm, ip], here=self.dir.name)
        self.assertEqual(Geo(c, order="file", clock=lambda: 1_700_000_000 + 86400).lookup("203.0.113.5")["city"], "Oldtown")

    def test_is_anycast(self):
        self.assertEqual(is_anycast("104.16.132.229"), "cloudflare")
        self.assertEqual(is_anycast("2606:4700::1111"), "cloudflare")
        self.assertIsNone(is_anycast("3.3.3.3"))
        self.assertIsNone(is_anycast("nonsense"))


if __name__ == "__main__":
    unittest.main()
