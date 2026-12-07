"""Which addresses count as public.

`ipaddress.is_global` is False for the documentation ranges (RFC 5737, RFC 3849), which is right on the real internet: nothing
there is ever routed. The demo draws its whole world from those ranges so that no real third-party address appears in this
repository, and so for the demo, and only the demo, they are treated as public. Everywhere else `is_public` is `is_global`."""
import ipaddress

DOC_NETS = tuple(ipaddress.ip_network(n) for n in ("192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24", "2001:db8::/32"))
_demo = False


def set_demo(on):
    global _demo
    _demo = bool(on)


def in_doc(a):
    return any(a.version == n.version and a in n for n in DOC_NETS)


def is_public(a):
    """True for a global address; in the demo also for a documentation address."""
    return a.is_global or (_demo and in_doc(a))
