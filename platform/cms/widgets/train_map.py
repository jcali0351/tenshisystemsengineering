"""
widgets/train_map.py: a live map of U.S. passenger trains (made for the Only Trains site, usable on any site).

The visitor's browser reads the railroads' public feeds directly; nothing is fetched or stored by the CMS:
  Amtrak, Brightline and VIA Rail   the open Amtraker API (api-v3.amtraker.com), every 60 s
  MBTA Commuter Rail                the MBTA V3 API (no key, 20 requests a minute per visitor), every 30 s
  Long Island Rail Road, Metro-North  the MTA's GTFS-realtime feeds (protocol buffers, read in train-map.js), every 30 s
Freight railroads publish no positions, so they are never on the map.

Base map: OpenFreeMap vector tiles (OpenStreetMap data) drawn with MapLibre GL (vendored in static/widgets/train_map,
BSD-3). Rail lines: OpenRailwayMap raster tiles (CC BY-SA). Their hosts are added to the Content-Security-Policy only
on pages with this block (csp below), plus worker-src blob: for MapLibre's web worker.

Layouts: "full" (train list, search, railroad filters and a details panel beside the map; deep links ?t=<train>,
?at=lat,lng,zoom, ?op=amtrak,mbta) and "compact" (just the map and a count; clicking a train opens the full map page).
"""

from __future__ import annotations

import re

from typing import Literal

from markupsafe import Markup, escape
from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import Widget, WidgetContext, block_uid, register

OPERATORS = ["amtrak", "brightline", "via", "mbta", "lirr", "mnr", "septa", "finland", "norway"]
HEIGHTS = {"medium": "460px", "large": "640px", "screen": "calc(100vh - 140px)"}
FEEDS = ["https://api-v3.amtraker.com", "https://api-v3.mbta.com", "https://api-endpoint.mta.info",
         "https://rata.digitraffic.fi", "https://api.entur.io"]   # + Finland (Fintraffic Digitraffic) and Norway (Entur), both open
MAP_HOSTS = ["https://tiles.openfreemap.org", "https://a.tiles.openrailwaymap.org", "https://b.tiles.openrailwaymap.org",
             "https://c.tiles.openrailwaymap.org"]
SAFETY = "Watch trains from public places only. Tracks and yards are private property and dangerous."


ATLAS_HOSTS = ["https://services.arcgis.com", "https://data.transportation.gov", "https://raw.githubusercontent.com"]   # BTS rail lines, FRA crossings, railcam lists (rail atlas)


class TrainMapConfig(BaseModel):
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)
    heading: str = Field("", max_length=120, json_schema_extra={"label": "Heading (empty = none)"})
    intro: str = Field("", max_length=600, json_schema_extra={"label": "Intro", "type": "textarea"})
    layout: Literal["full", "compact"] = Field("full", json_schema_extra={
        "label": "Layout", "options": [["full", "Full: train list, search and details beside the map"],
                                       ["compact", "Compact: just the map and a live count"]]})
    height: Literal["medium", "large", "screen"] = Field("screen", json_schema_extra={
        "label": "Height", "options": [["medium", "Medium"], ["large", "Large"], ["screen", "Fill the screen"]]})
    full_page: str = Field("live-map", max_length=200, json_schema_extra={
        "label": "Compact map: page with the full map (clicking a train opens it)", "type": "link"})

    @field_validator("cams_url")
    @classmethod
    def _cams(cls, v):
        import re
        v = (v or "").strip()
        if v and not re.fullmatch(r"(https://raw\.githubusercontent\.com/[\w./-]+|[\w-][\w./-]*)\.json", v) or ".." in v:
            raise ValueError("Use a .json file on this site or on raw.githubusercontent.com")
        return v

    @field_validator("cams_page")
    @classmethod
    def _cams_page(cls, v):
        from . import clean_link
        return clean_link(v)

    @field_validator("places_url")
    @classmethod
    def _places(cls, v):
        v = (v or "").strip()
        if v and not re.fullmatch(r"[a-z0-9][a-z0-9._/-]{0,150}\.json", v):
            raise ValueError("the places file is a .json file on this site, like rail-places.json")
        return v

    @field_validator("full_page")
    @classmethod
    def _link(cls, v):
        from . import clean_link
        return clean_link(v)
    railroads: str = Field(",".join(OPERATORS), max_length=80, json_schema_extra={
        "label": "Railroads to show at first (any of: amtrak, brightline, via, mbta, lirr, mnr, septa, finland, norway)"})
    rail_lines: bool = Field(True, json_schema_extra={"label": "Show every railroad line (OpenRailwayMap) at first"})
    line_color: str = Field("", max_length=7, json_schema_extra={"label": "Colour for every rail line, route trail and track (e.g. #F47F00; empty = OpenRailwayMap's colours)"})

    @field_validator("line_color")
    @classmethod
    def _hex(cls, v):
        import re
        v = (v or "").strip()
        if v and not re.fullmatch(r"#[0-9A-Fa-f]{6}", v):
            raise ValueError("Use a colour like #F47F00")
        return v
    night: bool = Field(False, json_schema_extra={"label": "Start in the night view (dark map, glowing train trails)"})
    atlas: bool = Field(False, json_schema_extra={"label": "Full map: rail atlas buttons (track owners, grade crossings, places)"})
    places_url: str = Field("", max_length=200, json_schema_extra={"label": "Rail atlas: places file on this site (e.g. rail-places.json)"})
    cams_url: str = Field("", max_length=300, json_schema_extra={"label": "Rail atlas: railcams file (a .json on this site or on raw.githubusercontent.com)"})
    cams_page: str = Field("", max_length=120, json_schema_extra={"label": "Rail atlas: page that plays a railcam (e.g. railcams)"})
    safety_banner: bool = Field(True, json_schema_extra={"label": "Show the safety banner on the map"})
    latitude: str = Field("", max_length=20, json_schema_extra={"label": "Start at latitude (empty = the whole U.S.)"})
    longitude: str = Field("", max_length=20, json_schema_extra={"label": "Start at longitude"})
    zoom: str = Field("", max_length=5, json_schema_extra={"label": "Start zoom (3 = country, 10 = city)"})

    @field_validator("railroads", mode="before")
    @classmethod
    def _ops(cls, v):
        parts = v if isinstance(v, list) else str(v or "").replace(" ", ",").split(",")
        out = [p.strip().lower() for p in parts if p.strip().lower() in OPERATORS]
        return ",".join(dict.fromkeys(out)) or ",".join(OPERATORS)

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
        lo, hi = {"latitude": (-90, 90), "longitude": (-180, 180), "zoom": (2, 16)}[info.field_name]
        if not lo <= f <= hi:
            raise ValueError(f"{info.field_name} must be between {lo} and {hi}")
        return f"{f:.5f}".rstrip("0").rstrip(".")


def render(block: dict, ctx: WidgetContext) -> Markup:
    from . import get
    cfg: TrainMapConfig = get("train_map").config_for(block.get("data"))
    uid = block_uid(block)
    full = cfg.layout == "full"
    at = f"{cfg.latitude},{cfg.longitude}" + (f",{cfg.zoom}" if cfg.zoom else "") if cfg.latitude and cfg.longitude else ""
    attrs = (f' data-live data-mini="{0 if full else 1}" data-ops="{escape(cfg.railroads)}"'
             f' data-rails="{1 if cfg.rail_lines else 0}"' + (f' data-line="{cfg.line_color}"' if cfg.line_color else "") + f' data-night="{1 if cfg.night else 0}" data-at="{escape(at)}"'
             f' data-full="{escape(ctx.link(cfg.full_page) if cfg.full_page else "")}"'
             + (f' data-atlas="1" data-places="{escape(cfg.places_url)}"' if cfg.atlas and full else "")
             + (f' data-cams="{escape(cfg.cams_url)}" data-cams-page="{escape(ctx.link(cfg.cams_page) if cfg.cams_page else "")}"' if cfg.atlas and full and cfg.cams_url else ""))
    head = ""
    if cfg.heading or cfg.intro:
        head = (f'<div class="wrap tm-intro">' + (f'<h2 id="tm-{uid}-h" data-edit="heading">{escape(cfg.heading)}</h2>' if cfg.heading else "")
                + (f'<p data-edit="intro">{escape(cfg.intro)}</p>' if cfg.intro else "") + "</div>")
    banner = f'<div class="lv-banner">&#9888; {escape(SAFETY)}</div>' if cfg.safety_banner else ""
    fallback = ('<div class="lv-fallback"><div><p><b>The live map couldn\'t load.</b></p>'
                "<p>Check your connection and reload the page.</p></div></div>")
    mapbox = (f'<div class="lv-mapwrap"><div class="lv-map" role="region" aria-label="Live map of passenger trains'
              f'{". The train list is the keyboard alternative." if full else ""}"></div>{banner}'
              + ('<div class="lv-mapbtns"><button type="button" class="lv-rails" aria-pressed="true">Rail lines</button><button type="button" class="lv-night-btn" aria-pressed="false">Night view</button>' + ('<button type="button" data-atlas-layer="owners" aria-pressed="false">Track owners</button>'
                    '<button type="button" data-atlas-layer="xings" aria-pressed="false">Crossings</button>'
                    + ('<button type="button" data-atlas-layer="places" aria-pressed="false">Places</button>' if cfg.places_url else "")
                    + ('<button type="button" data-atlas-layer="cams" aria-pressed="false">Railcams</button>' if cfg.cams_url else "")
                    + '<button type="button" data-atlas-layer="elec" aria-pressed="false">Electrification</button>'
                    + '<button type="button" data-atlas-layer="gauge" aria-pressed="false">Gauge</button>'
                    if cfg.atlas else "") + '</div>'
              + ('<p class="lv-atlas-note" hidden></p><p class="lv-legend lv-legend-elec" hidden>Colours show the voltage and current (OpenRailwayMap): <a href="https://wiki.openstreetmap.org/wiki/OpenRailwayMap/Electrification" target="_blank" rel="noopener">legend</a></p>'
                 '<p class="lv-legend lv-legend-gauge" hidden>Colours show the track gauge (OpenRailwayMap): <a href="https://wiki.openstreetmap.org/wiki/OpenRailwayMap/Track_gauge" target="_blank" rel="noopener">legend</a></p>'
                 '<p class="lv-legend lv-legend-xings" hidden><i style="background:#2E7D32"></i>gates <i style="background:#F4B400"></i>lights only <i style="background:#C62828"></i>signs only</p>' if cfg.atlas else "") + '' if full else "")
              + f"{fallback}</div>")
    if full:
        side = ('<aside class="lv-side" aria-label="Trains"><div class="lv-head">'
                '<p class="lv-title"><span class="live-dot" aria-hidden="true"></span>Live trains</p>'
                '<p class="lv-sum"><b class="lv-count">…</b> trains reporting · <b class="lv-moving">…</b> moving</p>'
                '<p class="lv-sum lv-updated" aria-live="polite">Connecting to the feeds…</p></div>'
                '<div class="lv-tabs" role="group" aria-label="View"><button type="button" data-lv-tab="list" aria-pressed="false">List</button>'
                '<button type="button" data-lv-tab="map" aria-pressed="true">Map</button></div>'
                '<div class="lv-body"><div class="lv-ops" role="group" aria-label="Railroads to show"></div>'
                f'<div class="lv-tools"><label class="lv-hide" for="tm-{uid}-q">Find a train</label>'
                f'<input id="tm-{uid}-q" class="lv-q" type="search" placeholder="Find a train, route or station" autocomplete="off">'
                '<div class="lv-row"><span class="lv-listcount" aria-live="polite"></span>'
                '<label><input type="checkbox" class="lv-inview"> Only trains in view</label></div></div>'
                '<ul class="lv-list" aria-label="Train list"></ul><div class="lv-detail" aria-live="polite"></div>'
                '<p class="lv-note">Passenger trains only: U.S. freight railroads don\'t publish train positions. '
                "Positions come from each railroad's public feed and can lag a few minutes.</p></div></aside>")
        body = f'<div class="live live-full tm-live" style="--tm-h:{HEIGHTS[cfg.height]}" data-view="map"{attrs}>{side}{mapbox}</div>'
    else:
        body = (f'<div class="live tm-live tm-compact" style="--tm-h:{HEIGHTS["medium"] if cfg.height == "screen" else HEIGHTS[cfg.height]}"{attrs}>'
                f'{mapbox}<p class="tm-badge"><span class="live-dot" aria-hidden="true"></span><b class="lv-count">…</b> trains live</p></div>')
    labelled = f' aria-labelledby="tm-{uid}-h"' if cfg.heading else ""
    return Markup(f'<section class="band tw-train-map"{labelled}>{head}<div class="tm-outer">{body}</div></section>')


# SEPTA Regional Rail publishes its trains (TrainView) without a key but doesn't let browsers on other sites read it,
# so the site's server asks for visitors and shares each answer for 30 seconds (modcache): one request per site per
# half minute however many people are watching.
SEPTA_URL = "https://www3.septa.org/api/TrainView/index.php"


def act_septa(req):
    from .. import modcache

    def fetch():
        rows = modcache.http_json(SEPTA_URL, timeout=10)
        out = []
        for r in rows if isinstance(rows, list) else []:
            try:
                lat, lon = float(r.get("lat")), float(r.get("lon"))
            except (TypeError, ValueError):
                continue
            out.append({"no": str(r.get("trainno") or "")[:12], "lat": round(lat, 5), "lon": round(lon, 5), "line": str(r.get("line") or "")[:60],
                        "dest": str(r.get("dest") or "")[:60], "next": str(r.get("nextstop") or "")[:60], "from": str(r.get("SOURCE") or "")[:60],
                        "late": r.get("late") if isinstance(r.get("late"), int) else None, "heading": _float(r.get("heading")),
                        "service": str(r.get("service") or "")[:20], "consist": str(r.get("consist") or "")[:80]})
        return {"trains": out, "at": __import__("time").time()}

    value = modcache.get_json(req.site["id"], "septa", 30, fetch)
    return 200, {"ok": bool(value), **(value or {"trains": [], "at": 0})}


def _float(v):
    try:
        return round(float(v), 1)
    except (TypeError, ValueError):
        return None


register(Widget(
    name="train_map", label="Live train map",
    about="Amtrak, Brightline, VIA Rail, MBTA, LIRR and Metro-North trains moving on a map in real time, from the railroads' public feeds.",
    config=TrainMapConfig, render=render, actions={"septa": act_septa},
    assets=["maplibre-gl.css", "train-map.css", "maplibre-gl.js", "train-map.js"],
    csp={"connect-src": FEEDS + MAP_HOSTS + ATLAS_HOSTS, "img-src": MAP_HOSTS, "worker-src": ["'self'", "blob:"], "child-src": ["blob:"]},
    hint="No key needed. Train positions come straight from the railroads' public feeds to the visitor's browser. "
         "Freight railroads don't publish positions, so only passenger trains appear.",
))
