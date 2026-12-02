const HZ = [["d1", "다음날"], ["d3", "3거래일"], ["d5", "5거래일"]];
const MOOD = { bullish: "상승론", bearish: "하락론", neutral: "중립·기타" };

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function fmtDate(iso) {
  const d = new Date(iso);
  return d.toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" });
}

function gradeCell(p, key, label) {
  const g = p.grades?.[key];
  if (!g) return `<div class="g wait">${label}<b>대기 중</b></div>`;
  const dir = g.changePct > 0 ? "up" : "down";
  const sign = g.changePct > 0 ? "+" : "";
  return `<div class="g ${g.hit ? "hit" : "miss"}" title="${esc(g.date)} 종가 ${g.close.toLocaleString()}">
    ${label} <span class="chg ${dir}">${sign}${g.changePct.toFixed(2)}%</span>
    <b>${g.hit ? "적중 🎯" : "반대로 🙃"}</b></div>`;
}

function predHtml(p) {
  const arrow = p.direction === "up" ? "▲ 상승" : "▼ 하락";
  return `<div class="pred">
    <div class="head">
      <span class="tgt">${esc(p.target)}</span>
      <span class="dir ${p.direction}">${arrow}</span>
      <span class="conf">확신 ${"●".repeat(p.confidence)}${"○".repeat(5 - p.confidence)}</span>
    </div>
    <p class="reason">${esc(p.reason)}</p>
    <div class="grades">${HZ.map(([k, l]) => gradeCell(p, k, l)).join("")}</div>
  </div>`;
}

function cardHtml(v, { latest = false } = {}) {
  const a = v.analysis || {};
  const preds = a.predictions || [];
  const body = v.status !== "ok"
    ? `<p class="nopred">${v.status === "pending" ? "자막을 기다리는 중이에요. 다음 확인 때 분석합니다." : "분석하지 못했어요."}</p>`
    : `<p class="one">${esc(a.oneLiner)}</p>
       ${latest ? `<p class="summary">${esc(a.summary)}</p>` : `<details><summary>요약 보기</summary><p class="summary">${esc(a.summary)}</p></details>`}
       ${preds.length ? `<div class="preds">${preds.map(predHtml).join("")}</div>` : `<p class="nopred">상장 지수·종목에 대한 뚜렷한 방향 예측이 없는 영상이에요.</p>`}
       ${latest && preds.length ? reverseHtml(preds) : ""}`;
  return `<article class="card">
    <a class="thumb" href="${esc(v.url)}" target="_blank" rel="noopener">
      <img src="${esc(v.thumbnail)}" alt="" loading="lazy">
      ${latest ? '<span class="badge-new">최신 영상</span>' : ""}
    </a>
    <div class="body">
      <h3><a href="${esc(v.url)}" target="_blank" rel="noopener">${esc(v.title)}</a></h3>
      <div class="meta">${fmtDate(v.publishedAt)} ${a.mood ? `<span class="mood ${a.mood}">${MOOD[a.mood]}</span>` : ""}</div>
      ${body}
    </div>
  </article>`;
}

function reverseHtml(preds) {
  const flipped = preds.map((p) => `${esc(p.target)} ${p.direction === "up" ? "▼" : "▲"}`).join(", ");
  return `<div class="reverse">🙃 <b>역지표로 읽으면?</b> ${flipped} … 물론 재미로만 보세요.</div>`;
}

function scoreHtml(stats) {
  return HZ.map(([k, l]) => {
    const s = stats?.[k] || { graded: 0, hits: 0, misses: 0 };
    const rate = s.graded ? Math.round((s.misses / s.graded) * 100) : null;
    const hitW = s.graded ? (s.hits / s.graded) * 100 : 0;
    return `<div class="stat">
      <div class="label">${l} 역지표 지수</div>
      <div class="big">${rate === null ? "–" : rate + "%"}</div>
      <div class="sub">반대로 ${s.misses} · 적중 ${s.hits}</div>
      <div class="bar"><i style="width:${100 - hitW}%;background:var(--miss)"></i><i style="width:${hitW}%;background:var(--hit)"></i></div>
    </div>`;
  }).join("");
}

async function main() {
  const res = await fetch("data/predictions.json", { cache: "no-cache" });
  const db = await res.json();
  const vids = db.videos || [];
  document.getElementById("score").innerHTML = scoreHtml(db.stats);

  // 최신 카드는 가장 최근 영상(예측 유무 상관없이)
  const [first, ...rest] = vids;
  if (first) document.getElementById("latest").innerHTML = `<div class="latest">${cardHtml(first, { latest: true })}</div>`;

  const list = document.getElementById("list");
  const only = document.getElementById("onlyPred");
  const render = () => {
    const items = only.checked ? rest.filter((v) => v.analysis?.predictions?.length) : rest;
    list.innerHTML = items.map((v) => cardHtml(v)).join("") || '<p class="muted">아직 영상이 없어요.</p>';
  };
  only.addEventListener("change", render);
  render();

  if (db.updatedAt) document.getElementById("updated").textContent = `마지막 갱신: ${fmtDate(db.updatedAt)}`;
}

main().catch((e) => {
  document.getElementById("list").innerHTML = `<p class="muted">데이터를 불러오지 못했어요. (${esc(e.message)})</p>`;
});
