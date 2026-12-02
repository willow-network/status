#!/usr/bin/env python3
"""Willow RPC status probe and page builder.

  python3 probe.py probe            probe every chain once, append to data/probes/<day>.jsonl
  python3 probe.py route53          merge the last 24 h of the Route 53 health check into data/route53/
  python3 probe.py build <outdir>   copy site/ to <outdir> and write <outdir>/summary.json

Standard library only. The AWS CLI is needed for `route53`.
"""

import concurrent.futures
import datetime as dt
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))
API = "https://api.willow.tech/v1/rpc"
UA = "willow-status-probe (+https://status.willow.tech)"
TIMEOUT = 10  # seconds for one request
RETRY_AFTER = 10  # seconds before a failed chain is tried again
WORKERS = 2  # the keyless endpoint allows 5 requests a second per address
DAYS = 90  # days of bars on the page

# Route 53 health check on https://api.willow.tech/v1/rpc/health (ops/rpc-uptime-alerts.md).
HEALTH_CHECK_ID = "2b8b609c-dc5e-4aac-bfe7-2e27f5b2655a"
# The first healthy reading after /v1/rpc/health was deployed. Before it the check
# pointed at a route that did not exist yet.
HEALTH_START = int(dt.datetime(2026, 10, 2, 9, 15, tzinfo=dt.timezone.utc).timestamp())


def utc_day(t):
    return dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%Y-%m-%d")


def load_config():
    with open(os.path.join(ROOT, "chains.json")) as f:
        return json.load(f)


def limit_seconds(chain):
    """The oldest a chain's newest block may be: 15 block times, 30 s to 180 s."""
    return int(min(180, max(30, round(15 * chain["blockSeconds"]))))


def post(chain_id, payload):
    body = json.dumps(payload).encode()
    req = urllib.request.Request(
        f"{API}/{chain_id}/public",
        data=body,
        headers={"content-type": "application/json", "user-agent": UA},
    )
    with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
        return json.loads(r.read())


def probe_once(chain):
    """[ok, age seconds, latency ms, note]. note is None when up."""
    t0 = time.time()
    try:
        if chain.get("kind") == "stellar":
            res = post(chain["id"], {"jsonrpc": "2.0", "id": 1, "method": "getHealth"})
            ts_field = (res.get("result") or {}).get("latestLedgerCloseTime")
        else:
            res = post(
                chain["id"],
                {"jsonrpc": "2.0", "id": 1, "method": "eth_getBlockByNumber", "params": ["latest", False]},
            )
            ts_field = (res.get("result") or {}).get("timestamp")
        t1 = time.time()
        ms = int((t1 - t0) * 1000)
        if res.get("error"):
            e = res["error"]
            return [0, None, ms, f"error {e.get('code')}: {str(e.get('message'))[:160]}"]
        if ts_field is None:
            return [0, None, ms, "no block in the result"]
        ts = int(ts_field, 16) if str(ts_field).startswith("0x") else int(ts_field)
        age = max(0, int(t1) - ts)
        if age > limit_seconds(chain):
            return [0, age, ms, "behind"]
        return [1, age, ms, None]
    except urllib.error.HTTPError as e:
        return [0, None, int((time.time() - t0) * 1000), f"HTTP {e.code}"]
    except (TimeoutError, urllib.error.URLError) as e:
        reason = getattr(e, "reason", e)
        text = "timeout" if isinstance(reason, TimeoutError) or "timed out" in str(reason) else f"connection: {str(reason)[:120]}"
        return [0, None, int((time.time() - t0) * 1000), text]
    except Exception as e:  # malformed JSON, reset connections
        return [0, None, int((time.time() - t0) * 1000), f"{type(e).__name__}: {str(e)[:120]}"]


def probe_health():
    """[HTTP status or 0, latency ms] for GET /v1/rpc/health."""
    t0 = time.time()
    req = urllib.request.Request(f"{API}/health", headers={"user-agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            r.read()
            return [r.status, int((time.time() - t0) * 1000)]
    except urllib.error.HTTPError as e:
        return [e.code, int((time.time() - t0) * 1000)]
    except Exception:
        return [0, int((time.time() - t0) * 1000)]


def served_chains():
    """Chains the API lists that chains.json doesn't, probed with the default limit."""
    try:
        req = urllib.request.Request(f"{API}/chains", headers={"user-agent": UA})
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            return [(str(c["id"]), c.get("name") or str(c["id"])) for c in json.loads(r.read())["chains"]]
    except Exception:
        return []


def cmd_probe():
    cfg = load_config()
    chains = list(cfg["chains"])
    known = {c["id"] for c in chains}
    for cid, name in served_chains():
        if cid not in known:
            chains.append({"id": cid, "name": name, "group": "mainnet", "blockSeconds": 12})
    t = int(time.time())
    with concurrent.futures.ThreadPoolExecutor(WORKERS) as ex:
        results = dict(zip([c["id"] for c in chains], ex.map(probe_once, chains)))
    failed = [c for c in chains if not results[c["id"]][0]]
    if failed:
        time.sleep(RETRY_AFTER)
        with concurrent.futures.ThreadPoolExecutor(WORKERS) as ex:
            for c, r in zip(failed, ex.map(probe_once, failed)):
                first = results[c["id"]][3]
                r[3] = f"retried after {first}" if r[0] else f"{r[3]} (first try: {first})"
                results[c["id"]] = r
    line = {"t": t, "r": results, "h": probe_health()}
    extra = {c["id"]: c["name"] for c in chains if c["id"] not in known}
    if extra:
        line["new"] = extra
    os.makedirs(os.path.join(ROOT, "data", "probes"), exist_ok=True)
    with open(os.path.join(ROOT, "data", "probes", utc_day(t) + ".jsonl"), "a") as f:
        f.write(json.dumps(line, separators=(",", ":")) + "\n")
    down = [k for k, v in results.items() if not v[0]]
    print(f"probed {len(results)} chains at {t}: {len(results) - len(down)} up, down: {down or 'none'}; health {line['h']}")


def route53_rows(path):
    try:
        with open(path) as f:
            return {r[0]: r for r in json.load(f)}
    except FileNotFoundError:
        return {}


def write_route53(rows_by_day):
    for day, rows in rows_by_day.items():
        path = os.path.join(ROOT, "data", "route53", day + ".json")
        merged = route53_rows(path)
        merged.update(rows)
        out = [merged[k] for k in sorted(merged)]
        with open(path, "w") as f:
            f.write("[\n" + ",\n".join(json.dumps(r, separators=(",", ":")) for r in out) + "\n]\n")


def cmd_route53():
    end = dt.datetime.now(dt.timezone.utc).replace(second=0, microsecond=0)
    start = end - dt.timedelta(hours=24)
    out = subprocess.run(
        ["aws", "cloudwatch", "get-metric-statistics", "--region", "us-east-1",
         "--namespace", "AWS/Route53", "--metric-name", "HealthCheckStatus",
         "--dimensions", f"Name=HealthCheckId,Value={HEALTH_CHECK_ID}",
         "--start-time", start.isoformat(), "--end-time", end.isoformat(),
         "--period", "60", "--statistics", "Average", "SampleCount", "--output", "json"],
        check=True, capture_output=True, text=True,
    ).stdout
    rows_by_day = {}
    for p in json.loads(out)["Datapoints"]:
        t = int(dt.datetime.fromisoformat(p["Timestamp"].replace("Z", "+00:00")).timestamp())
        if t < HEALTH_START:
            continue
        n = int(round(p["SampleCount"]))
        h = int(round(p["Average"] * p["SampleCount"]))
        rows_by_day.setdefault(utc_day(t), {})[t] = [t, 60, h, n]
    write_route53(rows_by_day)
    print(f"route53: {sum(len(v) for v in rows_by_day.values())} minutes merged")


# ---------------------------------------------------------------- summary

def day_list(now):
    today = dt.datetime.fromtimestamp(now, dt.timezone.utc).date()
    return [(today - dt.timedelta(days=DAYS - 1 - i)).isoformat() for i in range(DAYS)]


def read_probes(days):
    lines = []
    for day in days:
        path = os.path.join(ROOT, "data", "probes", day + ".jsonl")
        if os.path.exists(path):
            with open(path) as f:
                lines += [json.loads(x) for x in f if x.strip()]
    lines.sort(key=lambda x: x["t"])
    return lines


def first_probe_time():
    d = os.path.join(ROOT, "data", "probes")
    files = sorted(x for x in os.listdir(d) if x.endswith(".jsonl")) if os.path.isdir(d) else []
    if not files:
        return None
    with open(os.path.join(d, files[0])) as f:
        return json.loads(f.readline())["t"]


def probe_summary(cfg, lines, days, now):
    chains = list(cfg["chains"])
    known = {c["id"] for c in chains}
    for ln in lines:
        for cid, name in (ln.get("new") or {}).items():
            if cid not in known:
                chains.append({"id": cid, "name": name, "group": "mainnet", "blockSeconds": 12})
                known.add(cid)
    index = {d: i for i, d in enumerate(days)}
    out = []
    periods = []  # (start, end or None, chain name)
    for c in chains:
        bars = [None] * len(days)
        up = total = 0
        last = None
        down_since = None
        for ln in lines:
            r = ln["r"].get(c["id"])
            if r is None:
                continue
            i = index.get(utc_day(ln["t"]))
            if i is not None:
                b = bars[i] or [0, 0]
                b[0] += r[0]
                b[1] += 1
                bars[i] = b
            up += r[0]
            total += 1
            last = r + [ln["t"]]
            if not r[0] and down_since is None:
                down_since = ln["t"]
            elif r[0] and down_since is not None:
                periods.append([down_since, ln["t"], c["name"]])
                down_since = None
        if down_since is not None:
            periods.append([down_since, None, c["name"]])
        out.append({
            "id": c["id"], "name": c["name"], "group": c["group"], "limit": limit_seconds(c),
            "days": bars, "up": up, "total": total, "last": last,
        })
    return out, periods


def merge_probe_periods(periods):
    """Overlapping per-chain down periods become one incident naming every chain."""
    big = 1 << 62
    items = []
    for s, e, name in sorted(periods, key=lambda p: p[0]):
        if items and s <= (items[-1]["end"] or big):
            it = items[-1]
            it["end"] = None if (e is None or it["end"] is None) else max(it["end"], e)
            if name not in it["chains"]:
                it["chains"].append(name)
        else:
            items.append({"kind": "probe", "start": s, "end": e, "chains": [name]})
    return items


def health_summary(days, now):
    d = os.path.join(ROOT, "data", "route53")
    rows = []
    for name in sorted(os.listdir(d)) if os.path.isdir(d) else []:
        if name.endswith(".json"):
            rows += route53_rows(os.path.join(d, name)).values()
    rows.sort(key=lambda r: r[0])
    if not rows:
        return None, []
    index = {x: i for i, x in enumerate(days)}
    bars = [None] * len(days)
    months = {}
    H = N = 0
    incidents = []
    cur = None
    prev_end = None
    for t, period, h, n in rows:
        i = index.get(utc_day(t))
        if i is not None:
            b = bars[i] or [0, 0]
            b[0] += h
            b[1] += n
            bars[i] = b
        m = utc_day(t)[:7]
        mh = months.setdefault(m, [0, 0])
        mh[0] += h
        mh[1] += n
        H += h
        N += n
        failing = h < n
        contiguous = prev_end is not None and t <= prev_end
        if failing:
            if cur is not None and contiguous:
                cur["end"] = t + period
                cur["failSeconds"] += (n - h) * period / n
            else:
                if cur is not None:
                    incidents.append(cur)
                cur = {"kind": "health", "start": t, "end": t + period, "failSeconds": (n - h) * period / n}
        elif cur is not None:
            incidents.append(cur)
            cur = None
        prev_end = t + period
    if cur is not None:
        if now - cur["end"] < 600:
            cur["ongoing"] = True
        incidents.append(cur)
    for it in incidents:
        it["failSeconds"] = int(round(it["failSeconds"]))
    summary = {
        "start": rows[0][0], "last": rows[-1][0] + rows[-1][1], "lastOk": rows[-1][2] == rows[-1][3], "days": bars,
        "months": [[m, v[0], v[1]] for m, v in sorted(months.items())], "h": H, "n": N,
    }
    return summary, incidents


def attach_notes(incidents):
    try:
        with open(os.path.join(ROOT, "incidents.json")) as f:
            notes = json.load(f)
    except FileNotFoundError:
        notes = []
    for note in notes:
        t = int(dt.datetime.fromisoformat(note["time"].replace("Z", "+00:00")).timestamp())
        for it in incidents:
            if it["start"] <= t <= (it["end"] or 1 << 62):
                it["note"] = note["note"]
                break
        else:
            incidents.append({"kind": "note", "start": t, "end": None, "note": note["note"]})


def cmd_build(outdir):
    now = int(time.time())
    cfg = load_config()
    days = day_list(now)
    lines = read_probes(days)
    chains, periods = probe_summary(cfg, lines, days, now)
    health, health_incidents = health_summary(days, now)
    incidents = merge_probe_periods(periods) + health_incidents
    attach_notes(incidents)
    incidents.sort(key=lambda x: x["start"], reverse=True)
    summary = {
        "generated": now,
        "days": days,
        "groups": cfg["groups"],
        "probes": {"first": first_probe_time(), "last": lines[-1]["t"] if lines else None},
        "chains": chains,
        "health": health,
        "incidents": incidents,
    }
    if os.path.exists(outdir):
        shutil.rmtree(outdir)
    shutil.copytree(os.path.join(ROOT, "site"), outdir)
    with open(os.path.join(outdir, "summary.json"), "w") as f:
        json.dump(summary, f, separators=(",", ":"))
    print(f"built {outdir}: {len(chains)} chains, {len(lines)} probe runs, {len(incidents)} incidents")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "probe":
        cmd_probe()
    elif cmd == "route53":
        cmd_route53()
    elif cmd == "build" and len(sys.argv) > 2:
        cmd_build(sys.argv[2])
    else:
        sys.exit(__doc__)
