"""노선도 그림에서 이웃 역 사이 선로 모양 뽑기 → metro-paths.json (노선도 길찾기 선, 2026-12-20).

노선도 길찾기 선을 역 점끼리 직선으로 이으면 그림의 굽은 선로와 어긋나 보여서,
metro-lines.json의 이웃 역(둘 다 x·y가 있는 역)마다 그림에서 그 노선 색 픽셀을 따라가는 길을 찾는다.
  - 노선 색: 그 노선만 지나는 역 둘레 고리(반지름 8~14px)의 진한 색 중 가장 많은 색
  - 길: 원본 metroimg.png(16000px)를 4000px로 줄인 그림에서 A* (노선 색 칸 = 1 + 선 가장자리일수록 조금 더,
    역 표시 둘레 = 1, 그 밖 = 25 — 다른 노선과 엇갈리는 곳은 지나가고 돌아가지는 않게)
  - 노선 색이 아닌 칸을 많이 지난 길(직선보다 나을 게 없는 길)은 빼고 알려 준다 → 앱은 그 구간만 직선
결과 좌표는 metroimg.webp(2000px) 픽셀, 픽셀 계단을 펴고(앞뒤 7점 평균) 점을 줄여(RDP 0.25px) 저장한다.
그림이나 metro-lines.json이 바뀌면 `python tools/make_metro_paths.py` (몇 분 걸림).
"""
import json, sys, os, math, heapq
from collections import Counter
import numpy as np
from PIL import Image

ROOT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
Image.MAX_IMAGE_PIXELS = None
K = 2                       # 2000px → 4000px 작업 그림 배율
SRC = ROOT + "/metroimg.png"
st = json.load(open(ROOT + "/stations.json", encoding="utf-8"))
lines = json.load(open(ROOT + "/metro-lines.json", encoding="utf-8"))["lines"]

print("그림 읽는 중…", flush=True)
im = Image.open(SRC).convert("RGB")
if im.size[0] != 2000 * K:
    im = im.resize((2000 * K, 2000 * K), Image.LANCZOS)
A = np.asarray(im).astype(np.int16)
H, W, _ = A.shape
sat = A.max(axis=2) - A.min(axis=2)


def on_map(k):
    s = st.get(k)
    return s and s.get("x") is not None and s.get("y") is not None


# ---------- 노선 색 ----------
def ring_colors(x, y, r0=8, r1=14):
    cx, cy = x * K, y * K
    out = []
    for dy in range(-r1 * K, r1 * K + 1):
        for dx in range(-r1 * K, r1 * K + 1):
            d = math.hypot(dx, dy) / K
            if d < r0 or d > r1:
                continue
            px, py = int(cx + dx), int(cy + dy)
            if 0 <= px < W and 0 <= py < H and sat[py, px] > 35:   # 공항철도처럼 옅은 하늘색도 (회색 바탕·격자는 0 근처)
                c = A[py, px]
                out.append((int(c[0]) // 12, int(c[1]) // 12, int(c[2]) // 12))
    return out


# 역마다 둘레 고리에 든 진한 색(양자화) 개수
ring = {}
for k, s in st.items():
    if on_map(k):
        c = Counter(ring_colors(s["x"], s["y"]))
        ring[k] = {q for q, n in c.items() if n >= 12}
# 노선 색 = 그 노선 역 고리에는 자주 있고 다른 역 고리에는 드문 색 (많이 지나는 이웃 노선 색에 끌려가지 않게)
line_color = {}
for ln in lines:
    mine = [k for k in ring if ln in st[k]["lines"]]
    other = [k for k in ring if ln not in st[k]["lines"]]
    if not mine:
        print("  색을 못 찾음:", ln)
        continue
    cin, cout = Counter(), Counter()
    for k in mine: cin.update(ring[k])
    for k in other: cout.update(ring[k])
    best = max(cin, key=lambda q: cin[q] / len(mine) - cout[q] / max(1, len(other)))
    score = cin[best] / len(mine) - cout[best] / max(1, len(other))
    if score < 0.6:
        # 노선도 그림에 그려지지 않은 노선(서해선·GTX-A·신림선 등): 지도에 있는 역은 다른 노선 환승역뿐이라
        # 색이 그 노선에 끌려간다 → 뽑지 않음 (앱은 직선)
        print(f"  {ln}: 건너뜀 (그림에 노선이 없어 보임, 점수 {score:.2f})", flush=True)
        continue
    line_color[ln] = tuple(v * 12 + 6 for v in best)
    print(f"  {ln}: rgb{line_color[ln]} (역 {len(mine)}곳 중 {cin[best]}곳, 점수 {score:.2f})", flush=True)


# ---------- 길 찾기 ----------
def erode(m):
    e = m.copy()
    e[1:, :] &= m[:-1, :]; e[:-1, :] &= m[1:, :]
    e[:, 1:] &= m[:, :-1]; e[:, :-1] &= m[:, 1:]
    return e


NEI = [(1, 0, 1.0), (-1, 0, 1.0), (0, 1, 1.0), (0, -1, 1.0),
       (1, 1, 1.4142), (1, -1, 1.4142), (-1, 1, 1.4142), (-1, -1, 1.4142)]
OFF = 25.0
END_R = 13 * K
MARGIN = 70 * K


def find_path(ln, a, b):
    col = np.array(line_color[ln], dtype=np.int16)
    ax, ay, bx, by = a["x"] * K, a["y"] * K, b["x"] * K, b["y"] * K
    x0 = int(max(0, min(ax, bx) - MARGIN)); x1 = int(min(W, max(ax, bx) + MARGIN + 1))
    y0 = int(max(0, min(ay, by) - MARGIN)); y1 = int(min(H, max(ay, by) + MARGIN + 1))
    sub = A[y0:y1, x0:x1]
    dist = np.sqrt(((sub.astype(np.int32) - col) ** 2).sum(axis=2))
    mask = dist < 70
    # 선 가운데를 따라가게: 가장자리에서 몇 칸 안쪽인지
    depth = np.zeros(mask.shape, np.int8)
    m = mask.copy()
    for i in range(6):
        depth += m
        m = erode(m)
    cost = np.where(mask, 1.0 + (6 - depth) * 0.35, OFF)
    yy, xx = np.mgrid[y0:y1, x0:x1]
    near = (np.hypot(xx - ax, yy - ay) < END_R) | (np.hypot(xx - bx, yy - by) < END_R)
    cost = np.where(near & ~mask, 1.6, cost)
    h, w = cost.shape
    cl = cost.ravel().tolist()
    sx, sy = int(round(ax - x0)), int(round(ay - y0))
    tx, ty = int(round(bx - x0)), int(round(by - y0))
    start, goal = sy * w + sx, ty * w + tx
    g = {start: 0.0}
    prev = {}
    pq = [(math.hypot(tx - sx, ty - sy), 0.0, start)]
    done = set()
    while pq:
        f, gc, u = heapq.heappop(pq)
        if u in done:
            continue
        if u == goal:
            break
        done.add(u)
        ux, uy = u % w, u // w
        for dx, dy, dl in NEI:
            vx, vy = ux + dx, uy + dy
            if vx < 0 or vy < 0 or vx >= w or vy >= h:
                continue
            v = vy * w + vx
            nc = gc + dl * (cl[u] + cl[v]) * 0.5
            if nc < g.get(v, 1e18):
                g[v] = nc
                prev[v] = u
                heapq.heappush(pq, (nc + math.hypot(tx - vx, ty - vy), nc, v))
    if goal not in prev and goal != start:
        return None, 1.0
    pts, u = [], goal
    off = 0
    while True:
        ux, uy = u % w, u // w
        if cl[u] >= OFF:
            off += 1
        pts.append(((ux + x0) / K, (uy + y0) / K))
        if u == start:
            break
        u = prev[u]
    pts.reverse()
    return pts, off / max(1, len(pts))


def smooth(pts, r):
    """픽셀 계단을 펴기: 앞뒤 r점 평균 (양 끝은 그대로, 끝 쪽은 창을 줄임)"""
    n = len(pts)
    out = []
    for i in range(n):
        k = min(r, i, n - 1 - i)
        xs = [pts[j][0] for j in range(i - k, i + k + 1)]
        ys = [pts[j][1] for j in range(i - k, i + k + 1)]
        out.append((sum(xs) / len(xs), sum(ys) / len(ys)))
    return out


def rdp(pts, eps):
    if len(pts) < 3:
        return pts
    (x1, y1), (x2, y2) = pts[0], pts[-1]
    L = math.hypot(x2 - x1, y2 - y1) or 1e-9
    best, bi = -1, 0
    for i in range(1, len(pts) - 1):
        x, y = pts[i]
        d = abs((x2 - x1) * (y1 - y) - (x1 - x) * (y2 - y1)) / L
        if d > best:
            best, bi = d, i
    if best <= eps:
        return [pts[0], pts[-1]]
    return rdp(pts[:bi + 1], eps)[:-1] + rdp(pts[bi:], eps)


out = {}
bad = []
total = 0
for ln, segs in lines.items():
    if ln not in line_color:
        continue
    for sg in segs:
        ks = [k for k in sg["stations"] if on_map(k)]
        pairs = list(zip(ks, ks[1:]))
        if sg.get("loop") and len(ks) > 2 and ks[0] != ks[-1]:
            pairs.append((ks[-1], ks[0]))
        for ka, kb in pairs:
            key = f"{ka}>{kb}"
            if key in out.get(ln, {}) or f"{kb}>{ka}" in out.get(ln, {}):
                continue
            total += 1
            pts, offr = find_path(ln, st[ka], st[kb])
            straight = math.hypot(st[ka]["x"] - st[kb]["x"], st[ka]["y"] - st[kb]["y"])
            if not pts or offr > 0.25:
                bad.append(f"{ln} {ka}-{kb} (선 밖 {offr:.0%}, 직선 {straight:.0f}px)")
                continue
            pts = rdp(smooth(pts, 7), 0.25)
            # 양 끝은 역 자리 그대로
            pts[0] = (st[ka]["x"], st[ka]["y"]); pts[-1] = (st[kb]["x"], st[kb]["y"])
            if len(pts) <= 2:
                continue   # 직선이면 저장 안 함 (앱이 직선으로)
            flat = []
            for x, y in pts:
                flat += [round(x, 1), round(y, 1)]
            out.setdefault(ln, {})[key] = flat
            if total % 50 == 0:
                print(f"  {total}구간…", flush=True)

saved = sum(len(v) for v in out.values())
print(f"구간 {total}개: 굽은 선 {saved}개 저장, 못 찾음 {len(bad)}개 (직선으로 그림)")
for b in bad:
    print("  ", b)
json.dump({"version": 1, "note": "tools/make_metro_paths.py가 만든 파일. 이웃 역 사이 선로 모양 [x,y,x,y…] (metroimg.webp 픽셀), 키 '앞역>뒷역'(반대 방향은 뒤집어 씀). 없는 구간은 직선.",
           "paths": out}, open(ROOT + "/metro-paths.json", "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print("metro-paths.json 저장")
sys.stdout.flush()
