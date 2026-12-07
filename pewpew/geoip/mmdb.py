"""Minimal pure-Python MaxMind DB (.mmdb) reader (stdlib only).

Implements the MaxMind DB format spec (https://maxmind.github.io/MaxMind-DB/):
binary search tree with 24/28/32-bit records, then a typed data section.
Used for GeoLite2-City (location) and GeoLite2-ASN (network owner), and for IPinfo's MMDB files, whose flat
records `ipinfo_city` / `ipinfo_asn` turn into the same shape (https://ipinfo.io/developers/database-types).
"""
import ipaddress
import mmap
import os
import struct

META_MARKER = b"\xab\xcd\xefMaxMind.com"
DEFAULT_GEOIP_DIR = "~/.local/share/pewpew/geoip"   # searched always; scripts/fetch_geoip.py saves here


def _num(x):
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if v == v and abs(v) != float("inf") else None


def ipinfo_city(rec):
    """An IPinfo location record as a MaxMind City one. IPinfo's records are flat: latitude/longitude (or lat/lng in
    its mmcompat layout), country_code (or a two-letter `country`), country or country_name, city, and in the
    paid bundles `radius` (km); some layouts nest them under `geo`. Keys are matched without regard to case.
    Fields that are missing or unreadable are left out."""
    r = {str(k).lower(): v for k, v in (rec or {}).items()}
    if isinstance(r.get("geo"), dict):
        r = {**r, **{str(k).lower(): v for k, v in r["geo"].items()}}
    out = {}
    lat, lon = _num(r.get("latitude", r.get("lat"))), _num(r.get("longitude", r.get("lng")))
    if lat is not None and lon is not None and -90 <= lat <= 90 and -180 <= lon <= 180:
        out["location"] = {"latitude": lat, "longitude": lon}
        rad = _num(r.get("radius"))
        if rad is not None and rad >= 0:
            out["location"]["accuracy_radius"] = int(rad)
    country = r.get("country")
    cc = r.get("country_code") or (country if isinstance(country, str) and len(country) == 2 else "")
    name = r.get("country_name") or (country if isinstance(country, str) and len(country) > 2 else "")
    if cc or name:
        out["country"] = {"iso_code": str(cc).upper(), "names": {"en": str(name)}}
    if r.get("city"):
        out["city"] = {"names": {"en": str(r["city"])}}
    if r.get("region") or r.get("region_code"):
        out["subdivisions"] = [{"iso_code": str(r.get("region_code") or "").upper(), "names": {"en": str(r.get("region") or "")}}]
    return out


def ipinfo_asn(rec):
    """An IPinfo ASN record (asn "AS7552", name, domain) as a MaxMind ASN one."""
    r = {str(k).lower(): v for k, v in (rec or {}).items()}
    a = str(r.get("asn") or "").upper().removeprefix("AS")
    if not a.isdigit():
        return {}
    return {"autonomous_system_number": int(a), "autonomous_system_organization": str(r.get("name") or r.get("as_name") or "")}


class MMDB:
    def __init__(self, path):
        self.path = path
        with open(path, "rb") as fh:
            self.buf = mmap.mmap(fh.fileno(), 0, access=mmap.ACCESS_READ)
        m = self.buf.rfind(META_MARKER, max(0, len(self.buf) - 128 * 1024))
        if m < 0:
            raise ValueError(f"{path}: not a MaxMind DB")
        self.meta, _ = self._decode(m + len(META_MARKER), base=0)
        self.node_count = self.meta["node_count"]
        self.record_size = self.meta["record_size"]
        self.ip_version = self.meta["ip_version"]
        self.node_bytes = self.record_size * 2 // 8
        self.tree_size = self.node_bytes * self.node_count
        self.data_base = self.tree_size + 16
        self.db_type = self.meta.get("database_type", "")
        self._v4_start = None
        self._kind, self._flavour = None, "maxmind"

    @property
    def built(self):
        """When the file was built: build_epoch from its metadata, else the file's modification time, else None."""
        b = self.meta.get("build_epoch")
        if isinstance(b, int) and b > 0:
            return b
        try:
            return int(os.path.getmtime(self.path))
        except OSError:
            return None

    @property
    def kind(self):
        """What this file holds: "city", "asn", "privacy" or None. IPinfo's database_type strings are not published,
        so an IPinfo file is recognised by "ipinfo" in its type or file name, else by the shape of its first record;
        MaxMind files by the words in their type. Set `flavour` ("ipinfo" or "maxmind") as a side effect."""
        return self._classified()[0]

    @property
    def flavour(self):
        return self._classified()[1]

    def _classified(self):
        if self._kind is None:
            self._kind = (self._classify(), self._flavour)
        return self._kind

    def _classify(self):
        t, name = self.db_type.lower(), os.path.basename(self.path).lower()
        self._flavour = "maxmind"
        if "ipinfo" in t or "ipinfo" in name:
            self._flavour = "ipinfo"
            if "privacy" in t or "privacy" in name or "anonym" in t:
                return "privacy"
            return "asn" if "asn" in t or "asn" in name else "city"
        if "asn" in t or "isp" in t:
            return "asn"
        if "city" in t:
            return "city"
        if any(w in t for w in ("country", "anonymous", "connection", "domain")):
            return None
        rec = {str(k).lower() for k in (self._sample() or {})}   # an unfamiliar type: look at a record
        if rec & {"latitude", "lat"} and "location" not in rec:
            self._flavour = "ipinfo"
            return "city"
        if "asn" in rec and "autonomous_system_number" not in rec:
            self._flavour = "ipinfo"
            return "asn"
        return None

    def _sample(self, limit=20000):
        """The first data record found walking the tree depth first, or None."""
        stack, seen = [0], 0
        while stack and seen < limit:
            node = stack.pop()
            seen += 1
            for bit in (1, 0):
                n = self._read_node(node, bit)
                if n > self.node_count:
                    try:
                        return self._decode(n - self.node_count - 16 + self.data_base, base=self.data_base)[0]
                    except (ValueError, IndexError, struct.error, RecursionError):
                        return None
                if n < self.node_count:
                    stack.append(n)
        return None

    def get(self, ip):
        """The record for ip, or None; an IPinfo record comes back in the MaxMind shape Geo reads. `raw` is the file's own."""
        r = self.raw(ip)
        if r and self.flavour == "ipinfo":
            return (ipinfo_asn if self.kind == "asn" else ipinfo_city)(r)
        return r

    # ---- search tree
    def _read_node(self, node, bit):
        o = node * self.node_bytes
        b = self.buf
        if self.record_size == 24:
            o += bit * 3
            return (b[o] << 16) | (b[o + 1] << 8) | b[o + 2]
        if self.record_size == 28:
            if bit == 0:
                return ((b[o + 3] & 0xF0) << 20) | (b[o] << 16) | (b[o + 1] << 8) | b[o + 2]
            return ((b[o + 3] & 0x0F) << 24) | (b[o + 4] << 16) | (b[o + 5] << 8) | b[o + 6]
        if self.record_size == 32:
            return struct.unpack_from("!I", b, o + bit * 4)[0]
        raise ValueError(f"unsupported record size {self.record_size}")

    def _ipv4_start(self):
        if self._v4_start is None:
            node = 0
            if self.ip_version == 6:
                for _ in range(96):
                    if node >= self.node_count:
                        break
                    node = self._read_node(node, 0)
            self._v4_start = node
        return self._v4_start

    def raw(self, ip):
        a = ipaddress.ip_address(ip)
        if a.version == 6 and self.ip_version == 4:
            return None
        packed, bits = a.packed, a.max_prefixlen
        node = self._ipv4_start() if a.version == 4 else 0
        for i in range(bits):
            if node >= self.node_count:
                break
            node = self._read_node(node, (packed[i >> 3] >> (7 - (i & 7))) & 1)
        if node <= self.node_count:  # == node_count means "no data"
            return None
        off = node - self.node_count - 16 + self.data_base
        return self._decode(off, base=self.data_base)[0]

    # ---- data section decoder
    def _decode(self, off, base):
        b = self.buf
        ctrl = b[off]
        off += 1
        typ = ctrl >> 5
        if typ == 1:  # pointer
            ss, vvv = (ctrl >> 3) & 3, ctrl & 7
            if ss == 0:
                p = (vvv << 8) | b[off]
                off += 1
            elif ss == 1:
                p = ((vvv << 16) | (b[off] << 8) | b[off + 1]) + 2048
                off += 2
            elif ss == 2:
                p = ((vvv << 24) | (b[off] << 16) | (b[off + 1] << 8) | b[off + 2]) + 526336
                off += 3
            else:
                p = struct.unpack_from("!I", b, off)[0]
                off += 4
            return self._decode(base + p, base)[0], off
        if typ == 0:  # extended type
            typ = 7 + b[off]
            off += 1
        size = ctrl & 0x1F
        if size == 29:
            size = 29 + b[off]
            off += 1
        elif size == 30:
            size = 285 + ((b[off] << 8) | b[off + 1])
            off += 2
        elif size == 31:
            size = 65821 + ((b[off] << 16) | (b[off + 1] << 8) | b[off + 2])
            off += 3
        if typ == 2:
            return b[off:off + size].decode("utf-8", "replace"), off + size
        if typ == 7:
            d = {}
            for _ in range(size):
                k, off = self._decode(off, base)
                v, off = self._decode(off, base)
                d[k] = v
            return d, off
        if typ == 11:
            arr = []
            for _ in range(size):
                v, off = self._decode(off, base)
                arr.append(v)
            return arr, off
        if typ in (5, 6, 9, 10):
            return int.from_bytes(b[off:off + size], "big"), off + size
        if typ == 8:
            return int.from_bytes(b[off:off + size].rjust(4, b"\0"), "big", signed=True), off + size
        if typ == 3:
            return struct.unpack_from("!d", b, off)[0], off + 8
        if typ == 15:
            return struct.unpack_from("!f", b, off)[0], off + 4
        if typ == 14:
            return bool(size), off
        if typ == 4:
            return bytes(b[off:off + size]), off + size
        return None, off  # 12 container / 13 end marker: not used in GeoLite2
