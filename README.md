# Willow RPC status

The source and data of https://status.willow.tech.

Every five minutes, [the Probe workflow](.github/workflows/probe.yml) runs `probe.py`, which requests the newest block from each chain's keyless endpoint, `https://api.willow.tech/v1/rpc/{chainId}/public`, saves the results here, and publishes the page.

A chain is up when its endpoint returns that block within 10 seconds and the block is no older than 15 of the chain's block times (at least 30 seconds, at most 3 minutes). A failed request is retried after 10 seconds and counts as down only if the retry fails too.

## Data

- `data/probes/<day>.jsonl`: one line per run. `t` is the run's Unix time; `r` maps each chain to `[up (1 or 0), block age in seconds, latency in ms, note]`; `h` is `[HTTP status, latency in ms]` of `GET /v1/rpc/health`.
- `data/route53/<day>.json`: readings of the AWS Route 53 health check on `https://api.willow.tech/v1/rpc/health` (eight regions, every 30 seconds), as `[period start, period seconds, healthy readings, readings]`. They start on 2 October 2026 at 09:15 UTC, when that endpoint went live. Periods are 5 minutes until 17 November 2026 at 01:00 UTC and 1 minute after it, because CloudWatch keeps 1-minute data for 15 days and these were copied on 2 December 2026.
- `incidents.json`: notes on incidents, as `{"time": "2026-12-02T10:05:00Z", "note": "..."}`. A note attaches to the incident that contains its time.

## Run it

```sh
python3 probe.py probe          # one probe run
python3 probe.py build _site    # the page, with summary.json
```
