"""Test fixtures: a tiny MaxMind DB writer."""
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


def build_mmdb(path, entries, record_size=28, ip_version=6, db_type="GeoLite2-City", pointer_dedupe=True, build_epoch=1700000000):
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
            "description": {"en": "pewpew test db"}, "build_epoch": build_epoch}
    with open(path, "wb") as fh:
        fh.write(tree + b"\0" * 16 + data + META_MARKER + encode(meta))
    return path


def city(lat, lon, cc, country, city_name=None, radius=100):
    r = {"location": {"latitude": float(lat), "longitude": float(lon), "accuracy_radius": radius},
         "country": {"iso_code": cc, "names": {"en": country}}}
    if city_name:
        r["city"] = {"names": {"en": city_name}}
    return r
