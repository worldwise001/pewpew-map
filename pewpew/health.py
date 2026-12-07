"""Packet health: what share of this machine's packets are errors or warnings.

One place defines the classes (CLASSES), which feed can see which (FEEDS) and how `classify` kinds (the `errk` strings
server.classify writes on every packet) map to a class. Nothing here stores a packet, a payload or an address: the tracker
keeps one small counter per minute for the last hour plus totals since start.

Honesty rule: a class a feed cannot see is reported as not measurable, never as zero. Today's feeds are tshark (live or
-r pcap) and the demo generator. A flow feed (NetFlow, IPFIX, sFlow) is listed too, for the day one exists: it carries
TCP flags and counts only, so it can see resets and nothing else.
"""

import collections
import heapq
import time

ERROR, WARNING = "error", "warning"

# id, label, level, what it is. `kinds` are the errk strings server.classify produces; a prefix ends in "*".
CLASSES = (
    {"id": "tcp_reset", "label": "TCP reset", "level": ERROR, "kinds": ("TCP reset",),
     "note": "a connection torn down with RST (also what a closed port answers)"},
    {"id": "icmp_error", "label": "ICMP unreachable / parameter problem", "level": ERROR,
     "kinds": ("ICMP unreachable", "ICMP parameter problem"), "note": "a router or host said the packet could not be delivered"},
    {"id": "dns_error", "label": "DNS failure", "level": ERROR, "kinds": ("DNS SERVFAIL", "DNS NXDOMAIN", "DNS REFUSED", "DNS rcode*"),
     "note": "a DNS answer with SERVFAIL, NXDOMAIN, REFUSED or another error code"},
    {"id": "malformed", "label": "Malformed packet", "level": ERROR, "kinds": ("malformed",),
     "note": "the decoder could not parse it"},
    {"id": "tls_alert", "label": "TLS fatal alert", "level": ERROR, "kinds": ("TLS fatal alert",),
     "note": "a TLS endpoint aborted the handshake or session"},
    {"id": "retransmission", "label": "TCP retransmission", "level": WARNING,
     "kinds": ("TCP Retransmission", "TCP Fast Retransmission", "TCP Spurious Retransmission"), "note": "a segment was sent again"},
    {"id": "dup_ack", "label": "TCP duplicate ACK", "level": WARNING, "kinds": ("TCP Dup ACK*",),
     "note": "the receiver is repeating an ACK: a segment is probably missing"},
    {"id": "out_of_order", "label": "TCP out of order / lost segment", "level": WARNING,
     "kinds": ("TCP Out-Of-Order", "TCP Previous segment not captured"), "note": "segments arrived in the wrong order or one never arrived"},
    {"id": "window", "label": "TCP zero / full window", "level": WARNING, "kinds": ("TCP ZeroWindow*", "TCP Window Full"),
     "note": "a receiver cannot take more data right now"},
    {"id": "ttl_exceeded", "label": "TTL exceeded", "level": WARNING, "kinds": ("TTL exceeded",),
     "note": "a hop dropped a packet whose TTL ran out (also what traceroute asks for)"},
    {"id": "fragment", "label": "IP fragment", "level": WARNING, "kinds": ("IP fragment",),
     "note": "a packet split in transit"},
    {"id": "tls_warning", "label": "TLS warning alert", "level": WARNING, "kinds": ("TLS warning alert",),
     "note": "a non-fatal TLS alert (the routine close_notify is not counted)"},
    # not classifiable by any feed we have: listed so the table says so instead of showing 0%
    {"id": "bad_checksum", "label": "Bad checksum", "level": ERROR, "kinds": (), "needs": "checksum",
     "note": "off by default in tshark, and offloading network cards make local packets look bad"},
    {"id": "slow_handshake", "label": "Slow TCP handshake", "level": WARNING, "kinds": (), "needs": "handshake_time",
     "note": "SYN to SYN/ACK over a threshold: the capture fields do not include the timing"},
)
OTHER = {ERROR: {"id": "other_error", "label": "Other errors", "level": ERROR, "kinds": (),
                 "note": "an error kind with no class of its own"},
         WARNING: {"id": "other_warning", "label": "Other warnings", "level": WARNING, "kinds": (),
                   "note": "a warning kind with no class of its own"}}

# What each feed can classify. The classes are the ids above; a class not listed for a feed is "not measurable".
_PACKET_CLASSES = frozenset(c["id"] for c in CLASSES if not c.get("needs")) | {"other_error", "other_warning"}
FEEDS = {
    "tshark": _PACKET_CLASSES,
    "pcap": _PACKET_CLASSES,
    "demo": _PACKET_CLASSES,          # synthetic packets carrying the same marks
    "flow": frozenset({"tcp_reset"}),  # NetFlow / IPFIX / sFlow: TCP flags and counts only (no such source yet)
}
FEED_NOTE = {"flow": "flow records carry TCP flags and counts only, so only resets can be counted"}

_BY_ID = {c["id"]: c for c in CLASSES} | {c["id"]: c for c in OTHER.values()}
_EXACT, _PREFIX = {}, []
for _c in CLASSES:
    for _k in _c["kinds"]:
        if _k.endswith("*"):
            _PREFIX.append((_k[:-1], _c["id"]))
        else:
            _EXACT[_k] = _c["id"]

MINUTES = 60          # the sliding hour: one bucket per minute, nothing per packet
WARNING_LEVEL = 1     # classify() err values: 1 warning, 2 error
RECENT = 5            # the "last 5 minutes" window, in buckets


def class_of(errk, err):
    """The class id for a classify() result: errk is its kind string, err its level (1 warning, 2 error)."""
    if errk in _EXACT:
        return _EXACT[errk]
    for p, cid in _PREFIX:
        if errk.startswith(p):
            return cid
    return OTHER[ERROR if err == 2 else WARNING]["id"]


def level_of(class_id):
    return _BY_ID[class_id]["level"]


def measurable(feed):
    """The set of class ids this feed can see (unknown feeds: none, so nothing is claimed)."""
    return FEEDS.get(feed, frozenset())


def classes_for(feed):
    """[{id, label, level, note, measurable}] for the table, every class, measurable or not."""
    ok = measurable(feed)
    return [{"id": c["id"], "label": c["label"], "level": c["level"], "note": c["note"], "measurable": c["id"] in ok}
            for c in CLASSES]


class Health:
    """Rolling counters for one host (this machine): packets in total and per class, per minute for the last hour and
    since start. Memory is fixed: MINUTES buckets of a few counters each."""

    def __init__(self, feed="tshark", synthetic=False, clock=time.time):
        self.feed, self.synthetic, self.clock = feed, synthetic, clock
        self.started = clock()
        self.buckets = collections.deque(maxlen=MINUTES)   # [minute, total, errors, warnings, Counter(class id -> n)]
        self.total = self.errors = self.warnings = 0
        self.classes = collections.Counter()

    def note(self, n, err, errk):
        """Count `n` packets at the current time; err is classify()'s 0 ok / 1 warning / 2 error."""
        minute = int(self.clock() // 60)
        b = self.buckets[-1] if self.buckets else None
        if b is None or b[0] != minute:
            b = [minute, 0, 0, 0, collections.Counter()]
            self.buckets.append(b)
        b[1] += n
        self.total += n
        if err:
            cid = class_of(errk, err)
            b[4][cid] += n
            self.classes[cid] += n
            if err == 2:
                b[2] += n
                self.errors += n
            else:
                b[3] += n
                self.warnings += n

    def _window(self, minutes):
        now = int(self.clock() // 60)
        total = errors = warnings = 0
        classes = collections.Counter()
        for m, t, e, w, c in self.buckets:
            if now - m < minutes:
                total, errors, warnings = total + t, errors + e, warnings + w
                classes.update(c)
        return {"total": total, "errors": errors, "warnings": warnings, "classes": dict(classes)}

    def report(self):
        """Counts only; the page computes percentages and tone. `series` is the last hour, oldest first, a zero for a
        quiet minute: [[minute start (epoch s), packets, errors, warnings], ...]."""
        now = int(self.clock() // 60)
        have = {b[0]: b for b in self.buckets}
        series = []
        for m in range(now - MINUTES + 1, now + 1):
            b = have.get(m)
            series.append([m * 60, b[1] if b else 0, b[2] if b else 0, b[3] if b else 0])
        return {"started": self.started,
                "windows": {"5m": self._window(RECENT), "1h": self._window(MINUTES),
                            "all": {"total": self.total, "errors": self.errors, "warnings": self.warnings,
                                    "classes": dict(self.classes)}},
                "series": series}


def host_counts(errs):
    """(errors, warnings) in one host's errs Counter {errk: packets}."""
    e = w = 0
    for k, n in errs.items():
        if level_of(class_of(k, WARNING_LEVEL)) == ERROR:   # every kind classify() writes has a class; an unknown one is a warning
            e += n
        else:
            w += n
    return e, w


def top_hosts(hosts, limit=5):
    """The remote hosts with the most error packets since they were first seen: [{ip, packets, errors, warnings}].
    `hosts` is an iterable of (ip, pkts, errs Counter); hosts with no error are left out."""
    rows = []
    for ip, pkts, errs in hosts:
        if errs:
            e, w = host_counts(errs)
            if e:
                rows.append({"ip": ip, "packets": pkts, "errors": e, "warnings": w})
    return heapq.nlargest(limit, rows, key=lambda r: (r["errors"], r["warnings"]))


def payload(health, hosts, feed=None):
    """The /api/health body."""
    feed = feed or health.feed
    return {"feed": feed, "synthetic": health.synthetic, "feed_note": FEED_NOTE.get(feed, ""),
            "classes": classes_for(feed), "self": health.report(), "top": top_hosts(hosts)}
