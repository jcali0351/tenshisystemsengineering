"""
widgets/flight_map.py: a live map of the aircraft in the sky (made for the Open Hangar site, usable on any site).

Positions come from public ADS-B networks. Neither lets a web page call it directly (no CORS), so the CMS fetches them
for the visitor at <site>/__w/flight_map/flights and keeps each answer for a few seconds (modcache.py), shared by
everyone looking at the same part of the map:
  adsb.lol            /v2/point/<lat>/<lon>/<radius nm> (up to 250 nm), ODbL 1.0, for regional views; every 15 s
  OpenSky Network     /api/states/all?lamin=…, anonymous, for wide views and as the fallback; every 30 s
Requests are snapped to a grid so nearby views share one answer, and the server makes at most UPSTREAM_PER_MINUTE
outside calls a minute in all; past that a visitor gets the last answer for that cell (or an empty, "resting" one).
Nothing about the visitor is sent anywhere: only the snapped centre and radius of the map they are looking at.

Base map: OpenFreeMap vector tiles (OpenStreetMap data) with MapLibre GL (vendored, BSD-3), like the train map.

Layouts: "full" (flight list, search, altitude legend and a details panel beside the map; deep links ?f=<icao hex>,
?at=lat,lng,zoom) and "compact" (the map and a live count; clicking an aircraft opens the full map page).
"Aircraft type pages" maps ICAO type designators to pages of the site, so a Boeing 737 in the sky links to its page.
"""

from __future__ import annotations

import re
import threading
import time
from typing import Literal

from markupsafe import Markup, escape
from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import Widget, WidgetContext, block_uid, register
from .. import modcache

HEIGHTS = {"medium": "460px", "large": "640px", "screen": "calc(100vh - 140px)"}
MAP_HOSTS = ["https://tiles.openfreemap.org"]
ADSBLOL = "https://api.adsb.lol/v2/point/{lat}/{lon}/{dist}"
OPENSKY = "https://opensky-network.org/api/states/all?lamin={s}&lomin={w}&lamax={n}&lomax={e}"
DISTS = (25, 50, 100, 175, 250)           # adsb.lol radii (nautical miles) a request is rounded up to
MAX_AIRCRAFT = 2500
UPSTREAM_PER_MINUTE = 30
_calls: list[float] = []
_lock = threading.Lock()
TYPE_LINE = re.compile(r"^\s*([A-Za-z0-9 ,]+?)\s*=\s*([a-z0-9][a-z0-9-]{0,80}|https://\S{1,300})\s*$")


class FlightMapConfig(BaseModel):
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)
    heading: str = Field("", max_length=120, json_schema_extra={"label": "Heading (empty = none)"})
    intro: str = Field("", max_length=600, json_schema_extra={"label": "Intro", "type": "textarea"})
    layout: Literal["full", "compact"] = Field("full", json_schema_extra={
        "label": "Layout", "options": [["full", "Full: flight list, search and details beside the map"],
                                       ["compact", "Compact: just the map and a live count"]]})
    height: Literal["medium", "large", "screen"] = Field("screen", json_schema_extra={
        "label": "Height", "options": [["medium", "Medium"], ["large", "Large"], ["screen", "Fill the screen"]]})
    full_page: str = Field("air-traffic", max_length=200, json_schema_extra={
        "label": "Compact map: page with the full map (clicking an aircraft opens it)", "type": "link"})
    latitude: str = Field("40.70", max_length=20, json_schema_extra={"label": "Start at latitude"})
    longitude: str = Field("-73.90", max_length=20, json_schema_extra={"label": "Start at longitude"})
    zoom: str = Field("7.5", max_length=5, json_schema_extra={"label": "Start zoom (4 = continent, 8 = metro area)"})
    show_ground: bool = Field(False, json_schema_extra={"label": "Show aircraft on the ground at first"})
    type_pages: str = Field("", max_length=4000, json_schema_extra={
        "label": "Aircraft type pages, one per line: ICAO type codes = page (e.g. B737, B738, B739 = aircraft-types-boeing-737)",
        "type": "textarea"})

    @field_validator("full_page")
    @classmethod
    def _link(cls, v):
        from . import clean_link
        return clean_link(v)

    @field_validator("latitude", "longitude", "zoom")
    @classmethod
    def _num(cls, v, info):
        v = str(v or "").strip().replace(",", ".")
        if not v:
            return ""
        try:
            f = float(v)
        except ValueError:
            raise ValueError(f"{info.field_name} is a number") from None
        lo, hi = {"latitude": (-85, 85), "longitude": (-180, 180), "zoom": (2, 14)}[info.field_name]
        if not lo <= f <= hi:
            raise ValueError(f"{info.field_name} must be between {lo} and {hi}")
        return f"{f:.5f}".rstrip("0").rstrip(".")

    @field_validator("type_pages")
    @classmethod
    def _types(cls, v):
        out = []
        for n, line in enumerate(str(v or "").splitlines(), 1):
            if not line.strip():
                continue
            m = TYPE_LINE.match(line)
            if not m:
                raise ValueError(f"aircraft type pages, line {n}: write it like  B738, B739 = aircraft-types-boeing-737")
            codes = ",".join(c.strip().upper() for c in m.group(1).split(",") if c.strip())
            out.append(f"{codes} = {m.group(2)}")
        return "\n".join(out)


def type_map(cfg: FlightMapConfig, ctx: WidgetContext) -> dict:
    out = {}
    for line in cfg.type_pages.splitlines():
        codes, _, page = line.partition("=")
        for c in codes.split(","):
            if c.strip():
                out[c.strip()] = ctx.link(page.strip())
    return out


def render(block: dict, ctx: WidgetContext) -> Markup:
    import json
    from . import get
    cfg: FlightMapConfig = get("flight_map").config_for(block.get("data"))
    uid = block_uid(block)
    full = cfg.layout == "full"
    at = f"{cfg.latitude},{cfg.longitude}" + (f",{cfg.zoom}" if cfg.zoom else "") if cfg.latitude and cfg.longitude else ""
    attrs = (f' data-flights data-mini="{0 if full else 1}" data-at="{escape(at)}" data-ground="{1 if cfg.show_ground else 0}"'
             f' data-full="{escape(ctx.link(cfg.full_page) if cfg.full_page else "")}"'
             f' data-types="{escape(json.dumps(type_map(cfg, ctx), separators=(",", ":")))}"')
    head = ""
    if cfg.heading or cfg.intro:
        head = ('<div class="wrap fm-intro">' + (f'<h2 id="fm-{uid}-h" data-edit="heading">{escape(cfg.heading)}</h2>' if cfg.heading else "")
                + (f'<p data-edit="intro">{escape(cfg.intro)}</p>' if cfg.intro else "") + "</div>")
    fallback = ('<div class="fm-fallback"><div><p><b>The live map couldn\'t load.</b></p>'
                "<p>Check your connection and reload the page.</p></div></div>")
    legend = ('<div class="fm-legend" aria-hidden="true"><span>Altitude</span><i class="fm-ramp"></i>'
              '<span class="fm-ticks"><b>0</b><b>10k</b><b>20k</b><b>30k</b><b>40k ft</b></span></div>')
    mapbox = (f'<div class="fm-mapwrap"><div class="fm-map" role="region" aria-label="Live map of aircraft'
              f'{". The flight list is the keyboard alternative." if full else ""}"></div>{legend}'
              + ('<div class="fm-mapbtns"><button type="button" class="fm-gnd" aria-pressed="false">On the ground</button></div>' if full else "")
              + f'<p class="fm-rest" hidden></p>{fallback}</div>')
    if full:
        side = ('<aside class="fm-side" aria-label="Flights"><div class="fm-head">'
                '<p class="fm-title"><span class="fm-dot" aria-hidden="true"></span>Live air traffic</p>'
                '<p class="fm-sum"><b class="fm-count">…</b> aircraft in view · <b class="fm-air">…</b> airborne</p>'
                '<p class="fm-sum fm-updated" aria-live="polite">Listening for aircraft…</p></div>'
                '<div class="fm-tabs" role="group" aria-label="View"><button type="button" data-fm-tab="list" aria-pressed="false">List</button>'
                '<button type="button" data-fm-tab="map" aria-pressed="true">Map</button></div>'
                f'<div class="fm-body"><div class="fm-tools"><label class="fm-hide" for="fm-{uid}-q">Find a flight</label>'
                f'<input id="fm-{uid}-q" class="fm-q" type="search" placeholder="Callsign, registration or type (B738)" autocomplete="off">'
                '<div class="fm-row"><span class="fm-listcount" aria-live="polite"></span>'
                '<label>Sort <select class="fm-sort"><option value="alt">Highest first</option><option value="cs">Callsign</option>'
                '<option value="gs">Fastest first</option><option value="t">Type</option></select></label></div></div>'
                '<ul class="fm-list" aria-label="Flight list"></ul><div class="fm-detail" aria-live="polite"></div>'
                '<p class="fm-note">Positions from volunteer ADS-B receivers via adsb.lol (ODbL) and the OpenSky Network. '
                "They can be seconds to minutes old, some aircraft don't broadcast, and this map is never for navigation.</p></div></aside>")
        body = f'<div class="fm-live fm-full" style="--fm-h:{HEIGHTS[cfg.height]}" data-view="map"{attrs}>{side}{mapbox}</div>'
    else:
        body = (f'<div class="fm-live fm-compact" style="--fm-h:{HEIGHTS["medium"] if cfg.height == "screen" else HEIGHTS[cfg.height]}"{attrs}>'
                f'{mapbox}<p class="fm-badge"><span class="fm-dot" aria-hidden="true"></span><b class="fm-count">…</b> aircraft live</p></div>')
    labelled = f' aria-labelledby="fm-{uid}-h"' if cfg.heading else ""
    return Markup(f'<section class="band tw-flight-map"{labelled}>{head}<div class="fm-outer">{body}</div></section>')


# ---------------------------------------------------------------------------------------------- the data endpoint

def _budget() -> bool:
    """At most UPSTREAM_PER_MINUTE outside calls a minute for the whole server, so no visitor can spend the quota."""
    now = time.monotonic()
    with _lock:
        while _calls and _calls[0] < now - 60:
            _calls.pop(0)
        if len(_calls) >= UPSTREAM_PER_MINUTE:
            return False
        _calls.append(now)
        return True


def _num(v, cast=float):
    try:
        return cast(v)
    except (TypeError, ValueError):
        return None


def from_adsblol(data: dict) -> list[dict]:
    out = []
    for a in (data or {}).get("ac") or []:
        lat, lon = _num(a.get("lat")), _num(a.get("lon"))
        if lat is None or lon is None or not a.get("hex"):
            continue
        alt = a.get("alt_baro")
        out.append({"h": str(a["hex"])[:8].lower(), "cs": str(a.get("flight") or "").strip()[:10], "r": str(a.get("r") or "")[:12],
                    "t": str(a.get("t") or "")[:6].upper(), "la": round(lat, 4), "lo": round(lon, 4),
                    "al": None if alt in (None, "ground") else _num(alt, int), "g": alt == "ground",
                    "gs": _num(a.get("gs")), "tr": _num(a.get("track")) if a.get("track") is not None else _num(a.get("true_heading")),
                    "vr": _num(a.get("baro_rate"), int) if a.get("baro_rate") is not None else _num(a.get("geom_rate"), int),
                    "sq": str(a.get("squawk") or "")[:4], "c": str(a.get("category") or "")[:2], "s": _num(a.get("seen_pos")) or 0,
                    "em": str(a.get("emergency") or "") not in ("", "none")})
    return out[:MAX_AIRCRAFT]


def from_opensky(data: dict) -> list[dict]:
    out = []
    now = (data or {}).get("time") or time.time()
    for s in (data or {}).get("states") or []:
        if not isinstance(s, list) or len(s) < 15 or s[5] is None or s[6] is None:
            continue
        alt_m = s[7] if s[7] is not None else s[13]
        out.append({"h": str(s[0])[:8].lower(), "cs": str(s[1] or "").strip()[:10], "r": "", "t": "",
                    "la": round(float(s[6]), 4), "lo": round(float(s[5]), 4),
                    "al": None if s[8] or alt_m is None else round(alt_m * 3.28084), "g": bool(s[8]),
                    "gs": round(s[9] * 1.943844, 1) if s[9] is not None else None, "tr": s[10],
                    "vr": round(s[11] * 196.8504) if s[11] is not None else None, "sq": str(s[14] or "")[:4], "c": "",
                    "s": max(0, round(now - (s[4] or now))), "em": str(s[14] or "") in ("7500", "7600", "7700"),
                    "o": str(s[2] or "")[:40]})
    return out[:MAX_AIRCRAFT]


def snap(lat: float, lon: float, dist: float) -> tuple:
    """Round a view to a shared cell: (source, key, url args). Regional views use adsb.lol, wide ones OpenSky."""
    lat, lon = max(-85.0, min(85.0, lat)), ((lon + 180) % 360) - 180
    if dist <= 250:
        d = next(x for x in DISTS if x >= dist)
        step = {25: 0.1, 50: 0.25, 100: 0.5, 175: 1.0, 250: 1.0}[d]
        clat, clon = round(round(lat / step) * step, 2), round(round(lon / step) * step, 2)
        return "adsb", f"a:{clat}:{clon}:{d}", {"lat": clat, "lon": clon, "dist": min(250, d + int(step * 30))}
    half = min(30.0, dist / 60.0 + 2.5)             # degrees of latitude from the centre, at most a 60-degree box
    step = 5.0
    s, n = max(-85.0, (lat - half) // step * step), min(85.0, -((-(lat + half)) // step) * step)
    wl = half * 1.6
    w, e = max(-180.0, (lon - wl) // step * step), min(180.0, -((-(lon + wl)) // step) * step)
    return "opensky", f"o:{s}:{w}:{n}:{e}", {"s": s, "w": w, "n": n, "e": e}


def fetch_cell(site_id: int, lat: float, lon: float, dist: float) -> dict:
    source, key, args = snap(lat, lon, dist)

    def go(src, a):
        if not _budget():
            raise RuntimeError("busy")
        if src == "adsb":
            return {"src": "adsb.lol", "ac": from_adsblol(modcache.http_json(ADSBLOL.format(**a), timeout=8)), "at": time.time()}
        return {"src": "OpenSky Network", "ac": from_opensky(modcache.http_json(OPENSKY.format(**a), timeout=12)), "at": time.time()}

    def fetch():
        try:
            return go(source, args)
        except Exception:  # noqa: BLE001 - one network down: ask the other for the same area
            if source == "adsb":
                return go("opensky", {"s": args["lat"] - args["dist"] / 60, "n": args["lat"] + args["dist"] / 60,
                                      "w": args["lon"] - args["dist"] / 45, "e": args["lon"] + args["dist"] / 45})
            raise

    value = modcache.get_json(site_id, "flights:" + key, 15 if source == "adsb" else 30, fetch)
    return value or {"src": "", "ac": [], "at": 0, "resting": True}


def act_flights(req):
    lat, lon, dist = _num(req.query.get("lat")), _num(req.query.get("lon")), _num(req.query.get("dist"))
    if lat is None or lon is None or dist is None or not (-90 <= lat <= 90 and -540 <= lon <= 540 and 1 <= dist <= 5000):
        return 400, {"ok": False, "error": "lat, lon and dist (nautical miles) are needed"}
    data = fetch_cell(req.site["id"], lat, lon, dist)
    return 200, {"ok": True, **data}


register(Widget(
    name="flight_map", label="Live air traffic map",
    about="Aircraft in the sky right now on a live map, from the open ADS-B networks adsb.lol and the OpenSky Network.",
    config=FlightMapConfig, render=render, actions={"flights": act_flights},
    assets=["maplibre-gl.css", "flight-map.css", "maplibre-gl.js", "flight-map.js"],
    csp={"connect-src": MAP_HOSTS, "img-src": MAP_HOSTS, "worker-src": ["'self'", "blob:"], "child-src": ["blob:"]},
    hint="No key needed. The CMS fetches positions from adsb.lol and the OpenSky Network and shares them between "
         "visitors for a few seconds; aircraft that don't broadcast ADS-B don't appear.",
))
