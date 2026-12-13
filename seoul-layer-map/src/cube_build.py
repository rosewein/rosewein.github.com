"""시공간 큐브(3D) 페이지 빌드.

본 지도의 data/를 읽어 노선·시역·물길·사건을 km 좌표로 줄인 cube/stc_data.json을 쓰고,
src/cube_template.html에 본 지도 버전(build.py의 data["version"])을 넣어 cube/index.html을 쓴다.
본 지도 build.py와는 따로 돈다(본 지도 index.html은 건드리지 않음).

    pip install shapely
    python3 seoul-layer-map/src/cube_build.py

좌표: 경도 126.99·위도 37.55를 원점으로 한 km(동쪽 x, 북쪽 y).
전차 사건 글은 build.py의 전차 사건 만드는 방식과 같게 만든다. build.py에서 그 부분을 고치면 여기도 맞춘다.
"""
import json, math, re
from pathlib import Path
from shapely.geometry import LineString, Polygon, MultiPolygon
from shapely.ops import unary_union

ROOT = Path(__file__).resolve().parents[1]          # seoul-layer-map/
DATA, OUT = ROOT / "data", ROOT / "cube"
J = lambda f: json.load(open(DATA / f, encoding="utf-8"))

LNG0, LAT0 = 126.99, 37.55
KX = 111.320 * math.cos(math.radians(LAT0))
KY = 110.574
def xy(lng, lat):
    return (round((lng - LNG0) * KX, 3), round((lat - LAT0) * KY, 3))

def line_pts(coords, tol=0.015):
    pts = [xy(*c) for c in coords]
    if len(pts) < 2: return None
    ls = LineString(pts).simplify(tol)
    return [v for p in ls.coords for v in (round(p[0], 3), round(p[1], 3))]

def rings_of(geom, tol=0.03, min_area=0.05):
    out = []
    polys = [geom] if isinstance(geom, Polygon) else list(geom.geoms)
    for p in polys:
        p = p.simplify(tol)
        if p.is_empty or p.area < min_area: continue
        out.append([v for c in p.exterior.coords for v in (round(c[0], 3), round(c[1], 3))])
    return out

def to_km_geom(g):
    tr = lambda coords: [xy(*c) for c in coords]
    if g["type"] == "Polygon":
        return Polygon(tr(g["coordinates"][0]), [tr(h) for h in g["coordinates"][1:]])
    return MultiPolygon([Polygon(tr(p[0]), [tr(h) for h in p[1:]]) for p in g["coordinates"]])

# ── 법정동(topojson)과 편입 해: 본 지도처럼 1914년부터 시역은 편입 해가 그 해 이하인 동을 합친 것 ──
topo = J("emd_topo.json")
sx, sy = topo["transform"]["scale"]; tx, ty = topo["transform"]["translate"]
arcs = []
for a in topo["arcs"]:
    x = y = 0; pts = []
    for dx, dy in a:
        x += dx; y += dy
        pts.append((x * sx + tx, y * sy + ty))
    arcs.append(pts)
arc = lambda i: arcs[i] if i >= 0 else arcs[~i][::-1]
def ring(idx):
    pts = []
    for i in idx:
        a = arc(i); pts.extend(a if not pts else a[1:])
    return pts
years = J("years.json")
GU = {"11110":"종로구","11140":"중구","11170":"용산구","11200":"성동구","11215":"광진구","11230":"동대문구","11260":"중랑구",
"11290":"성북구","11305":"강북구","11320":"도봉구","11350":"노원구","11380":"은평구","11410":"서대문구","11440":"마포구",
"11470":"양천구","11500":"강서구","11530":"구로구","11545":"금천구","11560":"영등포구","11590":"동작구","11620":"관악구",
"11650":"서초구","11680":"강남구","11710":"송파구","11740":"강동구"}
dongs = []
for g in topo["objects"]["seoul_neighborhoods_geo"]["geometries"]:
    p = g["properties"]
    rec = years.get(f'{GU[p["gu"]]}/{p["nm"]}')
    y = int(rec["y"]) if rec else 1963
    arcs_list = [g["arcs"][0]] if g["type"] == "Polygon" else [pg[0] for pg in g["arcs"]]
    dongs.append((y, unary_union([Polygon([xy(*c) for c in ring(r)]).buffer(0) for r in arcs_list])))

ERAS = [1914, 1936, 1949, 1963, 1973, 1995]
eras = [{"year": 1899, "rings": rings_of(to_km_geom(J("hanseong1910.json")["outline"]))}]   # 1899–1913: HGIS 1910년 한성부
for yr in ERAS:
    u = unary_union([g.buffer(0.02) for y, g in dongs if y <= yr]).buffer(-0.02)
    eras.append({"year": yr, "rings": rings_of(u)})
seoul_now = unary_union([g.buffer(0.02) for y, g in dongs]).buffer(-0.02)

# ── 바닥: 한강 수면과 이름 있는 하천 ──
w = J("water.json")
water = rings_of(to_km_geom(w["area"]), tol=0.03, min_area=0.02)
rivers = [line_pts(l["geom"]["coordinates"] if l["geom"]["type"] == "LineString" else max(l["geom"]["coordinates"], key=len), 0.04)
          for l in w["lines"]]

# ── 노선: 구간마다 개통(o)·폐지(c, 남아 있으면 없음) ──
TR = J("tram.json")
tram = [{"o": int(l["open"]), "c": int(l["close"]), "k": "kido" if l["op"] == "기동차" else "tram",
         "n": f'{l["line"]} {l["name"]}', "p": line_pts(l["coords"])} for l in TR["lines"]]
R = J("rail.json")
rail = []
for s in R["segs"]:
    if "p" in s:
        p = s["p"] if isinstance(s["p"], list) else json.loads(s["p"])
    else:   # 옛 폐선: 본 지도처럼 역 사이 직선
        a, b = R["stations"][int(s["a"])], R["stations"][int(s["b"])]
        p = [[a["lng"], a["lat"]], [b["lng"], b["lat"]]]
    cl = s["close"]
    rail.append({"o": int(s["open"]), "c": int(cl) if cl not in (None, "None", "") else None, "n": s["line"], "p": line_pts(p)})
M = J("metro.json")
metro = []
for L in M["lines"]:
    for e in L["edges"]:
        if "p" in e:
            p = e["p"] if isinstance(e["p"], list) else json.loads(e["p"])
        else:
            a, b = M["stations"][int(e["a"])], M["stations"][int(e["b"])]
            p = [[a["lng"], a["lat"]], [b["lng"], b["lat"]]]
        metro.append({"o": int(e["open"]), "n": L["name"], "col": L["color"], "p": line_pts(p)})

# ── 사건: 본 지도 연표와 같은 글 ──
def short(lbl, y):
    m = re.match(r'^(\d{4}(?:\.\d{1,2}){0,2})', lbl or "")
    return m.group(1) if m else str(y)
ev, seen = [], {}
for l in TR["lines"]:
    kind = "kido" if l["op"] == "기동차" else "tram"
    key = (l["line"], l["openLabel"])
    conf = None if l["conf"] in ("확인",) else l["conf"]
    if key in seen:
        seen[key]["text"] = seen[key]["text"].replace(" 개통", "") + " · " + l["name"] + " 개통"; continue
    e = {"year": int(l["open"]), "date": short(l["openLabel"], l["open"]), "kind": kind, "text": f'{l["line"]} {l["name"]} 개통', "conf": conf}
    seen[key] = e; ev.append(e)
closes = {}
for l in TR["lines"]:
    if int(l["close"]) == 1968: continue
    closes.setdefault((int(l["close"]), l["op"]), []).append(l)
for (y, op), ls in sorted(closes.items()):
    names = []
    for l in ls:
        if l["line"] not in names: names.append(l["line"])
    kind = "kido" if op == "기동차" else "tram"
    if y == 1904: txt, conf = f'{", ".join(names)} 폐지', "연도 추정"
    elif y == 1950: txt, conf = f'{", ".join(names)} 폐선(6·25 이후, 시기 미상)', "시기 미확인"
    elif y == 1966 and op == "기동차": txt, conf = "경성궤도 기동차(뚝섬선·광장리선) 운행 종료", None
    elif y == 1966: txt, conf = f'{", ".join(names)} 운행 중단(세종로 지하도 공사 뒤 재개 안 함)', None
    else: txt, conf = f'{", ".join(names)} 폐지', None
    ev.append({"year": y, "date": str(y), "kind": kind, "text": txt, "conf": conf})
ev.append({"year": 1968, "date": "1968.11.30", "kind": "tram", "text": "서울 전차 전 노선 운행 정지"})
for f in ("rail_events.json", "metro_events.json"):
    for e in J(f): ev.append({k: e[k] for k in ("year", "date", "kind", "text", "conf", "color") if e.get(k) is not None})
for e in J("events_extra.json"):
    if e["kind"] == "area": ev.append({k: e[k] for k in ("year", "date", "kind", "text", "conf") if e.get(k) is not None})
# r: 화면에서 고를 때의 순서(작을수록 먼저). 역 하나 신설은 4로 내려 영상에서는 뺀다
RANK = {"area": 0, "tram": 1, "kido": 1, "rail": 2, "metro": 3}
for e in ev:
    e["r"] = RANK[e["kind"]] + (1 if e["kind"] == "metro" and re.search(r"역 (신설|개업)|역 추가", e["text"]) else 0)
ev = [{k: v for k, v in e.items() if v is not None} for e in ev]
ev.sort(key=lambda e: (e["year"], e["r"], e["date"]))

out = {"proj": {"lng0": LNG0, "lat0": LAT0, "kx": KX, "ky": KY},
       "seoul": rings_of(seoul_now), "water": water, "rivers": [r for r in rivers if r],
       "eras": eras, "tram": tram, "rail": rail, "metro": metro, "events": ev}
OUT.mkdir(exist_ok=True)
(OUT / "stc_data.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

# ── 페이지: 틀에 본 지도 버전을 넣음 ──
m = re.search(r'data\["version"\]\s*=\s*\{"v":\s*"([^"]+)"', (ROOT / "src" / "build.py").read_text(encoding="utf-8"))
ver = m.group(1) if m else "?"
html = (ROOT / "src" / "cube_template.html").read_text(encoding="utf-8").replace("__SLM_V__", ver)
(OUT / "index.html").write_text(html, encoding="utf-8")
print(f"cube: 본 지도 v{ver} 자료 · 전차 {len(tram)} · 철도 {len(rail)} · 지하철 {len(metro)} 구간 · 사건 {len(ev)} · "
      f"stc_data.json {(OUT / 'stc_data.json').stat().st_size:,} B")
