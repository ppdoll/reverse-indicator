const HZ = [["d1", "+1일", "다음날"], ["d3", "+3일", "3거래일 뒤"], ["d5", "+5일", "5거래일 뒤"]];
const MOOD = { bullish: "📈 상승론", bearish: "📉 하락론", neutral: "중립·기타" };
const BAR_COLORS = ["#38bdf8", "#818cf8", "#34d399"];

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const sign = (n) => `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
const updown = (n) => (n > 0 ? "up" : n < 0 ? "down" : "");

function fmtDate(iso, withTime = true) {
  const opt = { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", weekday: "short" };
  if (withTime) Object.assign(opt, { hour: "2-digit", minute: "2-digit" });
  return new Date(iso).toLocaleString("ko-KR", opt);
}
const mmdd = (d) => d.slice(5).replace("-", "/");

const predsOf = (v) => v.analysis?.predictions || [];

/* ───── 역지표 점수: 유튜버가 오른다고 할수록 낮게(매도), 내린다고 할수록 높게(매수) ───── */
function inverseScore(preds) {
  if (!preds.length) return 50;
  const s = preds.reduce((a, p) => a + (p.direction === "up" ? 1 : -1) * p.confidence, 0) / (5 * preds.length);
  return Math.round(50 - 50 * s);
}
function signalOf(score) {
  if (score >= 80) return ["강력 매수 시그널 🚀", "buy"];
  if (score >= 60) return ["매수 우위 시그널 📈", "buy"];
  if (score > 40) return ["관망 · 중립 ⚖️", ""];
  if (score > 20) return ["매도 우위 시그널 📉", "sell"];
  return ["강력 매도 시그널 🧊", "sell"];
}

let state = { mode: "latest", sel: null };
let VIDS = [];

function renderGauge() {
  const withPred = VIDS.filter((v) => predsOf(v).length);
  let score = 50, label = "아직 예측이 있는 영상이 없어요", title = "–";
  if (state.mode === "avg" && withPred.length) {
    const recent = withPred.slice(0, 5);
    score = Math.round(recent.reduce((a, v) => a + inverseScore(predsOf(v)), 0) / recent.length);
    label = `기준: 예측 있는 최근 ${recent.length}건 평균`;
    title = recent.map((v) => v.title).join(" · ");
  } else {
    const v = (state.mode === "video" && VIDS.find((x) => x.id === state.sel)) || withPred[0];
    if (v) {
      score = inverseScore(predsOf(v));
      label = `기준: ${state.mode === "video" ? "선택한 영상" : "최신 예측 영상"} (${fmtDate(v.publishedAt, false)})`;
      title = v.title;
    }
  }
  const [text, cls] = signalOf(score);
  document.getElementById("needle").style.transform = `rotate(${(score / 100) * 180 - 90}deg)`;
  document.getElementById("gScore").textContent = score;
  const sig = document.getElementById("gSignal");
  sig.textContent = text;
  sig.className = `signal ${cls}`;
  document.getElementById("gSrcLabel").textContent = label;
  document.getElementById("gSrcTitle").textContent = title;
  document.getElementById("modeLatest").classList.toggle("on", state.mode === "latest");
  document.getElementById("modeAvg").classList.toggle("on", state.mode === "avg");
}

/* ───── KPI · 차트 ───── */
function horizonStats(key) {
  let rev = 0, hit = 0, wait = 0, follow = 0;
  for (const v of VIDS) for (const p of predsOf(v)) {
    const g = p.grades?.[key];
    if (!g) { wait++; continue; }
    g.hit ? hit++ : rev++;
    follow += (p.direction === "up" ? 1 : -1) * g.changePct;
  }
  const n = rev + hit;
  return { rev, hit, wait, n, rate: n ? (rev / n) * 100 : null, follow: n ? follow / n : null };
}

function renderKpis() {
  const st = Object.fromEntries(HZ.map(([k]) => [k, horizonStats(k)]));
  const tot = HZ.reduce((a, [k]) => ({ rev: a.rev + st[k].rev, n: a.n + st[k].n }), { rev: 0, n: 0 });
  const pct = (r) => (r === null ? "–" : `${r.toFixed(1)}%`);
  const totRate = tot.n ? (tot.rev / tot.n) * 100 : null;

  const card = (cls, head, tag, tagCls, rate, rec) => `<div class="kpi ${cls}">
      <div class="h"><span>${head}</span><span class="tag ${tagCls}">${tag}</span></div>
      <div class="v">${pct(rate)}</div>
      <div class="r">${rec}</div>
      <div class="track"><i style="width:${rate ?? 0}%"></i></div>
    </div>`;

  document.getElementById("kpis").innerHTML =
    card("main", "종합 역지표", "전체", "", totRate, `반대로 ${tot.rev} · 맞힘 ${tot.n - tot.rev}`) +
    HZ.map(([k, short]) => {
      const s = st[k];
      return card("", `${short} 역지표`,s.wait ? `${s.wait} 대기` : "완료", s.wait ? "wait" : "",
        s.rate, `반대로 ${s.rev} · 맞힘 ${s.hit}`);
    }).join("");

  document.getElementById("chart").innerHTML = HZ.map(([k, short, long], i) => {
    const s = st[k];
    const h = s.rate ?? 0;
    return `<div class="col">
      <span class="pct">${pct(s.rate)}</span>
      <div class="barbox"><div class="bar" style="height:${h}%;background:${BAR_COLORS[i]}"></div></div>
      <span class="lbl">${short} <span class="muted">${long}</span></span>
      <span class="ret">따라 샀다면 ${s.follow === null ? "–" : `<b class="${updown(s.follow)}">${sign(s.follow)}</b>`}</span>
    </div>`;
  }).join("");
}

/* ───── 영상 카드 ───── */
function hbox(p, [key, short, long]) {
  const g = p.grades?.[key];
  const predTxt = p.direction === "up" ? "▲ 상승" : "▼ 하락";
  if (!g) {
    return `<div class="hbox">
      <div class="t"><span><b>${short}</b><small>${long}</small></span><span class="verdict">집계 대기 ⏳</span></div>
      <div class="vs"><div><div class="k">유튜버 예측</div><div class="x ${p.direction}">${predTxt}</div></div>
        <span class="mid">VS</span>
        <div><div class="k">실결과</div><div class="x wait">⏳ 대기중</div></div></div>
      <div class="interp">장 마감 후 자동 채점</div>
    </div>`;
  }
  const cls = g.hit ? "hit" : "rev";
  const word = p.direction === "up" ? "상승" : "하락";
  const interp = g.hit
    ? `${word} 예측했고 ${sign(g.changePct)} 👉 이번엔 맞힘`
    : `${word} 예측했는데 ${sign(g.changePct)} 👉 반대로 적중!`;
  return `<div class="hbox ${cls}" title="${esc(p.base?.date)} 종가 ${p.base?.close?.toLocaleString()} → ${esc(g.date)} 종가 ${g.close.toLocaleString()}">
    <div class="t"><span><b>${short}</b><small>${mmdd(g.date)}</small></span>
      <span class="verdict ${cls}">${g.hit ? "예측 적중 🎯" : "역지표 적중 🙃"}</span></div>
    <div class="vs"><div><div class="k">유튜버 예측</div><div class="x ${p.direction}">${predTxt}</div></div>
      <span class="mid">VS</span>
      <div><div class="k">실결과</div><div class="x ${updown(g.changePct)}">${sign(g.changePct)}</div></div></div>
    <div class="interp ${cls}">${interp}</div>
  </div>`;
}

function predBlock(p) {
  return `<div class="pred">
    <div class="pred-head">
      <span class="tgt">${esc(p.target)}</span>
      <span class="dir ${p.direction}">${p.direction === "up" ? "▲ 상승 예측" : "▼ 하락 예측"}</span>
      <span class="conf" title="확신도 ${p.confidence}/5">${"●".repeat(p.confidence)}${"○".repeat(5 - p.confidence)}</span>
    </div>
    <p class="reason">${esc(p.reason)}</p>
    <div class="hboxes">${HZ.map((h) => hbox(p, h)).join("")}</div>
  </div>`;
}

function cardHtml(v, isNewest) {
  const a = v.analysis || {};
  const preds = predsOf(v);
  const sentences = (a.summary || "").split(/(?<=[.!?])\s+/).filter(Boolean);
  const chips = [
    isNewest ? '<span class="chip new">NEW</span>' : "",
    `<span class="chip">업로드 ${fmtDate(v.publishedAt, false)}</span>`,
    a.mood && a.mood !== "neutral" ? `<span class="chip ${a.mood}">${MOOD[a.mood]}</span>` : "",
  ].join("");

  let body;
  if (v.status === "pending") body = '<p class="note">자막을 기다리는 중이에요. 다음 확인 때 분석합니다.</p>';
  else if (v.status !== "ok") body = '<p class="note">분석하지 못했어요.</p>';
  else {
    const flip = preds.length
      ? `<div class="flip">🙃 <b>역지표로 읽으면?</b> ${preds.map((p) => `${esc(p.target)} ${p.direction === "up" ? "▼" : "▲"}`).join(", ")} … 물론 재미로만 보세요.</div>`
      : '<p class="note">상장 지수·종목에 대한 뚜렷한 방향 예측이 없는 영상이에요.</p>';
    body = `${a.oneLiner ? `<p class="one">${esc(a.oneLiner)}</p>` : ""}
      ${preds.length ? `<div class="tags">${preds.map((p) => `<span>#${esc(p.target)}</span>`).join("")}</div>` : ""}
      ${sentences.length ? `<div class="sumbox"><h4>AI 핵심 요약</h4><ul>${sentences.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></div>` : ""}
      ${flip}`;
  }

  return `<article class="card${state.mode === "video" && state.sel === v.id ? " sel" : ""}" data-id="${esc(v.id)}">
    <div class="card-top">
      <a class="thumb" href="${esc(v.url)}" target="_blank" rel="noopener">
        <img src="${esc(v.thumbnail)}" alt="" loading="lazy">
        <div class="chips">${chips}</div>
        <span class="yt">유튜브 ↗</span>
      </a>
      <div class="info">
        <div>
          <h3><a href="${esc(v.url)}" target="_blank" rel="noopener">${esc(v.title)}</a></h3>
          <div class="meta">${fmtDate(v.publishedAt)}${v.analyzer?.startsWith("gemini") ? " · Gemini 분석" : v.status === "ok" ? " · Claude 분석" : ""}</div>
        </div>
        ${body}
      </div>
    </div>
    ${preds.length ? `<div class="preds">${preds.map(predBlock).join("")}</div>` : ""}
  </article>`;
}

function renderList() {
  const only = document.getElementById("onlyPred").checked;
  const items = only ? VIDS.filter((v) => predsOf(v).length) : VIDS;
  document.getElementById("list").innerHTML =
    items.map((v) => cardHtml(v, v === VIDS[0])).join("") || '<p class="muted">아직 영상이 없어요.</p>';
}

async function main() {
  const res = await fetch("data/predictions.json", { cache: "no-cache" });
  const db = await res.json();
  VIDS = db.videos || [];

  renderGauge();
  renderKpis();
  renderList();

  document.getElementById("modeLatest").onclick = () => { state = { mode: "latest", sel: null }; renderGauge(); renderList(); };
  document.getElementById("modeAvg").onclick = () => { state = { mode: "avg", sel: null }; renderGauge(); renderList(); };
  document.getElementById("onlyPred").onchange = renderList;
  document.getElementById("list").addEventListener("click", (e) => {
    if (e.target.closest("a")) return;
    const card = e.target.closest(".card");
    if (!card || !predsOf(VIDS.find((v) => v.id === card.dataset.id) || {}).length) return;
    state = { mode: "video", sel: card.dataset.id };
    renderGauge();
    renderList();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  const pill = document.getElementById("updatedPill");
  if (db.updatedAt) {
    pill.innerHTML = `<i></i>갱신 ${fmtDate(db.updatedAt)}`;
    document.getElementById("updated").textContent = `마지막 갱신: ${fmtDate(db.updatedAt)} · 매일 오전 11:59 자동 확인`;
  } else pill.remove();
}

main().catch((e) => {
  document.getElementById("list").innerHTML = `<p class="muted">데이터를 불러오지 못했어요. (${esc(e.message)})</p>`;
});
