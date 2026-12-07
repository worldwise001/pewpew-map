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


if __name__ == "__main__":
    unittest.main()
