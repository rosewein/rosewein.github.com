"""시공간 큐브 영상 렌더(1920×1080, 30fps, 소리 없음).

cube/index.html을 영상 화면(?film)으로 열어 window.__filmFrame(장면, 초)로 한 장씩 그리고,
JPEG를 ffmpeg에 바로 흘려 장면마다 mp4 하나를 만든 뒤 이어 붙인다(프레임 파일을 남기지 않음).
장면: intro 4초(제목) · play 약 51초(1899→2026, 1초 2.5년) · outro 7초(전체·끝 카드).

준비: pip install playwright && playwright install chromium, ffmpeg, 그리고 three.js를 로컬에 받아 둔다.
    npm install --prefix /tmp/cube three@0.160.0
    CUBE_THREE=/tmp/cube/node_modules/three python3 seoul-layer-map/src/cube_render.py 결과.mp4 [dark|light]
페이지는 three.js를 jsdelivr에서 받는데, 작업 공간처럼 바깥에 닿지 않는 곳을 위해 그 요청을 로컬 파일로 돌려 준다.
2026-12-04 첫 영상은 어두운 화면으로, 작업 공간(CPU 소프트웨어 렌더링)에서 한 장에 0.2초쯤 걸렸다.
"""
import asyncio, os, pathlib, subprocess, sys, tempfile, time
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parents[1]
SITE = ROOT / "cube"
THREE = pathlib.Path(os.environ.get("CUBE_THREE", "node_modules/three"))
FPS = 30
OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "cube.mp4").resolve()
THEME = sys.argv[2] if len(sys.argv) > 2 else "dark"
ENC = ["-c:v", "libx264", "-crf", "18", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-r", str(FPS)]

async def scene(pg, name, t0, t1, out, fade_in=0.0, fade_out=0.0):
    n = round((t1 - t0) * FPS); dur = n / FPS
    vf = ["format=yuv420p"]
    if fade_in: vf.append(f"fade=t=in:st=0:d={fade_in}")
    if fade_out: vf.append(f"fade=t=out:st={dur - fade_out:.3f}:d={fade_out}")
    tmp = out.with_suffix(".part.mp4")
    ff = subprocess.Popen(["ffmpeg", "-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", str(FPS), "-c:v", "mjpeg", "-i", "-",
                           "-vf", ",".join(vf), *ENC, str(tmp)], stdin=subprocess.PIPE)
    st = time.time()
    for i in range(n):
        await pg.evaluate(f"window.__filmFrame('{name}', {t0 + i / FPS})")
        ff.stdin.write(await pg.screenshot(type="jpeg", quality=92))
    ff.stdin.close()
    if ff.wait() != 0: raise SystemExit(f"ffmpeg 실패: {name}")
    tmp.replace(out)   # 끝까지 쓴 것만 제 이름으로
    print(f"{name} {t0}–{t1}s {n}장 {time.time() - st:.0f}초")

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
        ctx = await b.new_context(viewport={"width": 960, "height": 540}, device_scale_factor=2)
        pg = await ctx.new_page()
        pg.on("pageerror", lambda e: print("페이지 오류:", e))
        async def three(r): await r.fulfill(path=str(THREE / r.request.url.split("three@0.160.0/")[1]), content_type="application/javascript")
        async def site(r):
            name = r.request.url.split("cube.local/")[1].split("?")[0] or "index.html"
            await r.fulfill(path=str(SITE / name), content_type="text/html; charset=utf-8" if name.endswith(".html") else "application/json")
        await pg.route("https://cdn.jsdelivr.net/npm/three@0.160.0/**", three)
        await pg.route("http://cube.local/**", site)
        await pg.goto(f"http://cube.local/index.html?film&theme={THEME}")
        await pg.wait_for_function("window.__ready === true", timeout=30000)
        L = await pg.evaluate("window.__filmLen")
        with tempfile.TemporaryDirectory() as td:
            td = pathlib.Path(td); half = L["play"] / 2
            parts = [td / "s1.mp4", td / "s2.mp4", td / "s3.mp4", td / "s4.mp4"]
            await scene(pg, "intro", 0, L["intro"], parts[0], fade_in=0.6)
            await scene(pg, "play", 0, half, parts[1])
            await scene(pg, "play", half, L["play"], parts[2])
            await scene(pg, "outro", 0, L["outro"], parts[3], fade_out=1.2)
            (td / "list.txt").write_text("".join(f"file '{x}'\n" for x in parts))
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(td / "list.txt"),
                            "-c", "copy", "-movflags", "+faststart", str(OUT)], check=True)
        await b.close()
    print("영상:", OUT)

asyncio.run(main())
