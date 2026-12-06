"""Network-side collectors for pewpew (stdlib only).

- FlowCollector: NetFlow v5, NetFlow v9 and IPFIX (v10) over UDP, e.g. MikroTik
  RouterOS "Traffic Flow". Each flow record becomes one aggregated ingest event.
- TZSP: decapsulates a TZSP packet stream (MikroTik `/tool sniffer` streaming) and
  returns the inner Ethernet frame, so it can be fed to tshark as a pcap stream.
"""
import ipaddress
import socket
import struct
import time

PROTO_NAMES = {1: "ICMP", 2: "IGMP", 6: "TCP", 17: "UDP", 47: "GRE", 50: "ESP", 51: "AH",
               58: "ICMPv6", 89: "OSPF", 112: "VRRP", 132: "SCTP"}

# NetFlow v9 / IPFIX information element IDs we use
IE = {1: "bytes", 2: "pkts", 4: "proto", 6: "tcp_flags", 7: "sport", 8: "src4", 11: "dport",
      12: "dst4", 21: "last", 22: "first", 23: "out_bytes", 24: "out_pkts", 27: "src6", 28: "dst6",
      56: "smac", 80: "dmac_in", 81: "smac_out", 85: "bytes", 86: "pkts",  # 85/86 = total counts
      150: "start_s", 151: "end_s", 152: "start_ms", 153: "end_ms",
      # post-NAT addresses/ports (MikroTik IPFIX "nat-*" fields): where a DNAT'd inbound flow really went
      225: "nat_src4", 226: "nat_dst4", 227: "nat_sport", 228: "nat_dport"}
TCP_FLAGS = "FSRPAUEC"
MAX_TEMPLATE_FIELDS = 256   # real exporters use a few dozen; a huge template makes every record cost a loop over it
MAX_TEMPLATES = 4096   # exporter x domain x template id: UDP source addresses can be spoofed, so don't trust the count


def _ip(b):
    try:
        return str(ipaddress.ip_address(b))
    except ValueError:
        return ""


def _mac(b):
    return ":".join("%02x" % x for x in b) if len(b) == 6 and any(b) else ""


def _flags(v):
    return "".join(TCP_FLAGS[i] for i in range(8) if v & (1 << i))


def record_to_event(rec):
    """Normalised flow dict -> pewpew ingest record (or None)."""
    src = rec.get("src4") or rec.get("src6")
    dst = rec.get("dst4") or rec.get("dst6")
    nbytes = rec.get("bytes") or rec.get("out_bytes") or 0
    npkts = rec.get("pkts") or rec.get("out_pkts") or 1
    if not src or not dst or not nbytes:
        return None
    proto = PROTO_NAMES.get(rec.get("proto", 0), "IP/%d" % rec.get("proto", 0))
    sport, dport = rec.get("sport", 0), rec.get("dport", 0)
    if proto.startswith("ICMP"):
        sport = dport = 0  # ICMP type/code are packed into dport; not real ports
    dur = rec.get("duration")
    info = f"flow: {npkts} pkts, {nbytes} B"
    if dur is not None:
        info += f", {dur:.1f}s"
    if rec.get("tcp_flags"):
        info += f", flags {_flags(rec['tcp_flags'])}"
    if sport or dport:
        info = f"{sport} → {dport}  " + info
    nat = {}
    nd, ns = rec.get("nat_dst4"), rec.get("nat_src4")
    if nd and nd != "0.0.0.0" and nd != dst:
        nat["dst"] = nd
        info += f", DNAT → {nd}" + (f":{rec['nat_dport']}" if rec.get("nat_dport") else "")
    if ns and ns != "0.0.0.0" and ns != src:
        nat["src"] = ns
        info += f", SNAT as {ns}"
    return {"ts": time.time(), "len": nbytes, "n": npkts, "src": src, "dst": dst,
            "smac": rec.get("smac", ""), "vendor": "", "proto": proto, "info": info,
            "sport": sport, "dport": dport, "sni": "", "dhcp_name": "", "answers": (), "qname": "", "nat": nat}


class FlowCollector:
    """Stateful NetFlow v5/v9/IPFIX decoder (templates are kept per exporter + domain)."""

    def __init__(self):
        self.templates = {}
        self.stats = {"packets": 0, "records": 0, "no_template": 0, "errors": 0}

    def decode(self, data, addr):
        self.stats["packets"] += 1
        if len(data) < 4:
            return []
        version = struct.unpack_from("!H", data)[0]
        try:
            if version == 5:
                return self._v5(data)
            if version == 9:
                return self._v9(data, addr)
            if version == 10:
                return self._ipfix(data, addr)
        except Exception:   # untrusted bytes: whatever is wrong with this datagram, drop it and keep listening
            self.stats["errors"] += 1
        return []

    # ---- NetFlow v5: fixed 24-byte header + 48-byte records
    def _v5(self, data):
        count, _uptime = struct.unpack_from("!HI", data, 2)
        out = []
        for i in range(count):
            o = 24 + i * 48
            if o + 48 > len(data):
                break
            (src, dst, _nh, _in, _out, pkts, octets, first, last, sport, dport, _p1, flags, proto,
             _tos) = struct.unpack_from("!4s4s4sHHIIIIHHBBBB", data, o)
            out.append({"src4": _ip(src), "dst4": _ip(dst), "pkts": pkts, "bytes": octets,
                        "sport": sport, "dport": dport, "proto": proto, "tcp_flags": flags,
                        "duration": max(0, last - first) / 1000})
        self.stats["records"] += len(out)
        return out

    # ---- NetFlow v9
    def _v9(self, data, addr):
        source_id = struct.unpack_from("!I", data, 16)[0]
        return self._sets(data, 20, len(data), (addr[0], 9, source_id), template_ids=(0,), options_ids=(1,))

    # ---- IPFIX
    def _ipfix(self, data, addr):
        length, _t, _seq, domain = struct.unpack_from("!HIII", data, 2)
        return self._sets(data, 16, min(length, len(data)), (addr[0], 10, domain),
                          template_ids=(2,), options_ids=(3,), ipfix=True)

    def _sets(self, data, off, end, key, template_ids, options_ids, ipfix=False):
        out = []
        while off + 4 <= end:
            set_id, set_len = struct.unpack_from("!HH", data, off)
            if set_len < 4:
                break
            body, set_end = off + 4, min(off + set_len, end)
            if set_id in template_ids:
                self._templates(data, body, set_end, key, ipfix)
            elif set_id in options_ids:
                pass  # options templates/data (sampling etc.) are not needed
            elif set_id >= 256:
                tpl = self.templates.get(key + (set_id,))
                if tpl is None:
                    self.stats["no_template"] += 1
                else:
                    out += self._data(data, body, set_end, tpl)
            off += set_len
        self.stats["records"] += len(out)
        return out

    def _templates(self, data, off, end, key, ipfix):
        while off + 4 <= end:
            tid, count = struct.unpack_from("!HH", data, off)
            off += 4
            if tid < 256:
                break  # padding
            fields = []
            for _ in range(count):
                ftype, flen = struct.unpack_from("!HH", data, off)
                off += 4
                if ipfix and ftype & 0x8000:  # enterprise-specific: skip the PEN
                    ftype = 0xFFFF
                    off += 4
                fields.append((ftype, flen))
            if len(fields) > MAX_TEMPLATE_FIELDS:
                continue
            tkey = key + (tid,)
            if tkey not in self.templates and len(self.templates) >= MAX_TEMPLATES:
                del self.templates[next(iter(self.templates))]   # oldest learned goes
            self.templates[tkey] = fields

    def _data(self, data, off, end, tpl):
        out = []
        fixed = all(l != 0xFFFF for _, l in tpl)
        min_len = sum(l for _, l in tpl if l != 0xFFFF) or 1
        if fixed and min_len == 1 and not any(l for _, l in tpl):
            return []   # a template whose records take no bytes (no fields, or all length 0) would never advance
        while off + min_len <= end:
            start, rec = off, {}
            for ftype, flen in tpl:
                if flen == 0xFFFF:  # IPFIX variable length
                    flen = data[off]
                    off += 1
                    if flen == 255:
                        flen = struct.unpack_from("!H", data, off)[0]
                        off += 2
                v = data[off:off + flen]
                off += flen
                name = IE.get(ftype)
                if not name:
                    continue
                if name in ("src4", "dst4", "src6", "dst6", "nat_src4", "nat_dst4"):
                    rec[name] = _ip(v)
                elif name in ("smac", "smac_out"):
                    rec.setdefault("smac", _mac(v))
                elif name == "dmac_in":
                    continue
                else:
                    rec[name] = int.from_bytes(v, "big")
            if "first" in rec and "last" in rec:
                rec["duration"] = max(0, rec["last"] - rec["first"]) / 1000
            elif "start_ms" in rec and "end_ms" in rec:
                rec["duration"] = max(0, rec["end_ms"] - rec["start_ms"]) / 1000
            elif "start_s" in rec and "end_s" in rec:
                rec["duration"] = max(0, rec["end_s"] - rec["start_s"])
            out.append(rec)
            if off <= start or (not fixed and end - off < min_len):
                break
        return out


def tzsp_decap(data):
    """TZSP datagram -> (encapsulation, inner frame) or None.

    Header: version(1)=1, type(1), encapsulation(2), then tagged fields ending with
    tag 0x01 (END); tag 0x00 is padding. 1 = Ethernet.
    """
    if len(data) < 5 or data[0] != 1:
        return None
    encap = struct.unpack_from("!H", data, 2)[0]
    off = 4
    while off < len(data):
        tag = data[off]
        off += 1
        if tag == 0x01:
            return encap, data[off:]
        if tag == 0x00:
            continue
        if off >= len(data):
            return None
        off += 1 + data[off]
    return None


PCAP_HEADER = struct.pack("<IHHiIII", 0xA1B2C3D4, 2, 4, 0, 0, 262144, 1)  # linktype 1 = Ethernet


def pcap_record(frame, ts=None):
    ts = time.time() if ts is None else ts
    return struct.pack("<IIII", int(ts), int((ts % 1) * 1e6), len(frame), len(frame)) + frame


def udp_socket(host, port):
    fam = socket.AF_INET6 if ":" in host else socket.AF_INET
    s = socket.socket(fam, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4 * 1024 * 1024)
    except OSError:
        pass
    s.bind((host, port))
    return s
