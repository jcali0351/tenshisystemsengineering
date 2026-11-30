"""
The Live air traffic map widget (widgets/flight_map.py): both layouts draw, settings are checked, the data endpoint
reads adsb.lol and OpenSky answers (outside calls replaced here), shares them through the cache, falls back from one
network to the other, and the map host reaches the Content-Security-Policy only on pages with the block.
"""

import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
os.environ.setdefault("TENSHI_DATA", tempfile.mkdtemp(prefix="tenshi-test-"))

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from cms import auth, db, modcache, render, sites, templates, widgets  # noqa: E402
from cms.app import app  # noqa: E402
from cms.widgets import flight_map  # noqa: E402

H = {"X-Tenshi": "1"}
ADSB = {"ac": [{"hex": "A1B2C3", "flight": "DAL123  ", "r": "N123DL", "t": "B739", "lat": 40.71, "lon": -73.95, "alt_baro": 31000,
                "gs": 455.2, "track": 81.4, "baro_rate": 0, "squawk": "2341", "category": "A3", "seen_pos": 1.2},
               {"hex": "abc999", "flight": "", "lat": 40.64, "lon": -73.78, "alt_baro": "ground", "gs": 3},
               {"hex": "nopos"}]}
SKY = {"time": 1000, "states": [["4ca1b2", "EIN105  ", "Ireland", 998, 999, -40.0, 50.0, 11000.0, False, 240.0, 270.0, 0.0, None, 11200.0, "7700", False, 0]]}


def _login(c, email, password):
    r = c.post("/login", data={"email": email, "password": password, "next": "/"}, follow_redirects=False)
    assert r.status_code == 303, r.text


@pytest.fixture(scope="module")
def cms():
    with TestClient(app) as c:
        if not db.one("SELECT id FROM users WHERE email = ?", "fm-admin@example.com"):
            auth.create_user("fm-admin@example.com", "fm-admin", "correct-horse-9", "admin")
        _login(c, "fm-admin@example.com", "correct-horse-9")
        tpl = templates.all_templates()[0]["id"]
        sid = c.post("/api/sites", json={"name": "Flight Map Field", "template": tpl}, headers=H).json()["site"]["id"]
        yield c, sid


def _put(c, sid, slug, blocks):
    page = db.one("SELECT * FROM pages WHERE site_id = ? AND slug = ?", sid, slug)
    return c.patch(f"/api/pages/{page['id']}", json={"blocks": blocks}, headers=H)


def test_full_and_compact_layouts(cms):
    c, sid = cms
    assert "flight_map" in widgets.REGISTRY
    r = _put(c, sid, "about", [{"id": "f1", "type": "flight_map", "data": {"heading": "Overhead now", "type_pages": "b738, B739 = contact"}}])
    assert r.status_code == 200, r.text
    html = c.get(f"/sites/{sid}/preview/about").text
    assert "data-flights" in html and 'data-mini="0"' in html and "fm-list" in html and "Overhead now" in html
    assert "B739" in html and "contact" in html                       # the type-page map is in data-types
    assert "maplibre-gl.js" in html and "flight-map.js" in html and html.index("maplibre-gl.js") < html.index("flight-map.js")
    _put(c, sid, "about", [{"id": "f1", "type": "flight_map", "data": {"layout": "compact", "full_page": "contact"}}])
    html = c.get(f"/sites/{sid}/preview/about").text
    assert 'data-mini="1"' in html and "fm-list" not in html and "fm-badge" in html


def test_settings_are_checked(cms):
    c, sid = cms
    assert _put(c, sid, "about", [{"id": "f1", "type": "flight_map", "data": {"latitude": "123"}}]).status_code == 400
    assert _put(c, sid, "about", [{"id": "f1", "type": "flight_map", "data": {"full_page": "javascript:alert(1)"}}]).status_code == 400
    assert _put(c, sid, "about", [{"id": "f1", "type": "flight_map", "data": {"type_pages": "B738 boeing"}}]).status_code == 400


def test_parsers():
    a = flight_map.from_adsblol(ADSB)
    assert len(a) == 2 and a[0]["h"] == "a1b2c3" and a[0]["cs"] == "DAL123" and a[0]["al"] == 31000 and a[0]["t"] == "B739"
    assert a[1]["g"] is True and a[1]["al"] is None
    o = flight_map.from_opensky(SKY)
    assert o[0]["cs"] == "EIN105" and o[0]["al"] == 36089 and o[0]["gs"] == 466.5 and o[0]["em"] is True and o[0]["o"] == "Ireland"


def test_snap_shares_cells():
    assert flight_map.snap(40.71, -73.95, 60)[1] == flight_map.snap(40.6, -74.05, 90)[1]
    src, key, args = flight_map.snap(40, -100, 900)
    assert src == "opensky" and args["s"] < 40 < args["n"] and args["w"] < -100 < args["e"]
    assert flight_map.snap(10, 190, 30)[2]["lon"] == -170


def test_endpoint_caches_and_falls_back(cms, monkeypatch):
    c, sid = cms
    calls = []

    def fake(url, **kw):
        calls.append(url)
        if "adsb.lol" in url:
            raise OSError("down")
        return SKY
    monkeypatch.setattr(modcache, "http_json", fake)
    flight_map._calls.clear()
    r = c.get(f"/sites/{sid}/preview/__w/flight_map/flights?lat=50&lon=-40&dist=80")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] and body["src"] == "OpenSky Network" and body["ac"][0]["cs"] == "EIN105"
    assert len(calls) == 2                                           # adsb.lol failed, OpenSky answered
    c.get(f"/sites/{sid}/preview/__w/flight_map/flights?lat=50.05&lon=-40.05&dist=70")
    assert len(calls) == 2                                           # same cell: from the cache
    assert c.get(f"/sites/{sid}/preview/__w/flight_map/flights?lat=x").status_code == 400


def test_map_host_only_on_flight_map_pages(cms, tmp_path):
    c, sid = cms
    _put(c, sid, "index", [{"id": "h1", "type": "text", "data": {"heading": "Hi", "body": "Hello"}}])
    _put(c, sid, "about", [{"id": "f1", "type": "flight_map", "data": {}}])
    render.build_to(sites.get(sid), tmp_path)
    home, about = (widgets.csp_for_file(tmp_path, f) for f in ("index.html", "about.html"))
    assert "openfreemap" not in home
    assert "https://tiles.openfreemap.org" in about.split("connect-src")[1].split(";")[0]
    assert any(tmp_path.rglob("flight-map.js"))
