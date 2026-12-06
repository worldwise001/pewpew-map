import unittest

from pewpew import badges

F = {
    "anonymizer": {"value": {"kind": "tor-exit"}, "confidence": "high", "how": ["Tor exit list lists this address, fetched 2h ago"]},
    "reputation": {"value": [{"name": "FireHOL level 2", "level": 2, "kind": "blocklist"}, {"name": "FireHOL level 1", "level": 1}],
                   "confidence": "medium",
                   "how": ["on FireHOL level 1 (level 1)", "listed is not malicious"]},
    "provider": {"value": "Amazon Web Services", "confidence": "high", "how": ["AS16509"]},
    "cloud": {"value": {"provider": "aws", "service": "EC2", "region": "us-east-2"}, "confidence": "high", "how": ["range"]},
    "exchange": {"value": {"name": "Example-IX"}, "confidence": "high", "how": ["peering LAN"]},
    "network_type": {"value": "datacenter", "confidence": "high", "how": ["cloud"], "detail": "cloud"},
    "datacenter": {"value": [{"name": "Example DC", "url": "https://www.peeringdb.com/fac/1"}], "confidence": "low", "how": ["candidate"]},
    "place": {"value": {"city": "X"}, "confidence": "low", "how": ["GeoIP fix (a hint: may be stale)"]},
}


class BadgesTest(unittest.TestCase):
    def by_kind(self, facts, **kw):
        return {b["kind"]: b for b in badges.from_facts(facts, **kw)}

    def test_cdn_edge_address_is_one_clear_chip(self):
        f = {"cloud": {"value": {"provider": "aws", "region": "GLOBAL", "service": "CLOUDFRONT"}, "confidence": "high", "how": ["x"]},
             "provider": {"value": "Amazon Web Services", "confidence": "high", "how": ["y"]},
             "datacenter": {"value": [{"name": "A DC"}, {"name": "B DC"}], "confidence": "medium", "how": ["z"]}}
        b = self.by_kind(f)
        self.assertEqual(b["cloud"]["label"], "AWS Cloudfront")   # not "AWS GLOBAL"
        self.assertNotIn("provider", b)
        self.assertNotIn("datacenter", b)   # an edge PoP is not in any one of the datacenters in its city

    def test_datacenter_candidates_replace_the_vague_datacenter_chip(self):
        f = {"network_type": {"value": "datacenter", "confidence": "low", "how": ["a"]},
             "datacenter": {"value": [{"name": "A"}, {"name": "B"}], "confidence": "medium", "how": ["b"]}}
        self.assertEqual([b["label"] for b in badges.from_facts(f)], ["possible datacenter (2 candidates)"])

    def test_full_set_and_wording(self):
        b = self.by_kind(F)
        self.assertEqual(b["anonymizer"]["label"], "Tor exit")
        self.assertEqual((b["anonymizer"]["tone"], b["anonymizer"]["confidence"]), ("caution", "high"))
        self.assertEqual(b["reputation"]["label"], "listed: level 1, 2")
        self.assertNotIn("provider", b)   # the cloud chip already names the provider
        self.assertEqual(b["cloud"]["label"], "AWS us-east-2")
        self.assertEqual(b["exchange"]["label"], "IXP: Example-IX")
        self.assertNotIn("network_type", b)   # the datacenter chip says it better
        self.assertEqual(b["datacenter"]["label"], "possible datacenter: Example DC")
        self.assertEqual(b["datacenter"]["href"], "https://www.peeringdb.com/fac/1")
        self.assertEqual((b["placement"]["label"], b["placement"]["tone"]), ("GeoIP only", "caution"))
        for x in badges.from_facts(F):
            self.assertNotRegex(x["label"].lower(), "malicious|is a vpn")
            self.assertTrue(x["title"])

    def test_unverified_edge_gets_a_short_badge(self):
        p = {"value": {}, "confidence": "low", "how": ["CDN/edge network: a PoP near you", "edge network assumed from its ASN; no ping to confirm"]}
        out = badges.from_facts({"place": p})
        self.assertEqual([(b["label"], b["tone"]) for b in out], [("edge?", "caution")])
        p["how"][1] = "edge network assumed from its ASN; 12 ms ping fits a nearby PoP"
        self.assertEqual(badges.from_facts({"place": p}), [])

    def test_title_has_the_evidence_and_age(self):
        self.assertIn("fetched 2h ago", self.by_kind(F)["anonymizer"]["title"])
        self.assertIn("fetched 2h ago", self.by_kind(F)["anonymizer"]["detail"])

    def test_empty_and_none(self):
        self.assertEqual(badges.from_facts({}), [])
        self.assertEqual(badges.from_facts(None), [])

    def test_low_confidence_is_marked(self):
        f = {"network_type": {"value": "residential", "confidence": "low", "how": ["access ISP"], "detail": "residential or business access"},
             "provider": {"value": "Example", "confidence": "low", "how": ["name"]},
             "exchange": {"value": ["A", "B", "C"], "confidence": "low", "how": ["guess"]},
             "datacenter": {"value": [{"name": "A"}, {"name": "B"}], "confidence": "low", "how": ["c"]}}
        b = self.by_kind(f)
        self.assertEqual(b["network_type"]["label"], "residential?")
        self.assertEqual(b["provider"]["label"], "probably Example")
        self.assertEqual(b["exchange"]["label"], "probable IXP: A, B")
        self.assertEqual(b["datacenter"]["label"], "possible datacenter (2 candidates)")
        self.assertNotIn("href", b["datacenter"])

    def test_hosting_and_vpn_and_dedupe(self):
        f = {"anonymizer": {"value": {"kind": "hosting"}, "confidence": "low", "how": ["datacenter address: Hetzner is a hosting provider"]},
             "network_type": {"value": "datacenter", "confidence": "medium", "how": ["hosting"]}}
        labels = [b["label"] for b in badges.from_facts(f)]
        self.assertEqual(labels, ["datacenter address"])   # the same idea is not shown twice
        v = self.by_kind({"anonymizer": {"value": {"kind": "vpn", "name": "Example VPN"}, "confidence": "medium", "how": ["list"]}})
        self.assertEqual(v["anonymizer"]["label"], "VPN: Example VPN")

    def test_other_and_mobile_and_placement_off(self):
        edu = {"network_type": {"value": "other", "detail": "education", "confidence": "low", "how": ["x"]}}
        self.assertEqual(self.by_kind(edu)["network_type"]["label"], "education?")
        mob = {"network_type": {"value": "mobile", "confidence": "medium", "how": ["x"]}}
        self.assertEqual(self.by_kind(mob)["network_type"]["label"], "mobile")
        self.assertNotIn("placement", self.by_kind(F, placement=False))


if __name__ == "__main__":
    unittest.main()
