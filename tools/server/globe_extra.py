#!/usr/bin/env python3
"""World Pulse: more live layers for the globe, fetched on the server (cron, every 20 minutes; see README.md).

Writes into data/live/ (untracked, beside the site):
  debris.json   orbital debris from CelesTrak (four big debris clouds), refreshed every 6 hours, rows like sats.json:
                [name, revs per day, eccentricity, inclination, RAAN, argument of perigee, mean anomaly, epoch ms]
  extra.json    {at, balloons, buoys, radiation, asteroids, fires, status}
    balloons    SondeHub radiosondes seen in the last 6 hours: [lon, lat, alt m, climb m/s, type, serial, seen ms]
    buoys       NOAA NDBC latest observations: [lon, lat, station, wave m, water C, wind m/s, period s]
    radiation   Safecast fixed sensors read in the last 30 days: [lon, lat, uSv/h, place, country]
    asteroids   NASA JPL close approaches (7 days back to 30 ahead, within 0.05 au): [name, time ms, dist au, km/s, H]
    fires       NASA FIRMS hotspots from VIIRS on NOAA-21 (Suomi NPP stopped in Nov 2026), today and yesterday (UTC) (only with a FIRMS map key in /etc/tenshi/firms.key or FIRMS_KEY):
                [lon, lat, fire radiative power MW, date, time hhmm UTC, D or N]
Each source is fetched on its own; one failing leaves the others (and the last good copy of it) in place.
Python standard library only. Usage: globe_extra.py OUT_DIR
"""
import csv, io, json, os, sys, time, urllib.request

OUT = sys.argv[1] if len(sys.argv) > 1 else "/srv/tenshi/app/data/live"
UA = "TenshiWorldPulse/1.0 (https://tenshisystems.com)"
os.makedirs(OUT, exist_ok=True)


def get(url, timeout=40):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=timeout) as r:
        return r.read()


def put(name, obj):
    tmp = os.path.join(OUT, "." + name + ".tmp")
    with open(tmp, "w") as f:
        json.dump(obj, f, separators=(",", ":"))
    os.replace(tmp, os.path.join(OUT, name))


def iso_ms(s):
    try:
        return int(time.mktime(time.strptime(s[:19], "%Y-%m-%dT%H:%M:%S")) - time.timezone) * 1000
    except Exception:
        return 0


def debris():
    path = os.path.join(OUT, "debris.json")
    if os.path.exists(path) and time.time() - os.path.getmtime(path) < 6 * 3600:
        return "kept"
    rows = []
    for g in ["cosmos-2251-debris", "iridium-33-debris", "fengyun-1c-debris", "cosmos-1408-debris"]:
        for o in json.loads(get(f"https://celestrak.org/NORAD/elements/gp.php?GROUP={g}&FORMAT=json")):
            rows.append([o["OBJECT_NAME"], o["MEAN_MOTION"], o["ECCENTRICITY"], o["INCLINATION"], o["RA_OF_ASC_NODE"], o["ARG_OF_PERICENTER"], o["MEAN_ANOMALY"], iso_ms(o["EPOCH"])])
        time.sleep(2)
    if len(rows) > 500:
        put("debris.json", {"updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "sats": rows})
    return len(rows)


def balloons():
    d = json.loads(get("https://api.v2.sondehub.org/sondes?last=21600"))
    out = []
    for s in d.values():
        if s.get("lat") is None or s.get("lon") is None:
            continue
        out.append([round(s["lon"], 3), round(s["lat"], 3), round(s.get("alt") or 0), round(s.get("vel_v") or 0, 1), (s.get("subtype") or s.get("type") or "")[:14], s.get("serial", ""), iso_ms(s.get("datetime", ""))])
    return out


def buoys():
    out = []
    for line in get("https://www.ndbc.noaa.gov/data/latest_obs/latest_obs.txt").decode("ascii", "replace").splitlines():
        if line.startswith("#"):
            continue
        f = line.split()
        if len(f) < 19:
            continue
        val = lambda x: None if x == "MM" else float(x)
        try:
            lat, lon = float(f[1]), float(f[2])
        except ValueError:
            continue
        wv, wt, ws, dp = val(f[11]), val(f[18]), val(f[9]), val(f[12])
        if wv is None and wt is None and ws is None:
            continue
        out.append([lon, lat, f[0], wv, wt, ws, dp])
    return out


def radiation():
    # counts per minute per uSv/h for the tubes Safecast sensors use
    k = {"lnd_7318u": 334.0, "lnd_7318c": 334.0, "lnd_7128ec": 108.0, "lnd_712u": 108.0, "lnd_712c": 108.0, "lnd_78017w": 1750.0}
    out, now = [], time.time() * 1000
    for d in json.loads(get("https://tt.safecast.org/devices", 90).decode("utf-8")):
        if d.get("loc_lat") is None or now - iso_ms(d.get("when_captured", "")) > 30 * 864e5:
            continue
        for key, cf in k.items():
            if isinstance(d.get(key), (int, float)) and d[key] > 0:
                out.append([round(d["loc_lon"], 3), round(d["loc_lat"], 3), round(d[key] / cf, 3), (d.get("loc_name") or "")[:40], d.get("loc_country") or ""])
                break
    return out


def asteroids():
    d = json.loads(get("https://ssd-api.jpl.nasa.gov/cad.api?date-min=" + time.strftime("%Y-%m-%d", time.gmtime(time.time() - 7 * 86400)) + "&date-max=%2B30&dist-max=0.05"))
    f = d["fields"]
    out = []
    for r in d.get("data", []):
        row = dict(zip(f, r))
        t = (float(row["jd"]) - 2440587.5) * 86400000
        out.append([row["des"], int(t), float(row["dist"]), float(row["v_rel"]), float(row["h"]) if row.get("h") else None])
    return out


def fires():
    key = os.environ.get("FIRMS_KEY") or (open("/etc/tenshi/firms.key", encoding="utf-8-sig").read().strip().strip("﻿") if os.path.exists("/etc/tenshi/firms.key") else "")   # utf-8-sig: a key pasted through PowerShell can carry a hidden BOM
    if not key:
        return None
    rows = list(csv.DictReader(io.StringIO(get(f"https://firms.modaps.eosdis.nasa.gov/api/area/csv/{key}/VIIRS_NOAA21_NRT/-180,-90,180,90/2", 180).decode("utf-8"))))
    rows = [r for r in rows if r.get("confidence", "n") != "l"]
    rows.sort(key=lambda r: -float(r.get("frp") or 0))
    return [[round(float(r["longitude"]), 2), round(float(r["latitude"]), 2), round(float(r.get("frp") or 0), 1), r.get("acq_date", ""), r.get("acq_time", ""), r.get("daynight", "")] for r in rows[:15000]]


def main():
    try:
        old = json.load(open(os.path.join(OUT, "extra.json")))
    except Exception:
        old = {}
    out, status = {}, {}
    for name, fn in [("balloons", balloons), ("buoys", buoys), ("radiation", radiation), ("asteroids", asteroids), ("fires", fires)]:
        try:
            v = fn()
            if v is None:
                status[name] = "no key"; continue
            out[name] = v; status[name] = len(v)
        except Exception as e:
            out[name] = old.get(name, []); status[name] = "kept: " + str(e)[:80]
    try:
        status["debris"] = debris()
    except Exception as e:
        status["debris"] = "kept: " + str(e)[:80]
    out["at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()); out["status"] = status
    put("extra.json", out)
    print(json.dumps(status))


if __name__ == "__main__":
    main()
