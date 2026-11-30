"""행정동 경계(1975–2026): vuski/admdongkor의 연도별 읍면동 경계에서 서울을 뽑아 data/admdong.json을 만든다.

쓰기: python3 -I src/admdong.py <admdongkor 저장소 폴더> [--pct 5%]
  - admdongkor는 GitHub에서 받는다(작업 공간에서 됨). 필요한 파일만 꺼내면 된다:
      git clone --filter=blob:none --no-checkout --depth 1 https://github.com/vuski/admdongkor
      git checkout HEAD -- dist/data/timeline_v3_emd.parquet dist/data/manifest.json parquet/emd_<판>.parquet …
    (`git ls-tree -l`처럼 크기를 묻는 명령은 모든 파일을 받아 버리니 쓰지 않는다)
  - 단순화는 mapshaper(npm)로 한다: cd $SLM_VENDOR && npm i mapshaper@0.6
  - 파이썬은 pyarrow·shapely·pyproj가 필요하다.

지도 해 Y에는 Y년 12월 31일까지 바뀐 것이 반영된 가장 늦은 판을 쓴다. admdongkor 판은 1975·1980·1985·1990·1995년 말과
2000년부터 해마다(2012년 뒤로는 바뀔 때마다) 있다. 그래서 1976–1979년 등 다섯 해 사이의 해는 앞 판(예: 1975년 말)을 쓰고
`exact`를 false로 적는다(지도에서는 점선과 범례 안내).

도형 하나(shape_id)는 여러 판에 그대로 이어 쓰인다. 같은 디지타이징(판 묶음) 안에서는 이웃 동과 경계를 같이 쓰므로
판 묶음마다 따로 단순화한 뒤 한 TopoJSON으로 합친다. 판 묶음이 다른 도형끼리는 같은 해에 섞어 쓰지 않는다
(섞으면 2000년대 해마다 2㎢ 안팎이 겹치거나 빔, 2026-11-28 재 봄).
"""
import json, os, subprocess, sys, tempfile
import pyarrow.parquet as pq
from shapely import wkb
from shapely.geometry import mapping
from shapely.ops import transform
from pyproj import Transformer
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import DATA, WORK

base = sys.argv[1]
pct = sys.argv[sys.argv.index("--pct") + 1] if "--pct" in sys.argv else "5%"
MS = os.path.join(os.environ.get("SLM_VENDOR", "/home/claude/vendor"), "node_modules/.bin/mapshaper")
Y0, Y1 = 1975, 2026

tl = pq.read_table(os.path.join(base, "dist/data/timeline_v3_emd.parquet")).to_pylist()
seoul = [r for r in tl if r["sidocd"] == "11"]
vers = sorted({r["version_key"] for r in seoul})
pick = {}
for Y in range(Y0, Y1 + 1):
    c = [v for v in vers if v <= f"{Y}1231"]
    pick[Y] = c[-1]
used = sorted(set(pick.values()))
rows = {v: sorted((r for r in seoul if r["version_key"] == v), key=lambda r: r["element_id"]) for v in used}

def family(v):   # 디지타이징이 같은 판 묶음(판마다 새 모양 수로 가름: 2012-12·2016-02에 거의 다 새로 그려짐)
    y = int(v[:4])
    if y < 2000: return v[:4]
    if v < "20121210": return "2000"
    if v < "20160201": return "2012"
    return "2016"

first = {}
for v in used:
    for r in rows[v]:
        first.setdefault(r["shape_id"], (v, r))
sids = sorted(first)
gi = {s: i for i, s in enumerate(sids)}
tr = Transformer.from_crs(5179, 4326, always_xy=True).transform
geo = {}
need = {}
for s, (v, r) in first.items():
    need.setdefault(v, {})[r["element_id"]] = s
for v, els in need.items():
    for r in pq.read_table(os.path.join(base, f"parquet/emd_{v}.parquet"), columns=["emdcd", "geom"]).to_pylist():
        if r["emdcd"] in els:
            geo[els[r["emdcd"]]] = transform(tr, wkb.loads(r["geom"]))
assert len(geo) == len(sids), "도형을 못 찾은 모양이 있음"

tmp = tempfile.mkdtemp(dir=WORK if os.path.isdir(WORK) else None)
fams = {}
for s in sids:
    fams.setdefault(family(first[s][0]), []).append(s)
outs = []
for f, ss in sorted(fams.items()):
    src, dst = os.path.join(tmp, f"fam_{f}.geojson"), os.path.join(tmp, f"s_fam_{f}.geojson")
    json.dump({"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {"i": gi[s]}, "geometry": mapping(geo[s])} for s in ss]}, open(src, "w"))
    subprocess.run([MS, "-i", src, "-simplify", pct, "keep-shapes", "-o", dst], check=True, capture_output=True)
    outs.append(dst)
topo_f = os.path.join(tmp, "adm.topo.json")
subprocess.run([MS, "-i", *outs, "combine-files", "-merge-layers", "force", "name=adm", "-sort", "i",
                "-o", "format=topojson", "quantization=40000", topo_f], check=True, capture_output=True)
topo = json.load(open(topo_f))
g = topo["objects"]["adm"]["geometries"]
assert [x["properties"]["i"] for x in g] == list(range(len(sids))), "TopoJSON 도형 차례가 어긋남"
for x in g: x.pop("properties")

props = [[first[s][1]["element_id"], first[s][1]["name"], first[s][1]["sggcd"]] for s in sids]
vlist = []
ren = {}
for k, v in enumerate(used):
    vlist.append({"v": v, "g": [gi[r["shape_id"]] for r in rows[v]], "n": len(rows[v])})
    for r in rows[v]:   # 모양은 그대로인데 이름·코드가 바뀐 판
        p = props[gi[r["shape_id"]]]
        if r["name"] != p[1] or r["element_id"] != p[0]:
            ren.setdefault(str(k), {})[str(gi[r["shape_id"]])] = [r["element_id"], r["name"]]
man = json.load(open(os.path.join(base, "dist/data/manifest.json")))
exact = {Y: (Y >= 2000 or Y % 5 == 0) for Y in pick}
out = {"from": Y0, "to": Y1, "asof": man["data_version"],
       "src": "vuski/admdongkor(통계청 SGIS 행정동 경계를 가공, CC BY 4.0, 원자료 공공누리 제1유형)",
       "url": "https://github.com/vuski/admdongkor",
       "topo": topo, "props": props, "vers": vlist, "ren": ren,
       "pick": {str(Y): used.index(v) for Y, v in pick.items()},
       "approx": [Y for Y, e in exact.items() if not e]}
json.dump(out, open(os.path.join(DATA, "admdong.json"), "w"), ensure_ascii=False, separators=(",", ":"))
print("판", len(used), "도형", len(sids), "판 묶음", {f: len(ss) for f, ss in sorted(fams.items())}, "이름 바뀐 판", len(ren))
print("admdong.json", os.path.getsize(os.path.join(DATA, "admdong.json")), "바이트")
