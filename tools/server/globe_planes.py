#!/usr/bin/env python3
"""World Pulse: a world snapshot of the aircraft in the air, built on the server every few minutes.

The globe used to ask the aircraft feed itself, through this server, every couple of seconds per visitor. All those
requests leave from one address, so the feed soon answered "too many requests" and the globe fell back to a snapshot
from GitHub Actions, whose schedule GitHub often runs only a few times a day. This job asks once for everyone instead:
cron runs it every four minutes (see README.md) and it writes data/live/planes.json beside the site (untracked, in
.gitignore, so deploys leave it alone). Same rows as tools/globe-planes.mjs, the GitHub fallback:
  [lon, lat, course, ground speed kt, altitude ft, flight or registration, type, seconds before `at` it was seen, hex, registration]
The feed only allows so many requests from one address, so a run asks for what it can in its time (one request at a
time, waiting whenever told to slow down), starts where the last run stopped (data/live/.cursor), and keeps the aircraft
the last snapshot had from areas it did not reach this time, if seen in the last ten minutes. Two or three runs cover
the whole list. It also keeps the last 24 hours for the globe's Replay: one frame every 20 minutes in
data/live/planes-24h.json, each frame the aircraft positions to a tenth of a degree. Python standard library only. Usage: globe_planes.py OUT_DIR
"""
import calendar, json, os, sys, time, urllib.request, urllib.error

OUT = sys.argv[1] if len(sys.argv) > 1 else "/srv/tenshi/app/data/live"
UA = "TenshiWorldPulse/1.0 (https://tenshisystems.com)"
# busy airspaces, then the ocean crossings and gaps between them (kept in step with tools/globe-planes.mjs)
POINTS = [(40.7, -74), (41.9, -87.6), (33.7, -84.4), (32.9, -97), (39.8, -104.7), (34, -118.3), (37.6, -122.3), (47.5, -122.3), (25.8, -80.3), (43.7, -79.6),
          (19.4, -99.1), (-23.5, -46.6), (4.7, -74.1), (51.5, -0.3), (49, 2.5), (50, 8.6), (40.5, -3.6), (41.8, 12.3), (41.2, 28.8), (25.2, 55.4), (25.3, 51.6),
          (28.6, 77.1), (19.1, 72.9), (1.4, 104), (13.7, 100.7), (22.3, 113.9), (31.1, 121.8), (40.1, 116.6), (35.6, 139.8), (37.5, 126.4), (-33.9, 151.2),
          (-26.1, 28.2), (30.1, 31.4), (52.3, 4.8), (55.6, 12.6), (59.6, 17.9), (29.9, -95.3), (33.4, -112), (44.9, -93.2), (45.5, -73.7), (49.2, -123.2),
          (61.2, -150), (21.3, -157.9), (9, -79.4), (-12, -77.1), (-33.4, -70.8), (-34.8, -58.5), (53.4, -6.3), (38.8, -9.1), (48.1, 16.6), (52.2, 21),
          (37.9, 23.9), (24.9, 46.7), (6.6, 3.3), (-1.3, 36.9), (9, 38.8), (13, 80.2), (3.1, 101.6), (-6.1, 106.7), (14.5, 121), (25.1, 121.2), (-37.7, 144.8),
          (-37, 174.8), (52, -30), (48, -45), (56, -18), (36, -40), (45, -150), (30, -140), (50, 170), (20, 140), (10, 60), (-10, 80), (-20, -30), (60, 60),
          (55, 90), (45, 60), (35, 45), (20, -70), (0, -50), (65, -20), (-30, 115), (15, -20)]


def ask(lat, lon):
    req = urllib.request.Request(f"https://api.adsb.lol/v2/lat/{lat}/lon/{lon}/dist/250", headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.load(r)


def main():
    seen, ok, gap, started, asked = {}, 0, 1.5, time.time(), 0
    os.makedirs(OUT, exist_ok=True)
    cur_file = os.path.join(OUT, ".cursor")
    try:
        start = int(open(cur_file).read().strip()) % len(POINTS)
    except Exception:
        start = 0
    for k in range(len(POINTS)):
        lat, lon = POINTS[(start + k) % len(POINTS)]
        if time.time() - started > 200:                 # cron starts the next run in four minutes (flock skips overlaps)
            print("out of time: publishing what was answered"); break
        asked = k + 1
        for tries in range(3):
            try:
                j = ask(lat, lon)
            except urllib.error.HTTPError as e:
                if e.code == 429:                       # asked to slow down: wait as long as told, then ask again
                    wait = min(30, int(e.headers.get("retry-after") or 0) or 5 * (tries + 1))
                    gap = min(3.0, gap + 0.3); print(f"{lat},{lon}: slow down, waiting {wait}s"); time.sleep(wait); continue
                print(f"{lat},{lon}: HTTP {e.code}"); break
            except Exception as e:
                print(f"{lat},{lon}: {e}"); break
            ok += 1; t = time.time()
            for a in j.get("ac") or []:
                if a.get("lat") is None or a.get("lon") is None or not isinstance(a.get("alt_baro"), (int, float)) or not (a.get("gs") or 0) > 40 or (a.get("seen_pos") or 0) > 40:
                    continue                            # on the ground or stale
                reg = (a.get("r") or "").strip()
                seen[a["hex"]] = (t - (a.get("seen_pos") or 0), [round(a["lon"], 3), round(a["lat"], 3), round(a.get("track") or 0), round(a["gs"]), round(a["alt_baro"] / 25) * 25,
                                  (a.get("flight") or "").strip() or reg, a.get("t") or "", a["hex"], reg])
            break
        time.sleep(gap)
    with open(cur_file, "w") as f:
        f.write(str((start + asked) % len(POINTS)))
    at = time.time()
    fresh = len(seen)
    try:                                                # aircraft from the areas this run did not reach
        old = json.load(open(os.path.join(OUT, "planes.json")))
        old_at = calendar.timegm(time.strptime(old["at"], "%Y-%m-%dT%H:%M:%SZ"))
        for row in old["ac"]:
            ts = old_at - row[7]
            if len(row) > 8 and row[8] and row[8] not in seen and at - ts < 600:
                seen[row[8]] = (ts, row[:7] + row[8:])
    except Exception:
        pass
    if ok < 5 or len(seen) < 300:
        print(f"only {ok} areas answered, {len(seen)} aircraft: not publishing"); sys.exit(1)
    rows = [row[:7] + [round(at - ts)] + row[7:] for ts, row in seen.values()]
    os.makedirs(OUT, exist_ok=True)
    tmp = os.path.join(OUT, ".planes.json.tmp")
    with open(tmp, "w") as f:
        json.dump({"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(at)), "source": "adsb.lol", "points": len(POINTS), "ac": rows}, f, separators=(",", ":"))
    os.replace(tmp, os.path.join(OUT, "planes.json"))   # visitors never read a half-written file
    keep_history(rows, at)
    print(f"planes.json: {len(seen)} aircraft ({fresh} fresh from {ok} of {asked} areas asked, the rest kept from the last run)")


FRAME, DAY, MAX_PTS = 1200, 86400, 7000


def keep_history(rows, at):
    """Add a frame to the 24-hour history when the last one is 20 minutes old, and drop frames older than a day."""
    path = os.path.join(OUT, "planes-24h.json")
    try:
        h = json.load(open(path))
    except Exception:
        h = {"step": FRAME, "frames": []}
    frames = [f for f in h.get("frames", []) if at - f["at"] < DAY + FRAME]
    if frames and at - frames[-1]["at"] < FRAME - 60:
        return
    pts = []
    for r in rows[:MAX_PTS]:
        pts += [round(r[0] * 10), round(r[1] * 10)]
    frames.append({"at": round(at), "n": len(rows), "p": pts})
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump({"step": FRAME, "frames": frames}, f, separators=(",", ":"))
    os.replace(tmp, path)


if __name__ == "__main__":
    main()
