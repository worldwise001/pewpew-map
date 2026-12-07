"""A device's MAC address as the packets show it, and how it changes.

Everything here is passive: it works on the source MAC of packets pewpew already sees. A host keeps the MAC it was first
seen with until a different one has been seen several times in a row from the same IP (a router in the path, or one
asymmetric packet, must not flip it), then the new one replaces it and the old one goes into a short in-memory history.
The history is never persisted or exported beyond the device panel.
"""

HIST_MAX = 4      # MACs remembered per host, current one included
CONFIRM = 3       # consecutive sightings of a different MAC before it replaces the current one


def is_private(mac):
    """True for a locally administered (randomised or virtual) MAC: the OUI of such an address means nothing."""
    first = str(mac or "").lower().split(":")[0]
    return len(first) == 2 and first[1] in "26ae"


def oui(mac):
    """The first three octets, lower case ("a4:83:e7"), or "" when not a MAC."""
    parts = str(mac or "").lower().replace("-", ":").split(":")
    if len(parts) < 3 or not all(len(p) == 2 and all(c in "0123456789abcdef" for c in p) for p in parts[:3]):
        return ""
    return ":".join(parts[:3])


def update(h, mac, vendor, ts, confirm=CONFIRM):
    """Record one packet's source MAC for host `h` (attributes mac, vendor, mac_hist, mac_pend). Returns "set" the first
    time a MAC is learned, "changed" when a different one replaced the current one, "vendor" when the vendor of the same MAC
    was filled in later, else None (the same MAC, or a different one not yet confirmed)."""
    mac = (mac or "").lower()
    if not mac:
        return None
    hist = h.mac_hist
    if not h.mac:
        h.mac, h.vendor, h.mac_pend = mac, vendor or "", None
        hist.append({"mac": mac, "vendor": h.vendor, "first": ts, "last": ts})
        return "set"
    if mac == h.mac:
        h.mac_pend = None
        if not hist:   # the MAC came from elsewhere (the switch topology): start its history here
            hist.append({"mac": mac, "vendor": h.vendor, "first": ts, "last": ts})
        cur = hist[-1]
        if cur["mac"] == mac:
            cur["last"] = ts
        if vendor and not h.vendor:   # the OUI lookup answered late
            h.vendor = cur["vendor"] = vendor
            return "vendor"
        return None
    pend = h.mac_pend
    n = pend[1] + 1 if pend and pend[0] == mac else 1
    if n < confirm:
        h.mac_pend = (mac, n)
        return None
    h.mac_pend = None
    h.mac, h.vendor = mac, vendor or ""
    prior = next((e for e in hist if e["mac"] == mac), None)   # one seen before comes back to the end, keeping its first time
    if prior:
        hist.remove(prior)
        prior.update(last=ts, vendor=h.vendor)
        hist.append(prior)
    else:
        hist.append({"mac": mac, "vendor": h.vendor, "first": ts, "last": ts})
    del hist[:-HIST_MAX]
    return "changed"


def history(h):
    """The panel's view of a host's MACs, oldest first: [{mac, oui, vendor, private, first, last}], current one last."""
    return [{"mac": e["mac"], "oui": oui(e["mac"]), "vendor": e["vendor"], "private": is_private(e["mac"]),
             "first": e["first"], "last": e["last"]} for e in h.mac_hist]
