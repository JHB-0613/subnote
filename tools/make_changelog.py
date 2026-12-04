"""git 커밋 기록을 날짜별 변경 기록 txt 파일에 덧붙인다.

실행: python tools/make_changelog.py
결과: changelog/YYYY-MM-DD.txt (그날 커밋, 오래된 것부터) + changelog/목록.txt (날짜별 요약, 최근 날짜가 위)

- 파일에 아직 없는 커밋(커밋 번호로 판단)만 그 날짜 파일 끝에 덧붙인다. 이미 적힌 내용(손으로 고친 것 포함)은 건드리지 않는다.
- 날짜 파일이 없으면 새로 만든다. 목록.txt도 빠진 제목만 그 날짜 아래에 넣는다.
- changelog/ 파일만 바꾼 커밋(변경 기록 갱신 커밋)은 적지 않는다.
- 커밋 절차: 작업 커밋 → 이 스크립트 실행 → changelog/를 '변경 기록 갱신' 커밋으로 올림.
"""
import os
import re
import subprocess
import sys
from collections import OrderedDict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "changelog")
INDEX = os.path.join(OUT, "목록.txt")
SEP = "\x1e"   # 커밋 구분
FS = "\x1f"    # 칸 구분
RULE = "-" * 60
STATUS = {"A": "추가", "M": "수정", "D": "삭제", "R": "이름 변경", "C": "복사", "T": "종류 변경"}


def git(*args):
    # core.quotepath=false: 한글 파일 이름(목록.txt)을 "changelog/ë..."처럼 따옴표로 감싸지 않게
    return subprocess.run(["git", "-c", "core.quotepath=false", *args], cwd=ROOT, capture_output=True,
                          encoding="utf-8", check=True).stdout


def load_commits():
    fmt = SEP + FS.join(["%H", "%h", "%ad", "%an", "%s", "%b"]) + FS
    raw = git("log", "--reverse", "--date=format:%Y-%m-%d %H:%M",
              "--name-status", "--pretty=format:" + fmt)
    commits = []
    for chunk in raw.split(SEP)[1:]:
        full, short, date, author, subject, body, files = chunk.split(FS)
        body_lines = [l.rstrip() for l in body.strip().splitlines()
                      if not l.lower().startswith("co-authored-by:")]
        while body_lines and not body_lines[-1]:
            body_lines.pop()
        changes = [l.split("\t") for l in files.strip().splitlines() if l.strip()]
        # 변경 기록만 고친 커밋은 적지 않는다
        if changes and all(p[-1].startswith("changelog/") for p in changes):
            continue
        commits.append({"short": short, "day": date[:10], "time": date[11:],
                        "author": author, "subject": subject.strip(),
                        "body": body_lines, "changes": changes})
    return commits


def change_line(parts):
    code = parts[0][0]
    label = STATUS.get(code, code)
    if code in "RC" and len(parts) >= 3:
        return f"    [{label}] {parts[1]} → {parts[2]}"
    return f"    [{label}] {parts[-1]}"


def commit_block(n, c):
    lines = [f"{n}. [{c['time']}] {c['subject']}", f"   커밋 {c['short']} · {c['author']}"]
    if c["body"]:
        lines.append("")
        lines += ["   " + l if l else "" for l in c["body"]]
    if c["changes"]:
        lines.append("")
        lines.append(f"   바뀐 파일 ({len(c['changes'])}개)")
        lines += [change_line(p) for p in c["changes"]]
    return "\n".join(lines) + "\n"


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def write(path, text):
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def update_day(day, items):
    """그 날짜 파일에 없는 커밋만 덧붙인다. 덧붙인 커밋 목록을 돌려준다."""
    path = os.path.join(OUT, day + ".txt")
    if os.path.exists(path):
        text = read(path)
        known = set(re.findall(r"^\s*커밋 ([0-9a-f]{7,40})\b", text, re.M))
        new = [c for c in items if not any(k.startswith(c["short"]) or c["short"].startswith(k) for k in known)]
        if not new:
            return []
        count = len(re.findall(r"^\d+\. \[", text, re.M))
        text = text.rstrip() + "\n"
    else:
        new = items
        count = 0
        text = f"sub note 변경 기록 — {day}\n커밋 0개 (오래된 것부터)\n{'=' * 60}\n"
    for c in new:
        count += 1
        text += "\n" + ("" if count == 1 else RULE + "\n\n") + commit_block(count, c)
    text = re.sub(r"^커밋 \d+개 \(오래된 것부터\)$", f"커밋 {count}개 (오래된 것부터)", text, count=1, flags=re.M)
    write(path, text)
    return new


INDEX_HEAD = ("sub note 날짜별 변경 기록 목록\n\n"
              "날짜별 자세한 내용은 같은 폴더의 YYYY-MM-DD.txt 파일을 연다.\n"
              "덧붙이기: 커밋한 뒤 python tools/make_changelog.py (새 커밋만 추가, 적힌 내용은 그대로)\n\n"
              + "=" * 60 + "\n")


def update_index(added):
    """목록.txt: 날짜마다 빠진 제목만 넣는다 (최근 날짜가 위)."""
    text = read(INDEX) if os.path.exists(INDEX) else INDEX_HEAD
    for day, items in added.items():
        head = re.search(rf"^{day}  \(커밋 (\d+)개\)\n", text, re.M)
        if head:
            # 그 날짜 블록(제목 줄 다음 ~ 빈 줄 앞) 끝에 빠진 제목만 넣는다
            end = text.find("\n\n", head.end() - 1)
            end = len(text.rstrip("\n")) if end == -1 else end
            block = [l for l in text[head.end():end].split("\n") if l]
            missing = [f"  - {c['subject']}" for c in items if f"  - {c['subject']}" not in block]
            if not missing:
                continue
            n = int(head.group(1)) + len(missing)
            text = (text[:head.start()] + f"{day}  (커밋 {n}개)\n" + "\n".join(block + missing) + text[end:])
        else:
            block = f"{day}  (커밋 {len(items)}개)\n" + "\n".join(f"  - {c['subject']}" for c in items) + "\n\n"
            # 더 최근 날짜 블록들 다음, 더 오래된 날짜 블록 앞에 넣는다
            pos = None
            for m in re.finditer(r"^(\d{4}-\d{2}-\d{2})  \(커밋 \d+개\)$", text, re.M):
                if m.group(1) < day:
                    pos = m.start()
                    break
            if pos is None:
                text = text.rstrip("\n") + "\n\n" + block
            else:
                text = text[:pos] + block + text[pos:]
    write(INDEX, text.rstrip("\n") + "\n")


def main():
    os.makedirs(OUT, exist_ok=True)
    days = OrderedDict()
    for c in load_commits():
        days.setdefault(c["day"], []).append(c)
    added = OrderedDict()
    for day, items in days.items():
        new = update_day(day, items)
        if new:
            added[day] = new
    if added:
        update_index(added)
    total = sum(len(v) for v in added.values())
    msg = (f"changelog: {total} commit(s) added to " + ", ".join(added)) if added else "changelog: nothing new"
    sys.stdout.write(msg + "\n")


if __name__ == "__main__":
    main()
