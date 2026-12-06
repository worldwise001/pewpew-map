import struct
import unittest

from pewpew import collectors
from tests import helpers


class FlowTest(unittest.TestCase):
    def test_netflow_v5(self):
        fc = collectors.FlowCollector()
        recs = fc.decode(helpers.netflow_v5([
            {"src": "192.168.1.10", "dst": "93.184.216.34", "sport": 50000, "dport": 443, "pkts": 12, "bytes": 3400,
             "flags": 0x1b},
            {"src": "198.51.100.9", "dst": "192.168.1.10", "sport": 4444, "dport": 22, "flags": 0x02}]), ("10.0.0.1", 2055))
        self.assertEqual(len(recs), 2)
        self.assertEqual((recs[0]["src4"], recs[0]["dport"], recs[0]["pkts"], recs[0]["bytes"]),
                         ("192.168.1.10", 443, 12, 3400))
        ev = collectors.record_to_event(recs[0])
        self.assertEqual((ev["proto"], ev["n"], ev["len"]), ("TCP", 12, 3400))
        self.assertIn("flags", ev["info"])

    def test_netflow_v9_templates(self):
        fc = collectors.FlowCollector()
        rec = {"src": "10.1.1.1", "dst": "8.8.8.8", "sport": 5353, "dport": 53, "proto": 17, "bytes": 80, "pkts": 1}
        # data before its template is counted and dropped
        self.assertEqual(fc.decode(helpers.netflow_v9([rec], include_template=False), ("10.0.0.1", 2055)), [])
        self.assertEqual(fc.stats["no_template"], 1)
        recs = fc.decode(helpers.netflow_v9([rec]), ("10.0.0.1", 2055))
        self.assertEqual((recs[0]["src4"], recs[0]["dst4"], recs[0]["dport"], recs[0]["proto"]),
                         ("10.1.1.1", "8.8.8.8", 53, 17))
        self.assertEqual(recs[0]["smac"], "02:00:00:00:00:01")
        # template is remembered per exporter + source id
        self.assertEqual(len(fc.decode(helpers.netflow_v9([rec], include_template=False), ("10.0.0.1", 2055))), 1)
        self.assertEqual(fc.decode(helpers.netflow_v9([rec], include_template=False, source_id=8), ("10.0.0.1", 2055)), [])
        self.assertEqual(fc.decode(helpers.netflow_v9([rec], include_template=False), ("10.0.0.2", 2055)), [])

    def test_template_with_zero_length_records_cannot_hang_the_collector(self):
        import signal
        fc = collectors.FlowCollector()
        hdr = struct.pack("!HHIIII", 9, 2, 0, 0, 0, 7)
        for fields in ([], [(8, 0)], [(8, 0), (12, 0)]):   # records that occupy no bytes: the decode loop never advanced
            tpl = struct.pack("!HH", 256, len(fields)) + b"".join(struct.pack("!HH", t, n) for t, n in fields)
            pkt = hdr + struct.pack("!HH", 0, 4 + len(tpl)) + tpl + struct.pack("!HH", 256, 8) + b"\0\0\0\0"
            signal.alarm(5)   # a regression would spin (and eat memory) here, so fail instead of hanging the run
            try:
                self.assertEqual(fc.decode(pkt, ("10.0.0.1", 2055)), [])
            finally:
                signal.alarm(0)

    def test_oversized_templates_are_ignored(self):
        fc = collectors.FlowCollector()
        fields = [(8, 0)] * (collectors.MAX_TEMPLATE_FIELDS + 1) + [(1, 1)]
        tpl = struct.pack("!HH", 256, len(fields)) + b"".join(struct.pack("!HH", t, n) for t, n in fields)
        hdr = struct.pack("!HHIIII", 9, 2, 0, 0, 0, 7)
        pkt = hdr + struct.pack("!HH", 0, 4 + len(tpl)) + tpl + struct.pack("!HH", 256, 4 + 1000) + b"\1" * 1000
        self.assertEqual(fc.decode(pkt, ("10.0.0.1", 2055)), [])   # not 1000 records of 257 fields each
        self.assertEqual(fc.templates, {})

    def test_any_malformed_datagram_is_dropped(self):
        fc = collectors.FlowCollector()
        addr = ("10.0.0.1", 2055)
        good = helpers.netflow_v9([{"src": "10.1.1.1", "dst": "8.8.8.8", "sport": 1, "dport": 2, "proto": 17, "bytes": 80, "pkts": 1}])
        for cut in range(0, len(good)):   # every truncation, and a few mangled headers
            self.assertIsInstance(fc.decode(good[:cut], addr), list)
        for bad in (b"\x00\x09" + b"\xff" * 40, b"\x00\x0a" + b"\xff" * 40, b"\x00\x05" + b"\xff" * 100):
            self.assertIsInstance(fc.decode(bad, addr), list)

    def test_template_table_is_bounded(self):
        fc = collectors.FlowCollector()
        rec = {"src": "10.1.1.1", "dst": "8.8.8.8", "sport": 5353, "dport": 53, "proto": 17, "bytes": 80, "pkts": 1}
        for i in range(collectors.MAX_TEMPLATES + 50):   # one template from each of many (spoofable) sources
            fc.decode(helpers.netflow_v9([rec]), (f"10.{i >> 16 & 255}.{i >> 8 & 255}.{i & 255}", 2055))
        self.assertEqual(len(fc.templates), collectors.MAX_TEMPLATES)
        self.assertEqual(len(fc.decode(helpers.netflow_v9([rec], include_template=False), ("10.0.15.200", 2055))), 1)  # newest kept

    def test_ipfix_enterprise_and_varlen(self):
        fc = collectors.FlowCollector()
        recs = fc.decode(helpers.ipfix([{"src": "10.2.2.2", "dst": "1.1.1.1", "sport": 1234, "dport": 443,
                                         "bytes": 5000, "pkts": 7, "ifname": "sfp-sfpplus1"}]), ("10.0.0.1", 4739))
        self.assertEqual(len(recs), 1)
        self.assertEqual((recs[0]["dst4"], recs[0]["bytes"], recs[0]["pkts"]), ("1.1.1.1", 5000, 7))
        ev = collectors.record_to_event(recs[0])
        self.assertEqual(ev["proto"], "UDP")

    def test_ipfix_post_nat_fields(self):
        # MikroTik IPFIX with nat-* fields: an inbound flow to the WAN address, DNAT'd to a VM
        fields = [(8, 4), (12, 4), (7, 2), (11, 2), (4, 1), (1, 8), (2, 8), (225, 4), (226, 4), (227, 2), (228, 2)]
        t = struct.pack("!HH", 400, len(fields)) + b"".join(struct.pack("!HH", a, b) for a, b in fields)
        d = (helpers.ip4("198.51.100.7") + helpers.ip4("203.0.113.10") + struct.pack("!HHBQQ", 40000, 443, 6, 900, 6)
             + helpers.ip4("198.51.100.7") + helpers.ip4("10.0.0.5") + struct.pack("!HH", 40000, 8443))
        body = struct.pack("!HH", 2, 4 + len(t)) + t + struct.pack("!HH", 400, 4 + len(d)) + d
        pkt = struct.pack("!HHIII", 10, 16 + len(body), 1700000000, 1, 0) + body
        rec = collectors.FlowCollector().decode(pkt, ("10.0.0.1", 2055))[0]
        self.assertEqual((rec["dst4"], rec["nat_dst4"], rec["nat_dport"]), ("203.0.113.10", "10.0.0.5", 8443))
        ev = collectors.record_to_event(rec)
        self.assertEqual(ev["dst"], "203.0.113.10")   # the map shows the address that was hit...
        self.assertEqual(ev["nat"], {"dst": "10.0.0.5"})  # ...and where it was forwarded
        self.assertIn("DNAT → 10.0.0.5:8443", ev["info"])

    def test_garbage_is_survivable(self):
        fc = collectors.FlowCollector()
        for blob in (b"", b"\x00", b"\x00\x05\x00\x09" + b"\x00" * 3, b"\x00\x09" + b"\xff" * 30, b"\x00\x0a\x00\x08junk",
                     b"\x00\x63" + b"\x00" * 30):
            self.assertIsInstance(fc.decode(blob, ("10.0.0.1", 1)), list)

    def test_record_to_event_edge_cases(self):
        self.assertIsNone(collectors.record_to_event({"src4": "1.1.1.1"}))
        ev = collectors.record_to_event({"src4": "10.0.0.1", "dst4": "10.0.0.2", "proto": 1, "dport": 0x0303,
                                         "bytes": 64, "pkts": 1, "duration": 1.5})
        self.assertEqual((ev["proto"], ev["sport"], ev["dport"]), ("ICMP", 0, 0))
        self.assertIn("1.5s", ev["info"])
        self.assertTrue(collectors.record_to_event({"src4": "a", "dst4": "b", "proto": 99, "bytes": 1})["proto"]
                        .startswith("IP/"))


class TzspTest(unittest.TestCase):
    def test_decap(self):
        frame = helpers.eth_ipv4_udp("10.0.0.1", "10.0.0.2", 1000, 2000)
        self.assertEqual(collectors.tzsp_decap(helpers.tzsp(frame)), (1, frame))
        # tagged field (tag 0x0a, len 2) before END
        self.assertEqual(collectors.tzsp_decap(helpers.tzsp(frame, tags=b"\x0a\x02ab")), (1, frame))
        self.assertIsNone(collectors.tzsp_decap(b"\x02\x00\x00\x01\x01"))
        self.assertIsNone(collectors.tzsp_decap(b"\x01\x00\x00\x01\x05"))

    def test_pcap_record(self):
        rec = collectors.pcap_record(b"abc", ts=1700000000.25)
        sec, usec, incl, orig = struct.unpack("<IIII", rec[:16])
        self.assertEqual((sec, usec, incl, orig, rec[16:]), (1700000000, 250000, 3, 3, b"abc"))
        self.assertEqual(len(collectors.PCAP_HEADER), 24)


if __name__ == "__main__":
    unittest.main()
