"""Yahoo Finance 일봉으로 예측 채점: 영상 직전 종가 대비 다음날·3거래일·5거래일 뒤 종가."""
import json
import urllib.parse
import urllib.request
from datetime import datetime, timezone

HORIZONS = {"d1": 1, "d3": 3, "d5": 5}
_cache: dict[str, list[dict]] = {}


def bars(symbol: str) -> list[dict]:
    """[{t: 장 마감 시각(UTC epoch), date: 거래일(현지), close}] 오래된 순."""
    if symbol in _cache:
        return _cache[symbol]
    url = ("https://query1.finance.yahoo.com/v8/finance/chart/"
           + urllib.parse.quote(symbol) + "?range=1y&interval=1d")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        res = json.load(r)["chart"]["result"][0]
    meta = res["meta"]
    reg = meta["currentTradingPeriod"]["regular"]
    session_len = reg["end"] - reg["start"]  # 정규장 길이(초)
    off = meta["gmtoffset"]
    closes = res["indicators"]["quote"][0]["close"]
    out = []
    for ts, c in zip(res.get("timestamp", []), closes):
        if c is None:
            continue
        local = datetime.fromtimestamp(ts + off, tz=timezone.utc)
        out.append({"closeAt": ts + session_len, "date": local.strftime("%Y-%m-%d"), "close": round(c, 2)})
    # 장중이면 마지막 봉은 아직 확정 종가가 아니다
    now = datetime.now(timezone.utc).timestamp()
    out = [b for b in out if b["closeAt"] <= now]
    _cache[symbol] = out
    return out


def grade(pred: dict, published_at: str) -> dict:
    """pred 에 base 와 grades 를 채워 돌려준다. 기간이 안 지난 칸은 비워 둔다."""
    pub = datetime.fromisoformat(published_at).timestamp()
    try:
        bs = bars(pred["symbol"])
    except Exception as e:
        pred["gradeError"] = f"시세 조회 실패: {type(e).__name__}"
        return pred
    pred.pop("gradeError", None)
    before = [i for i, b in enumerate(bs) if b["closeAt"] <= pub]
    if not before:
        pred["gradeError"] = "기준 종가 없음"
        return pred
    bi = before[-1]
    base = bs[bi]
    pred["base"] = {"date": base["date"], "close": base["close"]}
    grades = {}
    for key, n in HORIZONS.items():
        j = bi + n
        if j >= len(bs):
            continue
        b = bs[j]
        chg = (b["close"] - base["close"]) / base["close"] * 100
        went_up = chg > 0
        hit = went_up if pred["direction"] == "up" else not went_up
        grades[key] = {"date": b["date"], "close": b["close"], "changePct": round(chg, 2), "hit": hit}
    pred["grades"] = grades
    return pred
