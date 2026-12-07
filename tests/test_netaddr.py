import ipaddress
import unittest

from pewpew.packets import classify, netaddr
from pewpew.trace import customtrace


class PublicTest(unittest.TestCase):
    def tearDown(self):
        netaddr.set_demo(False)

    def test_documentation_ranges_are_public_only_in_the_demo(self):
        for ip in ("192.0.2.7", "198.51.100.9", "203.0.113.5", "2001:db8::1"):
            a = ipaddress.ip_address(ip)
            netaddr.set_demo(False)
            self.assertFalse(netaddr.is_public(a), ip)
            self.assertEqual(classify.ip_kind(ip), "local", ip)   # as ever on the real internet
            self.assertFalse(customtrace.classify(ip)[0], ip)
            netaddr.set_demo(True)
            self.assertTrue(netaddr.is_public(a), ip)
            self.assertEqual(classify.ip_kind(ip), "remote", ip)
            self.assertTrue(customtrace.classify(ip)[0], ip)

    def test_nothing_else_changes(self):
        netaddr.set_demo(True)
        for ip in ("192.168.1.5", "10.0.0.1", "127.0.0.1", "169.254.1.1", "100.64.0.1", "fe80::1"):
            self.assertFalse(netaddr.is_public(ipaddress.ip_address(ip)), ip)
        self.assertTrue(netaddr.is_public(ipaddress.ip_address("8.8.8.8")))
        self.assertEqual(classify.ip_kind("192.168.1.5"), "local")


if __name__ == "__main__":
    unittest.main()
