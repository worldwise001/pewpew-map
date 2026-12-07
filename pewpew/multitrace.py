"""The Trace tool's probes: UDP, TCP-SYN and ICMP traceroutes of one target side by side, merged hop by hop as they print.

Only manual traces use this; the background tracer keeps its UDP run with the TCP retry (tcptrace). At most three processes per
trace: the TCP run at port 80 only follows the finished one at 443. No sudo: a method this system refuses is said once and left out."""
import sys
import threading
import time

from . import tcptrace

METHODS = ("udp", "tcp", "icmp")   # the order a row lists them in
FIRST = ("tcp", "udp", "icmp")     # whose answer a row shows when they differ: TCP, then what fills in where it got none
WAIT = {"udp": 90, "tcp": tcptrace.TCP_WAIT, "icmp": tcptrace.TCP_WAIT}   # longest one run may take, seconds


def args(method, version, port=None, platform=None):
    """Extra traceroute arguments for one method, or None when this system's traceroute cannot send it."""
    if method == "tcp":
        return tcptrace.args(version, port, platform)
    return ["-I"] if method == "icmp" else []


def merge(rows, runs, ip):
    """Bring `rows`, the hop list shown (changed in place), up to date with `runs`: [{"method", "hops", "over"}]. Returns the ttl the
    path ends at (the destination answered there), or None.

    One row per ttl, added in order, as soon as some method has an answer for it; a ttl is only given up as silent once every run
    still going has passed it. A row shows the TCP answer, else UDP's, else ICMP's: one that arrives later takes the row over. The
    path ends at the first ttl where the destination answered, unless TCP found a router there (its way is longer). The row says
    which methods got its address ("methods"); other addresses at the same ttl are in "also". A row that stays the same address stays
    the same object, so what is already shown is not looked up or pinged again."""
    answers, printed = {}, {}
    for r in runs:
        for h in list(r["hops"]):
            printed.setdefault(h["ttl"], []).append(h)
            if h["ip"]:
                answers.setdefault(h["ttl"], []).append((r["method"], h))
    for got in answers.values():
        got.sort(key=lambda x: FIRST.index(x[0]))
    end = None
    for n in sorted(answers):
        if any(tcptrace.reached([h], ip) for _, h in answers[n]):
            tcp = [h for m, h in answers[n] if m == "tcp"]
            if not tcp or tcptrace.reached(tcp, ip):
                end = n
                break
    top = end or max(printed, default=0)
    for n in range(1, top + 1):
        old = rows[n - 1] if n <= len(rows) else None
        got = answers.get(n, [])
        if got:
            row = next((h for _, h in got if n == end and tcptrace.reached([h], ip)), got[0][1])
            if old is not None and old["ip"] == row["ip"]:
                row = old
        elif old is not None:
            row = old
        else:
            waiting = any(not r["over"] and (not r["hops"] or r["hops"][-1]["ttl"] < n) for r in runs)
            if waiting or n not in printed:
                break
            row = printed[n][0]
        same, also = set(), {}
        for method, h in got:
            if h["ip"] == row["ip"]:
                same.add(method)
                continue
            a = also.setdefault(h["ip"], {"ip": h["ip"], "name": "", "rtt": h["rtt"], "methods": set()})
            a["name"] = a["name"] or h.get("name", "")
            a["methods"].add(method)
        # new lists each time: a copy of the row being sent to the page never changes under it
        row["methods"] = [m for m in METHODS if m in same]
        if row["methods"]:
            row["method"] = row["methods"][0]
        row["also"] = [dict(a, methods=[m for m in METHODS if m in a["methods"]]) for a in also.values()]
        if n <= len(rows):
            rows[n - 1] = row
        else:
            rows.append(row)
    if end:
        del rows[end:]
    return end


def _note_unusable(lk, method, version, why):
    """Say once that this system cannot send a method's probes (a line on stderr, no address in it)."""
    if method == "tcp":
        lk._tcp_note(version, False, why)
    elif lk.probe_ok.get((method, version)) is not False:
        lk.probe_ok[(method, version)] = False
        print(f"{method} traceroute (IPv{version}): not available here ({why}); the Trace tool goes on without it. Nothing is run with sudo",
              file=sys.stderr, flush=True)


def run(lk, t, version, max_hops, namers, sleep=time.sleep):
    """Trace t["ip"] with every method at once, keeping t["hops"] merged as the lines arrive. Raises OSError when no run got a hop and
    one of them failed."""
    runs, threads = [], []
    t["probes"] = []   # what each run came to, for the page: {method, port, reached, last_ttl} or {method, unavailable}

    def one(r, extra):
        try:
            rc, err = lk._probe(t, r["hops"], version, max_hops, namers, r["method"], extra, WAIT[r["method"]])
            r["why"] = tcptrace.unusable(r["hops"], rc, err)
        except OSError as e:
            r["why"] = str(e)
        finally:
            r["over"] = True

    def start(method, port=None):
        extra = lk._probe_args(method, version, port)
        known_bad = (lk.tcp_ok[version] if method == "tcp" else lk.probe_ok.get((method, version))) is False
        if extra is None or known_bad:
            if extra is None:
                _note_unusable(lk, method, version, f"this system's traceroute has no {method.upper()} probes for IPv{version}")
            t["probes"].append({"method": method, "unavailable": True})
            return
        r = {"method": method, "port": port, "hops": [], "over": False, "why": "", "noted": False}
        runs.append(r)
        threads.append(threading.Thread(target=one, args=(r, extra), daemon=True))
        threads[-1].start()

    start("udp")
    start("tcp", tcptrace.PORTS[0])
    start("icmp")
    while True:
        over = all(r["over"] for r in runs)   # read before merging, so the last lines are always merged
        with lk.lock:
            end = merge(t["hops"], runs, t["ip"])
            if end:
                t["end_ttl"] = end   # the other runs stop once they are this far: nothing past it is used (_far_enough)
            else:
                t.pop("end_ttl", None)
            for r in runs:
                if r["over"] and not r["noted"] and not r["why"]:
                    r["noted"] = True
                    t["probes"].append({"method": r["method"], "port": r["port"], "reached": tcptrace.reached(r["hops"], t["ip"]),
                                        "last_ttl": tcptrace.last_ttl(r["hops"])})
        first = next((r for r in runs if r["port"] == tcptrace.PORTS[0]), None)
        if (first and first["over"] and not first["why"] and not end and not t.get("cancel")
                and not any(r["port"] == tcptrace.PORTS[1] for r in runs)):
            start("tcp", tcptrace.PORTS[1])
            continue
        if over:
            break
        sleep(0.1)
    # a failure is the method's own, and remembered, only when another method got through to this target
    if any(r["hops"] for r in runs):
        for r in runs:
            if r["why"]:
                _note_unusable(lk, r["method"], version, r["why"])
                t["probes"].append({"method": r["method"], "unavailable": True})
            elif r["method"] == "tcp":
                lk._tcp_note(version, True)
    else:
        why = next((r["why"] for r in runs if r["why"]), "")
        if why:
            raise OSError(why)
    deadline = time.time() + 15
    for th in list(namers):   # names of the other addresses at a hop are copied into its row
        th.join(max(0.0, deadline - time.time()))
    with lk.lock:
        merge(t["hops"], runs, t["ip"])
