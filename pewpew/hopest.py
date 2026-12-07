"""How far away a host is, from the TTL its packets arrive with.

A sender starts the IP TTL (hop limit) at 64, 128 or 255, and every router on the way takes one off. So the smallest of those
three that is not below the observed value is the likely start, and the difference is the hop count. It is an estimate: the
path back may differ from the path out, a sender may use another start, and a middlebox can reset the TTL. The page says
"about N hops"."""
import statistics

INITIALS = (64, 128, 255)
MAX_HOPS = 40       # a larger difference is not a path length (a sender starting at 32, a spoofed or reset TTL): the sample is dropped
MIN_SAMPLES = 3     # packets needed before a host gets an estimate
KEEP = 15           # recent samples kept per host
SUSPECT_GAP = 4     # a trace whose hop count is this far from the estimate is noted


def hops_from_ttl(ttl):
    """Estimated hops from one received TTL, or None when it is not usable (not 1..255, or it implies more than MAX_HOPS)."""
    try:
        v = int(ttl)
    except (TypeError, ValueError):
        return None
    if not 1 <= v <= 255:
        return None
    hops = next(i for i in INITIALS if i >= v) - v
    return hops if hops <= MAX_HOPS else None


def estimate(samples, min_samples=MIN_SAMPLES):
    """The median of the usable hop counts in `samples` (received TTLs), or None with fewer than min_samples of them."""
    hops = [h for h in map(hops_from_ttl, samples or ()) if h is not None]
    return round(statistics.median(hops)) if len(hops) >= min_samples else None


def trace_suspect(last_ttl, est, gap=SUSPECT_GAP):
    """A note when the hop count a trace reached differs from the passive estimate by more than `gap`, else None. Only a note: the
    estimate is for the return path, and routers that never answer make a trace look shorter."""
    if est is None or last_ttl is None or abs(last_ttl - est) <= gap:
        return None
    return f"the trace reached hop {last_ttl}, but the packets from this host suggest about {est} hops away"


def missing_hops(est, last_answered):
    """How many hops past the last answered one the destination is estimated to lie, or None when there is no estimate or it is no
    farther than the last answer."""
    if est is None or last_answered is None or est <= last_answered:
        return None
    return est - last_answered
