"""Where the packets come from: tshark (live or a capture file) or the demo feed, pumped into the state one row at a
time, plus finding tshark and this machine's interface and addresses."""
import os
import re
import shutil
import subprocess
import sys
import threading
import time

from . import demo
from .classify import FIELDS, parse_line

MAC_WS_BIN = "/Applications/Wireshark.app/Contents/MacOS"
COLLECTOR_UDP_PORTS = {2055, 4739, 9995, 9996, 6343, 37008}  # NetFlow, IPFIX, sFlow, TZSP

# ---------------------------------------------------------------- helpers


def find_tool(name):
    p = shutil.which(name)
    if p:
        return p
    p = os.path.join(MAC_WS_BIN, name)
    return p if os.path.exists(p) else None


def local_addrs(iface):
    ips, gw = set(), None
    try:
        out = subprocess.run(["ifconfig", iface], capture_output=True, text=True, timeout=3).stdout
        ips |= {m.split("%")[0] for m in re.findall(r"inet6? (?:addr:)?([0-9a-f:.]+)", out)}
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        out = subprocess.run(["ip", "-o", "addr", "show", "dev", iface], capture_output=True, text=True, timeout=3).stdout
        ips |= {m.split("/")[0] for m in re.findall(r"inet6? ([0-9a-f:./]+)", out)}
    except (OSError, subprocess.SubprocessError):
        pass
    for cmd, rx in ((["route", "-n", "get", "default"], r"gateway: (\S+)"), (["ip", "route", "show", "default"], r"via (\S+)")):
        try:
            m = re.search(rx, subprocess.run(cmd, capture_output=True, text=True, timeout=3).stdout)
            if m:
                gw = m.group(1)
                break
        except (OSError, subprocess.SubprocessError):
            pass
    return ips, gw


def default_iface():
    for cmd, rx in ((["route", "-n", "get", "default"], r"interface: (\S+)"), (["ip", "route", "show", "default"], r"dev (\S+)")):
        try:
            m = re.search(rx, subprocess.run(cmd, capture_output=True, text=True, timeout=3).stdout)
            if m:
                return m.group(1)
        except (OSError, subprocess.SubprocessError):
            pass
    return "eth0"


# ---------------------------------------------------------------- sources

TSHARK_RESET = 100_000  # packets between tshark session resets


def tshark_cmd(args, iface=None):
    tshark = find_tool("tshark")
    if not tshark:
        sys.exit("tshark not found: install Wireshark / tshark")
    cmd = [tshark, "-l", "-n", "-N", "m", "-Q", "-T", "fields",
           "-E", "separator=/t", "-E", "occurrence=a", "-E", "aggregator=,"]
    for f in FIELDS:
        cmd += ["-e", f]
    if args.pcap:
        cmd += ["-r", args.pcap]
    else:
        cmd += ["-i", iface]
        cmd += ["-M", str(TSHARK_RESET)]  # tshark keeps per-stream state forever otherwise: reset it to bound its memory
        bpf = build_bpf(args)
        if bpf:
            cmd += ["-f", bpf]
    return cmd


def build_bpf(args):
    parts = []
    if args.filter:
        parts.append(f"({args.filter})")
    if not args.no_exclude:
        ex = " or ".join(f"udp port {p}" for p in sorted(args.exclude_udp))
        if ex:
            parts.append(f"not ({ex})")
    return " and ".join(parts)


_ingest_errors = [0]


def safe_ingest(state, r):
    """One packet we can't digest must not end the capture thread (it would never come back)."""
    try:
        state.ingest(r)
    except Exception as e:
        _ingest_errors[0] += 1
        if _ingest_errors[0] <= 5 or _ingest_errors[0] % 1000 == 0:
            print(f"ingest error #{_ingest_errors[0]}: {type(e).__name__}: {e}", file=sys.stderr, flush=True)


def pump(state, proc, pace=False):
    last = None
    for line in proc.stdout:
        r = parse_line(line)
        if not r:
            continue
        if pace:
            if last is not None and r["ts"] > last:
                time.sleep(min((r["ts"] - last) / pace, 1.0))
            last = r["ts"]
            r["ts"] = time.time()
        safe_ingest(state, r)


def stderr_logger(proc, prefix):
    for line in proc.stderr:
        if isinstance(line, bytes):
            line = line.decode(errors="replace")
        line = line.rstrip()
        if line and "Capturing on" not in line:
            print(f"{prefix}: {line}", file=sys.stderr, flush=True)


def run_tshark(state, args, info):
    cmd = tshark_cmd(args, iface=args.iface)
    while True:
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, errors="replace", bufsize=1)
        threading.Thread(target=stderr_logger, args=(p, "tshark"), daemon=True).start()
        pump(state, p, pace=args.speed if args.pcap else False)
        p.wait()
        if args.pcap:
            print("pcap replay finished; looping", flush=True)
            continue
        print(f"tshark exited ({p.returncode}); restarting in 3s", file=sys.stderr, flush=True)
        time.sleep(3)


def run_demo(state, args, info):
    demo.run(state, args, info)


SOURCES = {"tshark": run_tshark, "pcap": run_tshark, "demo": run_demo}
