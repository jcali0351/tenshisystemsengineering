/* flight-map.js: the Live air traffic map widget (cms/widgets/flight_map.py), first written for Open Hangar.
 *
 * Asks the site's own endpoint (__w/flight_map/flights?lat=&lon=&dist=) for the aircraft around the part of the map in
 * view; the CMS fetches them from adsb.lol or the OpenSky Network and shares each answer between visitors for a few
 * seconds. Between updates each aircraft glides along its track at its ground speed (not for reduced motion).
 * Base map: OpenFreeMap (OpenStreetMap data) with MapLibre GL.
 *
 * Markup (drawn by flight_map.py): <div class="fm-live" data-flights data-mini data-at data-ground data-full data-types>.
 * Deep links on the full map: ?f=<icao hex>, ?at=lat,lng,zoom.
 */
(function () {
  "use strict";
  Array.prototype.forEach.call(document.querySelectorAll("[data-flights]"), function (root) {
    try { init(root); } catch (e) { root.classList.add("fm-failed"); if (window.console) console.error(e); }
  });

  function init(root) {
  var MINI = root.getAttribute("data-mini") === "1";
  var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var mapEl = root.querySelector(".fm-map");
  var TYPES = {}; try { TYPES = JSON.parse(root.getAttribute("data-types") || "{}"); } catch (e) { TYPES = {}; }
  var params = MINI ? new URLSearchParams() : new URLSearchParams(location.search);
  var planes = {};            // hex -> aircraft (last fix + the time we got it)
  var trails = {};            // hex -> [[lon, lat], ...] seen this visit
  var selected = (params.get("f") || "").toLowerCase() || null, followed = !!selected;
  var showGround = root.getAttribute("data-ground") === "1";
  var lastAt = 0, lastSrc = "", resting = false, timer = null, inflight = null, ready = false;
  var PERIOD = 15000;

  function $(s) { return root.querySelector(s); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function fmt(n) { return n == null ? "" : Math.round(n).toLocaleString("en-US"); }
  function ago(ts) { var s = Math.max(0, Math.round((Date.now() - ts) / 1000)); return s < 60 ? s + " s ago" : s < 3600 ? Math.round(s / 60) + " min ago" : Math.round(s / 3600) + " h ago"; }
  var CATS = { A1: "Light aircraft", A2: "Small aircraft", A3: "Large aircraft", A4: "Boeing 757-class", A5: "Heavy aircraft", A6: "High-performance", A7: "Rotorcraft",
    B1: "Glider", B2: "Balloon", B4: "Ultralight", B6: "Drone", C1: "Emergency vehicle", C2: "Service vehicle" };
  var SQUAWK = { "7500": "Hijack code", "7600": "Radio failure", "7700": "Emergency" };
  function compass(d) { return d == null ? "" : ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(((d % 360) + 360) % 360 / 45) % 8]; }

  // altitude colours: ground grey, then a ramp from green (low) through sky blue to navy and violet (high)
  var RAMP = [[0, [47, 111, 87]], [5000, [94, 156, 92]], [10000, [196, 163, 90]], [20000, [91, 141, 184]], [30000, [30, 58, 95]], [40000, [107, 63, 160]]];
  function altColor(p) {
    if (p.em || SQUAWK[p.sq]) return "#C0392B";
    if (p.g || p.al == null) return "#8A9096";
    var a = Math.max(0, p.al);
    for (var i = 1; i < RAMP.length; i++) {
      if (a <= RAMP[i][0]) {
        var t = (a - RAMP[i - 1][0]) / (RAMP[i][0] - RAMP[i - 1][0]), c0 = RAMP[i - 1][1], c1 = RAMP[i][1];
        return "rgb(" + [0, 1, 2].map(function (k) { return Math.round(c0[k] + (c1[k] - c0[k]) * t); }).join(",") + ")";
      }
    }
    return "rgb(107,63,160)";
  }
  function bucket(p) { if (p.em || SQUAWK[p.sq]) return "em"; if (p.g || p.al == null) return "g"; return "a" + Math.min(8, Math.floor(Math.max(0, p.al) / 5000)); }
  var BUCKETS = { em: { al: 0, em: true }, g: { g: true } };
  for (var b = 0; b <= 8; b++) BUCKETS["a" + b] = { al: b * 5000 + 2500 };

  // a plane silhouette pointing north, drawn on a canvas (two sizes: jets and rotorcraft/light share it)
  function planeImage(color, heli) {
    var s = 48, c = document.createElement("canvas"); c.width = c.height = s;
    var x = c.getContext("2d");
    x.translate(s / 2, s / 2); x.lineJoin = "round";
    x.beginPath();
    if (heli) {
      x.arc(0, 2, 7, 0, Math.PI * 2); x.moveTo(-1.5, 8); x.lineTo(-1.5, 20); x.lineTo(1.5, 20); x.lineTo(1.5, 8);
    } else {
      x.moveTo(0, -20); x.bezierCurveTo(2.6, -18, 2.8, -14, 2.8, -9); x.lineTo(2.8, -4); x.lineTo(19, 5); x.lineTo(19, 8.5); x.lineTo(2.8, 4);
      x.lineTo(2.4, 13); x.lineTo(8, 17.5); x.lineTo(8, 20); x.lineTo(0, 18); x.lineTo(-8, 20); x.lineTo(-8, 17.5); x.lineTo(-2.4, 13);
      x.lineTo(-2.8, 4); x.lineTo(-19, 8.5); x.lineTo(-19, 5); x.lineTo(-2.8, -4); x.lineTo(-2.8, -9); x.bezierCurveTo(-2.8, -14, -2.6, -18, 0, -20);
    }
    x.closePath();
    x.fillStyle = color; x.strokeStyle = "rgba(255,255,255,.95)"; x.lineWidth = 2.6; x.stroke(); x.fill();
    if (heli) { x.beginPath(); x.moveTo(-16, -6); x.lineTo(16, 10); x.moveTo(16, -6); x.lineTo(-16, 10); x.strokeStyle = color; x.lineWidth = 2.2; x.stroke(); }
    var d = x.getImageData(0, 0, s, s);
    return { width: s, height: s, data: d.data };
  }

  if (!window.maplibregl) { root.classList.add("fm-failed"); return; }
  var at = (params.get("at") || root.getAttribute("data-at") || "40.7,-73.9,7.5").split(",").map(Number);
  var map = new maplibregl.Map({
    container: mapEl, style: "https://tiles.openfreemap.org/styles/positron",
    center: [isFinite(at[1]) ? at[1] : -73.9, isFinite(at[0]) ? at[0] : 40.7], zoom: isFinite(at[2]) ? at[2] : 7.5,
    minZoom: 2, maxZoom: 14, attributionControl: false, cooperativeGestures: MINI, dragRotate: false, pitchWithRotate: false,
  });
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: 'Aircraft: <a href="https://adsb.lol/" rel="noopener">adsb.lol</a> (ODbL) · <a href="https://opensky-network.org/" rel="noopener">OpenSky Network</a>' }));
  if (!MINI) map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  if (!MINI && navigator.geolocation) map.addControl(new maplibregl.GeolocateControl({ trackUserLocation: false, showUserLocation: true }), "top-right");

  map.on("error", function (e) { if (!ready && e && e.error && /style/i.test(String(e.error.message))) root.classList.add("fm-failed"); });
  map.on("load", function () {
    ready = true;
    root.querySelectorAll(".maplibregl-ctrl-attrib.maplibregl-compact-show").forEach(function (a) { a.classList.remove("maplibregl-compact-show"); a.removeAttribute("open"); });
    Object.keys(BUCKETS).forEach(function (k) {
      var col = altColor(BUCKETS[k]);
      map.addImage("pl-" + k, planeImage(col, false), { pixelRatio: 2 });
      map.addImage("hl-" + k, planeImage(col, true), { pixelRatio: 2 });
    });
    map.addSource("trail", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "trail", type: "line", source: "trail", paint: { "line-color": "#1E3A5F", "line-width": 2.5, "line-opacity": 0.75, "line-dasharray": [2, 1.5] } });
    map.addSource("planes", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "plane-sel", type: "circle", source: "planes", filter: ["==", ["get", "h"], ""],
      paint: { "circle-radius": 19, "circle-color": "rgba(196,163,90,0.28)", "circle-stroke-color": "#C4A35A", "circle-stroke-width": 2 } });
    map.addLayer({ id: "planes", type: "symbol", source: "planes",
      layout: { "icon-image": ["get", "icon"], "icon-rotate": ["get", "tr"], "icon-rotation-alignment": "map", "icon-allow-overlap": true,
                "icon-ignore-placement": true, "icon-size": ["interpolate", ["linear"], ["zoom"], 3, 0.55, 7, 0.8, 11, 1.05], "symbol-sort-key": ["get", "al"] } });
    map.addLayer({ id: "plane-labels", type: "symbol", source: "planes", minzoom: 8.5,
      layout: { "text-field": ["get", "cs"], "text-size": 11, "text-offset": [0, 1.7], "text-anchor": "top", "text-font": ["Noto Sans Regular"], "text-optional": true },
      paint: { "text-color": "#1B1D1F", "text-halo-color": "rgba(255,255,255,.95)", "text-halo-width": 1.6 } });
    map.on("click", "planes", function (e) { if (e.features[0]) select(e.features[0].properties.h, true); });
    map.on("mouseenter", "planes", function () { map.getCanvas().style.cursor = "pointer"; });
    map.on("mouseleave", "planes", function () { map.getCanvas().style.cursor = ""; });
    map.on("click", function (e) { if (!map.queryRenderedFeatures(e.point, { layers: ["planes"] }).length && selected && !MINI) select(null); });
    map.on("dragstart", function () { followed = false; });
    map.on("moveend", function () { clearTimeout(moveT); moveT = setTimeout(load, 450); if (!MINI) list(); });
    load();
  });
  var moveT = null;

  // ---------- data ----------
  function view() {
    var c = map.getCenter(), bnd = map.getBounds(), ne = bnd.getNorthEast(), sw = bnd.getSouthWest();
    var R = 3440.065, toR = Math.PI / 180;
    function nm(a, b) { var dLat = (b.lat - a.lat) * toR, dLon = (b.lng - a.lng) * toR;
      var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
      return 2 * R * Math.asin(Math.min(1, Math.sqrt(h))); }
    return { lat: c.lat, lon: c.lng, dist: Math.max(5, Math.min(4000, Math.max(nm(c, ne), nm(c, sw)))) };
  }
  function load() {
    clearTimeout(timer);
    if (document.hidden) { timer = setTimeout(load, PERIOD); return; }
    var v = view();
    if (inflight) inflight.abort && inflight.abort();
    var ctl = window.AbortController ? new AbortController() : null; inflight = ctl;
    fetch("__w/flight_map/flights?lat=" + v.lat.toFixed(3) + "&lon=" + lng(v) + "&dist=" + Math.round(v.dist), { headers: { Accept: "application/json" }, signal: ctl && ctl.signal })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (!res || !res.ok) throw new Error((res && res.error) || "No answer");
        merge(res);
        PERIOD = /opensky/i.test(res.src || "") ? 30000 : 15000;
      })
      .catch(function (e) { if (!e || e.name !== "AbortError") { resting = true; status(); } })
      .then(function () { if (inflight === ctl) inflight = null; timer = setTimeout(load, PERIOD); });
  }
  // longitude for the request, kept within -180..180 however far the map was spun
  function lng(v) { return ((((v.lon + 180) % 360) + 360) % 360 - 180).toFixed(3); }

  function merge(res) {
    var now = Date.now(), seen = {};
    resting = !!res.resting; lastSrc = res.src || lastSrc; if (res.at) lastAt = res.at * 1000;
    (res.ac || []).forEach(function (a) {
      seen[a.h] = true;
      a.got = now - (a.s || 0) * 1000;
      planes[a.h] = a;
      var tr = trails[a.h] || (trails[a.h] = []), last = tr[tr.length - 1];
      if (!a.g && (!last || last[0] !== a.lo || last[1] !== a.la)) { tr.push([a.lo, a.la]); if (tr.length > 240) tr.shift(); }
    });
    // keep aircraft that left this answer only if they're outside the area it covered (panning keeps the old ones briefly)
    Object.keys(planes).forEach(function (h) { if (!seen[h] && now - planes[h].got > 90000) { delete planes[h]; } });
    draw(); list(); status(); if (selected) detail();
  }

  // where an aircraft should be now: its last fix moved along its track at its ground speed (at most 60 s ahead)
  function pos(p) {
    if (still || p.g || !p.gs || p.tr == null) return [p.lo, p.la];
    var dt = Math.min(60, Math.max(0, (Date.now() - p.got) / 1000)), d = p.gs * dt / 3600 / 60;  // degrees of arc
    var br = p.tr * Math.PI / 180, lat = p.la + d * Math.cos(br), lon = p.lo + d * Math.sin(br) / Math.max(0.2, Math.cos(p.la * Math.PI / 180));
    return [lon, lat];
  }
  var HELI = /^(EC\d|AS\d{2}|H\d{2,3}|R22|R44|R66|B06|B407|B412|B429|B505|S76|S92|A109|A119|A139|A169|H60|UH1|AH64|CH47|MI8)/;
  function heli(p) { return p.c === "A7" || HELI.test(p.t || ""); }
  function visible(p) { return showGround || !p.g; }

  function draw() {
    if (!ready) return;
    var feats = [];
    Object.keys(planes).forEach(function (h) {
      var p = planes[h]; if (!visible(p) && h !== selected) return;
      feats.push({ type: "Feature", geometry: { type: "Point", coordinates: pos(p) },
        properties: { h: h, icon: (heli(p) ? "hl-" : "pl-") + bucket(p), tr: p.tr || 0, cs: p.cs || p.r || "", al: p.g ? -1 : (p.al || 0) } });
    });
    map.getSource("planes").setData({ type: "FeatureCollection", features: feats });
    map.setFilter("plane-sel", ["==", ["get", "h"], selected || ""]);
    var tr = selected && trails[selected];
    map.getSource("trail").setData({ type: "FeatureCollection", features: tr && tr.length > 1 ? [{ type: "Feature", geometry: { type: "LineString", coordinates: tr.concat([pos(planes[selected] || { lo: tr[tr.length - 1][0], la: tr[tr.length - 1][1] })]) } }] : [] });
    if (followed && selected && planes[selected] && !MINI) map.easeTo({ center: pos(planes[selected]), duration: still ? 0 : 900 });
  }
  if (!still) setInterval(function () { if (!document.hidden && ready) draw(); }, 1000);

  function inView(p) { var b = map.getBounds(), c = pos(p); return b.contains(c); }
  function status() {
    var all = Object.keys(planes).map(function (h) { return planes[h]; }).filter(inView);
    var air = all.filter(function (p) { return !p.g; }).length;
    root.querySelectorAll(".fm-count").forEach(function (el) { el.textContent = fmt(showGround || MINI ? all.length : air); });
    var a = $(".fm-air"); if (a) a.textContent = fmt(air);
    var u = $(".fm-updated");
    if (u) u.textContent = resting && !all.length ? "The flight feeds are resting. Trying again shortly…" : lastAt ? "Updated " + ago(lastAt) + (lastSrc ? " · " + lastSrc : "") : "Listening for aircraft…";
    var rest = $(".fm-rest");
    if (rest) { rest.hidden = !(resting && !all.length); rest.textContent = "The flight feeds are busy right now. The map will fill in again in a moment."; }
  }
  setInterval(function () { if (!document.hidden) status(); }, 5000);

  // ---------- the flight list (full layout) ----------
  var q = $(".fm-q"), sortSel = $(".fm-sort"), ul = $(".fm-list");
  function matches(p, s) { if (!s) return true; s = s.toUpperCase(); return (p.cs || "").toUpperCase().indexOf(s) >= 0 || (p.r || "").toUpperCase().indexOf(s) >= 0 || (p.t || "").toUpperCase() === s || p.h.toUpperCase() === s; }
  function list() {
    if (MINI || !ul) return;
    var s = (q.value || "").trim(), by = sortSel.value;
    var rows = Object.keys(planes).map(function (h) { return planes[h]; }).filter(function (p) { return visible(p) && inView(p) && matches(p, s); });
    rows.sort(function (a, b) {
      if (by === "cs") return (a.cs || "~").localeCompare(b.cs || "~");
      if (by === "t") return (a.t || "~").localeCompare(b.t || "~") || (b.al || 0) - (a.al || 0);
      if (by === "gs") return (b.gs || 0) - (a.gs || 0);
      return (b.g ? -1 : b.al || 0) - (a.g ? -1 : a.al || 0);
    });
    var shown = rows.slice(0, 300);
    $(".fm-listcount").textContent = rows.length ? fmt(rows.length) + (rows.length === 1 ? " aircraft" : " aircraft") + (rows.length > 300 ? " (first 300)" : "") : "";
    ul.innerHTML = shown.map(function (p) {
      return '<li><button type="button" data-h="' + esc(p.h) + '" aria-pressed="' + (p.h === selected) + '"><i style="background:' + altColor(p) + '"></i>' +
        '<span class="fm-cs">' + esc(p.cs || p.r || p.h.toUpperCase()) + "</span>" + '<span class="fm-ty">' + esc(p.t || "") + "</span>" +
        '<span class="fm-al">' + (p.g ? "Ground" : p.al == null ? "" : fmt(p.al) + " ft") + "</span></button></li>";
    }).join("") || '<li class="fm-empty">' + (resting ? "Waiting for the flight feeds…" : s ? "No aircraft match “" + esc(s) + "” in view." : "No aircraft reporting in view. Zoom out or move the map.") + "</li>";
  }
  if (ul) {
    ul.addEventListener("click", function (e) { var bt = e.target.closest("button[data-h]"); if (bt) select(bt.getAttribute("data-h"), true); });
    q.addEventListener("input", function () { list(); });
    q.addEventListener("keydown", function (e) {
      if (e.key !== "Enter") return;
      var s = q.value.trim(); var hit = Object.keys(planes).map(function (h) { return planes[h]; }).filter(function (p) { return matches(p, s); })[0];
      if (hit) select(hit.h, true);
    });
    sortSel.addEventListener("change", list);
  }
  root.querySelectorAll("[data-fm-tab]").forEach(function (bt) {
    bt.addEventListener("click", function () {
      var v = bt.getAttribute("data-fm-tab"); root.setAttribute("data-view", v);
      root.querySelectorAll("[data-fm-tab]").forEach(function (o) { o.setAttribute("aria-pressed", String(o === bt)); });
      if (v === "map") setTimeout(function () { map.resize(); }, 50);
    });
  });
  var gnd = $(".fm-gnd");
  if (gnd) { gnd.setAttribute("aria-pressed", String(showGround)); gnd.addEventListener("click", function () { showGround = !showGround; gnd.setAttribute("aria-pressed", String(showGround)); draw(); list(); status(); }); }

  // ---------- one aircraft ----------
  function select(h, fly) {
    if (MINI && h) { var full = root.getAttribute("data-full"); if (full) { var c = map.getCenter(); location.href = full + (full.indexOf("?") < 0 ? "?" : "&") + "f=" + encodeURIComponent(h) + "&at=" + c.lat.toFixed(3) + "," + c.lng.toFixed(3) + "," + map.getZoom().toFixed(1); } return; }
    selected = h; followed = !!h && !!fly;
    if (!MINI) { var u = new URL(location.href); if (h) u.searchParams.set("f", h); else u.searchParams.delete("f"); history.replaceState(null, "", u); }
    draw(); list(); detail();
    if (h && fly && planes[h]) map.easeTo({ center: pos(planes[h]), zoom: Math.max(map.getZoom(), 8), duration: still ? 0 : 900 });
    if (h && window.innerWidth < 860) { root.setAttribute("data-view", "map"); root.querySelectorAll("[data-fm-tab]").forEach(function (o) { o.setAttribute("aria-pressed", String(o.getAttribute("data-fm-tab") === "map")); }); setTimeout(function () { map.resize(); }, 50); }
  }
  function row(k, v) { return v === "" || v == null ? "" : "<div><dt>" + k + "</dt><dd>" + v + "</dd></div>"; }
  function detail() {
    var box = $(".fm-detail"); if (!box) return;
    var p = selected && planes[selected];
    if (!selected) { box.innerHTML = ""; root.classList.remove("fm-has-detail"); return; }
    root.classList.add("fm-has-detail");
    if (!p) { box.innerHTML = '<div class="fm-card"><button type="button" class="fm-close" aria-label="Close">×</button><p>That aircraft isn\'t reporting in this part of the map right now.</p></div>'; bindClose(box); return; }
    var link = p.t && TYPES[p.t];
    var vr = p.vr == null ? "" : Math.abs(p.vr) < 200 ? "Level" : (p.vr > 0 ? "Climbing " : "Descending ") + fmt(Math.abs(p.vr)) + " ft/min";
    box.innerHTML = '<div class="fm-card"><button type="button" class="fm-close" aria-label="Close">×</button>' +
      '<p class="fm-kicker"><i style="background:' + altColor(p) + '"></i>' + esc(CATS[p.c] || (p.g ? "On the ground" : "In flight")) + "</p>" +
      "<h3>" + esc(p.cs || p.r || p.h.toUpperCase()) + "</h3>" +
      (SQUAWK[p.sq] || p.em ? '<p class="fm-alert">Squawking ' + esc(p.sq || "emergency") + (SQUAWK[p.sq] ? ": " + SQUAWK[p.sq].toLowerCase() : "") + "</p>" : "") +
      '<dl class="fm-facts">' + row("Type", esc(p.t)) + row("Registration", esc(p.r)) +
      row("Altitude", p.g ? "On the ground" : p.al == null ? "" : fmt(p.al) + " ft") + row("Ground speed", p.gs == null ? "" : fmt(p.gs) + " kt") +
      row("Track", p.tr == null ? "" : Math.round(p.tr) + "° " + compass(p.tr)) + row("Vertical", vr) + row("Squawk", esc(p.sq)) +
      row("Country", esc(p.o)) + row("ICAO address", esc(p.h.toUpperCase())) + row("Last position", ago(p.got)) + "</dl>" +
      (link ? '<p class="fm-type"><a href="' + esc(link) + '">See the ' + esc(p.t) + " type in the hangar →</a></p>" : "") +
      '<p class="fm-links"><a href="https://globe.adsb.lol/?icao=' + encodeURIComponent(p.h) + '" target="_blank" rel="noopener">Track on adsb.lol</a></p></div>';
    bindClose(box);
  }
  function bindClose(box) { var c = box.querySelector(".fm-close"); if (c) c.addEventListener("click", function () { select(null); }); }
  document.addEventListener("visibilitychange", function () { if (!document.hidden && ready) load(); });
  }
})();
