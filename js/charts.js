// 가계부 앱 — 차트 그리기 (라이브러리 없이 SVG만 사용)
// renderDonut / renderBars / renderTrend 세 함수를 app.js에서 불러 써요.

const NS = "http://www.w3.org/2000/svg";
const EMPTY_TEXT = "아직 보여줄 지출이 없어요";
const TAU = Math.PI * 2;

let uidCounter = 0;
const aborts = new WeakMap(); // el -> AbortController (다시 그릴 때 이벤트 정리)

/* ───────── 작은 도우미들 ───────── */

const round2 = (n) => Math.round(n * 100) / 100;
const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);
const defaultFormat = (n) => Math.round(Number(n) || 0).toLocaleString("ko-KR") + "원";

function svgEl(tag, attrs, parent) {
  const node = document.createElementNS(NS, tag);
  if (attrs) for (const k in attrs) node.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(node);
  return node;
}

function prefersReducedMotion() {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// 이전 그림의 이벤트를 걷어내고 컨테이너를 비운 뒤, 새 이벤트용 signal을 돌려줘요.
function prepare(el) {
  const old = aborts.get(el);
  if (old) old.abort();
  const ac = new AbortController();
  aborts.set(el, ac);
  el.replaceChildren();
  return ac.signal;
}

function showEmpty(el) {
  const p = document.createElement("p");
  p.className = "chart-empty";
  p.textContent = EMPTY_TEXT;
  el.appendChild(p);
}

// 12.0 -> "12", 1.25 -> "1.3" (100 이상이면 정수)
function trimNum(x) {
  return x >= 100 ? String(Math.round(x)) : String(Math.round(x * 10) / 10);
}

// 짧은 한국어 금액: 0, 5,000, 1.2만, 50만, 1.5억
export function compactKo(n) {
  n = Math.round(Number(n) || 0);
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1e8) return sign + trimNum(abs / 1e8) + "억";
  if (abs >= 1e4) return sign + trimNum(abs / 1e4) + "만";
  return sign + abs.toLocaleString("ko-KR");
}

// 눈금: 0 포함 최대 3칸(선 4개 이하), 깔끔한 숫자로
export function niceTicks(max) {
  if (!(max > 0)) return { step: 1, top: 1, ticks: [0, 1] };
  const rough = max / 3;
  const mag = Math.pow(10, Math.floor(Math.log10(rough)));
  const f = rough / mag;
  const m = [1, 2, 2.5, 5, 10].find((x) => x >= f - 1e-9) || 10;
  const step = Math.max(1, m * mag);
  const count = Math.max(1, Math.ceil(max / step - 1e-9));
  const ticks = [];
  for (let i = 0; i <= count; i++) ticks.push(step * i);
  return { step, top: step * count, ticks };
}

// 원호 경로. 시작=끝이면 아무것도 안 그려지므로 최소/최대 각도를 보정해요.
export function arcPath(cx, cy, r, a0, a1) {
  let sweep = a1 - a0;
  if (sweep < 0.001) sweep = 0.001;
  if (sweep > TAU - 0.001) sweep = TAU - 0.001;
  const e = a0 + sweep;
  const x0 = cx + r * Math.cos(a0);
  const y0 = cy + r * Math.sin(a0);
  const x1 = cx + r * Math.cos(e);
  const y1 = cy + r * Math.sin(e);
  const large = sweep > Math.PI ? 1 : 0;
  return `M${round2(x0)} ${round2(y0)}A${r} ${r} 0 ${large} 1 ${round2(x1)} ${round2(y1)}`;
}

// 도넛 조각 각도 계산 (둥근 끝 + 작은 틈). 너무 작은 조각은 뭉툭한 끝으로.
export function sliceAngles(start, sweep, r, w) {
  const gap = 0.06;
  const cap = w / 2 / r;
  if (sweep >= 0.4) {
    return { a0: start + gap / 2 + cap, a1: start + sweep - gap / 2 - cap, round: true };
  }
  const pad = Math.min(0.015, sweep / 4);
  return { a0: start + pad, a1: Math.max(start + sweep - pad, start + pad + 0.002), round: false };
}

// 안 보이는 큰 터치 영역
function hitRect(parent, x, y, w, h) {
  return svgEl("rect", { x: round2(x), y: round2(y), width: round2(w), height: round2(h), fill: "#000", "fill-opacity": "0", "data-hit": "" }, parent);
}

function glowFilter(parent, id, w, h, blur) {
  const f = svgEl("filter", { id, x: 0, y: 0, width: w, height: h, filterUnits: "userSpaceOnUse" }, parent);
  svgEl("feGaussianBlur", { in: "SourceGraphic", stdDeviation: blur, result: "b" }, f);
  const mg = svgEl("feMerge", null, f);
  svgEl("feMergeNode", { in: "b" }, mg);
  svgEl("feMergeNode", { in: "SourceGraphic" }, mg);
}

function gradient(parent, id, c0, c1) {
  const g = svgEl("linearGradient", { id, x1: 0, y1: 0, x2: 0, y2: 1 }, parent);
  svgEl("stop", { offset: "0", "stop-color": c0 }, g);
  svgEl("stop", { offset: "1", "stop-color": c1 }, g);
}

// 막대가 바닥에서 자라나는 효과
function grow(node, base, delay) {
  if (prefersReducedMotion() || typeof node.animate !== "function") return;
  node.style.transformOrigin = `0px ${base}px`;
  node.animate([{ transform: "scaleY(0)" }, { transform: "scaleY(1)" }], {
    duration: 650,
    delay,
    easing: "cubic-bezier(.2,.8,.2,1)",
    fill: "backwards",
  });
}

// 말풍선(툴팁): el 안에 하나만 만들어요.
function makeTip(el) {
  if (typeof getComputedStyle === "function" && getComputedStyle(el).position === "static") {
    el.style.position = "relative";
  }
  const tip = document.createElement("div");
  tip.className = "chart-tip";
  tip.setAttribute("role", "tooltip");
  tip.style.position = "absolute";
  tip.style.pointerEvents = "none";
  tip.style.whiteSpace = "nowrap";
  const title = document.createElement("b");
  title.className = "chart-tip-title";
  const value = document.createElement("span");
  value.className = "chart-tip-value";
  tip.append(title, value);
  el.appendChild(tip);
  return {
    show(target, t, v) {
      title.textContent = t;
      value.textContent = v;
      tip.classList.add("is-show");
      tip.style.left = "0px"; // 폭을 정확히 재기 위해
      const er = el.getBoundingClientRect();
      const tr = target.getBoundingClientRect();
      const half = tip.offsetWidth / 2 + 4;
      let x = tr.left + tr.width / 2 - er.left;
      x = er.width <= half * 2 ? er.width / 2 : clamp(x, half, er.width - half);
      const y = Math.max(tr.top - er.top, tip.offsetHeight * 1.1 + 2);
      tip.style.left = Math.round(x) + "px";
      tip.style.top = Math.round(y) + "px";
    },
    hide() {
      tip.classList.remove("is-show");
    },
  };
}

// 차트 바깥을 누르면(터치 포함) 말풍선을 닫아요.
function closeOnOutsidePress(el, signal, hide) {
  document.addEventListener(
    "pointerdown",
    (e) => {
      const t = e.target;
      const inside = t && typeof t.closest === "function" && el.contains(t) && t.closest("[data-hit]");
      if (!inside) hide();
    },
    { signal }
  );
}

/* ───────── 도넛 ───────── */

export function renderDonut(el, data, opts) {
  opts = opts || {};
  const fmt = opts.format || defaultFormat;
  const signal = prepare(el);
  const items = (Array.isArray(data) ? data : []).filter((d) => d && Number(d.value) > 0);
  const total = items.reduce((s, d) => s + Number(d.value), 0);
  if (!items.length || !(total > 0)) {
    showEmpty(el);
    return;
  }

  const uid = ++uidCounter;
  const S = 220, C = 110, R = 82, W = 20, WH = 25;
  const svg = svgEl("svg", {
    class: "donut-svg",
    viewBox: `0 0 ${S} ${S}`,
    width: "100%",
    preserveAspectRatio: "xMidYMid meet",
    role: "img",
    "aria-label": "카테고리별 지출 도넛 그래프",
  });
  svg.style.display = "block";
  svg.style.overflow = "visible";
  const defs = svgEl("defs", null, svg);
  const glowId = `dg-${uid}`;
  glowFilter(defs, glowId, S, S, 4);

  // 배경 트랙
  svgEl("circle", { cx: C, cy: C, r: R, fill: "none", stroke: "#ffffff", "stroke-opacity": "0.06", "stroke-width": W }, svg);

  const reduced = prefersReducedMotion();
  const segs = [];
  let start = -Math.PI / 2;
  items.forEach((d, i) => {
    const v = Number(d.value);
    const sweep = (v / total) * TAU;
    const color = d.color || "#7c5cff";
    let seg;
    if (items.length === 1) {
      // 100%: 호 대신 완전한 원 (위쪽에서 시작)
      seg = svgEl("circle", { cx: C, cy: C, r: R, transform: `rotate(-90 ${C} ${C})`, "stroke-linecap": "butt" }, svg);
    } else {
      const a = sliceAngles(start, sweep, R, W);
      seg = svgEl("path", { d: arcPath(C, C, R, a.a0, a.a1), "stroke-linecap": a.round ? "round" : "butt" }, svg);
    }
    seg.setAttribute("class", "donut-seg");
    seg.setAttribute("fill", "none");
    seg.setAttribute("stroke", color);
    seg.setAttribute("stroke-width", W);
    seg.setAttribute("pathLength", "1");
    seg.setAttribute("stroke-dasharray", "1 1");
    seg.setAttribute("tabindex", "0");
    seg.setAttribute("data-hit", "");
    seg.setAttribute("role", "img");
    const pct = Math.round((v / total) * 100);
    seg.setAttribute("aria-label", `${d.label} ${fmt(v)} (${pct < 1 ? "1% 미만" : pct + "%"})`);
    seg.style.cursor = "pointer";
    segs.push({ node: seg, d, v, pct });
    if (!reduced && typeof seg.animate === "function") {
      seg.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], {
        duration: 750,
        delay: i * 90,
        easing: "cubic-bezier(.3,.7,.2,1)",
        fill: "backwards",
      });
    }
    start += sweep;
  });

  // 가운데 글자
  const label = svgEl("text", { class: "donut-center-label", x: C, y: C - 6, "text-anchor": "middle", fill: "#a3a3c2", "font-size": 12 }, svg);
  const value = svgEl("text", { class: "donut-center-value", x: C, y: C + 20, "text-anchor": "middle", fill: "#f5f5ff", "font-size": 22, "font-weight": 700 }, svg);
  label.style.pointerEvents = "none";
  value.style.pointerEvents = "none";
  const setCenter = (l, v) => {
    label.textContent = l;
    value.textContent = v;
    value.setAttribute("font-size", String(v).length > 9 ? 17 : String(v).length > 7 ? 19 : 22);
  };
  const resetCenter = () => setCenter(opts.centerLabel || "", opts.centerValue || "");
  resetCenter();

  el.appendChild(svg);
  const tip = makeTip(el);

  let cur = -1;
  function deactivate() {
    if (cur < 0) return;
    cur = -1;
    segs.forEach((s) => {
      s.node.classList.remove("is-hover");
      s.node.setAttribute("stroke-width", W);
      s.node.removeAttribute("filter");
      s.node.removeAttribute("opacity");
    });
    resetCenter();
    tip.hide();
  }
  function activate(i) {
    if (cur === i) return;
    deactivate();
    cur = i;
    segs.forEach((s, j) => {
      if (j === i) {
        s.node.classList.add("is-hover");
        s.node.setAttribute("stroke-width", WH);
        s.node.setAttribute("filter", `url(#${glowId})`);
      } else {
        s.node.setAttribute("opacity", "0.45");
      }
    });
    const s = segs[i];
    setCenter(s.d.label, s.pct < 1 ? "<1%" : s.pct + "%");
    tip.show(s.node, s.d.label, fmt(s.v));
  }
  segs.forEach((s, i) => {
    s.node.addEventListener("pointerenter", () => activate(i), { signal });
    s.node.addEventListener("pointerleave", (e) => { if (e.pointerType !== "touch") deactivate(); }, { signal });
    s.node.addEventListener("focus", () => activate(i), { signal });
    s.node.addEventListener("blur", deactivate, { signal });
  });
  closeOnOutsidePress(el, signal, deactivate);
}

/* ───────── 일별 막대 ───────── */

export function renderBars(el, data, opts) {
  opts = opts || {};
  const fmt = opts.format || defaultFormat;
  const signal = prepare(el);
  const days = Array.isArray(data) ? data : [];
  const vals = days.map((d) => Math.max(0, Number(d && d.value) || 0));
  const max = vals.reduce((m, v) => Math.max(m, v), 0);
  if (!days.length || !(max > 0)) {
    showEmpty(el);
    return;
  }

  const uid = ++uidCounter;
  const W = 640, H = 240, L = 46, RT = 8, T = 14, B = 26;
  const pw = W - L - RT, ph = H - T - B, base = T + ph;
  const n = days.length;
  const { ticks, top } = niceTicks(max);
  const maxIdx = vals.indexOf(max);
  const today = Number.isInteger(opts.todayIndex) ? opts.todayIndex : -1;

  const svg = svgEl("svg", {
    class: "bars-svg",
    viewBox: `0 0 ${W} ${H}`,
    width: "100%",
    preserveAspectRatio: "xMidYMid meet",
    role: "group",
    tabindex: "0",
    "aria-label": "날짜별 지출 막대 그래프 (좌우 화살표로 날짜 이동)",
  });
  svg.style.display = "block";
  svg.style.overflow = "visible";
  const defs = svgEl("defs", null, svg);
  const gN = `bg-${uid}`, gM = `bm-${uid}`, fG = `bf-${uid}`;
  gradient(defs, gN, "#7c5cff", "#22d3ee");
  gradient(defs, gM, "#f472b6", "#fbbf24");
  glowFilter(defs, fG, W, H, 4);

  // 가로 눈금선 + 숫자
  ticks.forEach((t) => {
    const y = round2(base - (t / top) * ph);
    svgEl("line", { class: "grid-line", x1: L, x2: W - RT, y1: y, y2: y, stroke: "#ffffff", "stroke-opacity": t === 0 ? "0.16" : "0.07", "stroke-dasharray": t === 0 ? "none" : "3 5" }, svg);
    const tx = svgEl("text", { class: "axis-label", x: L - 8, y: y + 4, "text-anchor": "end", fill: "#a3a3c2", "font-size": 11 }, svg);
    tx.textContent = compactKo(t);
  });

  // x 라벨: 1,5,10,15,20,25 + 마지막 날(앞 라벨과 3칸 이상 떨어질 때)
  const slot = pw / n;
  const shown = new Set();
  for (let i = 0; i < n; i++) {
    const day = i + 1;
    if (day === 1 || (day % 5 === 0 && day <= 25)) shown.add(i);
  }
  const lastShown = Math.max(...shown);
  if (n - 1 !== lastShown && n - 1 - lastShown >= 3) shown.add(n - 1);

  const bw = Math.max(3, Math.min(14, slot * 0.58));
  const bars = [];
  days.forEach((d, i) => {
    const v = vals[i];
    const cx = L + slot * i + slot / 2;
    const g = svgEl("g", { class: "bar-group" }, svg);
    hitRect(g, L + slot * i, T, slot, ph + B - 4).style.cursor = "pointer";
    const h = v > 0 ? Math.max(4, (v / top) * ph) : 3;
    const isMax = i === maxIdx;
    const attrs = {
      class: "bar" + (isMax ? " is-max" : "") + (i === today ? " is-today" : ""),
      x: round2(cx - bw / 2),
      y: round2(base - h),
      width: round2(bw),
      height: round2(h),
      rx: round2(Math.min(bw / 2, h / 2)),
      fill: v > 0 ? `url(#${isMax ? gM : gN})` : "#ffffff",
    };
    if (v <= 0) attrs["fill-opacity"] = "0.14";
    if (isMax) attrs.filter = `url(#${fG})`;
    if (i === today) {
      attrs.stroke = "#ffffff";
      attrs["stroke-opacity"] = "0.85";
      attrs["stroke-width"] = "1.2";
    }
    const bar = svgEl("rect", attrs, g);
    bar.style.pointerEvents = "none";
    grow(bar, base, Math.min(i * 14, 450));
    bars.push({ g, bar, isMax });
    if (shown.has(i)) {
      const lt = svgEl("text", { class: "axis-label" + (i === today ? " is-today" : ""), x: round2(cx), y: H - 7, "text-anchor": "middle", fill: i === today ? "#f5f5ff" : "#a3a3c2", "font-size": 11 }, svg);
      lt.textContent = d.label != null ? d.label : String(i + 1);
    }
  });

  el.appendChild(svg);
  const tip = makeTip(el);

  let cur = -1;
  function deactivate() {
    if (cur < 0) return;
    const b = bars[cur];
    b.bar.classList.remove("is-hover");
    if (!b.isMax) b.bar.removeAttribute("filter");
    cur = -1;
    tip.hide();
  }
  function activate(i) {
    if (cur === i) return;
    deactivate();
    cur = i;
    const b = bars[i];
    b.bar.classList.add("is-hover");
    b.bar.setAttribute("filter", `url(#${fG})`);
    tip.show(b.bar, days[i].title || days[i].label, fmt(vals[i]));
  }
  bars.forEach((b, i) => {
    b.g.addEventListener("pointerenter", () => activate(i), { signal });
    b.g.addEventListener("pointerleave", (e) => { if (e.pointerType !== "touch") deactivate(); }, { signal });
  });
  closeOnOutsidePress(el, signal, deactivate);

  // 키보드: 차트에 포커스 후 ← → Home End
  svg.addEventListener("focus", () => {
    let kb = true;
    try { kb = svg.matches(":focus-visible"); } catch (_) { /* 오래된 브라우저 */ }
    if (kb) activate(today >= 0 && today < n ? today : maxIdx);
  }, { signal });
  svg.addEventListener("blur", deactivate, { signal });
  svg.addEventListener("keydown", (e) => {
    let i = cur < 0 ? (today >= 0 ? today : 0) : cur;
    if (e.key === "ArrowRight") i = Math.min(n - 1, i + 1);
    else if (e.key === "ArrowLeft") i = Math.max(0, i - 1);
    else if (e.key === "Home") i = 0;
    else if (e.key === "End") i = n - 1;
    else return;
    e.preventDefault();
    activate(i);
  }, { signal });
}

/* ───────── 최근 6개월 ───────── */

export function renderTrend(el, data, opts) {
  opts = opts || {};
  const fmt = opts.format || defaultFormat;
  const signal = prepare(el);
  const items = Array.isArray(data) ? data : [];
  const vals = items.map((d) => Math.max(0, Number(d && d.value) || 0));
  const max = vals.reduce((m, v) => Math.max(m, v), 0);
  if (!items.length || !(max > 0)) {
    showEmpty(el);
    return;
  }

  const uid = ++uidCounter;
  const W = 640, H = 220, L = 16, RT = 16, T = 36, B = 30;
  const pw = W - L - RT, ph = H - T - B, base = T + ph;
  const n = items.length;
  const slot = pw / n;
  const bw = Math.min(64, slot * 0.56);

  const svg = svgEl("svg", {
    class: "trend-svg",
    viewBox: `0 0 ${W} ${H}`,
    width: "100%",
    preserveAspectRatio: "xMidYMid meet",
    role: "group",
    "aria-label": "최근 6개월 지출 흐름",
  });
  svg.style.display = "block";
  svg.style.overflow = "visible";
  const defs = svgEl("defs", null, svg);
  const gN = `tg-${uid}`, gA = `ta-${uid}`, fG = `tf-${uid}`;
  gradient(defs, gN, "#7c5cff", "#22d3ee");
  gradient(defs, gA, "#f472b6", "#fbbf24");
  glowFilter(defs, fG, W, H, 5);

  svgEl("line", { class: "grid-line", x1: L, x2: W - RT, y1: base, y2: base, stroke: "#ffffff", "stroke-opacity": "0.14" }, svg);

  const nodes = [];
  items.forEach((d, i) => {
    const v = vals[i];
    const cx = L + slot * i + slot / 2;
    const active = !!d.active;
    const g = svgEl("g", { class: "trend-item" }, svg);
    hitRect(g, L + slot * i, 0, slot, H).style.cursor = "pointer";
    const h = v > 0 ? Math.max(6, (v / max) * ph) : 4;
    const attrs = {
      class: "trend-bar" + (active ? " is-active" : ""),
      x: round2(cx - bw / 2),
      y: round2(base - h),
      width: round2(bw),
      height: round2(h),
      rx: round2(Math.min(12, bw / 2, h / 2)),
      fill: v > 0 ? `url(#${active ? gA : gN})` : "#ffffff",
      tabindex: "0",
      role: "button",
      "aria-pressed": active ? "true" : "false",
      "aria-label": `${d.label} ${fmt(v)}`,
    };
    if (v <= 0) attrs["fill-opacity"] = "0.14";
    if (active) attrs.filter = `url(#${fG})`;
    const bar = svgEl("rect", attrs, g);
    bar.style.cursor = "pointer";
    bar.setAttribute("data-hit", "");
    grow(bar, base, i * 70);

    const vt = svgEl("text", { class: "trend-value", x: round2(cx), y: round2(base - h - 9), "text-anchor": "middle", fill: "#f5f5ff", "font-size": 13, "font-weight": active ? 700 : 600 }, svg);
    vt.textContent = compactKo(v);
    vt.style.pointerEvents = "none";
    if (!prefersReducedMotion() && typeof vt.animate === "function") {
      vt.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500, delay: 250 + i * 70, fill: "backwards" });
    }
    const lt = svgEl("text", { class: "axis-label", x: round2(cx), y: H - 8, "text-anchor": "middle", fill: active ? "#f5f5ff" : "#a3a3c2", "font-size": 12 }, svg);
    lt.textContent = d.label;
    lt.style.pointerEvents = "none";
    nodes.push({ g, bar });
  });

  el.appendChild(svg);
  const tip = makeTip(el);

  let cur = -1;
  function deactivate() {
    if (cur < 0) return;
    nodes[cur].bar.classList.remove("is-hover");
    cur = -1;
    tip.hide();
  }
  function activate(i) {
    if (cur === i) return;
    deactivate();
    cur = i;
    nodes[i].bar.classList.add("is-hover");
    tip.show(nodes[i].bar, items[i].label, fmt(vals[i]));
  }
  const select = (i) => {
    if (typeof opts.onSelect === "function") opts.onSelect(i);
  };
  nodes.forEach((nd, i) => {
    nd.g.addEventListener("pointerenter", () => activate(i), { signal });
    nd.g.addEventListener("pointerleave", (e) => { if (e.pointerType !== "touch") deactivate(); }, { signal });
    nd.g.addEventListener("click", () => select(i), { signal });
    nd.bar.addEventListener("focus", () => activate(i), { signal });
    nd.bar.addEventListener("blur", deactivate, { signal });
    nd.bar.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
        e.preventDefault();
        select(i);
      }
    }, { signal });
  });
  closeOnOutsidePress(el, signal, deactivate);
}
