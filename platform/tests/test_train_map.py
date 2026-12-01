"""
The Live train map widget (widgets/train_map.py): both layouts draw, settings are checked, and the railroads' feed and
map hosts reach the Content-Security-Policy only on pages that have the block. Throw-away data folder, like the others.
"""

import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
os.environ.setdefault("TENSHI_DATA", tempfile.mkdtemp(prefix="tenshi-test-"))

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from cms import auth, db, render, sites, templates, widgets  # noqa: E402
from cms.app import app  # noqa: E402

H = {"X-Tenshi": "1"}


def _login(c, email, password):
    r = c.post("/login", data={"email": email, "password": password, "next": "/"}, follow_redirects=False)
    assert r.status_code == 303, r.text


@pytest.fixture(scope="module")
def cms():
    with TestClient(app) as c:
        if not db.one("SELECT id FROM users WHERE email = ?", "tm-admin@example.com"):
            auth.create_user("tm-admin@example.com", "tm-admin", "correct-horse-9", "admin")
        _login(c, "tm-admin@example.com", "correct-horse-9")
        tpl = templates.all_templates()[0]["id"]
        sid = c.post("/api/sites", json={"name": "Train Map Railway", "template": tpl}, headers=H).json()["site"]["id"]
        yield c, sid


def _put(c, sid, slug, blocks):
    page = db.one("SELECT * FROM pages WHERE site_id = ? AND slug = ?", sid, slug)
    return c.patch(f"/api/pages/{page['id']}", json={"blocks": blocks}, headers=H)


def test_full_and_compact_layouts(cms):
    c, sid = cms
    assert "train_map" in widgets.REGISTRY
    r = _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {"heading": "Trains now", "railroads": "amtrak, MBTA, nope"}}])
    assert r.status_code == 200, r.text
    html = c.get(f"/sites/{sid}/preview/about").text
    assert "data-live" in html and 'data-mini="0"' in html and 'data-ops="amtrak,mbta"' in html
    assert "lv-list" in html and "Rail lines" in html and "Trains now" in html
    assert "maplibre-gl.js" in html and "train-map.js" in html and "train-map.css" in html
    assert html.index("maplibre-gl.js") < html.index("train-map.js")          # the library loads first
    _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {"layout": "compact", "full_page": "contact", "safety_banner": False}}])
    html = c.get(f"/sites/{sid}/preview/about").text
    assert 'data-mini="1"' in html and "lv-list" not in html and "tm-badge" in html and "lv-banner" not in html


def test_settings_are_checked(cms):
    c, sid = cms
    assert _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {"latitude": "123"}}]).status_code == 400
    assert _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {"full_page": "javascript:alert(1)"}}]).status_code == 400
    r = _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {"latitude": "40.75", "longitude": "-73.99", "zoom": "9", "railroads": ""}}])
    assert r.status_code == 200, r.text
    html = c.get(f"/sites/{sid}/preview/about").text
    assert 'data-at="40.75,-73.99,9"' in html and 'data-ops="' + ",".join(train_map_ops()) + '"' in html


def test_feed_hosts_only_on_train_map_pages(cms, tmp_path):
    c, sid = cms
    _put(c, sid, "index", [{"id": "h1", "type": "text", "data": {"heading": "Hi", "body": "Hello"}}])
    _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {}}])
    render.build_to(sites.get(sid), tmp_path)
    home, about = (widgets.csp_for_file(tmp_path, f) for f in ("index.html", "about.html"))
    assert "amtraker" not in home and "openfreemap" not in home
    connect = about.split("connect-src")[1].split(";")[0]
    for host in ("https://api-v3.amtraker.com", "https://api-v3.mbta.com", "https://api-endpoint.mta.info", "https://tiles.openfreemap.org"):
        assert host in connect
    assert "blob:" in about.split("worker-src")[1].split(";")[0]
    assert (tmp_path / "widgets" / "train_map" / "maplibre-gl.js").exists() or any(tmp_path.rglob("maplibre-gl.js"))


def test_night_view_button_and_start_option(cms):
    c, sid = cms
    _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {}}])
    html = c.get(f"/sites/{sid}/preview/about").text
    assert "lv-night-btn" in html and 'data-night="0"' in html
    _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {"layout": "compact", "night": True}}])
    html = c.get(f"/sites/{sid}/preview/about").text
    assert 'data-night="1"' in html and "lv-night-btn" not in html        # the compact map has no buttons; it starts dark


def test_rail_atlas_buttons_and_places_file(cms):
    c, sid = cms
    _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {"atlas": True, "places_url": "rail-places.json"}}])
    html = c.get(f"/sites/{sid}/preview/about").text
    assert 'data-atlas="1"' in html and 'data-places="rail-places.json"' in html
    assert 'data-atlas-layer="owners"' in html and 'data-atlas-layer="xings"' in html and 'data-atlas-layer="places"' in html
    assert _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {"atlas": True, "places_url": "https://evil.example/x.json"}}]).status_code == 400
    _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {}}])
    assert "data-atlas" not in c.get(f"/sites/{sid}/preview/about").text


def test_septa_relay_shapes_and_caches(cms, monkeypatch):
    c, sid = cms
    from cms import modcache
    calls = []
    def fake(url, timeout=10):
        calls.append(url)
        return [{"lat": "40.0659", "lon": "-75.2743", "trainno": "3220", "line": "Manayunk/Norristown", "dest": "Norristown", "nextstop": "Spring Mill",
                 "SOURCE": "Penn Medicine Station", "late": 3, "heading": "330.86", "service": "LOCAL", "consist": "101,102"}, {"lat": "x", "lon": "y"}]
    monkeypatch.setattr(modcache, "http_json", fake)
    _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {}}])
    r = c.get(f"/sites/{sid}/preview/__w/train_map/septa")
    if r.status_code == 404:
        r = c.get(f"/sites/{sid}/__w/train_map/septa")
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["ok"] and len(d["trains"]) == 1 and d["trains"][0]["no"] == "3220" and d["trains"][0]["late"] == 3 and d["trains"][0]["heading"] == 330.9


def test_one_line_colour(cms):
    c, sid = cms
    assert _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {"line_color": "orange;x"}}]).status_code == 400
    assert _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {"line_color": "#F47F00"}}]).status_code == 200
    assert 'data-line="#F47F00"' in c.get(f"/sites/{sid}/preview/about").text
    assert _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {}}]).status_code == 200
    assert "data-line" not in c.get(f"/sites/{sid}/preview/about").text



def test_nordic_feeds_allowed(cms):
    c, sid = cms
    assert _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {"railroads": "finland,norway,amtrak"}}]).status_code == 200
    r = c.get(f"/sites/{sid}/preview/about")
    assert 'data-ops="finland,norway,amtrak"' in r.text
    csp = r.headers.get("content-security-policy", "") + r.headers.get("content-security-policy-report-only", "")
    assert not csp or ("rata.digitraffic.fi" in csp and "api.entur.io" in csp)



def test_railcam_layer(cms):
    c, sid = cms
    bad = {"atlas": True, "places_url": "rail-places.json", "cams_url": "https://evil.example/cams.json"}
    assert _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": bad}]).status_code == 400
    ok = {"atlas": True, "places_url": "rail-places.json", "cams_url": "https://raw.githubusercontent.com/o/r/main/data/railcams.json", "cams_page": "about"}
    assert _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": ok}]).status_code == 200
    html = c.get(f"/sites/{sid}/preview/about").text
    assert 'data-cams="https://raw.githubusercontent.com/o/r/main/data/railcams.json"' in html and 'data-atlas-layer="cams"' in html



def test_electrification_and_gauge_buttons(cms):
    c, sid = cms
    assert _put(c, sid, "about", [{"id": "t1", "type": "train_map", "data": {"atlas": True}}]).status_code == 200
    html = c.get(f"/sites/{sid}/preview/about").text
    assert 'data-atlas-layer="elec"' in html and 'data-atlas-layer="gauge"' in html and "lv-legend-gauge" in html


def _pb_field(f, t, v):
    def varint(n):
        b = bytearray()
        while True:
            x = n & 127
            n >>= 7
            b.append(x | (128 if n else 0))
            if not n:
                return bytes(b)
    import struct
    key = varint((f << 3) | t)
    if t == 0:
        return key + varint(v)
    if t == 5:
        return key + struct.pack("<f", v)
    v = v.encode() if isinstance(v, str) else v
    return key + varint(len(v)) + v


def test_gtfs_relay_reader_and_irish_rail():
    from cms.widgets import train_map as tm
    def vehicle(eid, route, lat, lon):
        trip = _pb_field(1, 2, "T" + eid) + _pb_field(5, 2, route)
        pos = _pb_field(1, 5, lat) + _pb_field(2, 5, lon) + _pb_field(3, 5, 90.0)
        veh = _pb_field(1, 2, trip) + _pb_field(2, 2, pos) + _pb_field(5, 0, 1700000000) + _pb_field(8, 2, _pb_field(2, 2, "L" + eid))
        return _pb_field(2, 2, _pb_field(1, 2, eid) + _pb_field(4, 2, veh))
    feed = _pb_field(1, 2, _pb_field(1, 2, "2.0")) + vehicle("1", "A", 39.75, -104.8) + vehicle("2", "15", 39.7, -104.9)
    got = tm.gtfs_vehicles(feed, {"A", "B", "G", "N"})
    assert len(got) == 1 and got[0]["route"] == "A" and got[0]["label"] == "L1" and got[0]["trip"] == "T1" and abs(got[0]["lat"] - 39.75) < 1e-3
    assert len(tm.gtfs_vehicles(feed)) == 2
    xml = (b'<?xml version="1.0"?><ArrayOfObjTrainPositions xmlns="http://api.irishrail.ie/realtime/"><objTrainPositions>'
           b'<TrainStatus>R</TrainStatus><TrainLatitude>53.35</TrainLatitude><TrainLongitude>-6.25</TrainLongitude><TrainCode>E123</TrainCode>'
           b'<PublicMessage>E123\\nHowth to Bray\\n5 mins late</PublicMessage><Direction>Southbound</Direction></objTrainPositions>'
           b'<objTrainPositions><TrainStatus>N</TrainStatus><TrainLatitude>0</TrainLatitude><TrainLongitude>0</TrainLongitude></objTrainPositions></ArrayOfObjTrainPositions>')
    rows = tm.irish_rail_trains(xml)
    assert rows == [{"code": "E123", "lat": 53.35, "lon": -6.25, "status": "R", "direction": "Southbound", "route": "Howth to Bray", "message": "5 mins late"}]
    assert set(tm.GTFS_FEEDS) == {"marc", "rtd", "capmetro"} and all(f["url"].startswith("https://") for f in tm.GTFS_FEEDS.values())


def train_map_ops():
    from cms.widgets import train_map as tm
    return tm.OPERATORS
