"""The internet backbone for the data centre globe (viz/world-pulse.html?dc, the Only Data Centers homepage).

Long-haul fibre is laid mostly along railways and major highways. This routes every backbone link between the internet
exchanges in world-pulse.js (the IX list, read from the script so there is one list) along the real rail and road network
in data/globe/world.json (Natural Earth, the same lines the globe draws): the lines become one graph (points within ~2 km
merged, gaps up to 25 km bridged at a cost), each exchange snaps to the network, and each link takes the shortest route,
with railways slightly preferred. A route more than 2.2 times the straight distance, or none at all, falls back to the
great circle. Paths are simplified to keep the file small.

Links: each exchange to its 3 nearest on the same landmass (within 2,600 km), and each tier-3 exchange to its 2 nearest
tier-2+ exchanges (within 4,500 km) -- the same rules the globe used for straight links.
Undersea: OpenStreetMap cables stitched into continuous routes, plus MAJOR systems it lacks, drawn from public landing points.
Writes data/globe/dc-backbone.json: {"ix": [[name, lat, lon, tier, land]], "links": [[i, j, km, path]], "cables": [path], "major": [[name, path]]}.
Run: python tools/dc_backbone.py
"""
import heapq, json, math, os, re
import numpy as np
from scipy.spatial import cKDTree
from shapely.geometry import LineString

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
R = 6371.0

def xyz(lon, lat):
    lo, la = np.radians(lon), np.radians(lat)
    return np.stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)], axis=-1)

def gc(a, b):   # km between (lon, lat) points
    la1, lo1, la2, lo2 = map(math.radians, (a[1], a[0], b[1], b[0]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * R * math.asin(min(1, math.sqrt(h)))

# Major undersea cable systems OpenStreetMap doesn't map yet, drawn from their public landing points through open-sea
# waypoints (approximate paths, not the surveyed routes): [name, [[lon, lat], ...]]
MAJOR = [
    ["FASTER (Japan - Oregon)", [[139.95, 34.95], [160, 42], [-160, 47], [-124.4, 43.1]]],
    ["JUPITER (Japan - Los Angeles)", [[136.8, 34.2], [155, 36], [-170, 40], [-140, 37], [-118.6, 33.9]]],
    ["Pacific Light Cable Network (Hong Kong - Los Angeles)", [[114.3, 22.1], [121.5, 20.6], [140, 25], [-170, 32], [-118.6, 33.8]]],
    ["Southern Cross (Sydney - Hawaii - Los Angeles)", [[151.3, -33.9], [165, -25], [-175, -5], [-158.1, 21.2], [-135, 30], [-118.6, 33.8]]],
    ["Tasman (Sydney - Auckland)", [[151.3, -33.9], [174.7, -36.8]]],
    ["Indigo (Singapore - Perth - Sydney)", [[103.9, 1.2], [105.8, -6.2], [105, -13], [113, -25], [115.7, -31.9], [114.8, -35.5], [130, -36.5], [141, -39.8], [150.3, -37.8], [151.3, -33.9]]],
    ["Hawaii - Guam - Asia", [[-158.1, 21.2], [175, 18], [144.7, 13.4], [130, 15], [121.2, 13.5]]],
    ["2Africa / WACS (Portugal - West Africa - Cape Town)", [[-8.9, 37.9], [-12, 30], [-18.5, 21], [-17.6, 14.6], [-15, 7], [-6, 3.8], [-0.2, 5.5], [3.4, 6.3], [8.5, 2.5], [9, -5], [13.2, -8.9], [11, -20], [15, -29], [18.4, -33.9]]],
    ["EASSy / 2Africa (Cape Town - East Africa - Djibouti)", [[18.4, -33.9], [25, -35.5], [31.1, -29.9], [36, -25], [41, -15], [39.7, -4.1], [44, -1], [51.5, 9], [51, 12], [43.2, 11.6]]],
    ["Djibouti - Mumbai", [[43.2, 11.6], [48, 12.8], [58, 16], [66, 19], [72.8, 19.0]]],
    ["Red Sea route (Djibouti - Suez)", [[43.2, 11.6], [42.5, 14.5], [38.6, 19.5], [35.2, 25], [33.6, 28], [32.6, 29.9]]],
    ["South Atlantic (Fortaleza - Luanda)", [[-38.5, -3.7], [13.2, -8.9]]],
    ["EllaLink (Fortaleza - Sines)", [[-38.5, -3.7], [-30, 8], [-20, 25], [-8.9, 37.9]]],
    ["MONET (Florida - Fortaleza - Santos)", [[-80.0, 26.4], [-72, 25], [-60, 17], [-45, 2], [-38.5, -3.7], [-34.5, -8], [-37, -15], [-39.5, -21], [-46.3, -24.1]]],
    ["Curie (Los Angeles - Panama - Chile)", [[-118.6, 33.8], [-106, 18], [-90, 5], [-80, -6], [-77.4, -12.1], [-74, -22], [-71.7, -33.0]]],
    ["Panama - Pacific", [[-79.5, 8.7], [-82, 4], [-81, -2], [-80, -6]]],
    ["Caribbean (Miami - Panama)", [[-80.1, 25.7], [-84.5, 22], [-83, 15], [-79.9, 9.4]]],
    ["Korea - Japan - China", [[121.9, 31.0], [124.5, 32], [128.6, 34.6], [129.1, 35.1], [130.3, 33.6], [135.5, 33.4], [139.95, 34.95]]],
    ["Taiwan - Hong Kong - Singapore", [[121.5, 25.2], [120.5, 22], [114.3, 22.1], [111, 18], [109.5, 11], [105, 5], [103.9, 1.2]]],
    ["Gulf (Mumbai - Fujairah)", [[72.8, 19.0], [62, 23], [56.4, 25.1]]],
]

def cable_paths(cables, min_km=250):
    """OpenStreetMap stores a cable as many pieces: stitch each named cable's pieces end to end (ends within 30 km) into
    continuous routes, so packets can run the whole way; keep routes of min_km or more, simplified."""
    by = {}
    for c in cables:
        p = c["p"]; pts = [(p[i] / 100, p[i + 1] / 100) for i in range(0, len(p), 2)]
        if len(pts) > 1: by.setdefault(c.get("n") or id(c), []).append(pts)
    out = []
    for parts in by.values():
        parts = [list(x) for x in parts]
        while parts:
            cur = parts.pop()
            grown = True
            while grown:
                grown = False
                for k, q in enumerate(parts):
                    for qq in (q, q[::-1]):
                        if gc(cur[-1], qq[0]) < 30: cur = cur + qq[1:]; parts.pop(k); grown = True; break
                        if gc(qq[-1], cur[0]) < 30: cur = qq + cur[1:]; parts.pop(k); grown = True; break
                    if grown: break
            km = sum(gc(a, b) for a, b in zip(cur, cur[1:]))
            if km >= min_km:
                g = LineString(cur).simplify(0.08, preserve_topology=False)
                out.append([[round(x, 2), round(y, 2)] for x, y in g.coords])
    return out

def main():
    js = open(os.path.join(ROOT, "viz", "world-pulse.js"), encoding="utf-8").read()
    block = js[js.index("const IX = ["):]; block = block[:block.index("]];") + 2]
    IX = [[n, float(la), float(lo), int(t), land] for n, la, lo, t, land in re.findall(r'\["([^"]+)", (-?[\d.]+), (-?[\d.]+), (\d), "([A-Z]+)"\]', block)]
    print(len(IX), "exchanges")
    w = json.load(open(os.path.join(ROOT, "data", "globe", "world.json"), encoding="utf-8"))
    lines = [(np.array(l, dtype=float).reshape(-1, 2) / 100, 0.95) for l in w["rails"]] + [(np.array(l, dtype=float).reshape(-1, 2) / 100, 1.0) for l in w["roads"]]
    pts = np.concatenate([l for l, _ in lines]); print(len(pts), "network points")
    # merge points within ~2 km into one node
    P = xyz(pts[:, 0], pts[:, 1]); tree = cKDTree(P)
    pairs = tree.query_pairs(2.0 / R, output_type="ndarray")
    parent = np.arange(len(pts))
    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]; i = parent[i]
        return i
    for a, b in pairs:
        ra, rb = find(a), find(b)
        if ra != rb: parent[max(ra, rb)] = min(ra, rb)
    node = np.array([find(i) for i in range(len(pts))])
    adj = {}
    def edge(u, v, cost):
        if u == v: return
        adj.setdefault(u, {}); adj.setdefault(v, {})
        if cost < adj[u].get(v, 1e18): adj[u][v] = cost; adj[v][u] = cost
    k = 0
    ends = []
    for l, f in lines:
        ids = node[k:k + len(l)]
        for i in range(len(l) - 1): edge(ids[i], ids[i + 1], gc(l[i], l[i + 1]) * f)
        ends += [ids[0], ids[-1]]; k += len(l)
    # bridge gaps between line ends (up to 25 km), at 1.6x their length
    ends = np.unique(ends); E = xyz(pts[ends, 0], pts[ends, 1]); et = cKDTree(E)
    for a, b in et.query_pairs(25.0 / R, output_type="ndarray"):
        u, v = ends[a], ends[b]
        if u != v and v not in adj.get(u, {}): edge(u, v, gc(pts[u], pts[v]) * 1.6)
    nodes = np.array(list(adj)); NT = cKDTree(xyz(pts[nodes, 0], pts[nodes, 1]))
    print(len(nodes), "graph nodes")
    # exchanges onto the network (within 80 km)
    snap = []
    for n, la, lo, t, land in IX:
        d, i = NT.query(xyz(lo, la)); km = d * R
        snap.append(int(nodes[i]) if km < 80 else None)
    # the links
    links = set()
    def near(i, ok, kk, maxkm):
        c = sorted((gc((IX[i][2], IX[i][1]), (IX[j][2], IX[j][1])), j) for j in range(len(IX)) if j != i and IX[j][4] == IX[i][4] and ok(IX[j]))
        return [j for d, j in c if d < maxkm][:kk]
    for i in range(len(IX)):
        for j in near(i, lambda g: True, 3, 2600): links.add((min(i, j), max(i, j)))
        if IX[i][3] == 3:
            for j in near(i, lambda g: g[3] >= 2, 2, 4500): links.add((min(i, j), max(i, j)))
    print(len(links), "links")
    # shortest routes: one Dijkstra from each exchange that needs them
    need = {}
    for i, j in links: need.setdefault(i, set()).add(j)
    out, routed = [], 0
    for i, targets in need.items():
        src = snap[i]; want = {snap[j]: j for j in targets if snap[j] is not None}
        dist, prev, seen = {src: 0.0} if src is not None else {}, {}, set()
        h = [(0.0, src)] if src is not None else []
        limit = 2.2 * max(gc((IX[i][2], IX[i][1]), (IX[j][2], IX[j][1])) for j in targets) + 200
        left = set(want)
        while h and left:
            d, u = heapq.heappop(h)
            if u in seen: continue
            seen.add(u); left.discard(u)
            if d > limit: break
            for v, c in adj[u].items():
                nd = d + c
                if nd < dist.get(v, 1e18): dist[v] = nd; prev[v] = u; heapq.heappush(h, (nd, v))
        for j in targets:
            a, b = (IX[i][2], IX[i][1]), (IX[j][2], IX[j][1]); direct = gc(a, b); path = None
            t = snap[j]
            if src is not None and t in dist and dist[t] <= 2.2 * direct + 60:
                seq = [t]
                while seq[-1] != src: seq.append(prev[seq[-1]])
                seq.reverse()
                coords = [a] + [tuple(pts[s]) for s in seq] + [b]
                g = LineString(coords).simplify(0.06, preserve_topology=False)
                path = [[round(x, 3), round(y, 3)] for x, y in g.coords]; routed += 1
            if path is None: path = [[a[0], a[1]], [b[0], b[1]]]
            out.append([i, j, round(direct), path])
    print(routed, "of", len(out), "links routed over land;", sum(len(l[3]) for l in out), "path points")
    # only real land routes: a link with no route over land is a sea crossing (or a region the map has no roads for), and
    # that traffic rides the undersea cables below
    out = [l for l in out if len(l[3]) > 2]
    cables = cable_paths(w["cables"])
    print(len(cables), "OpenStreetMap cable routes,", sum(len(c) for c in cables), "points;", len(MAJOR), "major systems from landing points")
    json.dump({"ix": IX, "links": out, "cables": cables, "major": MAJOR,
               "source": "land routes along Natural Earth railways and roads (public domain); cables from OpenStreetMap (ODbL), "
                         "plus major systems drawn approximately from their public landing points"},
              open(os.path.join(ROOT, "data", "globe", "dc-backbone.json"), "w", encoding="utf-8"), separators=(",", ":"))
    print(os.path.getsize(os.path.join(ROOT, "data", "globe", "dc-backbone.json")) // 1024, "KB")

if __name__ == "__main__":
    main()
