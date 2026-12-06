"""Badges: the chips shown under a host or hop title, built from pewpath.describe_ip facts. Pure.

A badge is {kind, label, tone, confidence, title, detail?, href?}: `title` is the one-line evidence for a tooltip,
`detail` the longer text shown when the chip is opened. Tone drives colour: "info" for what a network is, "caution" for
Tor, VPN, proxy, blocklisted and GeoIP-only. Wording rule: "listed", "probable", "possible"; never "malicious" or
"is a VPN" unless a published list says so directly. A low-confidence badge says so in its label. Additive in the API:
older frontends ignore `badges`.
"""
CLOUD_SHORT = {"aws": "AWS", "gcp": "GCP", "oracle": "Oracle", "digitalocean": "DigitalOcean", "linode": "Linode"}
MAX_DETAIL = 6


def _b(kind, label, tone, fact, href=None):
    how = fact.get("how") or []
    b = {"kind": kind, "label": label, "tone": tone, "confidence": fact["confidence"], "title": "; ".join(how)[:300]}
    if how:
        b["detail"] = "\n".join(how[:MAX_DETAIL])
    if href:
        b["href"] = href
    return b


def _low(fact, label, prefix="probable "):
    return label if fact["confidence"] != "low" else prefix + label


def from_facts(facts, placement=True):
    """Badges, unordered (the frontend orders them), for a describe_ip result."""
    out = []
    f = facts or {}
    if f.get("anonymizer"):
        a = f["anonymizer"]
        v = a["value"]
        label = {"tor-exit": "Tor exit", "tor-relay": "Tor relay", "vpn": f"VPN: {v.get('name') or 'listed'}", "proxy": "proxy list"}.get(v["kind"])
        if v["kind"] == "hosting":
            out.append(_b("anonymizer", "datacenter address", "info", a))
        elif label:
            out.append(_b("anonymizer", label, "caution", a))
    if f.get("reputation"):
        lv = sorted({x["level"] for x in f["reputation"]["value"] if x.get("level")})
        out.append(_b("reputation", "listed: level " + ", ".join(map(str, lv)) if lv else "on a blocklist", "caution", f["reputation"]))
    cloud_v = (f.get("cloud") or {}).get("value") or {}
    edge = (cloud_v.get("region") or "").upper() == "GLOBAL" or (cloud_v.get("service") or "").upper() == "CLOUDFRONT"   # a CDN edge, not a region
    if f.get("provider") and not f.get("cloud"):   # a cloud badge already names the provider
        out.append(_b("provider", _low(f["provider"], f["provider"]["value"], "probably "), "info", f["provider"]))
    if f.get("cloud"):
        v = f["cloud"]["value"]
        where = v.get("service") if edge else v.get("region") or v.get("service")
        label = " ".join(x for x in (CLOUD_SHORT.get(v["provider"], v["provider"]), where and where.title() if edge else where) if x)
        out.append(_b("cloud", label, "info", f["cloud"]))
    if f.get("exchange"):
        v = f["exchange"]["value"]
        out.append(_b("exchange", ("probable IXP: " + ", ".join(v[:2])) if isinstance(v, list) else "IXP: " + v["name"], "info", f["exchange"]))
    if f.get("network_type"):
        n = f["network_type"]
        t, d = n["value"], n.get("detail")
        label = d if t == "other" and d else t
        if label and not (label == "datacenter" and (any(b["label"] == "datacenter address" for b in out) or f.get("datacenter"))):
            out.append(_b("network_type", label + ("?" if n["confidence"] == "low" else ""), "info", n))
    if f.get("datacenter") and not edge:   # an edge address sits in a PoP near you, whatever datacenters are in that city
        c = f["datacenter"]["value"]
        label = "possible datacenter: " + c[0]["name"] if len(c) == 1 else f"possible datacenter ({len(c)} candidates)"
        out.append(_b("datacenter", label, "info", f["datacenter"], c[0].get("url") if len(c) == 1 else None))
    p = f.get("place")
    if placement and p and p["confidence"] == "low" and any("GeoIP" in h for h in p.get("how", [])):
        out.append(_b("placement", "GeoIP only", "caution", p))
    if placement and p and any("edge network assumed" in h and "no ping" in h for h in p.get("how", [])):
        out.append(_b("placement", "edge?", "caution", p))   # listed as an edge network by ASN; no ping yet to confirm
    return out
