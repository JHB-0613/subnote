"""sub note 위치 편집 서버.

앱 파일을 그대로 보여 주면서(python -m http.server와 같음), 위치 편집 모드(?posedit=1)에서
끌어 옮긴 시설·층 연결점 위치를 reference/ 아래 JSON 파일에 바로 저장한다.

    python tools/edit_server.py          # 포트 8080
    python tools/edit_server.py 8090     # 다른 포트 (AI 대화는 8080에서만 됨, launch.json "edit"은 8090)
    이 PC에서 http://localhost:포트/ 로 열면 편집 주소(?posedit=1&key=…)로 넘어간다

- 같은 Wi-Fi의 휴대폰에서도 열 수 있게 모든 네트워크 주소(0.0.0.0)에서 받는다.
  실행할 때마다 새 열쇠(key)를 만들어 주소에 붙여 보여 준다. 열쇠가 없거나 다르면 저장을 거절한다.
- 저장할 수 있는 것: reference/ 아래 .json 파일의 x·z·walkX·walkZ 숫자 값, 그리고 이미 name이 있는 항목의 name(시설 이름 글자).
  새 시설 등록(2026-12-11): facilities 목록 끝에 {type, name, x, z, walkX?, walkZ?, group?('매장'), desc?}를 덧붙인다.
  다른 파일·다른 값은 거절.
- 저장 전 값(from)이 파일의 지금 값과 다르면(다른 기기에서 먼저 고침) 거절한다 → 앱에서 다시 불러와서 고친다.
- 편집할 때만 켜 두고, 끝나면 Ctrl+C로 끈다 (켜 둔 동안 같은 네트워크에 앱 파일이 열려 있음).
"""

import http.server
import json
import math
import os
import secrets
import socket
import sys
from functools import partial

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EDITABLE_DIR = os.path.join(ROOT, "reference")
EDITABLE_KEYS = {"x", "z", "walkX", "walkZ"}   # 좌표 (숫자)
TEXT_KEYS = {"name"}                          # 시설 이름 (글자, 이미 name이 있는 항목만)
MAX_NAME = 60
MAX_TYPE = 20
MAX_DESC = 300
ADD_KEYS = {"type", "name", "x", "z", "walkX", "walkZ", "group", "desc"}   # 새 시설 항목에 넣을 수 있는 값
MAX_BODY = 1_000_000
MAX_ABS = 10_000          # 좌표 값 범위 (모델 좌표는 수백 m 안)
KEY = secrets.token_urlsafe(9)


def editable_path(rel):
    """앱이 보낸 상대 경로 → reference/ 아래 실제 .json 파일 경로. 아니면 None."""
    if not isinstance(rel, str) or not rel.endswith(".json") or "\\" in rel or rel.startswith("/"):
        return None
    full = os.path.realpath(os.path.join(ROOT, rel))
    base = os.path.realpath(EDITABLE_DIR) + os.sep
    if not full.startswith(base) or not os.path.isfile(full):
        return None
    return full


def walk_to(doc, path):
    """["facilities", 3] 같은 경로를 따라가 고칠 객체(dict)를 돌려준다."""
    node = doc
    for step in path:
        if isinstance(node, dict) and isinstance(step, str) and step in node:
            node = node[step]
        elif isinstance(node, list) and isinstance(step, int) and not isinstance(step, bool) and 0 <= step < len(node):
            node = node[step]
        else:
            return None
    return node if isinstance(node, dict) else None


def is_coord(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and abs(v) <= MAX_ABS


def is_name(v):
    """시설 이름: 앞뒤 공백 뺀 1~MAX_NAME자, 줄바꿈 등 제어 문자 없음."""
    return isinstance(v, str) and 0 < len(v.strip()) <= MAX_NAME and v == v.strip()         and not any(ord(c) < 32 or ord(c) == 127 for c in v)


def is_text(v, n):
    return isinstance(v, str) and 0 < len(v.strip()) <= n and v == v.strip() and not any(ord(c) < 32 or ord(c) == 127 for c in v)


def valid_add(item):
    """새 시설 항목: type·name·x·z는 꼭, walkX·walkZ는 둘 다 있거나 둘 다 없게, group은 '매장'만, desc는 글자"""
    if not isinstance(item, dict) or not set(item) <= ADD_KEYS:
        return False
    if not (is_text(item.get("type"), MAX_TYPE) and is_name(item.get("name")) and is_coord(item.get("x")) and is_coord(item.get("z"))):
        return False
    if ("walkX" in item) != ("walkZ" in item) or any(k in item and not is_coord(item[k]) for k in ("walkX", "walkZ")):
        return False
    if "group" in item and item["group"] != "매장":
        return False
    if "desc" in item and not is_text(item["desc"], MAX_DESC):
        return False
    return True


def valid_set(new, target):
    if not isinstance(new, dict) or not new or not set(new) <= (EDITABLE_KEYS | TEXT_KEYS):
        return False
    for k, v in new.items():
        if k in EDITABLE_KEYS and not is_coord(v):
            return False
        if k in TEXT_KEYS and not (is_name(v) and isinstance(target.get(k), str)):
            return False
    return True


def same(a, b):
    return is_coord(a) and is_coord(b) and abs(a - b) < 1e-6


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        # 편집 중에는 늘 새 파일을 받게 (저장한 위치가 다시 불러올 때 바로 보이게)
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def do_GET(self):
        # 이 PC(localhost)에서 열쇠 없이 첫 화면을 열면 편집 주소로 넘긴다 (2026-12-11: 미리보기·주소창이
        # http://localhost:8090/ 으로 열려 일반 앱처럼 보였음). 다른 기기(LAN)는 넘기지 않는다 → 열쇠는 서버 창에서만 본다
        host = self.client_address[0]
        if self.path == "/" and (host in ("127.0.0.1", "::1") or host.startswith("::ffff:127.")):
            # HTTP 302가 아니라 스스로 넘어가는 작은 페이지: 앱 미리보기 창은 302를 따라가지 않고 실패했다
            url = f"/?posedit=1&key={KEY}"
            body = (f'<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url={url}">'
                    f'<script>location.replace({json.dumps(url)})</script><a href="{url}">위치 편집 열기</a>').encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        return super().do_GET()

    def send_json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path not in ("/__edit/status", "/__edit/save"):
            return self.send_json(404, {"error": "없는 주소"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY:
            return self.send_json(400, {"error": "요청 크기가 맞지 않습니다"})
        try:
            req = json.loads(self.rfile.read(length).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return self.send_json(400, {"error": "JSON이 아닙니다"})
        if not isinstance(req, dict) or not secrets.compare_digest(str(req.get("key") or ""), KEY):
            return self.send_json(403, {"error": "열쇠(key)가 맞지 않습니다. 편집 서버 창에 나온 주소로 다시 여세요"})
        if self.path == "/__edit/status":
            return self.send_json(200, {"ok": True})
        return self.save(req)

    def save(self, req):
        full = editable_path(req.get("file"))
        if not full:
            return self.send_json(400, {"error": "저장할 수 없는 파일입니다 (reference/ 아래 .json만)"})
        changes = req.get("changes")
        if not isinstance(changes, list) or not changes or len(changes) > 2000:
            return self.send_json(400, {"error": "changes가 비었습니다"})

        with open(full, "r", encoding="utf-8", newline="") as f:
            text = f.read()
        doc = json.loads(text)
        newline = "\r\n" if "\r\n" in text else "\n"
        trailing = text.endswith("\n")

        # 모두 검사한 뒤 한꺼번에 바꾼다 (하나라도 틀리면 파일은 그대로)
        plan = []
        adds = []   # 새 시설은 고치기를 모두 한 뒤 목록 끝에 붙인다 (고칠 항목 번호가 밀리지 않게)
        for ch in changes:
            if not isinstance(ch, dict) or not isinstance(ch.get("path"), list):
                return self.send_json(400, {"error": "path가 없습니다"})
            if "add" in ch:
                if ch["path"] != ["facilities"] or not isinstance(doc.get("facilities"), list):
                    return self.send_json(400, {"error": "새 시설은 facilities 목록에만 넣을 수 있습니다"})
                item = ch["add"]
                if not valid_add(item):
                    return self.send_json(400, {"error": f"새 시설 값이 맞지 않습니다 (종류 1~{MAX_TYPE}자, 이름 1~{MAX_NAME}자, x·z 숫자)"})
                adds.append({k: (round(v, 2) if k in ("x", "z", "walkX", "walkZ") else v) for k, v in item.items()})
                continue
            target = walk_to(doc, ch["path"])
            if target is None:
                return self.send_json(400, {"error": f"없는 항목: {ch['path']}"})
            new = ch.get("set")
            old = ch.get("from") or {}
            if not valid_set(new, target):
                return self.send_json(400, {"error": f"x·z·walkX·walkZ 숫자와 시설 이름(1~{MAX_NAME}자)만 바꿀 수 있습니다: {ch['path']}"})
            if not isinstance(old, dict):
                return self.send_json(400, {"error": "from이 맞지 않습니다"})
            for k in ("x", "z"):
                if k in old and not same(old[k], target.get(k)):
                    return self.send_json(409, {"error": "다른 곳에서 먼저 바뀌었습니다. 새로 불러온 뒤 다시 옮겨 주세요", "path": ch["path"]})
            if "name" in old and old["name"] != target.get("name"):
                return self.send_json(409, {"error": "다른 곳에서 이름이 먼저 바뀌었습니다. 새로 불러온 뒤 다시 고쳐 주세요", "path": ch["path"]})
            plan.append((target, new))
        for target, new in plan:
            target.update({k: (v if k in TEXT_KEYS else round(v, 2)) for k, v in new.items()})
        doc.get("facilities", []).extend(adds)

        out = json.dumps(doc, ensure_ascii=False, indent=2).replace("\n", newline)
        if trailing:
            out += newline
        tmp = full + ".tmp"
        with open(tmp, "w", encoding="utf-8", newline="") as f:
            f.write(out)
        os.replace(tmp, full)   # 쓰다 끊겨도 원래 파일이 깨지지 않게
        rel = os.path.relpath(full, ROOT).replace(os.sep, "/")
        print(f"[저장] {rel}: 고침 {len(plan)}곳, 새 시설 {len(adds)}곳")
        return self.send_json(200, {"ok": True, "saved": len(plan) + len(adds), "added": len(adds), "file": rel})

    def log_message(self, fmt, *args):
        if self.command == "POST" or (args and str(args[1]).startswith(("4", "5"))):
            super().log_message(fmt, *args)


def lan_addresses():
    addrs = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))   # 실제로 보내지 않음: 기본 네트워크 주소만 알아낸다
        addrs.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            addrs.add(info[4][0])
    except OSError:
        pass
    return sorted(a for a in addrs if not a.startswith("127."))


class DualStackServer(http.server.ThreadingHTTPServer):
    """IPv6(::)와 IPv4를 같이 받는다. 브라우저는 localhost를 IPv6(::1)로 먼저 찾기 때문에,
    IPv4만 받으면 같은 포트의 다른 서버(python -m http.server는 IPv6도 받음)로 요청이 가 버린다 → 저장이 501로 실패.
    둘 다 받으면 다른 서버가 이미 포트를 쓰고 있을 때 켜지지 않고 바로 알려 준다."""
    address_family = socket.AF_INET6
    allow_reuse_address = False   # Windows에서 True면 이미 쓰는 포트에도 붙어 버린다

    def server_bind(self):
        try:
            self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        except (AttributeError, OSError):
            pass
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):   # Windows: 다른 프로그램과 포트를 나눠 쓰지 않게
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    handler = partial(Handler, directory=ROOT)
    try:
        server = DualStackServer(("::", port), handler)
    except OSError as err:
        print(f"{port} 포트를 이미 다른 서버가 쓰고 있습니다 ({err}).")
        print("  python -m http.server 같은 다른 서버 창을 Ctrl+C로 끈 뒤 다시 실행하세요.")
        sys.exit(1)
    q = f"?posedit=1&key={KEY}"
    print("sub note 위치 편집 서버 (끄기: Ctrl+C)")
    print(f"  이 PC:   http://localhost:{port}/{q}")
    for a in lan_addresses():
        print(f"  휴대폰:  http://{a}:{port}/{q}   (같은 Wi-Fi)")
    print("  저장 파일: reference/ 아래 .json (x·z·walkX·walkZ, 시설 이름 name, 새 시설 등록)")
    sys.stdout.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
