"""매시간 실행: 새 영상 분석 → 채점 갱신 → 바뀌었으면 커밋·푸시.

사용: python pipeline/run.py [--push]
"""
import json
import os
import subprocess
import sys
import traceback
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import analyze  # noqa: E402
import grade  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "public" / "data" / "predictions.json"
LOCK = ROOT / ".cache" / "run.lock"
MAX_ATTEMPTS = 3  # 자막·분석 실패 시 재시도 횟수(다음 실행 때)


def load() -> dict:
    if DATA.exists():
        return json.loads(DATA.read_text(encoding="utf-8"))
    return {"videos": []}


def save(db: dict) -> None:
    DATA.parent.mkdir(parents=True, exist_ok=True)
    db["videos"].sort(key=lambda v: v["publishedAt"], reverse=True)
    DATA.write_text(json.dumps(db, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def process_new(db: dict) -> int:
    known = {v["id"]: v for v in db["videos"]}
    changed = 0
    for v in analyze.fetch_feed():
        cur = known.get(v["id"])
        if cur and (cur.get("status") == "ok" or cur.get("attempts", 0) >= MAX_ATTEMPTS):
            continue
        print(f"분석: {v['publishedAt'][:16]} {v['title']}")
        entry = cur or {k: v[k] for k in ("id", "title", "publishedAt", "url", "thumbnail")}
        entry["attempts"] = entry.get("attempts", 0) + 1
        try:
            transcript = analyze.fetch_transcript(v["id"])
            entry["hasTranscript"] = transcript is not None
            if transcript is None and entry["attempts"] < MAX_ATTEMPTS:
                # 업로드 직후엔 자동 자막이 아직 없을 수 있어 다음 실행 때 다시 본다
                entry["status"] = "pending"
            else:
                entry["analysis"] = analyze.analyze(v, transcript)
                entry["status"] = "ok"
                entry["analyzedAt"] = now_iso()
        except Exception as e:
            entry["status"] = "error"
            entry["error"] = f"{type(e).__name__}: {str(e)[:200]}"
            traceback.print_exc()
        if not cur:
            db["videos"].append(entry)
        changed += 1
    return changed


def regrade(db: dict) -> None:
    for v in db["videos"]:
        for p in (v.get("analysis") or {}).get("predictions", []):
            if len(p.get("grades", {})) == len(grade.HORIZONS):
                continue  # 채점 끝
            grade.grade(p, v["publishedAt"])


def summarize(db: dict) -> None:
    """사이트 상단 통계. 각 예측의 가장 긴 확정 구간 기준."""
    stats = {}
    for key in grade.HORIZONS:
        n = hits = 0
        for v in db["videos"]:
            for p in (v.get("analysis") or {}).get("predictions", []):
                g = p.get("grades", {}).get(key)
                if g:
                    n += 1
                    hits += g["hit"]
        stats[key] = {"graded": n, "hits": hits, "misses": n - hits}
    db["stats"] = stats


def git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(ROOT), *args], capture_output=True, text=True, encoding="utf-8")


def push_if_changed() -> None:
    git("add", "public/data/predictions.json")
    if git("diff", "--cached", "--quiet").returncode == 0:
        print("변경 없음")
        return
    git("commit", "-m", f"data: 예측 갱신 {now_iso()}")
    r = git("push", "origin", "main")
    print("push:", r.returncode, r.stderr.strip()[-300:])


def main() -> None:
    LOCK.parent.mkdir(parents=True, exist_ok=True)
    if LOCK.exists() and (datetime.now().timestamp() - LOCK.stat().st_mtime) < 3600:
        print("이미 실행 중")
        return
    LOCK.write_text(str(os.getpid()))
    try:
        db = load()
        before = json.dumps(db, ensure_ascii=False, sort_keys=True)
        process_new(db)
        regrade(db)
        summarize(db)
        if json.dumps(db, ensure_ascii=False, sort_keys=True) != before:
            db["updatedAt"] = now_iso()
            save(db)
        if "--push" in sys.argv:
            push_if_changed()
    finally:
        LOCK.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
