/* train-map.js: the Live train map widget (cms/widgets/train_map.py), first written for Only Trains.
 *
 * Everything here runs in the visitor's browser and reads the operators' public feeds directly:
 *   Amtrak, Brightline and VIA Rail  via the open Amtraker API (api-v3.amtraker.com), every 60 s
 *   Finland (every running train)    via Fintraffic's open Digitraffic GraphQL (CC BY 4.0), every 30 s
 *   Norway (every train)             via Entur's open vehicle feed (NLOD), every 30 s
 *   SEPTA Regional Rail              via this site's relay (__w/train_map/septa, TrainView, shared for 30 s)
 *   MBTA Commuter Rail               via the MBTA V3 API (no key, 20 requests a minute per visitor), every 30 s
 *   Long Island Rail Road, Metro-North via the MTA's GTFS-realtime feeds (protocol buffers, decoded below), every 30 s
 *   MARC, Denver RTD commuter rail, CapMetro Red Line  via this site's relay (__w/train_map/gtfs?feed=…, open GTFS-realtime, 30 s)
 *   Irish Rail (InterCity, Commuter, DART)              via this site's relay (__w/train_map/irishrail, Irish Rail's open API, 30 s)
 * Freight railroads do not publish train positions, so they are not on the map.
 * Base map: OpenFreeMap (OpenStreetMap data). Rail lines overlay: OpenRailwayMap tiles (CC BY-SA).
 *
 * Markup (drawn by train_map.py): <div class="live" data-live data-mini data-ops data-rails data-at data-full>.
 * Deep links on the full map: ?t=<train key>, ?at=lat,lng,zoom, ?op=amtrak,mbta (operators to show), ?night=1.
 * Trails: each train leaves a fading line of its last positions (kept in the page, up to 90 minutes), in its railroad's colour.
 * Rail atlas (data-atlas="1"): switchable layers for track owners (BTS North American Rail Network, read by view), grade crossings
 *   (FRA crossing inventory, read by view), the site's own places (data-places, a JSON file with stations, museums and reporting marks)
 *   OpenRailwayMap's electrification and gauge maps (worldwide tiles),
 *   and live railcams (data-cams: {cams: [{v, t, country, lat, lon}]}; a pin's popup opens data-cams-page#v=<video>).
 * Night view (the full map's Night button, remembered in localStorage "ot-night"): the base map goes dark and the trails glow.
 */
(function () {
  "use strict";
  Array.prototype.forEach.call(document.querySelectorAll("[data-live]"), function (root) { try { init(root); } catch (e) { root.classList.add("lv-failed"); } });

  function init(root) {
  var MINI = root.getAttribute("data-mini") === "1";
  // one colour for every rail line, trail and track when the site sets it (data-line, e.g. Only Trains' orange)
  var LINE = /^#[0-9A-Fa-f]{6}$/.test(root.getAttribute("data-line") || "") ? root.getAttribute("data-line") : "";
  var mapEl = root.querySelector(".lv-map");

  var OPS = {
    amtrak: { name: "Amtrak", color: "#1F6FB2", feed: "amtraker" },
    brightline: { name: "Brightline", color: "#C99A06", feed: "amtraker" },
    via: { name: "VIA Rail (Canada)", color: "#8E3B46", feed: "amtraker" },
    mbta: { name: "MBTA Commuter Rail", color: "#80276C", feed: "mbta" },
    septa: { name: "SEPTA Regional Rail", color: "#45637A", feed: "septa" },
    marc: { name: "MARC Train", color: "#D1452A", feed: "gtfs-marc" },
    rtd: { name: "Denver RTD Commuter Rail", color: "#6C3F99", feed: "gtfs-rtd" },
    capmetro: { name: "CapMetro Rail (Austin)", color: "#0F6E8C", feed: "gtfs-capmetro" },
    irishrail: { name: "Irish Rail", color: "#6A9A1F", feed: "irishrail" },
    finland: { name: "Trains in Finland", color: "#00A651", feed: "finland" },
    norway: { name: "Trains in Norway", color: "#C8102E", feed: "norway" },
    lirr: { name: "Long Island Rail Road", color: "#00985F", feed: "mta" },
    mnr: { name: "Metro-North Railroad", color: "#1B8A8F", feed: "mta" },
  };
  var trains = {};            // key -> train
  var hist = {};              // key -> [[lon, lat, time], …] recent positions, for the trails
  var stations = {};          // Amtrak station code -> {name, city, state, lat, lon, tz}
  var feedState = {};         // feed -> {ok, at, error}
  // the site's own station pages: the places file's "codes" ({"CHI": "stations-chicago-union-station.html"}) makes station
  // names in the station popup, the next stop and the stop list link to them
  var stationPages = {}, placesP = null;
  function placesFile() {
    var pu = root.getAttribute("data-places");
    if (!pu) return Promise.resolve({});
    return placesP || (placesP = fetch(pu).then(function (r) { return r.json(); }));
  }
  placesFile().then(function (d) { stationPages = (d && d.codes) || {}; }).catch(function () { /* no station pages */ });
  function stLink(code, html) { var u = code && stationPages[code]; return u ? '<a class="lv-stlink" href="' + esc(u) + '">' + html + "</a>" : html; }
  var selected = null;
  var params = MINI ? new URLSearchParams() : new URLSearchParams(location.search);
  var shown = {};
  (params.get("op") || root.getAttribute("data-ops") || Object.keys(OPS).join(",")).split(",").forEach(function (k) { if (OPS[k]) shown[k] = true; });
  if (!Object.keys(shown).length) Object.keys(OPS).forEach(function (k) { shown[k] = true; });

  // ---------- small helpers ----------
  function $(s) { return root.querySelector(s); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function minsBetween(a, b) { return Math.round((new Date(a) - new Date(b)) / 60000); }
  function ago(ts) {
    var s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 60) return s + " s ago";
    if (s < 3600) return Math.round(s / 60) + " min ago";
    return Math.round(s / 3600) + " h ago";
  }
  function time(iso, tz) {
    if (!iso) return "";
    try { return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz || undefined, timeZoneName: "short" }); }
    catch (e) { return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }); }
  }
  var COMPASS = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
  function delayText(m) {
    if (m == null || isNaN(m)) return "";
    if (m <= 1 && m >= -1) return "On time";
    if (m < 0) return Math.abs(m) + " min early";
    if (m < 60) return m + " min late";
    return Math.floor(m / 60) + " h " + (m % 60) + " min late";
  }
  function delayClass(m) { return m == null ? "" : m <= 5 ? "ok" : m <= 30 ? "warn" : "bad"; }

  // ---------- feeds ----------
  function getJSON(url) {
    return fetch(url, { cache: "no-store" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
  }

  function loadAmtraker() {
    return getJSON("https://api-v3.amtraker.com/v3/trains").then(function (d) {
      var now = Date.now(), seen = {};
      Object.keys(d).forEach(function (num) {
        (d[num] || []).forEach(function (t) {
          if (typeof t.lat !== "number" || typeof t.lon !== "number") return;
          var op = t.provider === "Brightline" ? "brightline" : t.provider === "Via" ? "via" : "amtrak";
          var key = op + "-" + t.trainID;
          var st = t.stations || [];
          var nextI = -1;
          for (var i = 0; i < st.length; i++) if (st[i].status === "Enroute" || st[i].status === "Station") { nextI = i; break; }
          var next = nextI >= 0 ? st[nextI] : null;
          var delay = null;
          if (next && next.arr && next.schArr) delay = minsBetween(next.arr, next.schArr);
          else if (next && next.dep && next.schDep) delay = minsBetween(next.dep, next.schDep);
          var last = null;
          for (var j = st.length - 1; j >= 0; j--) if (st[j].status === "Departed") { last = st[j]; break; }
          var reported = Date.parse(t.lastValTS || t.updatedAt) || now;
          seen[key] = 1;
          trains[key] = {
            key: key, op: op, lat: t.lat, lon: t.lon, num: t.trainNum, name: t.routeName,
            title: (t.routeName || OPS[op].name) + " " + t.trainNum,
            from: t.origName, to: t.destName, speed: typeof t.velocity === "number" ? Math.round(t.velocity) : null,
            bearing: COMPASS[t.heading] != null ? COMPASS[t.heading] : null, headingText: t.heading,
            next: next ? { name: next.name, code: next.code, eta: next.arr || next.dep, sch: next.schArr || next.schDep, tz: next.tz } : null,
            last: last ? { name: last.name, at: last.dep || last.arr, tz: last.tz } : null,
            delay: delay, state: t.trainState, reported: reported, stops: st, alerts: (t.alerts || []).map(function (a) { return a.message || a; }),
            stale: now - reported > 30 * 60000, feed: "amtraker",
          };
        });
      });
      Object.keys(trains).forEach(function (k) { if (trains[k].feed === "amtraker" && !seen[k]) delete trains[k]; });
    });
  }

  function loadStations() {
    return getJSON("https://api-v3.amtraker.com/v3/stations").then(function (d) {
      Object.keys(d).forEach(function (code) { var s = d[code]; if (typeof s.lat === "number") stations[code] = { code: code, name: s.name, city: s.city, state: s.state, lat: s.lat, lon: s.lon, tz: s.tz }; });
      drawStations();
    }).catch(function () { /* stations are a nicety */ });
  }

  function loadMBTA() {
    var url = "https://api-v3.mbta.com/vehicles?filter[route_type]=2&include=route,stop,trip&fields[vehicle]=latitude,longitude,bearing,label,current_status,updated_at,speed&fields[route]=long_name,color&fields[stop]=name&fields[trip]=headsign,name";
    return getJSON(url).then(function (d) {
      var inc = {};
      (d.included || []).forEach(function (x) { inc[x.type + ":" + x.id] = x.attributes || {}; });
      var now = Date.now(), seen = {};
      (d.data || []).forEach(function (v) {
        var a = v.attributes, rel = v.relationships || {};
        if (typeof a.latitude !== "number") return;
        var route = rel.route && rel.route.data ? inc["route:" + rel.route.data.id] || {} : {};
        var stop = rel.stop && rel.stop.data ? inc["stop:" + rel.stop.data.id] || {} : {};
        var trip = rel.trip && rel.trip.data ? inc["trip:" + rel.trip.data.id] || {} : {};
        var key = "mbta-" + v.id;
        var reported = Date.parse(a.updated_at) || now;
        seen[key] = 1;
        var status = { IN_TRANSIT_TO: "On the way to", INCOMING_AT: "Arriving at", STOPPED_AT: "Stopped at" }[a.current_status] || "Next:";
        trains[key] = {
          key: key, op: "mbta", lat: a.latitude, lon: a.longitude, num: trip.name || a.label, name: route.long_name || "Commuter Rail",
          title: (route.long_name || "MBTA Commuter Rail") + (trip.name ? " " + trip.name : ""),
          to: trip.headsign, speed: typeof a.speed === "number" ? Math.round(a.speed * 2.23694) : null,
          bearing: typeof a.bearing === "number" ? a.bearing : null, headingText: "",
          statusLine: stop.name ? status + " " + stop.name : "", reported: reported, stale: now - reported > 15 * 60000, feed: "mbta",
          extra: a.label ? "Lead car " + a.label : "",
        };
      });
      Object.keys(trains).forEach(function (k) { if (trains[k].feed === "mbta" && !seen[k]) delete trains[k]; });
    });
  }

  // SEPTA Regional Rail, through the site's own relay (train_map.py act_septa), every 30 s
  function loadSEPTA() {
    return getJSON("__w/train_map/septa").then(function (d) {
      var now = Date.now(), seen = {}, at = (d.at || 0) * 1000 || now;
      (d.trains || []).forEach(function (r) {
        var key = "septa-" + r.no; seen[key] = 1;
        trains[key] = {
          key: key, op: "septa", lat: r.lat, lon: r.lon, num: r.no, name: r.line || "Regional Rail",
          title: "SEPTA " + (r.line ? r.line + " " : "") + r.no, from: r.from, to: r.dest, speed: null,
          bearing: typeof r.heading === "number" ? r.heading : null, headingText: "", delay: typeof r.late === "number" ? r.late : null,
          statusLine: r.next ? "Next: " + r.next : "", reported: at, stale: false, feed: "septa",
          extra: [r.service ? r.service.charAt(0) + r.service.slice(1).toLowerCase() : "", r.consist ? "Cars " + r.consist.replace(/,/g, ", ") : ""].filter(Boolean).join(" · "),
        };
      });
      Object.keys(trains).forEach(function (k) { if (trains[k].feed === "septa" && !seen[k]) delete trains[k]; });
    });
  }

  // MARC, Denver RTD commuter rail and CapMetro's Red Line: open GTFS-realtime feeds read by the site's relay (train_map.py act_gtfs)
  var GTFS_NAMES = { rtd: { A: "A Line", B: "B Line", G: "G Line", N: "N Line" }, capmetro: { "550": "Red Line" } };
  function loadGTFS(op) {
    return getJSON("__w/train_map/gtfs?feed=" + op).then(function (d) {
      var now = Date.now(), seen = {};
      (d.trains || []).forEach(function (r) {
        var key = op + "-" + (r.id || r.trip || r.label); seen[key] = 1;
        var line = (GTFS_NAMES[op] || {})[r.route] || "";
        var num = op === "marc" ? String(r.trip || "").replace(/^Train/i, "") : (r.label || r.trip);
        var ts = r.ts ? r.ts * 1000 : now;
        trains[key] = {
          key: key, op: op, lat: r.lat, lon: r.lon, num: num, name: line || OPS[op].name,
          title: OPS[op].name.replace(/ \(Austin\)$/, "") + (line ? " " + line : "") + (num ? " " + (op === "marc" ? "train " : "") + num : ""),
          bearing: typeof r.bearing === "number" ? r.bearing : null, speed: typeof r.speed === "number" ? Math.round(r.speed * 2.23694) : null,
          headingText: "", reported: ts, stale: now - ts > 15 * 60000, feed: "gtfs-" + op, extra: r.trip && r.trip !== num ? "Trip " + r.trip : "",
        };
      });
      Object.keys(trains).forEach(function (k) { if (trains[k].feed === "gtfs-" + op && !seen[k]) delete trains[k]; });
    });
  }
  // Irish Rail: every train that is running (status R), from Irish Rail's open realtime API through the site's relay
  function loadIrish() {
    return getJSON("__w/train_map/irishrail").then(function (d) {
      var now = Date.now(), seen = {}, at = (d.at || 0) * 1000 || now;
      (d.trains || []).forEach(function (r) {
        if (r.status !== "R") return;
        var key = "irishrail-" + r.code; seen[key] = 1;
        var parts = String(r.route || "").split(/ to /);
        trains[key] = {
          key: key, op: "irishrail", lat: r.lat, lon: r.lon, num: r.code, name: r.route || "Irish Rail",
          title: "Irish Rail " + r.code + (r.route ? " " + r.route : ""), from: parts[0] || "", to: parts[1] || "", speed: null, bearing: null,
          headingText: r.direction || "", statusLine: r.message || "", reported: at, stale: false, feed: "irishrail", extra: "Data: Iarnród Éireann",
        };
      });
      Object.keys(trains).forEach(function (k) { if (trains[k].feed === "irishrail" && !seen[k]) delete trains[k]; });
    });
  }

  // Finland: every running train, from Fintraffic's open Digitraffic GraphQL (CC BY 4.0), every 30 s.
  // Shunting moves and positions older than 10 minutes are left out.
  var FI_Q = "{ currentlyRunningTrains { trainNumber commuterLineid trainType { name trainCategory { name } } operator { shortCode } " +
    "trainLocations(orderBy: {timestamp: DESCENDING}, take: 1) { speed timestamp location } first: timeTableRows(take: 1) { station { name } } " +
    "last: timeTableRows(orderBy: {scheduledTime: DESCENDING}, take: 1) { station { name } } } }";
  function loadFinland() {
    return fetch("https://rata.digitraffic.fi/api/v2/graphql/graphql", { method: "POST", headers: { "Content-Type": "application/json", "Digitraffic-User": "TenshiTrainMap/1.0" }, body: JSON.stringify({ query: FI_Q }) })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }).then(function (d) {
        var now = Date.now(), seen = {};
        (((d || {}).data || {}).currentlyRunningTrains || []).forEach(function (t) {
          var loc = (t.trainLocations || [])[0], cat = ((t.trainType || {}).trainCategory || {}).name || "";
          if (!loc || !loc.location || cat === "Shunting") return;
          var at = Date.parse(loc.timestamp) || 0; if (now - at > 10 * 60000) return;
          var key = "finland-" + t.trainNumber; seen[key] = 1;
          var type = (t.trainType || {}).name || "", line = t.commuterLineid || "";
          var from = (((t.first || [])[0] || {}).station || {}).name || "", to = (((t.last || [])[0] || {}).station || {}).name || "";
          trains[key] = {
            key: key, op: "finland", lat: loc.location[1], lon: loc.location[0], num: line || type + " " + t.trainNumber,
            name: line ? "Commuter " + line : cat === "Cargo" ? "Freight" : (type + " " + t.trainNumber),
            title: (line ? line + " train " : type ? type + " " : "Train ") + t.trainNumber + (cat ? " (" + cat.toLowerCase() + ")" : ""),
            from: from, to: to, speed: typeof loc.speed === "number" ? Math.round(loc.speed / 1.609) : null, bearing: null, headingText: "",
            statusLine: typeof loc.speed === "number" ? loc.speed + " km/h" : "", reported: at, stale: false, feed: "finland",
            extra: ((t.operator || {}).shortCode || "").toUpperCase() + " · data: Fintraffic (CC BY 4.0)",
          };
        });
        Object.keys(trains).forEach(function (k) { if (trains[k].feed === "finland" && !seen[k]) delete trains[k]; });
      });
  }

  // Norway: every train Entur's open vehicle feed knows (Vy, SJ Nord, Go-Ahead, Flytoget...), every 30 s (NLOD licence)
  var NO_Q = "{ vehicles(mode: RAIL) { line { publicCode lineName } vehicleId lastUpdated location { latitude longitude } bearing delay destinationName originName operator { operatorRef } } }";
  function loadNorway() {
    return fetch("https://api.entur.io/realtime/v2/vehicles/graphql", { method: "POST", headers: { "Content-Type": "application/json", "ET-Client-Name": "tenshisystems-trainmap" }, body: JSON.stringify({ query: NO_Q }) })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }).then(function (d) {
        var now = Date.now(), seen = {};
        (((d || {}).data || {}).vehicles || []).forEach(function (v) {
          var l = v.location || {}; if (typeof l.latitude !== "number") return;
          var at = Date.parse(v.lastUpdated) || now; if (now - at > 10 * 60000) return;
          var key = "norway-" + v.vehicleId; seen[key] = 1;
          var ln = v.line || {};
          trains[key] = {
            key: key, op: "norway", lat: l.latitude, lon: l.longitude, num: ln.publicCode || "", name: ln.lineName || "Train",
            title: (ln.publicCode ? ln.publicCode + " " : "") + (ln.lineName || "Train"), from: v.originName || "", to: v.destinationName || "", speed: null,
            bearing: typeof v.bearing === "number" ? v.bearing : null, headingText: "", delay: typeof v.delay === "number" ? Math.round(v.delay / 60) : null,
            statusLine: "", reported: at, stale: false, feed: "norway", extra: "Data: Entur (NLOD)",
          };
        });
        Object.keys(trains).forEach(function (k) { if (trains[k].feed === "norway" && !seen[k]) delete trains[k]; });
      });
  }

  // Minimal GTFS-realtime reader: only the fields the map needs (vehicle position, trip, label, timestamp).
  function pbRead(buf) {
    var view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength), p = 0, out = {};
    function varint() { var r = 0, s = 1, x; do { x = buf[p++]; r += (x & 127) * s; s *= 128; } while (x & 128); return r; }
    while (p < buf.length) {
      var k = varint(), f = Math.floor(k / 8), t = k & 7, v;
      if (t === 0) v = varint();
      else if (t === 2) { var l = varint(); v = buf.subarray(p, p + l); p += l; }
      else if (t === 5) { v = view.getFloat32(p, true); p += 4; }
      else if (t === 1) { v = view.getFloat64(p, true); p += 8; }
      else break;
      (out[f] = out[f] || []).push(v);
    }
    return out;
  }
  var td = typeof TextDecoder !== "undefined" ? new TextDecoder() : null;
  function str(b) { return b && td ? td.decode(b) : ""; }
  function loadMTA(op, path) {
    return fetch("https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/" + encodeURIComponent(path), { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.arrayBuffer(); })
      .then(function (ab) {
        var feed = pbRead(new Uint8Array(ab)), now = Date.now(), seen = {};
        (feed[2] || []).forEach(function (e) {
          var E = pbRead(e);
          if (!E[4]) return;
          var V = pbRead(E[4][0]);
          if (!V[2]) return;
          var P = pbRead(V[2][0]);
          var lat = P[1] && P[1][0], lon = P[2] && P[2][0];
          if (typeof lat !== "number" || typeof lon !== "number" || !lat) return;
          var T = V[1] ? pbRead(V[1][0]) : {}, D = V[8] ? pbRead(V[8][0]) : {};
          var trip = str(T[1] && T[1][0]), label = str(D[2] && D[2][0]) || str(D[1] && D[1][0]);
          var id = str(E[1] && E[1][0]) || trip || label;
          var key = op + "-" + id;
          var ts = V[5] ? V[5][0] * 1000 : now;
          var num = op === "mnr" ? trip : (label || trip);
          seen[key] = 1;
          trains[key] = {
            key: key, op: op, lat: lat, lon: lon, num: num, name: OPS[op].name, title: OPS[op].name + " train " + num,
            bearing: P[3] ? P[3][0] : null, speed: P[5] ? Math.round(P[5][0] * 2.23694) : null, headingText: "",
            reported: ts, stale: now - ts > 15 * 60000, feed: "mta-" + op, extra: trip && trip !== num ? "Trip " + trip : "",
          };
        });
        Object.keys(trains).forEach(function (k) { if (trains[k].feed === "mta-" + op && !seen[k]) delete trains[k]; });
      });
  }

  function run(feed, fn) {
    return fn().then(function () { feedState[feed] = { ok: true, at: Date.now() }; })
      .catch(function (e) { feedState[feed] = { ok: false, at: Date.now(), error: String(e && e.message || e) }; })
      .then(redraw);
  }
  var FEEDS = [
    { id: "amtraker", every: 60000, fn: loadAmtraker, ops: ["amtrak", "brightline", "via"] },
    { id: "mbta", every: 30000, fn: loadMBTA, ops: ["mbta"] },
    { id: "septa", every: 30000, fn: loadSEPTA, ops: ["septa"] },
    { id: "gtfs-marc", every: 30000, fn: function () { return loadGTFS("marc"); }, ops: ["marc"] },
    { id: "gtfs-rtd", every: 30000, fn: function () { return loadGTFS("rtd"); }, ops: ["rtd"] },
    { id: "gtfs-capmetro", every: 30000, fn: function () { return loadGTFS("capmetro"); }, ops: ["capmetro"] },
    { id: "irishrail", every: 30000, fn: loadIrish, ops: ["irishrail"] },
    { id: "finland", every: 30000, fn: loadFinland, ops: ["finland"] },
    { id: "norway", every: 30000, fn: loadNorway, ops: ["norway"] },
    { id: "mta-lirr", every: 30000, fn: function () { return loadMTA("lirr", "lirr/gtfs-lirr"); }, ops: ["lirr"] },
    { id: "mta-mnr", every: 30000, fn: function () { return loadMTA("mnr", "mnr/gtfs-mnr"); }, ops: ["mnr"] },
  ];
  var timers = {};
  function schedule(f, delay) {
    clearTimeout(timers[f.id]);
    timers[f.id] = setTimeout(function () {
      if (document.hidden) { schedule(f, 5000); return; }
      run(f.id, f.fn).then(function () { schedule(f, f.every); });
    }, delay);
  }

  // ---------- map ----------
  if (!window.maplibregl) { root.classList.add("lv-failed"); return; }
  var at = (params.get("at") || root.getAttribute("data-at") || "").split(",").filter(Boolean).map(Number);
  var startCenter = at.length >= 2 && !isNaN(at[0]) && !isNaN(at[1]) ? [at[1], at[0]] : [-96.5, 38.6];
  var startZoom = at.length === 3 && !isNaN(at[2]) ? at[2] : (MINI ? 2.9 : (window.innerWidth < 700 ? 2.6 : 3.7));
  var map = new maplibregl.Map({
    container: mapEl,
    style: "https://tiles.openfreemap.org/styles/positron",
    center: startCenter, zoom: startZoom, minZoom: 2, maxZoom: 16,
    attributionControl: false, cooperativeGestures: MINI, dragRotate: false,
  });
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: '<a href="https://www.openrailwaymap.org/" rel="noopener">OpenRailwayMap</a> (CC BY-SA) · Train data: Amtrak, Brightline and VIA via <a href="https://amtraker.com/" rel="noopener">Amtraker</a>, MBTA, MTA' }));
  if (!MINI) map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  if (!MINI && navigator.geolocation) map.addControl(new maplibregl.GeolocateControl({ trackUserLocation: false, showUserLocation: true }), "top-right");

  var loadTimer = setTimeout(function () { if (!map.loaded()) root.classList.add("lv-failed"); }, 15000);

  function arrowImage(color, stale) {
    var s = 44, c = document.createElement("canvas"); c.width = c.height = s;
    var g = c.getContext("2d");
    g.translate(s / 2, s / 2);
    g.beginPath(); g.moveTo(0, -19); g.lineTo(7, -9); g.lineTo(-7, -9); g.closePath();
    g.fillStyle = stale ? "#8B8D86" : color; g.fill();
    g.beginPath(); g.arc(0, 0, 10, 0, Math.PI * 2);
    g.fillStyle = stale ? "#B9BAB3" : color; g.fill();
    g.lineWidth = 3; g.strokeStyle = "#FFFFFF"; g.stroke();
    return { width: s, height: s, data: g.getImageData(0, 0, s, s).data };
  }
  function dotImage(color, stale) {
    var s = 44, c = document.createElement("canvas"); c.width = c.height = s;
    var g = c.getContext("2d");
    g.beginPath(); g.arc(s / 2, s / 2, 10, 0, Math.PI * 2);
    g.fillStyle = stale ? "#B9BAB3" : color; g.fill();
    g.lineWidth = 3; g.strokeStyle = "#FFFFFF"; g.stroke();
    return { width: s, height: s, data: g.getImageData(0, 0, s, s).data };
  }

  function railsOn() { var v = null; try { v = localStorage.getItem("ot-rails"); } catch (e) { /* storage off */ } return v ? v !== "off" : root.getAttribute("data-rails") !== "0"; }
  var ready = false;
  map.on("load", function () {
    clearTimeout(loadTimer);
    root.classList.remove("lv-failed");
    root.querySelectorAll(".maplibregl-ctrl-attrib.maplibregl-compact-show").forEach(function (a) { a.classList.remove("maplibregl-compact-show"); a.removeAttribute("open"); });
    Object.keys(OPS).forEach(function (k) {
      map.addImage("arrow-" + k, arrowImage(OPS[k].color, false), { pixelRatio: 2 });
      map.addImage("dot-" + k, dotImage(OPS[k].color, false), { pixelRatio: 2 });
    });
    map.addImage("arrow-stale", arrowImage("#8B8D86", true), { pixelRatio: 2 });
    map.addImage("dot-stale", dotImage("#8B8D86", true), { pixelRatio: 2 });

    var firstSymbol = (map.getStyle().layers.find(function (l) { return l.type === "symbol"; }) || {}).id;
    if (LINE) {
      // the base map's own railways (OpenMapTiles "transportation", class rail), worldwide, in the site's colour
      var srcs = map.getStyle().sources, vsrc = Object.keys(srcs).filter(function (k) { return srcs[k].type === "vector"; })[0];
      map.addLayer({ id: "orm", type: "line", source: vsrc, "source-layer": "transportation", filter: ["all", ["==", ["get", "class"], "rail"], ["!=", ["get", "brunnel"], "tunnel"]],
        layout: { visibility: railsOn() ? "visible" : "none", "line-cap": "round", "line-join": "round" },
        paint: { "line-color": LINE, "line-opacity": ["interpolate", ["linear"], ["zoom"], 3, 0.6, 8, 0.9], "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.7, 7, 1.5, 12, 2.8, 16, 4.2] } }, firstSymbol);
    } else {
      map.addSource("orm", { type: "raster", tiles: ["https://a.tiles.openrailwaymap.org/standard/{z}/{x}/{y}.png", "https://b.tiles.openrailwaymap.org/standard/{z}/{x}/{y}.png", "https://c.tiles.openrailwaymap.org/standard/{z}/{x}/{y}.png"], tileSize: 256, maxzoom: 16 });
      map.addLayer({ id: "orm", type: "raster", source: "orm", paint: { "raster-opacity": 0.75 }, layout: { visibility: railsOn() ? "visible" : "none" } }, firstSymbol);
    }

    map.addSource("stations", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "stations", type: "circle", source: "stations", minzoom: 5,
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 5, 2.5, 10, 5], "circle-color": "#FFFFFF", "circle-stroke-color": "#1C2B3A", "circle-stroke-width": 1.5 } });
    map.addLayer({ id: "station-labels", type: "symbol", source: "stations", minzoom: 8,
      layout: { "text-field": ["get", "name"], "text-size": 11, "text-offset": [0, 1.1], "text-anchor": "top", "text-font": ["Noto Sans Regular"] },
      paint: { "text-color": "#1C2B3A", "text-halo-color": "#FFFFFF", "text-halo-width": 1.5 } });

    map.addSource("trails", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "trail-glow", type: "line", source: "trails", layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 3, 4, 10, 10], "line-blur": 6, "line-opacity": 0 } });
    map.addLayer({ id: "trail", type: "line", source: "trails", layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 3, 1.5, 10, 3], "line-opacity": 0.55 } });
    map.addSource("trains", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "train-glow", type: "circle", source: "trains",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 9, 10, 18], "circle-color": ["get", "color"], "circle-blur": 1, "circle-opacity": 0 } });
    map.addLayer({ id: "train-sel", type: "circle", source: "trains", filter: ["==", ["get", "key"], ""],
      paint: { "circle-radius": 17, "circle-color": "rgba(196,163,90,0.35)", "circle-stroke-color": "#C4A35A", "circle-stroke-width": 2 } });
    map.addLayer({ id: "trains", type: "symbol", source: "trains",
      layout: {
        "icon-image": ["get", "icon"], "icon-rotate": ["get", "bearing"], "icon-rotation-alignment": "map",
        "icon-allow-overlap": true, "icon-ignore-placement": true,
        "icon-size": ["interpolate", ["linear"], ["zoom"], 2, 0.75, 7, 1, 12, 1.15],
        "symbol-sort-key": ["get", "sort"],
      } });
    map.addLayer({ id: "train-labels", type: "symbol", source: "trains", minzoom: 6,
      layout: { "text-field": ["get", "num"], "text-size": 11, "text-offset": [0, 1.35], "text-anchor": "top", "text-font": ["Noto Sans Bold"], "text-optional": true },
      paint: { "text-color": "#1A1A1A", "text-halo-color": "#FFFFFF", "text-halo-width": 1.6 } });

    map.on("click", "trains", function (e) { if (e.features[0]) select(e.features[0].properties.key, false); });
    map.on("click", "stations", function (e) { if (e.features[0] && !map.queryRenderedFeatures(e.point, { layers: ["trains"] }).length) showStation(e.features[0].properties.code); });
    ["trains", "stations"].forEach(function (l) {
      map.on("mouseenter", l, function () { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", l, function () { map.getCanvas().style.cursor = ""; });
    });
    if (!MINI) map.on("moveend", function () { renderList(); syncUrl(); });
    ready = true;
    baseLayers = map.getStyle().layers.filter(function (l) { return OWN.indexOf(l.id) < 0; });
    if (nightOn()) setNight(true);
    drawStations();
    redraw();
  });
  map.on("error", function (e) { if (e && e.sourceId === "orm") return; });

  function drawStations() {
    if (!ready || !map.getSource("stations")) return;
    map.getSource("stations").setData({ type: "FeatureCollection", features: Object.keys(stations).map(function (c) {
      var s = stations[c]; return { type: "Feature", geometry: { type: "Point", coordinates: [s.lon, s.lat] }, properties: { code: c, name: s.name } };
    }) });
  }

  function visibleTrains() {
    return Object.keys(trains).map(function (k) { return trains[k]; }).filter(function (t) { return shown[t.op]; });
  }

  function remember() {
    var now = Date.now();
    Object.keys(trains).forEach(function (k) {
      var t = trains[k], h = hist[k] || (hist[k] = []), last = h[h.length - 1];
      if (!last || Math.abs(last[0] - t.lon) > 1e-4 || Math.abs(last[1] - t.lat) > 1e-4) h.push([t.lon, t.lat, now]);
      while (h.length > 60 || (h.length && now - h[0][2] > 90 * 60000)) h.shift();
    });
    Object.keys(hist).forEach(function (k) { if (!trains[k]) delete hist[k]; });
  }
  function trailFeatures() {
    return visibleTrains().filter(function (t) { return hist[t.key] && hist[t.key].length > 1; }).map(function (t) {
      return { type: "Feature", geometry: { type: "LineString", coordinates: hist[t.key].map(function (p) { return [p[0], p[1]]; }) }, properties: { color: LINE || OPS[t.op].color } };
    });
  }
  function redraw() {
    remember();
    renderStatus();
    if (ready) {
      map.getSource("trails").setData({ type: "FeatureCollection", features: trailFeatures() });
      map.getSource("trains").setData({ type: "FeatureCollection", features: visibleTrains().map(function (t) {
        var hasB = typeof t.bearing === "number";
        return { type: "Feature", geometry: { type: "Point", coordinates: [t.lon, t.lat] },
          properties: { key: t.key, color: t.stale ? "#8B8D86" : OPS[t.op].color, num: String(t.num || ""), bearing: hasB ? t.bearing : 0, icon: (hasB ? "arrow-" : "dot-") + (t.stale ? "stale" : t.op), sort: t.stale ? 0 : 1 } };
      }) });
      map.setFilter("train-sel", ["==", ["get", "key"], selected || ""]);
    }
    if (!MINI) { renderList(); if (selected) renderDetail(); }
    if (selected && !trains[selected] && feedState[(selected.split("-")[0] === "lirr" || selected.split("-")[0] === "mnr") ? "mta-" + selected.split("-")[0] : selected.split("-")[0] === "mbta" ? "mbta" : "amtraker"]) {
      // the train finished its run since it was selected
      if (!MINI) $(".lv-detail").innerHTML = '<p class="small">That train is no longer reporting. It has probably finished its run.</p><button class="btn ghost lv-back" type="button">Back to the list</button>';
    }
  }

  // ---------- side panel ----------
  function renderStatus() {
    var all = visibleTrains();
    var counts = {};
    Object.keys(trains).forEach(function (k) { var o = trains[k].op; counts[o] = (counts[o] || 0) + 1; });
    var total = Object.keys(trains).length;
    var cEl = root.querySelector(".lv-count"); if (cEl) cEl.textContent = total ? total.toLocaleString("en-US") : "…";
    document.querySelectorAll(".lv-count-mirror").forEach(function (m) { m.textContent = total ? total.toLocaleString("en-US") : "…"; });
    var moving = all.filter(function (t) { return !t.stale; }).length;
    var mEl = root.querySelector(".lv-moving"); if (mEl) mEl.textContent = moving.toLocaleString("en-US");
    var lastAt = Math.max.apply(null, Object.keys(feedState).map(function (f) { return feedState[f].ok ? feedState[f].at : 0; }).concat([0]));
    var uEl = root.querySelector(".lv-updated"); if (uEl) uEl.textContent = lastAt ? "Updated " + new Date(lastAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" }) : "Connecting to the feeds…";
    var chips = root.querySelector(".lv-ops");
    if (chips) chips.innerHTML = Object.keys(OPS).map(function (k) {
      var f = FEEDS.filter(function (x) { return x.ops.indexOf(k) >= 0; })[0], st = feedState[f.id];
      var down = st && !st.ok;
      return '<button type="button" class="lv-op' + (shown[k] ? " on" : "") + (down ? " down" : "") + '" data-op="' + k + '" aria-pressed="' + !!shown[k] + '" title="' + (down ? esc(OPS[k].name + " feed is not answering right now") : "Show or hide " + esc(OPS[k].name)) + '">'
        + '<i style="background:' + OPS[k].color + '"></i>' + esc(OPS[k].name) + ' <span>' + (down ? "offline" : (counts[k] || 0)) + "</span></button>";
    }).join("");
  }

  function renderList() {
    var list = root.querySelector(".lv-list");
    if (!list) return;
    var q = (root.querySelector(".lv-q").value || "").trim().toLowerCase();
    var inView = root.querySelector(".lv-inview").checked;
    var b = ready ? map.getBounds() : null;
    var rows = visibleTrains().filter(function (t) {
      if (q && (t.title + " " + (t.from || "") + " " + (t.to || "") + " " + (t.next ? t.next.name : "") + " " + OPS[t.op].name).toLowerCase().indexOf(q) < 0) return false;
      if (inView && b && !b.contains([t.lon, t.lat])) return false;
      return true;
    }).sort(function (a, b2) { return (a.stale - b2.stale) || OPS[a.op].name.localeCompare(OPS[b2.op].name) || String(a.name).localeCompare(String(b2.name)) || (parseInt(a.num, 10) || 0) - (parseInt(b2.num, 10) || 0); });
    root.querySelector(".lv-listcount").textContent = rows.length + (rows.length === 1 ? " train" : " trains") + (inView ? " in view" : "");
    list.innerHTML = rows.slice(0, 400).map(function (t) {
      var sub = t.next ? "Next: " + t.next.name : t.statusLine || (t.to ? "To " + t.to : OPS[t.op].name);
      return '<li><button type="button" data-key="' + esc(t.key) + '"' + (t.key === selected ? ' aria-current="true"' : "") + '>'
        + '<i style="background:' + (t.stale ? "#B9BAB3" : OPS[t.op].color) + '"></i>'
        + '<span class="lv-t"><b>' + esc(t.title) + "</b><small>" + esc(sub) + "</small></span>"
        + (t.delay != null ? '<span class="lv-d ' + delayClass(t.delay) + '">' + esc(delayText(t.delay)) + "</span>" : t.stale ? '<span class="lv-d">Not moving</span>' : "")
        + "</button></li>";
    }).join("") || '<li class="lv-empty">No trains match. Try clearing the search' + (inView ? ", or zoom out" : "") + ".</li>";
  }

  function select(key, fly) {
    selected = key;
    var t = trains[key];
    if (MINI) { var full = root.getAttribute("data-full"); if (full) location.href = full + (full.indexOf("?") < 0 ? "?" : "&") + "t=" + encodeURIComponent(key); return; }
    root.classList.add("lv-has-detail");
    renderDetail();
    redraw();
    if (t && (fly || !map.getBounds().contains([t.lon, t.lat]))) map.flyTo({ center: [t.lon, t.lat], zoom: Math.max(map.getZoom(), 8), speed: 1.4 });
    syncUrl();
  }

  function renderDetail() {
    var box = $(".lv-detail"), t = trains[selected];
    if (!box || !t) return;
    var o = OPS[t.op];
    var stops = "";
    if (t.stops && t.stops.length) {
      var curDone = false;
      stops = '<h3>Stops</h3><ol class="lv-stops">' + t.stops.map(function (s) {
        var est = s.arr || s.dep, sch = s.schArr || s.schDep, d = est && sch ? minsBetween(est, sch) : null;
        var cls = s.status === "Departed" ? "done" : (s.status === "Enroute" || s.status === "Station") && !curDone ? "cur" : "";
        if (cls === "cur") curDone = true;
        return '<li class="' + cls + '"><span class="lv-sn">' + stLink(s.code, esc(s.name)) + (s.code ? " <small>" + esc(s.code) + "</small>" : "") + "</span>"
          + '<span class="lv-st">' + (s.status === "Departed" ? "Left " : s.status === "Station" ? "At station · " : "Due ") + esc(time(est || sch, s.tz))
          + (d != null && Math.abs(d) > 1 ? ' <em class="' + delayClass(d) + '">' + (d > 0 ? "+" : "") + d + " min</em>" : "") + "</span></li>";
      }).join("") + "</ol>";
    }
    box.innerHTML = '<button class="lv-back" type="button" aria-label="Back to the train list">‹ All trains</button>'
      + '<p class="lv-opname"><i style="background:' + o.color + '"></i>' + esc(o.name) + "</p>"
      + "<h2>" + esc(t.title) + "</h2>"
      + (t.from || t.to ? '<p class="lv-route">' + esc(t.from || "") + (t.from && t.to ? " → " : t.to ? "To " : "") + esc(t.to || "") + "</p>" : "")
      + (t.stale ? '<p class="lv-warn">This train has not reported a new position for a while. It may be stopped, out of signal, or finished.</p>' : "")
      + '<dl class="lv-kv">'
      + (t.delay != null ? '<dt>Running</dt><dd class="' + delayClass(t.delay) + '">' + esc(delayText(t.delay)) + "</dd>" : "")
      + (t.next ? "<dt>Next stop</dt><dd>" + stLink(t.next.code, esc(t.next.name)) + (t.next.eta ? ", " + esc(time(t.next.eta, t.next.tz)) : "") + "</dd>" : "")
      + (t.statusLine ? "<dt>Now</dt><dd>" + esc(t.statusLine) + "</dd>" : "")
      + (t.last ? "<dt>Last stop</dt><dd>" + esc(t.last.name) + (t.last.at ? ", " + esc(time(t.last.at, t.last.tz)) : "") + "</dd>" : "")
      + (t.speed != null ? "<dt>Speed</dt><dd>" + t.speed + " mph" + (t.headingText ? ", heading " + esc(t.headingText) : "") + "</dd>" : "")
      + (t.extra ? "<dt>Vehicle</dt><dd>" + esc(t.extra) + "</dd>" : "")
      + "<dt>Position</dt><dd>Reported " + esc(ago(t.reported)) + "</dd>"
      + "</dl>"
      + (t.alerts && t.alerts.length ? '<div class="lv-alerts">' + t.alerts.slice(0, 3).map(function (a) { return "<p>" + esc(a) + "</p>"; }).join("") + "</div>" : "")
      + stops
      + '<p class="small">Positions and times come from ' + esc(o.name) + "'s public feed" + (o.feed === "amtraker" ? " through Amtraker" : "") + '. Only Trains is not the operator: for tickets, connections and service alerts, check the railroad itself.</p>';
  }

  function showStation(code) {
    var s = stations[code];
    if (!s) return;
    var due = [];
    Object.keys(trains).forEach(function (k) {
      var t = trains[k];
      (t.stops || []).forEach(function (st) {
        if (st.code === code && st.status !== "Departed") due.push({ t: t, at: st.arr || st.dep || st.schArr || st.schDep, tz: st.tz, d: (st.arr && st.schArr) ? minsBetween(st.arr, st.schArr) : null });
      });
    });
    due.sort(function (a, b) { return new Date(a.at) - new Date(b.at); });
    var html = '<div class="lv-pop"><b>' + esc(s.name) + "</b> <small>" + esc(code) + "</small><br><span class=\"small\">" + esc([s.city, s.state].filter(Boolean).join(", ")) + "</span>"
      + (due.length ? '<ul>' + due.slice(0, 6).map(function (x) { return '<li><a href="#" data-key="' + esc(x.t.key) + '">' + esc(x.t.title) + "</a> · " + esc(time(x.at, x.tz)) + (x.d != null && x.d > 1 ? ' <em class="' + delayClass(x.d) + '">+' + x.d + "</em>" : "") + "</li>"; }).join("") + "</ul>" : '<p class="small">No trains due right now.</p>')
      + (stationPages[code] ? '<p class="small"><a href="' + esc(stationPages[code]) + '">About this station →</a></p>' : "")
      + "</div>";
    var pop = new maplibregl.Popup({ closeButton: true, maxWidth: "280px" }).setLngLat([s.lon, s.lat]).setHTML(html).addTo(map);
    pop.getElement().addEventListener("click", function (e) {
      var a = e.target.closest("[data-key]");
      if (a) { e.preventDefault(); pop.remove(); select(a.getAttribute("data-key"), true); }
    });
  }

  function syncUrl() {
    if (MINI || !history.replaceState) return;
    var p = new URLSearchParams();
    if (selected) p.set("t", selected);
    var c = map.getCenter();
    p.set("at", c.lat.toFixed(3) + "," + c.lng.toFixed(3) + "," + map.getZoom().toFixed(1));
    var ops = Object.keys(OPS).filter(function (k) { return shown[k]; });
    if (ops.length !== Object.keys(OPS).length) p.set("op", ops.join(","));
    history.replaceState(null, "", "?" + p.toString());
  }

  // ---------- night view ----------
  var OWN = ["orm", "stations", "station-labels", "trail-glow", "trail", "train-glow", "train-sel", "trains", "train-labels"];
  var baseLayers = [], saved = {};
  function nightOn() {
    if (params.get("night") === "1") return true;
    var v = null; try { v = localStorage.getItem("ot-night"); } catch (e) { /* storage off */ }
    if (v === "on" || v === "off") return v === "on" && !MINI || (MINI && root.getAttribute("data-night") === "1");
    return root.getAttribute("data-night") === "1";
  }
  function paint(id, prop, val) {
    var k = id + "|" + prop;
    try {
      if (val === undefined) { if (k in saved) map.setPaintProperty(id, prop, saved[k]); return; }
      if (!(k in saved)) saved[k] = map.getPaintProperty(id, prop);
      map.setPaintProperty(id, prop, val);
    } catch (e) { /* a layer without that property */ }
  }
  function setNight(on) {
    if (!ready) return;
    root.classList.toggle("lv-night", on);
    baseLayers.forEach(function (l) {
      var water = /water|ocean|lake|river/.test(l.id), road = /road|highway|street|path|rail|bridge|tunnel/.test(l.id);
      if (l.type === "background") paint(l.id, "background-color", on ? "#070B14" : undefined);
      else if (l.type === "fill") { paint(l.id, "fill-color", on ? (water ? "#0A1628" : "#0D1320") : undefined); paint(l.id, "fill-outline-color", on ? "#0D1320" : undefined); }
      else if (l.type === "line") { paint(l.id, "line-color", on ? (water ? "#0F2238" : road ? "#1A2333" : "#232D40") : undefined); }
      else if (l.type === "symbol") { paint(l.id, "text-color", on ? "#7F8BA3" : undefined); paint(l.id, "text-halo-color", on ? "#070B14" : undefined); }
    });
    if (LINE) paint("orm", "line-opacity", on ? 0.95 : undefined); else paint("orm", "raster-opacity", on ? 0.22 : undefined);
    paint("trail-glow", "line-opacity", on ? 0.55 : undefined);
    paint("trail", "line-opacity", on ? 0.95 : undefined);
    paint("train-glow", "circle-opacity", on ? 0.55 : undefined);
    paint("stations", "circle-color", on ? "#1A2333" : undefined); paint("stations", "circle-stroke-color", on ? "#7F8BA3" : undefined);
    paint("station-labels", "text-color", on ? "#9AA6BD" : undefined); paint("station-labels", "text-halo-color", on ? "#070B14" : undefined);
    paint("train-labels", "text-color", on ? "#F2F5FA" : undefined); paint("train-labels", "text-halo-color", on ? "#070B14" : undefined);
    var b = root.querySelector(".lv-night-btn"); if (b) b.setAttribute("aria-pressed", String(on));
  }


  // ---------- rail atlas layers (full map with data-atlas="1"): track owners, grade crossings, places ----------
  var ATLAS = !MINI && root.getAttribute("data-atlas") === "1";
  var NARN = "https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_North_American_Rail_Network_Lines/FeatureServer/0/query";
  var XING = "https://data.transportation.gov/resource/m2f8-22s6.json";
  var atlasOn = { owners: false, xings: false, places: false, cams: false, elec: false, gauge: false }, placesData = null, marks = {}, atlasTimer = null, popup = null;
  var OWNER_COLORS = { BNSF: "#F26A21", UP: "#C8102E", CSXT: "#0B3D91", NS: "#000000", CN: "#E31837", CPKC: "#B5121B", CP: "#B5121B", KCS: "#4E9A06", AMTK: "#1F6FB2" };
  function ownerColor(m) {
    if (OWNER_COLORS[m]) return OWNER_COLORS[m];
    var h = 0; for (var i = 0; i < (m || "").length; i++) h = (h * 31 + m.charCodeAt(i)) % 360;
    return "hsl(" + h + ",55%,45%)";
  }
  function atlasLayers() {
    if (!ATLAS || !ready || map.getSource("narn")) return;
    var before = "trail-glow";
    map.addSource("narn", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "narn", type: "line", source: "narn", layout: { visibility: "none", "line-cap": "round" },
      paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 9, 2, 14, 5], "line-opacity": 0.85 } }, before);
    map.addSource("xings", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "xings", type: "circle", source: "xings", layout: { visibility: "none" },
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 3.5, 16, 7], "circle-color": ["get", "color"], "circle-stroke-color": "#fff", "circle-stroke-width": 1.5 } }, before);
    map.addSource("places", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "places", type: "circle", source: "places", layout: { visibility: "none" },
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 3, 10, 6], "circle-color": ["get", "color"], "circle-stroke-color": "#fff", "circle-stroke-width": 1.5 } }, before);
    // OpenRailwayMap's electrification and track-gauge maps, worldwide (raster tiles, CC BY-SA)
    ["electrification", "gauge"].forEach(function (style) {
      var id = style === "gauge" ? "orm-gauge" : "orm-elec";
      map.addSource(id, { type: "raster", tileSize: 256, maxzoom: 16, attribution: "<a href=\"https://www.openrailwaymap.org/\">OpenRailwayMap</a>",
        tiles: ["a", "b", "c"].map(function (x) { return "https://" + x + ".tiles.openrailwaymap.org/" + style + "/{z}/{x}/{y}.png"; }) });
      map.addLayer({ id: id, type: "raster", source: id, layout: { visibility: "none" }, paint: { "raster-opacity": 0.9 } }, before);
    });
    map.addSource("cams", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "cams-ring", type: "circle", source: "cams", layout: { visibility: "none" },
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 7, 10, 12], "circle-color": "rgba(214,32,32,0.25)", "circle-stroke-color": "#D62020", "circle-stroke-width": 1.5 } }, before);
    map.addLayer({ id: "cams", type: "circle", source: "cams", layout: { visibility: "none" },
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 4, 10, 6.5], "circle-color": "#D62020", "circle-stroke-color": "#fff", "circle-stroke-width": 2 } }, before);
    map.on("click", "cams", function (e) {
      var p = e.features[0].properties, page = root.getAttribute("data-cams-page") || "";
      pop(e.lngLat, '<b>' + esc(p.title) + '</b><br><span class="small">Live railcam · ' + esc(p.country) + "</span><br>" +
        (page ? '<a href="' + esc(page + (page.indexOf("#") < 0 ? "#v=" : "") + p.v) + '">Watch live</a> · ' : "") +
        '<a href="https://www.youtube.com/watch?v=' + esc(p.v) + '" target="_blank" rel="noopener">YouTube</a>');
    });
    var cu = root.getAttribute("data-cams");
    if (cu) fetch(cu).then(function (r) { return r.json(); }).then(function (d) {
      map.getSource("cams").setData({ type: "FeatureCollection", features: (d.cams || []).filter(function (c) { return typeof c.lat === "number" && typeof c.lon === "number"; }).map(function (c) {
        return { type: "Feature", geometry: { type: "Point", coordinates: [c.lon, c.lat] }, properties: { v: c.v, title: c.t, country: c.country || "" } }; }) });
    }).catch(function () { /* no railcam list */ });
    ["narn", "xings", "places", "cams"].forEach(function (l) {
      map.on("mouseenter", l, function () { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", l, function () { map.getCanvas().style.cursor = ""; });
    });
    map.on("click", "places", function (e) { var p = e.features[0].properties; pop(e.lngLat, "<b>" + esc(p.name) + "</b><br><span class=\"small\">" + esc(p.kind) + "</span>" + (p.link ? '<br><a href="' + esc(p.link) + '">Open the record</a>' : "")); });
    map.on("click", "xings", function (e) {
      var c = JSON.parse(e.features[0].properties.raw);
      var trains = (+c.totaldaylightthrutrains || 0) + (+c.totalnighttimethrutrains || 0);
      pop(e.lngLat, "<b>Crossing " + esc(c.crossingid) + "</b><br>" + esc(c.street || c.highwayname || "") + "<br><span class=\"small\">" + esc(c.railroadname || "") +
        (c.railroadsubdivision && !/^#N/.test(c.railroadsubdivision) ? " · " + esc(c.railroadsubdivision) + " Sub" : "") + "<br>" + trains + " through trains a day" +
        (+c.maximumtimetablespeed ? " · up to " + (+c.maximumtimetablespeed) + " mph" : "") + "</span>" +
        (c.url && c.url.url ? '<br><a href="' + esc(c.url.url) + '" target="_blank" rel="noopener">FRA record</a>' : ""));
    });
    map.on("click", "narn", function (e) {
      if (map.queryRenderedFeatures(e.point, { layers: ["trains", "xings", "places"] }).length) return;
      var p = e.features[0].properties, owners = [p.RROWNER1, p.RROWNER2, p.RROWNER3].filter(Boolean), rights = [];
      for (var i = 1; i <= 9; i++) if (p["TRKRGHTS" + i]) rights.push(p["TRKRGHTS" + i]);
      var name = function (m) { var r = marks[m]; return r ? (r.link ? '<a href="' + esc(r.link) + '">' + esc(r.name) + "</a>" : esc(r.name)) + " (" + esc(m) + ")" : esc(m); };
      pop(e.lngLat, "<b>" + owners.map(name).join(", ") + "</b>" + (p.SUBDIV ? "<br>" + esc(p.SUBDIV.replace(/\b\w+/g, function (w) { return w[0] + w.slice(1).toLowerCase(); })) + " Subdivision" : "") +
        (p.DIVISION ? " · " + esc(p.DIVISION) + " Division" : "") + (rights.length ? "<br><span class=\"small\">Trackage rights: " + rights.map(name).join(", ") + "</span>" : "") +
        (p.YARDNAME ? "<br><span class=\"small\">Yard: " + esc(p.YARDNAME) + "</span>" : "") + "<br><span class=\"small\">Source: BTS North American Rail Network</span>");
    });
    var pu = root.getAttribute("data-places");
    if (pu) placesFile().then(function (d) {
      placesData = d; marks = d.marks || {};
      var COL = { Station: "#1C2B3A", Museum: "#8E3B46", "Railway museum": "#8E3B46", "Heritage railway": "#2E7D32", "Spotting location": "#F47F00" };
      map.getSource("places").setData({ type: "FeatureCollection", features: (d.places || []).map(function (p) {
        return { type: "Feature", geometry: { type: "Point", coordinates: [p[3], p[2]] }, properties: { kind: p[0], name: p[1], link: p[4] || "", color: COL[p[0]] || "#555" } }; }) });
    }).catch(function () { /* no places file */ });
  }
  function pop(ll, html) {
    if (popup) popup.remove();
    popup = new maplibregl.Popup({ closeButton: true, maxWidth: "280px" }).setLngLat(ll).setHTML('<div class="lv-pop">' + html + "</div>").addTo(map);
  }
  function atlasRefresh() {
    clearTimeout(atlasTimer);
    atlasTimer = setTimeout(function () {
      var z = map.getZoom(), b = map.getBounds(), note = root.querySelector(".lv-atlas-note"), msgs = [];
      if (atlasOn.owners) {
        if (z < 9) { map.getSource("narn").setData({ type: "FeatureCollection", features: [] }); msgs.push("Zoom in to see who owns the track"); }
        else {
          var env = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map(function (v) { return v.toFixed(4); }).join(",");
          fetch(NARN + "?where=1%3D1&geometry=" + env + "&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=RROWNER1,RROWNER2,RROWNER3,TRKRGHTS1,TRKRGHTS2,TRKRGHTS3,TRKRGHTS4,TRKRGHTS5,TRKRGHTS6,TRKRGHTS7,TRKRGHTS8,TRKRGHTS9,SUBDIV,DIVISION,YARDNAME&outSR=4326&resultRecordCount=4000&f=geojson")
            .then(function (r) { return r.json(); }).then(function (d) {
              (d.features || []).forEach(function (f) { f.properties.color = LINE || ownerColor(f.properties.RROWNER1); });
              map.getSource("narn").setData(d);
            }).catch(function () {});
        }
      }
      if (atlasOn.xings) {
        if (z < 12) { map.getSource("xings").setData({ type: "FeatureCollection", features: [] }); msgs.push("Zoom in close to see grade crossings"); }
        else {
          // the inventory keeps coordinates as text: match the 0.1-degree prefixes the view covers
          var bins = function (a, c) { var out = []; for (var v = Math.trunc(a * 10) / 10; v <= Math.trunc(c * 10) / 10 + 1e-9 && out.length < 4; v += 0.1) out.push(v.toFixed(1)); return out; };
          var like = function (col, a, c) { return "(" + bins(a, c).map(function (x) { return col + " like '" + x + "%'"; }).join(" OR ") + ")"; };
          var w = "crossingclosed='No' AND crossingposition='At Grade' AND " + like("latitude", b.getSouth(), b.getNorth()) + " AND " + like("longitude", Math.min(b.getWest(), b.getEast()), Math.max(b.getWest(), b.getEast()));
          fetch(XING + "?$limit=2000&$where=" + encodeURIComponent(w)).then(function (r) { return r.json(); }).then(function (rows) {
            map.getSource("xings").setData({ type: "FeatureCollection", features: rows.filter(function (c) { return +c.latitude && +c.longitude && b.contains([+c.longitude, +c.latitude]); }).map(function (c) {
              var gates = +c.countroadwaygatearms || 0, lights = +c.countflashinglightpair || 0;
              return { type: "Feature", geometry: { type: "Point", coordinates: [+c.longitude, +c.latitude] }, properties: { color: gates ? "#2E7D32" : lights ? "#F4B400" : "#C62828", raw: JSON.stringify(c) } }; }) });
          }).catch(function () {});
        }
      }
      if (note) { note.textContent = msgs.join(" · "); note.hidden = !msgs.length; }
    }, 350);
  }
  function setAtlas(k, on) {
    atlasLayers(); atlasOn[k] = on;
    if (on && (k === "elec" || k === "gauge")) { var other = k === "elec" ? "gauge" : "elec"; if (atlasOn[other]) setAtlas(other, false); }   // one colour map at a time
    map.setLayoutProperty({ owners: "narn", xings: "xings", places: "places", cams: "cams", elec: "orm-elec", gauge: "orm-gauge" }[k], "visibility", on ? "visible" : "none");
    if (k === "cams") map.setLayoutProperty("cams-ring", "visibility", on ? "visible" : "none");
    var btn = root.querySelector('[data-atlas-layer="' + k + '"]'); if (btn) btn.setAttribute("aria-pressed", String(on));
    var leg = root.querySelector(".lv-legend-" + k); if (leg) leg.hidden = !on;
    atlasRefresh();
  }
  if (ATLAS) {
    map.on("moveend", function () { if (atlasOn.owners || atlasOn.xings) atlasRefresh(); });
    map.on("load", function () { atlasLayers(); });
    root.addEventListener("click", function (e) { var b = e.target.closest("[data-atlas-layer]"); if (b) setAtlas(b.getAttribute("data-atlas-layer"), b.getAttribute("aria-pressed") !== "true"); });
  }

  // ---------- events ----------
  root.addEventListener("click", function (e) {
    var op = e.target.closest(".lv-op");
    if (op) { var k = op.getAttribute("data-op"); shown[k] = !shown[k]; redraw(); syncUrl(); return; }
    var row = e.target.closest(".lv-list [data-key]");
    if (row) { select(row.getAttribute("data-key"), true); return; }
    if (e.target.closest(".lv-back")) { selected = null; root.classList.remove("lv-has-detail"); redraw(); syncUrl(); var q = root.querySelector(".lv-q"); if (q) q.focus(); return; }
    var tab = e.target.closest("[data-lv-tab]");
    if (tab) { root.setAttribute("data-view", tab.getAttribute("data-lv-tab")); root.querySelectorAll("[data-lv-tab]").forEach(function (b) { b.setAttribute("aria-pressed", String(b === tab)); }); if (tab.getAttribute("data-lv-tab") === "map") map.resize(); return; }
    if (e.target.closest(".lv-night-btn")) {
      var on = !root.classList.contains("lv-night");
      setNight(on);
      try { localStorage.setItem("ot-night", on ? "on" : "off"); } catch (err) { /* storage off */ }
      return;
    }
    if (e.target.closest(".lv-rails")) {
      var vis = map.getLayoutProperty("orm", "visibility") !== "none";
      map.setLayoutProperty("orm", "visibility", vis ? "none" : "visible");
      try { localStorage.setItem("ot-rails", vis ? "off" : "on"); } catch (err) { /* storage off */ }
      e.target.closest(".lv-rails").setAttribute("aria-pressed", String(!vis));
    }
  });
  var qEl = root.querySelector(".lv-q");
  if (qEl) qEl.addEventListener("input", renderList);
  var ivEl = root.querySelector(".lv-inview");
  if (ivEl) ivEl.addEventListener("change", renderList);
  var railsBtn = root.querySelector(".lv-rails");
  if (railsBtn) railsBtn.setAttribute("aria-pressed", String(railsOn()));
  document.addEventListener("visibilitychange", function () { if (!document.hidden) FEEDS.forEach(function (f) { if (!feedState[f.id] || Date.now() - feedState[f.id].at > f.every) schedule(f, 0); }); });
  setInterval(function () { if (selected && !MINI && trains[selected]) { var r = root.querySelector(".lv-kv"); if (r) renderDetail(); } }, 15000);

  // ---------- start ----------
  var wantT = MINI ? null : params.get("t");
  FEEDS.forEach(function (f, i) { schedule(f, i * 400); });
  if (!MINI) loadStations();
  if (wantT) {
    var tries = 0, iv = setInterval(function () { tries++; if (trains[wantT] && ready) { clearInterval(iv); select(wantT, true); } else if (tries > 40) clearInterval(iv); }, 500);
  }
  }
})();
