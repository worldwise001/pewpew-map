"""Packet health: what share of this machine's packets are errors or warnings.

One place defines the classes (CLASSES), which feed can see which (FEEDS) and how `classify` kinds (the `errk` strings
classify.classify writes on every packet) map to a class. Nothing here stores a packet, a payload or an address: the tracker
keeps one small counter per minute for the last hour plus totals since start.

Shares are of packets, and also of connections: "flows" is the connections first seen in the window and "flows_bad" those
whose first error came in it, so a few chatty connections cannot hide how many were affected.

Honesty rule: a class a feed cannot see is reported as not measurable, never as zero. Today's feeds are tshark (live or
-r pcap) and the demo generator. A flow feed (NetFlow, IPFIX, sFlow) is listed too, for the day one exists: it carries
TCP flags and counts only, so it can see resets and nothing else.
"""

import collections
import heapq
import time

ERROR, WARNING, INFO = "error", "warning", "info"   # info: shown as its own line, never part of the error or warning share

# id, label, level, what it is. `kinds` are the errk strings classify.classify produces; a prefix ends in "*".
CLASSES = (
    {"id": "tcp_reset", "label": "TCP reset", "level": ERROR, "kinds": ("TCP reset", "TCP refused"),
     "note": "an RST that killed a connection still carrying data, or refused one (answered a SYN); a reset after a FIN "
             "or on an idle or unknown connection is not counted"},
    {"id": "icmp_error", "label": "ICMP unreachable / parameter problem", "level": ERROR,
     "kinds": ("ICMP unreachable", "ICMP parameter problem"), "note": "a router or host said the packet could not be delivered"},
    {"id": "dns_error", "label": "DNS failure", "level": ERROR, "kinds": ("DNS SERVFAIL", "DNS REFUSED", "DNS rcode*"),
     "note": "a DNS answer with SERVFAIL, REFUSED or another error code"},
    {"id": "malformed", "label": "Malformed packet", "level": ERROR, "kinds": ("malformed",),
     "note": "the decoder could not parse it"},
    {"id": "tls_alert", "label": "TLS fatal alert", "level": ERROR, "kinds": ("TLS fatal alert",),
     "note": "a TLS endpoint aborted the handshake or session"},
    {"id": "retransmission", "label": "TCP retransmission", "level": WARNING,
     "kinds": ("TCP Retransmission", "TCP Fast Retransmission", "TCP Spurious Retransmission"), "note": "a segment was sent again"},
    {"id": "window", "label": "TCP zero window", "level": WARNING, "kinds": ("TCP ZeroWindow*",),
     "note": "a receiver cannot take more data right now"},
    {"id": "dns_nxdomain", "label": "DNS name not found", "level": WARNING, "kinds": ("DNS NXDOMAIN",),
     "note": "normal in part (search domains, speculative lookups), so a warning at most"},
    {"id": "ttl_exceeded", "label": "TTL exceeded", "level": WARNING, "kinds": ("TTL exceeded",),
     "note": "a hop dropped a packet whose TTL ran out (also what traceroute asks for)"},
    {"id": "fragment", "label": "IP fragment", "level": WARNING, "kinds": ("IP fragment",),
     "note": "a packet split in transit"},
    {"id": "tls_warning", "label": "TLS warning alert", "level": WARNING, "kinds": ("TLS warning alert",),
     "note": "a non-fatal TLS alert (the routine close_notify is not counted)"},
    # not part of the error or warning share: what a capture point or normal behaviour produces
    {"id": "capture_gap", "label": "Capture gaps", "level": INFO, "kinds": ("TCP Dup ACK*", "TCP Out-Of-Order", "TCP Previous segment not captured"),
     "note": "duplicate ACKs, reordering and missing segments: as likely a dropped or reordered capture packet as a network fault"},
    {"id": "flow_control", "label": "TCP window full", "level": INFO, "kinds": ("TCP Window Full",),
     "note": "a sender filled the receiver's window: ordinary flow control"},
    {"id": "reset_benign", "label": "Resets after close or when idle", "level": INFO, "kinds": ("TCP reset (benign)",),
     "note": "an RST after a FIN, on a connection with no recent data, or on one first seen mid-stream"},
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

FLOWS_MAX = 50_000    # connections remembered to count each once (an evicted one that returns counts as new)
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


def _kind_class(kind):
    """The class id for a kind string, or None when no class names it."""
    if kind in _EXACT:
        return _EXACT[kind]
    return next((cid for p, cid in _PREFIX if kind.startswith(p)), None)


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
        self.buckets = collections.deque(maxlen=MINUTES)   # [minute, total, errors, warnings, Counter(class id -> n), flows, bad flows]
        self.flows = collections.OrderedDict()   # connection id -> has had an error; bounded, least recently seen goes first
        self.flows_seen = self.flows_bad = 0
        self.total = self.errors = self.warnings = 0
        self.classes = collections.Counter()

    def note(self, n, err, errk, note="", flow=None):
        """Count `n` packets at the current time; err is classify()'s 0 ok / 1 warning / 2 error, `note` the kind of an
        informational mark (see INFO classes) and `flow` an integer naming the connection (None: not a connection)."""
        minute = int(self.clock() // 60)
        b = self.buckets[-1] if self.buckets else None
        if b is None or b[0] != minute:
            b = [minute, 0, 0, 0, collections.Counter(), 0, 0]   # ..., flows first seen, flows first in error
            self.buckets.append(b)
        b[1] += n
        self.total += n
        if flow is not None:
            seen = self.flows.get(flow)
            if seen is None:
                self.flows[flow] = bool(err)
                b[5] += 1
                self.flows_seen += 1
                if err:
                    b[6] += 1
                    self.flows_bad += 1
                while len(self.flows) > FLOWS_MAX:
                    self.flows.popitem(last=False)
            else:
                self.flows.move_to_end(flow)
                if err and not seen:
                    self.flows[flow] = True
                    b[6] += 1
                    self.flows_bad += 1
        cid = _kind_class(note) if note and not err else None
        if cid:
            b[4][cid] += n
            self.classes[cid] += n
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
        total = errors = warnings = flows = bad = 0
        classes = collections.Counter()
        for m, t, e, w, c, f, fb in self.buckets:
            if now - m < minutes:
                total, errors, warnings, flows, bad = total + t, errors + e, warnings + w, flows + f, bad + fb
                classes.update(c)
        return {"total": total, "errors": errors, "warnings": warnings, "classes": dict(classes),
                "flows": flows, "flows_bad": bad}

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
                                    "classes": dict(self.classes), "flows": self.flows_seen, "flows_bad": self.flows_bad}},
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


class Conns:
    """What each TCP connection has done so far, only to judge a reset: a few numbers per connection, bounded, never a
    payload or a sequence number. An RST is an error only when it ends a connection that was still carrying data, or
    answers a SYN (connection refused). After a FIN, on a connection that has gone quiet, or on one first seen mid-stream
    it is the ordinary end of a connection (NATs and load balancers reset idle ones, browsers drop spare ones)."""

    ACTIVE_S = 30      # data this recently makes the connection "still carrying data"
    MAX = 30_000

    def __init__(self, cap=MAX, active_s=ACTIVE_S):
        self.cap, self.active_s = cap, active_s
        self.conns = collections.OrderedDict()   # key -> [last data time, FIN seen, SYN seen, SYN/ACK seen]

    @staticmethod
    def key(r):
        a, b = (r["src"], r["sport"]), (r["dst"], r["dport"])
        return (a, b) if a <= b else (b, a)

    def see(self, r):
        """Update from one TCP packet record (src, dst, sport, dport, ts; syn, ack, fin, rst, tlen when present). For an
        RST returns "killed", "refused" or "benign" (judged before this packet changes anything); else None."""
        k = self.key(r)
        st = self.conns.get(k)
        verdict = None
        if r.get("rst"):
            if st is None or st[1]:
                verdict = "benign"
            elif st[2] and not st[3] and not st[0]:
                verdict = "refused"
            elif st[0] and r["ts"] - st[0] <= self.active_s:
                verdict = "killed"
            else:
                verdict = "benign"
            self.conns.pop(k, None)   # finished
            return verdict
        if st is None:
            st = self.conns[k] = [0, False, False, False]
            while len(self.conns) > self.cap:
                self.conns.popitem(last=False)
        else:
            self.conns.move_to_end(k)
        if r.get("fin"):
            st[1] = True
        if r.get("tlen", 0) > 0:
            st[0] = r["ts"]
        if r.get("syn"):
            if r.get("ack"):
                st[3] = True
            else:
                st[2] = True
        return None


def flow_id(r):
    """An integer naming a packet's connection (both directions alike), or None for packets with no connection."""
    if r.get("tr") in ("tcp", "udp") and r.get("sport") and r.get("dport"):
        a, b = (r["src"], r["sport"]), (r["dst"], r["dport"])
        return hash((r["tr"], a, b) if a <= b else (r["tr"], b, a))
    return None
