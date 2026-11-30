"""동별 인구·가구 5년 변화(인구총조사, 1975–2025): data/population.json을 만든다.

쓰기: python3 -I src/population.py <admdongkor 저장소 폴더> [--kosis <KOSIS CSV 폴더>] [--th 0.1]
  - 먼저 src/admdong.py로 data/admdong.json(행정동 경계)을 만들어 두어야 한다. 채움은 그 파일의 도형 번호를 쓴다.
  - KOSIS CSV 네 개(기본 폴더 RAW/kosis). 통계표마다 '조회설정'에서 고른 것:
      DT_1IN0001_11 서울특별시 총조사인구 총괄(읍면동/성/연령별): 항목 인구, 연령 계, 지역 전체, 1975–2010
      DT_1GA0501 2005 인구주택총조사 가구(동읍면): 총가구 등, 서울 동 전체
      DT_1JC1001 2010 인구주택총조사 가구(읍면동): 총가구_가구 등, 서울 동 전체
      DT_1IN1502 인구, 가구 및 주택 – 읍면동(연도 끝자리 0, 5): 총인구·가구_계 등, 서울 동 전체, 2015–2025
    받는 법은 프로젝트 문서 「자료 받기 메모」의 KOSIS 줄.

하는 일
1. 표 읽기: 동은 (조사 해, 구 이름, 고친 동 이름)으로 묶는다. 같은 동도 표마다 코드나 적는 법이 다를 때가 있다
   ('(하)왕십리2동', '1104071_2010'처럼 꼬리가 붙은 코드, '11250A3'처럼 영문이 섞인 코드). 파일은 시 → 구 → 그 구의 동
   차례라서 바로 앞 구 이름을 동에 붙인다.
2. 판에 붙이기: 조사 해마다 admdong.json의 판 가운데 11월 1일 무렵 판과 그해 연말 판을 놓고, 코드·이름이 더 많이 맞는 판을
   쓴다. 인구와 가구는 따로 맞춘다(2010년은 인구 표가 관악구 옛 동 이름, 가구 표가 새 이름을 쓴다).
   맞추는 차례: 코드+이름 → 같은 구 안 이름 → 서울에 하나뿐인 이름 → 코드만(이름이 바뀐 동) → 판 이름이 잘린 것.
   1995년부터는 구 안에 값 없는 동이 하나뿐이면 구 합계에서 나머지 동을 뺀 값을 넣는다(2005년 잠실2동 인구 15명).
3. 5년 변화: 앞 조사 판의 동 a와 뒤 조사 판의 동 b가 같은 모양이면 잇고, 모양이 다르면 겹친 넓이가 a나 b 넓이의
   th(기본 10%) 이상일 때 잇는다. 이어진 동끼리 한 묶음(공통 구역)으로 앞뒤 값을 더해 비교한다.
   앞 판에 값이 없는 동(1975년 말 판의 면목6동·잠실2동·잠실3동 — 조사 뒤 연말까지 생긴 동)은 같은 구 안에서
   이름 줄기가 같고 맞닿은 동과 묶는다. th 10%는 1%·3%·5%·20%·30%와 견줘 골랐다(2026-11-30): 5% 아래는 판 묶음이 다른
   디지타이징 차이로 2015→2020년에 60개 동이 한 묶음이 되고, 20% 위는 넓이 20% 안팎이 오간 동을 놓친다.
   겹친 넓이는 물(water.json의 물 면)을 뺀 땅에서 잰다(강 위 경계만 바뀐 동이 강 건너 동과 묶이지 않게).
"""
import csv, glob, json, os, re, sys
from collections import Counter
import numpy as np
import pyarrow.parquet as pq
from shapely import wkb, transform as stransform
from shapely.geometry import shape
from shapely.ops import unary_union
from shapely.strtree import STRtree
from pyproj import Transformer
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import DATA, RAW

base = sys.argv[1]
KOSIS = sys.argv[sys.argv.index("--kosis") + 1] if "--kosis" in sys.argv else os.path.join(RAW, "kosis")
TH = float(sys.argv[sys.argv.index("--th") + 1]) if "--th" in sys.argv else 0.1
EDGES = [1 / 1.5, 1 / 1.2, 1 / 1.05, 1.05, 1.2, 1.5]   # 늘어남·줄어듦을 같은 배수로: ×1.5 ↔ ×1/1.5(−33%)

def norm(nm):
    nm = re.sub(r"\(.*?\)", "", nm).replace(" ", "")
    nm = re.sub(r"[._,ㆍ]", "·", nm)
    return re.sub(r"제(\d)", r"\1", nm)

# ---------- 1. KOSIS 표 읽기 ----------
LV = {2: "sido", 5: "gu", 7: "dong", 8: "dong"}
def rows(pat):
    f = glob.glob(os.path.join(KOSIS, pat))
    assert len(f) == 1, (pat, f)
    with open(f[0], encoding="cp949", newline="") as fh:
        r = csv.reader(fh)
        next(r)
        for row in r:
            if row and row[0][:2].isdigit() and len(row[0].split("_")[0]) in LV:   # 머리줄·각주를 거름
                yield row
K, idx, curgu = {}, {}, [None]
def put(y, code, nm, **kv):
    code = code.split("_")[0]
    lv = LV[len(code)]
    k = (y, curgu[0], norm(nm)) if lv == "dong" else (y, code)
    if k not in idx:
        rec = {"cd": code, "nm": nm, "lv": lv, "cds": []}
        if lv == "dong": rec["gu"] = curgu[0]
        K.setdefault(y, []).append(rec); idx[k] = rec
    rec = idx[k]
    for a, v in kv.items():
        if v is not None:
            assert a not in rec or rec[a] == v, (k, a, rec[a], v)
            rec[a] = v
    if code not in rec["cds"]: rec["cds"].append(code)
def num(s):
    s = s.strip()
    return None if s in ("", "-", "X", "...") else int(s.replace(",", ""))
def walk(pat, ycol, f):
    for r in rows(pat):
        if len(r[0].split("_")[0]) == 5: curgu[0] = r[1]
        f(int(r[ycol].replace("년", "").strip()), r)
walk("101_DT_1IN0001_11_*.csv", 4, lambda y, r: put(y, r[0], r[1], pop=num(r[5])) if r[3] == "계" else None)
walk("101_DT_1GA0501_*.csv", 2, lambda y, r: put(y, r[0], r[1], hh=num(r[3])))
walk("101_DT_1JC1001_*.csv", 2, lambda y, r: put(y, r[0], r[1], hh=num(r[3])))
walk("101_DT_1IN1502_*.csv", 2, lambda y, r: put(y, r[0], r[1], pop=num(r[3]), hh=num(r[5])) if y % 5 == 0 else None)

# ---------- 2. 행정동 판에 붙이기 ----------
adm = json.load(open(os.path.join(DATA, "admdong.json")))
tl = [r for r in pq.read_table(os.path.join(base, "dist/data/timeline_v3_emd.parquet")).to_pylist() if r["sidocd"] == "11"]
bykey = {(r["version_key"], r["element_id"]): r for r in tl}
def vrows(k):
    v, ren = adm["vers"][k]["v"], adm["ren"].get(str(k), {})
    res = []
    for g in adm["vers"][k]["g"]:
        el = ren[str(g)][0] if str(g) in ren else adm["props"][g][0]
        r = bykey[(v, el)]
        res.append({"gi": g, "el": el, "sid": r["shape_id"], "e7": r["emd7"], "e8": r["emd8"], "nm": r["name"], "n": norm(r["name"]), "gu": r["sggnm"]})
    return v, res
def match(C, k, attr):
    v, V = vrows(k)
    dong = [d for d in K[C] if d["lv"] == "dong" and attr in d]
    left, got, how, todo = list(range(len(V))), {}, {}, list(range(len(dong)))
    def run(test, tag):
        for i in list(todo):
            c = [j for j in left if test(dong[i], V[j])]
            if len(c) == 1:
                got[i] = c[0]; how[i] = tag; left.remove(c[0]); todo.remove(i)
    codes = lambda d, r: bool(set(d["cds"]) & ({r["e7"], r["e8"]} - {None}))
    run(lambda d, r: codes(d, r) and norm(d["nm"]) == r["n"], "코드+이름")
    run(lambda d, r: norm(d["nm"]) == r["n"] and d["gu"] == r["gu"], "구+이름")
    run(lambda d, r: norm(d["nm"]) == r["n"], "이름")
    run(lambda d, r: codes(d, r), "코드만")
    run(lambda d, r: d["gu"] == r["gu"] and (norm(d["nm"]).startswith(r["n"]) or r["n"].startswith(norm(d["nm"]))), "앞부분 이름")
    dup = [i for i in list(todo) if any(norm(dong[o]["nm"]) == norm(dong[i]["nm"]) and dong[o][attr] == dong[i][attr] for o in got)]
    for i in dup: todo.remove(i)
    return V, dong, got, how, todo, left, dup
M = {}
for C in sorted(K):
    attrs = [a for a in ("pop", "hh") if any(a in d for d in K[C] if d["lv"] == "dong")]
    cand = sorted({max(k for k, x in enumerate(adm["vers"]) if x["v"] <= f"{C}{e}") for e in ("1101", "1231") if any(x["v"] <= f"{C}{e}" for x in adm["vers"])})
    best = None
    for k in cand:
        ms = {a: match(C, k, a) for a in attrs}
        score = sum(len(m[4]) + len(m[5]) for m in ms.values())
        if best is None or score < best[0]: best = (score, k, ms)
    _, k, ms = best
    print(f"{C}: 판 {adm['vers'][k]['v']} (후보 {[adm['vers'][c]['v'] for c in cand]})")
    gus = {d["nm"]: d for d in K[C] if d["lv"] == "gu"}
    city = [d for d in K[C] if d["lv"] == "sido"][0]
    M[C] = {"k": k, "vals": {}, "filled": []}
    for a, (V, dong, got, how, todo, left, dup) in ms.items():
        vals = {V[j]["gi"]: dong[i][a] for i, j in got.items()}
        if C >= 1995:
            for g, gv in gus.items():
                inside = [j for j in range(len(V)) if V[j]["gu"] == g]
                miss = [j for j in inside if V[j]["gi"] not in vals]
                if a in gv and len(miss) == 1:
                    rest = gv[a] - sum(vals[V[j]["gi"]] for j in inside if V[j]["gi"] in vals)
                    if rest >= 0:
                        vals[V[miss[0]]["gi"]] = rest; M[C]["filled"].append([a, V[miss[0]]["nm"], rest])
        renamed = [f"{dong[i]['nm']}→{V[got[i]]['nm']}" for i, t in how.items() if t in ("코드만", "앞부분 이름") and norm(dong[i]["nm"]) != V[got[i]]["n"]]
        nod = [V[j]["nm"] for j in range(len(V)) if V[j]["gi"] not in vals]
        tot = sum(vals.values())
        print(f"  [{a}] 표 동 {len(dong)} 판 동 {len(V)} 붙음 {len(got)} {dict(Counter(how.values()))} 겹친 줄 {len(dup)} 못 붙음 {[dong[i]['nm'] for i in todo]}"
              f" 값 없음 {nod} 합 {tot} / 서울 {city[a]} ({(tot - city[a]) / city[a]:+.3%})" + (f"\n    이름 다름: {renamed}" if renamed else ""))
        M[C]["vals"][a] = vals
    if M[C]["filled"]: print("  구 합계에서 채움:", M[C]["filled"])

# ---------- 3. 5년 변화(공통 구역) ----------
need = {}
for C in M:
    v, V = vrows(M[C]["k"])
    for r in V: need.setdefault(r["gi"], (v, r["el"]))
G = {}
for v in sorted({x[0] for x in need.values()}):
    els = {el: gi for gi, (vv, el) in need.items() if vv == v}
    for r in pq.read_table(os.path.join(base, f"parquet/emd_{v}.parquet"), columns=["emdcd", "geom"]).to_pylist():
        if r["emdcd"] in els and els[r["emdcd"]] not in G:
            G[els[r["emdcd"]]] = wkb.loads(r["geom"]).buffer(0)   # EPSG:5179(m)라 넓이를 바로 잰다
assert len(G) == len(need), "도형을 못 찾은 동이 있음"
# 겹친 넓이는 물(한강 등)을 뺀 땅에서만 잰다. 강 위 경계가 바뀐 동(2020년대 한강 구간)이 사람이 사는 땅과 상관없이
# 묶이지 않게 하려는 것. 물 면은 지도의 water.json(OSM 2026, 지금 물길)
_tr = Transformer.from_crs(4326, 5179, always_xy=True).transform
def _xy(a):
    x, y = _tr(a[:, 0], a[:, 1]); return np.column_stack([x, y])
WATER = stransform(shape(json.load(open(os.path.join(DATA, "water.json")))["area"]), _xy).buffer(0)
WATER = unary_union([WATER])
G = {g: geom.difference(WATER) for g, geom in G.items()}
def gname(gi, k):
    r = adm["ren"].get(str(k), {}).get(str(gi)); return r[1] if r else adm["props"][gi][1]
stem = lambda n: re.sub(r"[\d·]+(가)?동$|동$", "", n)
Cs = sorted(M)
out = []
for A, B in zip(Cs, Cs[1:]):
    ka, kb = M[A]["k"], M[B]["k"]
    ga, gb = adm["vers"][ka]["g"], adm["vers"][kb]["g"]
    par = {}
    def f(x):
        par.setdefault(x, x)
        while par[x] != x: par[x] = par[par[x]]; x = par[x]
        return x
    def u(x, y): par[f(x)] = f(y)
    for a in ga: f(("a", a))
    for b in gb: f(("b", b))
    tree, weak = STRtree([G[b] for b in gb]), {}
    for a in ga:
        if a in gb: u(("a", a), ("b", a)); continue
        for j in tree.query(G[a]):
            b = gb[j]; it = G[a].intersection(G[b]).area
            if it >= TH * G[a].area or it >= TH * G[b].area: u(("a", a), ("b", b))
            elif it > 0: weak[b] = max(weak.get(b, 0), it / G[b].area)
    va = M[A]["vals"]["pop"]
    for a in ga:   # 앞 판에 인구 값이 없는 동 → 이름 줄기가 같은 이웃 동과 묶음
        if a in va: continue
        nb = [o for o in ga if o != a and o in va and adm["props"][o][2] == adm["props"][a][2] and stem(gname(o, ka)) == stem(gname(a, ka)) and G[a].distance(G[o]) < 1]
        assert nb, ("이웃을 못 찾음", A, gname(a, ka))
        for o in nb: u(("a", a), ("a", o))
        print(f"  {A}년 판에 값 없는 {gname(a, ka)} → {[gname(o, ka) for o in nb]}와 묶음")
    comps = {}
    for x in list(par): comps.setdefault(f(x), []).append(x)
    comps = sorted(([sorted(g for s, g in c if s == "a"), sorted(g for s, g in c if s == "b")] for c in comps.values()), key=lambda c: c[1][:1])
    assert all(c[1] for c in comps), "뒤 판에 없는 앞 동이 있음(서울 경계가 바뀐 곳?)"
    def pair(attr):
        a_, b_ = M[A]["vals"].get(attr), M[B]["vals"].get(attr)
        if not a_ or not b_: return None
        res = []
        for aa, bb in comps:
            sa = sum(a_[g] for g in aa if g in a_)
            okA = aa and all(g in a_ or attr == "pop" for g in aa)
            res.append([sa if okA else None, sum(b_[g] for g in bb)])
        return res
    p, h = pair("pop"), pair("hh")
    one = sum(1 for aa, bb in comps if len(aa) == 1 and len(bb) == 1)
    tp = sum(x[1] for x in p) / sum(x[0] for x in p) - 1
    th_ = (sum(x[1] for x in h) / sum(x[0] for x in h) - 1) if h else None
    big = sorted(((len(aa), len(bb)) for aa, bb in comps), key=lambda t: -(t[0] + t[1]))[:3]
    print(f"{A}→{B}: 묶음 {len(comps)}(하나씩 {one}, 큰 것 {big}) 잇지 않은 겹침 최대 {max(weak.values(), default=0):.1%} · 서울 인구 {tp:+.2%}" + (f" 가구 {th_:+.2%}" if h else ""))
    # c: 뒤 조사 판의 도형 번호(면을 그림), ca: 앞 조사 판의 도형 번호(정보창에 앞 조사 때 동 이름을 적음)
    out.append({"a": A, "b": B, "k": kb, "ka": ka, "c": [bb for aa, bb in comps], "ca": [aa for aa, bb in comps], "p": p, "h": h})
res = {"from": Cs[1], "hhFrom": next(o["b"] for o in out if o["h"]), "edges": [round(e, 4) for e in EDGES], "th": TH,
       "src": "통계청 인구총조사(KOSIS 국가통계포털)", "url": "https://kosis.kr", "got": "2026.11.28·30", "iv": out,
       "filled": {str(C): M[C]["filled"] for C in M if M[C]["filled"]}}
fn = os.path.join(DATA, "population.json")
json.dump(res, open(fn, "w"), ensure_ascii=False, separators=(",", ":"))
print("→", fn, os.path.getsize(fn), "바이트")
