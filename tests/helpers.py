"""Test fixtures: a tiny MaxMind DB writer and NetFlow/IPFIX/TZSP packet builders."""
import ipaddress
import struct

META_MARKER = b"\xab\xcd\xefMaxMind.com"


# ---------------------------------------------------------------- MMDB writer (test-only)
def _ctrl(typ, size):
    out = b""
    if size < 29:
        sb, extra = size, b""
    elif size < 285:
        sb, extra = 29, bytes([size - 29])
    elif size < 65821:
        sb, extra = 30, (size - 285).to_bytes(2, "big")
    else:
        sb, extra = 31, (size - 65821).to_bytes(3, "big")
    if typ < 8:
        out = bytes([(typ << 5) | sb])
    else:
        out = bytes([sb, typ - 7])
    return out + extra


def encode(v):
    if isinstance(v, bool):
        return _ctrl(14, int(v))
    if isinstance(v, str):
        b = v.encode()
        return _ctrl(2, len(b)) + b
    if isinstance(v, float):
        return bytes([(3 << 5) | 8]) + struct.pack("!d", v)
    if isinstance(v, int):
        if v < 0:
            return _ctrl(8, 4) + struct.pack("!i", v)
        b = v.to_bytes(max(1, (v.bit_length() + 7) // 8), "big")
        typ = 5 if len(b) <= 2 else 6 if len(b) <= 4 else 9
        return _ctrl(typ, len(b)) + b
    if isinstance(v, bytes):
        return _ctrl(4, len(v)) + v
    if isinstance(v, dict):
        out = _ctrl(7, len(v))
        for k, x in v.items():
            out += encode(k) + encode(x)
        return out
    if isinstance(v, list):
        return _ctrl(11, len(v)) + b"".join(encode(x) for x in v)
    raise TypeError(type(v))


def build_mmdb(path, entries, record_size=28, ip_version=6, db_type="GeoLite2-City", pointer_dedupe=True):
    """entries: [(cidr, record_dict)]. Writes a valid .mmdb file."""
    bits_total = 128 if ip_version == 6 else 32
    data, offsets, records = b"", {}, []
    for cidr, rec in entries:
        key = repr(sorted(rec.items())) if pointer_dedupe else id(rec)
        if key not in offsets:
            offsets[key] = len(data)
            data += encode(rec)
        net = ipaddress.ip_network(cidr)
        if net.version == 4 and ip_version == 6:
            bits = "0" * 96 + format(int(net.network_address), "032b")[:net.prefixlen]
        else:
            bits = format(int(net.network_address), f"0{bits_total}b")[:net.prefixlen]
        records.append((bits, offsets[key]))
    # Build a binary trie: node = [left, right] with ("node", i) / ("data", off) / None.
    nodes = [[None, None]]
    for bits, off in records:
        n = 0
        for i, b in enumerate(bits):
            side = int(b)
            if i == len(bits) - 1:
                nodes[n][side] = ("data", off)
            else:
                nxt = nodes[n][side]
                if not (isinstance(nxt, tuple) and nxt[0] == "node"):
                    nodes.append([None, None])
                    nodes[n][side] = ("node", len(nodes) - 1)
                n = nodes[n][side][1]
    count = len(nodes)

    def val(r):
        if r is None:
            return count
        return r[1] if r[0] == "node" else count + 16 + r[1]

    tree = b""
    for left, right in nodes:
        lv, rv = val(left), val(right)
        if record_size == 24:
            tree += lv.to_bytes(3, "big") + rv.to_bytes(3, "big")
        elif record_size == 28:
            tree += (lv & 0xFFFFFF).to_bytes(3, "big") + bytes([((lv >> 24) << 4) | (rv >> 24)]) + (rv & 0xFFFFFF).to_bytes(3, "big")
        else:
            tree += lv.to_bytes(4, "big") + rv.to_bytes(4, "big")
    meta = {"node_count": count, "record_size": record_size, "ip_version": ip_version, "database_type": db_type,
            "binary_format_major_version": 2, "binary_format_minor_version": 0, "languages": ["en"],
            "description": {"en": "pewpew test db"}, "build_epoch": 1700000000}
    with open(path, "wb") as fh:
        fh.write(tree + b"\0" * 16 + data + META_MARKER + encode(meta))
    return path


def city(lat, lon, cc, country, city_name=None, radius=100):
    r = {"location": {"latitude": float(lat), "longitude": float(lon), "accuracy_radius": radius},
         "country": {"iso_code": cc, "names": {"en": country}}}
    if city_name:
        r["city"] = {"names": {"en": city_name}}
    return r


# ---------------------------------------------------------------- flow packets
def ip4(s):
    return ipaddress.ip_address(s).packed


def netflow_v5(records, uptime=100000):
    hdr = struct.pack("!HHIIIIBBH", 5, len(records), uptime, 1700000000, 0, 1, 0, 0, 0)
    body = b""
    for r in records:
        body += struct.pack("!4s4s4sHHIIIIHHBBBBHHBBH", ip4(r["src"]), ip4(r["dst"]), ip4("0.0.0.0"), 1, 2,
                            r.get("pkts", 1), r.get("bytes", 100), r.get("first", 1000), r.get("last", 3000),
                            r.get("sport", 0), r.get("dport", 0), 0, r.get("flags", 0), r.get("proto", 6), 0,
                            0, 0, 24, 24, 0)
    return hdr + body


V9_FIELDS = [(8, 4), (12, 4), (7, 2), (11, 2), (4, 1), (6, 1), (1, 4), (2, 4), (22, 4), (21, 4), (56, 6)]


def netflow_v9(records, template_id=256, include_template=True, source_id=7):
    sets = b""
    if include_template:
        t = struct.pack("!HH", template_id, len(V9_FIELDS)) + b"".join(struct.pack("!HH", a, b) for a, b in V9_FIELDS)
        sets += struct.pack("!HH", 0, 4 + len(t)) + t
    if records:
        d = b""
        for r in records:
            d += (ip4(r["src"]) + ip4(r["dst"]) + struct.pack("!HHBBIIII", r.get("sport", 0), r.get("dport", 0),
                  r.get("proto", 6), r.get("flags", 0), r.get("bytes", 100), r.get("pkts", 1), 1000, 4000)
                  + bytes.fromhex(r.get("mac", "020000000001")))
        pad = (-len(d)) % 4
        sets += struct.pack("!HH", template_id, 4 + len(d) + pad) + d + b"\0" * pad
    return struct.pack("!HHIIII", 9, len(records) + include_template, 1000, 1700000000, 1, source_id) + sets


def ipfix(records, template_id=300, include_template=True, domain=1):
    # fields: src4, dst4, sport, dport, proto, bytes(8), pkts(8), enterprise field (4 bytes), varlen string
    fields = [(8, 4), (12, 4), (7, 2), (11, 2), (4, 1), (1, 8), (2, 8), (152, 8), (153, 8)]
    sets = b""
    if include_template:
        t = struct.pack("!HH", template_id, len(fields) + 2)
        t += b"".join(struct.pack("!HH", a, b) for a, b in fields)
        t += struct.pack("!HHI", 0x8000 | 100, 4, 12345)   # enterprise-specific, skipped
        t += struct.pack("!HH", 82, 0xFFFF)                 # interfaceName, variable length
        sets += struct.pack("!HH", 2, 4 + len(t)) + t
    if records:
        d = b""
        for r in records:
            name = r.get("ifname", "ether1").encode()
            d += (ip4(r["src"]) + ip4(r["dst"]) + struct.pack("!HHBQQQQ", r.get("sport", 0), r.get("dport", 0),
                  r.get("proto", 17), r.get("bytes", 100), r.get("pkts", 1), 1000, 2500)
                  + b"\0\0\0\1" + bytes([len(name)]) + name)
        sets += struct.pack("!HH", template_id, 4 + len(d)) + d
    body = sets
    return struct.pack("!HHIII", 10, 16 + len(body), 1700000000, 1, domain) + body


def eth_ipv4_udp(src, dst, sport, dport, payload=b"hello"):
    udp = struct.pack("!HHHH", sport, dport, 8 + len(payload), 0) + payload
    ip = struct.pack("!BBHHHBBH4s4s", 0x45, 0, 20 + len(udp), 1, 0, 64, 17, 0, ip4(src), ip4(dst))
    return bytes.fromhex("020000000002020000000001") + b"\x08\x00" + ip + udp


def tzsp(frame, encap=1, tags=b"\x00\x00"):
    return bytes([1, 0]) + struct.pack("!H", encap) + tags + b"\x01" + frame
