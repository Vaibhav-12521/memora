import json, math, sys
src, out = sys.argv[1], sys.argv[2]
fc = json.load(open(src, encoding="utf-8"))
ind = [f for f in fc["features"] if f["properties"].get("ADM0_A3") == "IND" or f["properties"].get("ISO_A3") == "IND"]
print("features:", len(ind), [f["properties"].get("NAME") for f in ind])
geom = ind[0]["geometry"]
polys = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
# bounds
lons=[p[0] for poly in polys for p in poly[0]]; lats=[p[1] for poly in polys for p in poly[0]]
print("bounds lon", min(lons), max(lons), "lat", min(lats), max(lats))
LON0, LON1, LAT0, LAT1 = 68.0, 97.5, 6.5, 37.2
# equirectangular with cos(22°) correction, scaled to width 1000
k = math.cos(math.radians(22))
W = 1000
sx = W / ((LON1 - LON0) * k)
H = (LAT1 - LAT0) * sx
def proj(lon, lat): return ((lon - LON0) * k * sx, (LAT1 - lat) * sx)
def dp(pts, eps):
    if len(pts) < 3: return pts
    (x0,y0),(x1,y1) = pts[0], pts[-1]
    dx,dy = x1-x0, y1-y0; L = math.hypot(dx,dy) or 1e-9
    i, dmax = 0, 0
    for j in range(1, len(pts)-1):
        d = abs(dy*pts[j][0]-dx*pts[j][1]+x1*y0-y1*x0)/L
        if d > dmax: i, dmax = j, d
    if dmax > eps: return dp(pts[:i+1], eps)[:-1] + dp(pts[i:], eps)
    return [pts[0], pts[-1]]
rings = []
for poly in polys:
    ring = [proj(*p[:2]) for p in poly[0]]
    xs=[p[0] for p in ring]; ys=[p[1] for p in ring]
    size = max(max(xs)-min(xs), max(ys)-min(ys))
    if size < 0.3: continue  # drop sub-pixel specks only (Lakshadweep islands are ~1–2 units)
    # a closed ring has identical ends: split at the point farthest from the start, simplify both halves
    far = max(range(len(ring)), key=lambda j: math.hypot(ring[j][0]-ring[0][0], ring[j][1]-ring[0][1]))
    s = dp(ring[:far+1], 0.9)[:-1] + dp(ring[far:], 0.9)
    if len(s) < 4: s = ring[:: max(1, len(ring) // 6)] + [ring[0]]  # tiny island: keep a few points
    rings.append(s)
paths = []
for r in rings:
    d = "M" + "L".join(f"{x:.1f},{y:.1f}" for x,y in r) + "Z"
    paths.append(d)
print("rings", len(rings), "points", sum(len(r) for r in rings), "H", round(H,1))
with open(out, "w", encoding="utf-8", newline="\n") as f:
    f.write('/**\n * Outline of India from Natural Earth 1:10m Admin 0 Countries, India point of view\n'
            ' * (ne_10m_admin_0_countries_ind, public domain), which shows India\'s boundaries as India officially\n'
            ' * recognises them. Simplified and projected (equirectangular, cos 22° correction) by scripts/extract_india.py.\n */\n')
    f.write(f"export const INDIA_VIEWBOX = {{ width: {W}, height: {H:.1f} }};\n")
    f.write(f"export const INDIA_PROJECTION = {{ lon0: {LON0}, lat1: {LAT1}, k: {k:.6f}, scale: {sx:.6f} }};\n")
    f.write("export const INDIA_PATHS: string[] = " + json.dumps(paths) + ";\n")
    f.write("""
/** Longitude/latitude → map coordinates (same projection as the outline). */
export function projectIndia(lon: number, lat: number): [number, number] {
  const p = INDIA_PROJECTION;
  return [(lon - p.lon0) * p.k * p.scale, (p.lat1 - lat) * p.scale];
}
""")
