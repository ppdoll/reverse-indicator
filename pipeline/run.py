"""매일 실행: Gemini 앱 결과 넣기 → (보조) 자막+Claude 분석 → 채점 갱신 → 바뀌었으면 커밋·푸시.

사용: python pipeline/run.py [--push] [--gemini-only]   |   python pipeline/run.py --sync  (대기 목록 출력)
"""
import json
import os
import subprocess
import sys
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import analyze  # noqa: E402
import grade  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "public" / "data" / "predictions.json"
LOCK = ROOT / ".cache" / "run.lock"
MAX_ATTEMPTS = 3  # 자막이 없을 때 재시도 횟수(다음 실행 때). 넘으면 제목·설명만으로 분석
MAX_FETCH_PER_RUN = 3  # 한 번 실행에서 새로 받는 자막 수(몰아서 받으면 유튜브가 IP 를 막는다)
FETCH_GAP_SEC = 8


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
    fetched = 0
    use_gemini = analyze.gemini_key() is not None  # 1순위: Gemini 가 유튜브 영상을 직접 분석
    transcript_blocked = False
    for v in analyze.fetch_feed():
        cur = known.get(v["id"])
        if cur and (cur.get("status") == "ok" or cur.get("attempts", 0) >= MAX_ATTEMPTS):
            continue
        entry = cur or {k: v[k] for k in ("id", "title", "publishedAt", "url", "thumbnail", )}
        entry.setdefault("status", "pending")
        if not cur:
            db["videos"].append(entry)
            known[v["id"]] = entry
            changed += 1

        if use_gemini:
            print(f"Gemini 분석: {v['publishedAt'][:16]} {v['title']}")
            try:
                a = analyze.analyze_gemini(v)
                entry["analyzerModel"] = a.pop("model")
                entry.update(analysis=a, status="ok", analyzer="gemini-api", analyzedAt=now_iso())
                entry.pop("error", None)
                changed += 1
                continue
            except analyze.GeminiQuota as e:
                print("Gemini 할당량 소진 — 이번 실행은 자막+Claude 로 이어간다:", e)
                use_gemini = False
            except Exception as e:
                print(f"  Gemini 오류 → 자막+Claude 로 시도: {type(e).__name__}: {str(e)[:200]}")

        # 2순위: 자막을 받아 Claude 로 분석
        if transcript_blocked:
            continue
        needs_network = not analyze.has_cached_transcript(v["id"])
        if needs_network and fetched >= MAX_FETCH_PER_RUN:
            continue  # 몰아서 요청하면 차단되므로 다음 실행으로 미룬다
        if needs_network:
            if fetched:
                time.sleep(FETCH_GAP_SEC)
            fetched += 1
        print(f"분석: {v['publishedAt'][:16]} {v['title']}")
        try:
            transcript = analyze.fetch_transcript(v["id"])
        except analyze.Blocked:
            print("유튜브 자막 차단 응답 — 이번 실행에선 자막 요청을 멈춘다")
            transcript_blocked = True
            if not use_gemini:
                break
            continue
        entry["attempts"] = entry.get("attempts", 0) + 1
        try:
            entry["hasTranscript"] = transcript is not None
            if transcript is None and entry["attempts"] < MAX_ATTEMPTS:
                # 업로드 직후엔 자동 자막이 아직 없을 수 있어 다음 실행 때 다시 본다
                entry["status"] = "pending"
            else:
                entry["analysis"] = analyze.analyze(v, transcript)
                entry["analyzer"] = "claude"
                entry["status"] = "ok"
                entry["analyzedAt"] = now_iso()
        except Exception as e:
            entry["status"] = "error"
            entry["error"] = f"{type(e).__name__}: {str(e)[:200]}"
            traceback.print_exc()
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


GEMINI_DIR = ROOT / ".cache" / "gemini"  # 크롬 Gemini 앱으로 받은 분석 JSON(<영상ID>.json)


def sync_pending(limit: int = 5) -> None:
    """RSS 를 확인해 새 영상을 대기로 넣고, 분석이 필요한 영상을 JSON 한 줄씩 출력한다."""
    db = load()
    known = {v["id"] for v in db["videos"]}
    for v in analyze.fetch_feed():
        if v["id"] not in known:
            db["videos"].append({k: v[k] for k in ("id", "title", "publishedAt", "url", "thumbnail")} | {"status": "pending"})
    save(db)
    todo = [v for v in db["videos"] if v.get("status") != "ok"][:limit]
    for v in todo:
        print(json.dumps({"id": v["id"], "title": v["title"], "url": v["url"],
                          "out": str(GEMINI_DIR / f"{v['id']}.json")}, ensure_ascii=False))
    if not todo:
        print("NONE")


def import_gemini(db: dict) -> int:
    """GEMINI_DIR 의 JSON 을 대기 영상에 넣는다. 넣은 파일은 done/ 으로 옮긴다."""
    n = 0
    byid = {v["id"]: v for v in db["videos"]}
    for f in sorted(GEMINI_DIR.glob("*.json")):
        v = byid.get(f.stem)
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
            if v is None or v.get("status") == "ok":
                raise LookupError("대상 영상 없음 또는 이미 분석됨")
            v["analysis"] = analyze._validate(data)
            v.update(status="ok", analyzer="gemini-app", analyzedAt=now_iso())
            v.pop("error", None)
            print("Gemini 결과 넣음:", f.stem, v["title"])
            n += 1
        except Exception as e:
            print("Gemini 결과 건너뜀:", f.name, type(e).__name__, str(e)[:200])
        (GEMINI_DIR / "done").mkdir(exist_ok=True)
        f.replace(GEMINI_DIR / "done" / f.name)
    return n


def main() -> None:
    if "--sync" in sys.argv:
        sync_pending()
        return
    LOCK.parent.mkdir(parents=True, exist_ok=True)
    if LOCK.exists() and (datetime.now().timestamp() - LOCK.stat().st_mtime) < 3600:
        print("이미 실행 중")
        return
    LOCK.write_text(str(os.getpid()))
    try:
        db = load()
        before = json.dumps(db, ensure_ascii=False, sort_keys=True)
        if GEMINI_DIR.exists():
            import_gemini(db)
        if "--gemini-only" not in sys.argv:  # Claude 예약 작업은 Gemini 결과만 넣고 자막 요청은 하지 않는다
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
