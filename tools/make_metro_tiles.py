"""노선도 원본(16000×16000 PNG)을 확대용 조각으로 자른다.

    python tools/make_metro_tiles.py metroimg.png [버전]

- 노선도 좌표계는 2000×2000(MAP_SIZE). 원본은 그 8배여야 한다.
- 단계 z = 1, 2, 3 → 원본을 4000·8000·16000 크기로 줄인 판, 512px 조각(webp)으로 자른다.
  조각 한 장 = 지도 좌표 512 / 2^z 칸(256·128·64). 오른쪽·아래 끝 조각은 작다(16000 = 31×512 + 128).
- 결과: metro-tiles/<버전>/<z>/<y>_<x>.webp. 버전 = index.html의 METRO_TILE_VERSION과 같게.
  그림을 바꾸면 버전을 새로 만들고 예전 폴더는 지운다(서비스 워커가 조각을 버전 경로로 저장해서).
- 바탕 그림 metroimg.webp(2000)는 이 스크립트가 만들지 않는다.
"""
import os
import sys
import shutil
from PIL import Image

MAP_SIZE = 2000
TILE = 512
LEVELS = (1, 2, 3)
QUALITY = 82

def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    src = sys.argv[1]
    ver = sys.argv[2] if len(sys.argv) > 2 else "v1"
    root = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "metro-tiles", ver)
    Image.MAX_IMAGE_PIXELS = None
    im = Image.open(src).convert("RGB")
    full = MAP_SIZE * 2 ** max(LEVELS)
    if im.size != (full, full):
        sys.exit(f"원본 크기가 {full}×{full}이어야 합니다 (지금 {im.size})")
    if os.path.isdir(root):
        shutil.rmtree(root)
    total = 0
    for z in sorted(LEVELS, reverse=True):
        size = MAP_SIZE * 2 ** z
        lv = im if size == full else im.reduce(full // size)
        n = (size + TILE - 1) // TILE
        d = os.path.join(root, str(z))
        os.makedirs(d)
        for ty in range(n):
            for tx in range(n):
                box = (tx * TILE, ty * TILE, min(size, (tx + 1) * TILE), min(size, (ty + 1) * TILE))
                p = os.path.join(d, f"{ty}_{tx}.webp")
                lv.crop(box).save(p, "WEBP", quality=QUALITY, method=5)
                total += os.path.getsize(p)
        print(f"z{z}: {size}px, {n}×{n} 조각")
        if lv is not im:
            lv.close()
    print(f"합계 {total / 1e6:.1f} MB → {root}")

if __name__ == "__main__":
    main()
