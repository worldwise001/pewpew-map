import unittest

from pewpew import server


class PeersOutTest(unittest.TestCase):
    def test_detail_reports_what_was_sent_to_each_top_peer(self):
        h = server.Host("192.168.1.5", "lan", 0)
        h.peers.update({"8.8.8.8": 900, "1.1.1.1": 100})   # both ways, as the ingest keeps it
        h.peers_out.update({"8.8.8.8": 100, "9.9.9.9": 5})   # 9.9.9.9 is not a top peer here
        d = h.detail()
        self.assertEqual(d["peers"][0], ("8.8.8.8", 900))
        self.assertEqual(d["peers_out"], {"8.8.8.8": 100, "1.1.1.1": 0})   # received = total - sent

    def test_detail_sends_the_full_protocol_list_and_bare_ports(self):
        h = server.Host("192.168.1.5", "lan", 0)
        for i in range(25):
            h.protos["P%d" % i] += 25 - i
        h.protos_gen["tcp/8443"] += 7
        d = h.detail()
        self.assertEqual(len(d["protos"]), 25)   # was cut at 10; the page folds the tail itself
        self.assertEqual(d["protos_gen"], [("tcp/8443", 7)])


if __name__ == "__main__":
    unittest.main()
