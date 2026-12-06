import json
import os
import tempfile
import unittest
from unittest import mock

from pewpew import cloud, geohint, hints
from pewpew.geo import Geo

AWS = {"prefixes": [
    {"ip_prefix": "3.208.0.0/12", "region": "us-east-1", "service": "AMAZON"},
    {"ip_prefix": "3.208.0.0/12", "region": "us-east-1", "service": "EC2"},
    {"ip_prefix": "52.84.0.0/15", "region": "GLOBAL", "service": "CLOUDFRONT"},
    {"ip_prefix": "15.230.0.0/16", "region": "us-nowhere-9", "service": "EC2"}],
    "ipv6_prefixes": [{"ipv6_prefix": "2600:1f18::/33", "region": "us-east-1", "service": "EC2"}]}
GCP = {"prefixes": [{"ipv4Prefix": "34.0.0.0/20", "scope": "europe-west3", "service": "Google Cloud"},
                    {"ipv4Prefix": "34.1.0.0/20", "scope": "global", "service": "Google Cloud"}]}
ORACLE = {"regions": [{"region": "us-ashburn-1", "cidrs": [{"cidr": "129.213.0.0/16", "tags": ["OCI"]}]},
                      {"region": "eu-cardiff-1", "cidrs": [{"cidr": "132.145.0.0/16", "tags": ["OCI"]}]}]}
FEED = "# geofeed\n164.90.128.0/20,US,US-NJ,Clifton,\n172.105.0.0/19,CA,CA-ON,Toronto,\n10.0.0.0/8,ZZ,,Atlantis,\nbad\n"


class CloudTest(unittest.TestCase):
    def ranges(self):
        c = cloud.CloudRanges()
        for entries in (cloud.parse_aws(AWS), cloud.parse_gcp(GCP), cloud.parse_oracle(ORACLE),
                        cloud.parse_geofeed(FEED, "digitalocean")):
            c.add(entries)
        return c

    def test_regions_and_cdn(self):
        c = self.ranges()
        ec2 = c.lookup("3.210.1.1")
        self.assertEqual((ec2["provider"], ec2["region"], ec2["place"]["city"]), ("aws", "us-east-1", "Ashburn"))
        self.assertEqual(c.lookup("52.84.150.11")["cdn"], "cloudfront")
        self.assertIsNone(c.lookup("15.230.1.1")["place"])            # unknown region: no guess
        self.assertEqual(c.lookup("2600:1f18::1")["place"]["city"], "Ashburn")
        self.assertEqual(c.lookup("34.0.1.1")["place"]["city"], "Frankfurt")
        self.assertIsNone(c.lookup("34.1.1.1")["place"])
        self.assertEqual(c.lookup("129.213.5.5")["place"]["city"], "Ashburn")
        self.assertEqual(c.lookup("132.145.5.5")["place"]["city"], "Cardiff")
        self.assertEqual(c.lookup("164.90.130.1")["place"]["city"], "Clifton")
        self.assertEqual(c.lookup("172.105.1.1")["place"]["city"], "Toronto")
        self.assertIsNone(c.lookup("8.8.8.8"))
        self.assertIsNone(c.lookup("not-an-ip"))

    def test_load_uses_cache_and_survives_errors(self):
        store = mock.Mock()
        store.get.side_effect = lambda kind, name, age: {"json": AWS} if name == "aws" else None
        c = cloud.CloudRanges(store)
        with mock.patch("urllib.request.urlopen", side_effect=OSError("offline")):
            changed = []
            c.load(lambda: changed.append(1))
        self.assertEqual(c.lookup("3.210.1.1")["region"], "us-east-1")
        self.assertIn("gcp", c.errors)
        self.assertEqual(changed, [1])
        off = cloud.CloudRanges(offline=True)
        off.load()
        self.assertEqual(off.loaded, {})

    def test_geo_priority(self):
        g = Geo(None, None, cloud=self.ranges())
        self.assertEqual(g.lookup("3.210.1.1")["loc_src"], "cloud")
        cf = g.lookup("52.84.150.11")
        self.assertEqual((cf["cdn"], cf["loc_src"]), ("cloudfront", "cdn"))
        self.assertNotIn("lat", cf)


class HintsTest(unittest.TestCase):
    def tearDown(self):
        geohint.RULES = None

    def test_shipped_file_is_generic_and_valid(self):
        h = hints.Hints().load([hints.DEFAULT_FILES[0]])
        self.assertEqual(h.errors, [])
        self.assertTrue(h.rules and h.edge_asns)
        self.assertEqual(h.prefixes, [])   # shipped hints never pin specific addresses

    def test_rules_asns_and_prefixes(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "mine.json")
            with open(p, "w") as fh:
                json.dump({"asn": {"AS64500": {"kind": "edge"}, "64501": {"city": "Toronto", "cc": "CA"}, "x": {}},
                           "prefix": {"203.0.113.0/24": {"lat": 1.5, "lon": 2.5, "label": "my vps"},
                                      "198.51.100.0/24": {"city": "Nowhere"}},
                           "hostname": [{"pattern": "^site-([a-z]{3})\\d", "iata": 1}, {"pattern": "("}]}, fh)
            h = hints.load([p])
        self.assertIn(64500, h.edge_asns)
        self.assertEqual(h.asn_places[64501]["city"], "Toronto")
        self.assertEqual(len(h.errors), 3)          # bad asn, unknown city, bad regex
        self.assertEqual(geohint.from_hostname("site-fra2.example.net")[0]["city"], "Frankfurt")
        self.assertEqual(geohint.from_hostname("derp21b.tailscale.com")[0]["city"], "Toronto")
        g = Geo(None, None)
        g.hints = h
        hit = g.lookup("203.0.113.9")
        self.assertEqual((hit["lat"], hit["loc_src"]), (1.5, "hint"))

    def test_shipped_rules(self):
        hints.load()
        for name, city in (("derp15c.tailscale.com", "Johannesburg"), ("uschi6-vip-xdc-fx-104.aaplimg.com", "Chicago"),
                           ("ec2-3-14-210-135.us-east-2.compute.amazonaws.com", "Columbus")):
            self.assertEqual(geohint.from_hostname(name)[0]["city"], city)


if __name__ == "__main__":
    unittest.main()
