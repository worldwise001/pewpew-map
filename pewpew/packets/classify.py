"""What a packet is: the tshark fields asked for, a row of them parsed into a record, and the record classified
(application, transport, encryption, errors, cast, address kind). No state: server.State feeds on these."""
import ipaddress
import time

from . import netaddr

# ---------------------------------------------------------------- classification

FIELDS = [
    "frame.time_epoch", "frame.len",
    "eth.src", "eth.dst", "eth.src.oui_resolved",
    "ip.src", "ip.dst", "ipv6.src", "ipv6.dst", "ip.proto", "ipv6.nxt",
    "arp.src.proto_ipv4", "arp.dst.proto_ipv4",
    "tcp.srcport", "tcp.dstport", "udp.srcport", "udp.dstport", "tcp.flags.reset", "tcp.flags.syn", "tcp.flags.ack",
    "icmp.type", "icmpv6.type",
    "_ws.col.protocol", "_ws.col.info",
    "dns.flags.response", "dns.flags.rcode", "dns.qry.name", "dns.a", "dns.aaaa",
    "tls.handshake.extensions_server_name", "http.host", "dhcp.option.hostname",
    "tcp.flags.fin", "tcp.len",
    "ip.ttl", "ipv6.hlim",
]


F = {name: i for i, name in enumerate(FIELDS)}


ENC_PROTOS = ("TLS", "SSL", "QUIC", "SSH", "WIREGUARD", "ESP", "DTLS", "OPENVPN", "ISAKMP", "GQUIC")


ENC_PORTS = {22, 443, 465, 563, 636, 853, 989, 990, 992, 993, 994, 995, 500, 4500, 1194, 5061, 5223,
             8443, 8883, 41641, 51820}


PLAIN_PROTOS = ("HTTP", "DNS", "MDNS", "LLMNR", "NBNS", "SSDP", "DHCP", "NTP", "SNMP", "TELNET", "FTP",
                "SMTP", "POP", "IMAP", "SYSLOG", "TFTP", "MQTT", "RTSP", "SIP", "LDAP", "BROWSER", "SMB", "NBSS")


PLAIN_PORTS = {20, 21, 23, 25, 53, 67, 68, 69, 80, 110, 119, 123, 137, 138, 139, 143, 161, 162, 389, 445,
               514, 554, 1883, 1900, 5060, 5353, 5355, 8000, 8008, 8080}


CTL_PROTOS = ("ARP", "ICMP", "ICMPV6", "IGMP", "IGMPV2", "IGMPV3", "STP", "LLDP", "CDP", "VRRP", "OSPF")


WARN_INFO = ("[TCP Retransmission]", "[TCP Fast Retransmission]", "[TCP Spurious Retransmission]", "[TCP ZeroWindow")


# Marks that say more about the capture or about normal flow control than about the network: a mirror port or tap drops
# and reorders packets, so a "previous segment not captured" is as likely ours as the network's. Kept as notes (r["note"]),
# not counted as warnings or errors (see health.py).
NOTE_INFO = ("[TCP Dup ACK", "[TCP Previous segment not captured]", "[TCP Out-Of-Order]", "[TCP Window Full]")


IP_PROTO = {1: "icmp", 2: "igmp", 6: "tcp", 17: "udp", 47: "gre", 50: "esp", 51: "ah", 58: "icmp", 132: "sctp"}


def app_category(proto, sport, dport):
    p = (proto or "").upper()
    ports = {sport, dport}
    if p in ("DNS", "MDNS", "LLMNR", "NBNS") or 53 in ports:
        return "dns"
    if p.startswith("QUIC") or p == "GQUIC" or (443 in ports and p == "UDP"):
        return "quic"
    if p.startswith("TLS") or p == "SSL" or p.startswith("HTTP2") or (443 in ports and p == "TCP"):
        return "tls"
    if p.startswith("HTTP") or 80 in ports:
        return "http"
    if p == "SSH" or 22 in ports:
        return "ssh"
    if p.startswith("ICMP") and p != "ICMPV6":
        return "icmp"
    if p in ("ARP", "DHCP", "DHCPV6", "SSDP", "ICMPV6") or p.startswith("IGMP"):
        return "lan"
    if p == "TCP":
        return "tcp"
    return "udp"


def classify(r):
    """Fill r['cat'], r['tr'], r['enc'], r['err'] (0 ok, 1 warning, 2 error), r['errk']."""
    p = (r["proto"] or "").upper()
    sp, dp = r["sport"], r["dport"]
    ports = {sp, dp}
    r["cat"] = app_category(p, sp, dp)
    tr = r.get("tr")
    if not tr:
        tr = "l2" if p == "ARP" else IP_PROTO.get(r.get("ipproto") or 0) or ("tcp" if p == "TCP" else "other")
    r["tr"] = tr
    if p.startswith(ENC_PROTOS) or tr in ("esp", "ah") or (ports & ENC_PORTS and not p.startswith(PLAIN_PROTOS)):
        enc = "enc"
    elif p.startswith(PLAIN_PROTOS) or ports & PLAIN_PORTS:
        enc = "plain"
    elif p.startswith(CTL_PROTOS) or tr in ("icmp", "igmp", "l2"):
        enc = "ctl"
    else:
        enc = "unk"
    r["enc"] = enc
    err, errk = r.get("err", 0), r.get("errk", "")
    info = r.get("info", "")
    if not err:
        if r.get("rst"):
            err, errk = 2, "TCP reset"
        elif r.get("icmp_type") is not None:
            t, v6 = r["icmp_type"], r.get("icmp6", False)
            if (not v6 and t == 3) or (v6 and t == 1):
                err, errk = 2, "ICMP unreachable"
            elif (not v6 and t == 11) or (v6 and t == 3):
                err, errk = 1, "TTL exceeded"
            elif (not v6 and t == 12) or (v6 and t == 4):
                err, errk = 2, "ICMP parameter problem"
        if not err and r.get("rcode"):
            err, errk = (1, "DNS NXDOMAIN") if r["rcode"] == 3 else (  # normal: search domains, speculative lookups
                2, {2: "DNS SERVFAIL", 5: "DNS REFUSED"}.get(r["rcode"], f"DNS rcode {r['rcode']}"))
        if not err and "[Malformed Packet" in info:
            err, errk = 2, "malformed"
        if not err and "Alert (Level: " in info and p.startswith(("TLS", "SSL")):
            if "Level: Fatal" in info:
                err, errk = 2, "TLS fatal alert"
            elif "close_notify" not in info:   # the routine end of a session is not a warning
                err, errk = 1, "TLS warning alert"
        if not err and "Fragmented IP protocol" in info:
            err, errk = 1, "IP fragment"
        if not err:
            for w in WARN_INFO:
                if w in info:
                    err, errk = 1, w.strip("[]")
                    break
        if not err:
            for w in NOTE_INFO:
                if w in info:
                    r["note"] = w.strip("[]")
                    break
    r["err"], r["errk"] = err, errk
    return r


def cast_of(dst, eth_dst=""):
    """unicast 'u' | multicast 'm' | broadcast 'b' — from the destination MAC when known, else the IP."""
    m = (eth_dst or "").lower()
    if m == "ff:ff:ff:ff:ff:ff":
        return "b"
    if m.startswith(("01:00:5e", "33:33")):
        return "m"
    if dst == "255.255.255.255" or dst == "ff02::1" or (dst.endswith(".255") and "." in dst):
        return "b"
    try:
        return "m" if ipaddress.ip_address(dst).is_multicast else "u"
    except ValueError:
        return "u"


def ip_kind(ip):
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return "remote"
    if a.is_multicast or ip == "255.255.255.255" or ip.endswith(".255"):
        return "multicast"
    if (a.is_private and not netaddr.is_public(a)) or a.is_link_local or a.is_loopback or a.is_unspecified:
        return "local"
    return "remote"


SERVICE_PORTS = ENC_PORTS | PLAIN_PORTS | {3306, 3389, 5432, 5900, 6379, 8006, 9090, 9100, 27017, 32400}


def server_is_dst(sport, dport):
    """Guess which side is the server from the port pair."""
    if dport == sport:
        return True
    ds, ss = dport in SERVICE_PORTS or 0 < dport < 1024, sport in SERVICE_PORTS or 0 < sport < 1024
    if ds != ss:
        return ds
    return dport <= sport if dport and sport else bool(dport)


def port_label(port):
    return str(port) if port in SERVICE_PORTS or 0 < port < 1024 else "other"


def _int(s):
    try:
        return int(s.split(",")[0])
    except (ValueError, AttributeError):
        return 0


def parse_line(line):
    c = line.rstrip("\n").split("\t")
    if len(c) < len(FIELDS):
        c += [""] * (len(FIELDS) - len(c))

    def first(k):
        return c[F[k]].split(",")[0]

    src = first("ip.src") or first("ipv6.src") or first("arp.src.proto_ipv4")
    dst = first("ip.dst") or first("ipv6.dst") or first("arp.dst.proto_ipv4")
    if not src or not dst:
        return None
    try:
        ts = float(c[F["frame.time_epoch"]])
    except ValueError:
        ts = time.time()
    tcp = bool(c[F["tcp.srcport"]])
    udp = bool(c[F["udp.srcport"]])
    r = {"ts": ts, "len": _int(c[F["frame.len"]]), "src": src, "dst": dst,
         "smac": first("eth.src"), "vendor": first("eth.src.oui_resolved"), "dmac": first("eth.dst"),
         "proto": c[F["_ws.col.protocol"]] or "?", "info": c[F["_ws.col.info"]],
         "sport": _int(c[F["tcp.srcport"]]) or _int(c[F["udp.srcport"]]),
         "dport": _int(c[F["tcp.dstport"]]) or _int(c[F["udp.dstport"]]),
         "tr": "tcp" if tcp else "udp" if udp else None,
         "ipproto": _int(c[F["ip.proto"]]) or _int(c[F["ipv6.nxt"]]),
         "rst": c[F["tcp.flags.reset"]].split(",")[0] in ("1", "True"),
         "syn": c[F["tcp.flags.syn"]].split(",")[0] in ("1", "True"),
         "ack": c[F["tcp.flags.ack"]].split(",")[0] in ("1", "True"),
         "fin": c[F["tcp.flags.fin"]].split(",")[0] in ("1", "True"), "tlen": _int(c[F["tcp.len"]]),
         "rcode": _int(c[F["dns.flags.rcode"]]) if c[F["dns.flags.response"]].startswith(("1", "True")) else 0,
         "sni": first("tls.handshake.extensions_server_name") or first("http.host"),
         "dhcp_name": first("dhcp.option.hostname"), "answers": (), "qname": "",
         "ttl": _int(first("ip.ttl") or first("ipv6.hlim"))}
    if c[F["icmp.type"]]:
        r["icmp_type"] = _int(c[F["icmp.type"]])
    elif c[F["icmpv6.type"]]:
        r["icmp_type"], r["icmp6"] = _int(c[F["icmpv6.type"]]), True
    if r["rcode"] == 0 and c[F["dns.flags.response"]].startswith(("1", "True")):
        qn = first("dns.qry.name")
        ans = [a for a in (c[F["dns.a"]] + "," + c[F["dns.aaaa"]]).split(",") if a]
        if qn and ans:
            r["answers"], r["qname"] = ans, qn
    return r
