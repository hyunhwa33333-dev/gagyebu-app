// 가계부 질문을 "기간 해석 + 집계 + 표 만들기"로 바꾸는 순수 함수 모음.
// 네트워크를 쓰지 않아서 숫자는 전부 서버 코드가 직접 계산해요 (AI가 계산하지 않아요).
"use strict";

const MAX_TABLES = 6;
const MAX_ROWS = 12;
const MAX_PERIODS = 3;

// ---------- 날짜 도구 (문자열 'YYYY-MM-DD' 기준) ----------
const pad = (n) => String(n).padStart(2, "0");
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const toUtc = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const fromUtc = (dt) => ymd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
const addDays = (s, n) => {
  const dt = toUtc(s);
  dt.setUTCDate(dt.getUTCDate() + n);
  return fromUtc(dt);
};
const lastDayOfMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const monthIndex = (y, m) => y * 12 + (m - 1); // 달을 연속된 숫자로
const fromMonthIndex = (i) => [Math.floor(i / 12), (i % 12) + 1];

// 한국 시간(UTC+9) 기준 오늘 날짜
function todayKST(now) {
  const t = now instanceof Date ? now.getTime() : Date.now();
  return new Date(t + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

// ---------- 표시 형식 ----------
const fmtWon = (n) => `${Math.round(Number(n) || 0).toLocaleString("en-US")}원`;
const fmtCount = (n) => `${n}건`;
const fmtPct = (part, total) => (total > 0 ? `${((part / total) * 100).toFixed(1)}%` : "0.0%");

// 사용자가 적은 글자(항목명 등)에서 줄바꿈·제어문자를 없애고 길이를 제한
function cleanText(v, max) {
  const s = String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return s.length > (max || 40) ? s.slice(0, max || 40) + "…" : s;
}

// ---------- 기간 해석 ----------
// 질문 속 기간 말을 찾아 [{label, from, to, note}] 로 돌려줘요. (최대 3개)
// range = { min, max } : 사용자 자료의 가장 이른/늦은 날짜 (없으면 null)
function parsePeriods(question, today, range) {
  const q = String(question || "");
  const [ty, tm] = today.split("-").map(Number);
  const found = []; // {idx, period}
  let masked = q;

  // 찾은 글자는 공백으로 가려서 다른 규칙과 겹치지 않게 해요
  const take = (re, build) => {
    let m;
    const g = new RegExp(re.source, "g");
    const hits = [];
    while ((m = g.exec(masked)) !== null) hits.push({ m, idx: m.index, len: m[0].length });
    for (const h of hits) {
      const p = build(h.m);
      if (p) found.push({ idx: h.idx, period: p });
    }
    masked = masked.replace(g, (s) => " ".repeat(s.length));
  };

  const monthPeriod = (y, m, label) => {
    const isCurrent = y === ty && m === tm;
    const from = ymd(y, m, 1);
    const to = isCurrent ? today : ymd(y, m, lastDayOfMonth(y, m));
    return {
      label,
      from,
      to,
      note: isCurrent ? `${label} = ${from} ~ ${to} (이번 달이라 1일부터 오늘까지)` : `${label} = ${from} ~ ${to}`,
    };
  };

  // 최근/지난 N개월
  take(/(?:최근|지난)\s*(\d{1,2})\s*개월/, (m) => {
    const n = Number(m[1]);
    if (n < 1 || n > 24) return null;
    const [y, mo] = fromMonthIndex(monthIndex(ty, tm) - (n - 1));
    const from = ymd(y, mo, 1);
    const label = `최근 ${n}개월`;
    return { label, from, to: today, note: `${label} = ${from} ~ ${today} (이번 달 포함, 시작일부터 오늘까지)` };
  });

  // 2026년 11월
  take(/(\d{4})\s*년\s*(\d{1,2})\s*월/, (m) => {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12) return null;
    return monthPeriod(y, mo, `${y}년 ${mo}월`);
  });

  // 작년 12월 / 올해 3월 / 내년 1월 : 해를 말로 붙인 경우
  take(/(작년|지난해|올해|금년|내년)\s*(\d{1,2})\s*월/, (m) => {
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12) return null;
    const word = m[1];
    const y = word === "내년" ? ty + 1 : word === "올해" || word === "금년" ? ty : ty - 1;
    return monthPeriod(y, mo, `${y}년 ${mo}월`);
  });

  // 그냥 11월 : 미래가 아닌 가장 가까운 해
  take(/(?<![0-9])(\d{1,2})\s*월/, (m) => {
    const mo = Number(m[1]);
    if (mo < 1 || mo > 12) return null;
    const y = mo > tm ? ty - 1 : ty;
    return monthPeriod(y, mo, `${mo}월`);
  });

  take(/이번\s*달|이달|당월|금월/, () => {
    const from = ymd(ty, tm, 1);
    return { label: "이번 달", from, to: today, note: `이번 달 = ${from} ~ ${today} (1일부터 오늘까지)` };
  });

  take(/지난\s*달|저번\s*달|전월/, () => {
    const [y, mo] = fromMonthIndex(monthIndex(ty, tm) - 1);
    const from = ymd(y, mo, 1);
    const to = ymd(y, mo, lastDayOfMonth(y, mo));
    return { label: "지난달", from, to, note: `지난달 = ${from} ~ ${to}` };
  });

  take(/올해|금년/, () => {
    const from = ymd(ty, 1, 1);
    return { label: "올해", from, to: today, note: `올해 = ${from} ~ ${today} (1월 1일부터 오늘까지)` };
  });

  take(/작년|지난해/, () => {
    const from = ymd(ty - 1, 1, 1);
    const to = ymd(ty - 1, 12, 31);
    return { label: "작년", from, to, note: `작년 = ${from} ~ ${to}` };
  });

  take(/오늘/, () => ({ label: "오늘", from: today, to: today, note: `오늘 = ${today}` }));
  take(/어제/, () => {
    const d = addDays(today, -1);
    return { label: "어제", from: d, to: d, note: `어제 = ${d}` };
  });

  const mondayOf = (s) => addDays(s, -((toUtc(s).getUTCDay() + 6) % 7));
  take(/이번\s*주/, () => {
    const from = mondayOf(today);
    return { label: "이번 주", from, to: today, note: `이번 주 = ${from} ~ ${today} (월요일부터 오늘까지)` };
  });
  take(/지난\s*주/, () => {
    const from = addDays(mondayOf(today), -7);
    const to = addDays(from, 6);
    return { label: "지난주", from, to, note: `지난주 = ${from} ~ ${to}` };
  });

  take(/전체|지금까지|모든|전\s*기간/, () => {
    if (range) return { label: "전체 기간", from: range.min, to: range.max, note: `전체 기간 = ${range.min} ~ ${range.max} (저장된 모든 내역)` };
    return { label: "전체 기간", from: null, to: null, note: "전체 기간 = 저장된 내역 없음" };
  });

  // 말한 순서대로, 같은 기간은 한 번만, 최대 3개
  found.sort((a, b) => a.idx - b.idx);
  const periods = [];
  const seen = new Set();
  for (const f of found) {
    const key = `${f.period.from}|${f.period.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    periods.push(f.period);
    if (periods.length >= MAX_PERIODS) break;
  }

  if (periods.length === 0) {
    const from = ymd(ty, tm, 1);
    return {
      defaultUsed: true,
      periods: [{ label: "이번 달", from, to: today, note: `기간을 말하지 않아 이번 달(${from} ~ ${today}, 1일부터 오늘까지)로 계산했어요.` }],
    };
  }
  return { defaultUsed: false, periods };
}

// ---------- 집계 ----------
function inRange(rows, from, to) {
  if (!from || !to) return [];
  return rows.filter((r) => r.date >= from && r.date <= to);
}

function sumBy(rows, keyFn) {
  const map = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    const e = map.get(k) || { key: k, sum: 0, count: 0 };
    e.sum += Number(r.amount) || 0;
    e.count += 1;
    map.set(k, e);
  }
  return [...map.values()];
}
const byAmountDesc = (a, b) => b.sum - a.sum || b.count - a.count || String(a.key).localeCompare(String(b.key), "ko");

function limitRows(rows, note) {
  if (rows.length > MAX_ROWS) return { rows: rows.slice(0, MAX_ROWS), note: note || `상위 ${MAX_ROWS}개만 보여 줘요.` };
  return { rows, note: undefined };
}

function rangeText(p) {
  return `${p.from} ~ ${p.to}`;
}

function summaryTable(p, rows, budgets) {
  const exp = rows.filter((r) => r.kind === "지출");
  const inc = rows.filter((r) => r.kind === "수입");
  const expSum = exp.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const incSum = inc.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const out = [
    ["지출 합계", fmtWon(expSum)],
    ["지출 건수", fmtCount(exp.length)],
    ["수입 합계", fmtWon(incSum)],
    ["수입 건수", fmtCount(inc.length)],
  ];
  let note;
  if (p.from.slice(0, 7) === p.to.slice(0, 7)) {
    const b = budgets.find((x) => x.month === p.from.slice(0, 7));
    if (b && Number(b.amount) > 0) {
      out.push(["예산", fmtWon(b.amount)]);
      out.push(["예산 대비 사용률", fmtPct(expSum, Number(b.amount))]);
      const [y, m] = p.from.split("-").map(Number);
      if (p.from !== ymd(y, m, 1) || p.to !== ymd(y, m, lastDayOfMonth(y, m))) note = "예산은 한 달 전체 기준이고, 사용률은 이 기간의 지출만 계산했어요.";
    }
  }
  return { title: `요약 (${rangeText(p)})`, columns: ["항목", "값"], align: ["left", "right"], rows: out, ...(note ? { note } : {}) };
}

function categoryTable(p, exp) {
  const total = exp.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const list = sumBy(exp, (r) => cleanText(r.category, 20) || "미분류").sort(byAmountDesc);
  const { rows, note } = limitRows(list.map((e, i) => [String(i + 1), e.key, fmtWon(e.sum), fmtCount(e.count), fmtPct(e.sum, total)]));
  return { title: `카테고리별 지출 (${rangeText(p)})`, columns: ["순위", "카테고리", "금액", "건수", "비중"], align: ["right", "left", "right", "right", "right"], rows, ...(note ? { note } : {}) };
}

function itemTable(p, exp, titlePrefix) {
  const list = sumBy(exp, (r) => cleanText(r.item, 40) || "(이름 없음)").sort(byAmountDesc).slice(0, 10);
  const rows = list.map((e, i) => [String(i + 1), e.key, fmtWon(e.sum), fmtCount(e.count)]);
  return { title: `${titlePrefix ? titlePrefix + " " : ""}항목별 지출 TOP 10 (${rangeText(p)})`, columns: ["순위", "항목", "금액", "건수"], align: ["right", "left", "right", "right"], rows };
}

function methodTable(p, exp) {
  const list = sumBy(exp, (r) => cleanText(r.method, 20) || "미입력").sort(byAmountDesc);
  const { rows, note } = limitRows(list.map((e) => [e.key, fmtWon(e.sum), fmtCount(e.count)]));
  return { title: `결제수단별 지출 (${rangeText(p)})`, columns: ["결제수단", "금액", "건수"], align: ["left", "right", "right"], rows, ...(note ? { note } : {}) };
}

function monthlyTable(p, exp) {
  const list = sumBy(exp, (r) => r.date.slice(0, 7)).sort((a, b) => (a.key < b.key ? -1 : 1));
  const cut = list.length > MAX_ROWS;
  const shown = cut ? list.slice(-MAX_ROWS) : list;
  return {
    title: `월별 지출 (${rangeText(p)})`,
    columns: ["월", "금액", "건수"],
    align: ["left", "right", "right"],
    rows: shown.map((e) => [e.key, fmtWon(e.sum), fmtCount(e.count)]),
    ...(cut ? { note: `최근 ${MAX_ROWS}개월만 보여 줘요.` } : {}),
  };
}

function comparisonTable(dataPeriods) {
  return {
    title: "기간별 비교",
    columns: ["기간", "지출 합계", "지출 건수", "수입 합계", "수입 건수"],
    align: ["left", "right", "right", "right", "right"],
    rows: dataPeriods.map(({ p, rows }) => {
      const exp = rows.filter((r) => r.kind === "지출");
      const inc = rows.filter((r) => r.kind === "수입");
      const s = (a) => a.reduce((x, r) => x + (Number(r.amount) || 0), 0);
      return [`${p.label} (${rangeText(p)})`, fmtWon(s(exp)), fmtCount(exp.length), fmtWon(s(inc)), fmtCount(inc.length)];
    }),
  };
}

// 질문의 키워드로 어떤 표를 보여 줄지 고르기
function pickKinds(q) {
  const k = new Set();
  if (/카테고리|분류|어디에|어디다/.test(q)) k.add("category");
  if (/항목|무엇|뭐|가장 많이|제일|큰|순위|top/i.test(q)) k.add("items");
  if (/결제|카드|현금|수단/.test(q)) k.add("method");
  if (/월별|추이|달마다/.test(q)) k.add("monthly");
  if (k.size === 0 && !/수입/.test(q)) {
    k.add("category");
    k.add("items");
  } else if (k.size === 0) {
    // 수입만 물었으면 요약만 (요약에 수입이 들어 있어요)
  }
  return k;
}

// ---------- 메인: 질문 + 자료 → 표들 ----------
// input: { question, rows, budgets, today }
function analyze(input) {
  const question = String(input.question || "");
  const rows = (input.rows || []).map((r) => ({
    date: String(r.date).slice(0, 10),
    kind: r.kind,
    item: r.item,
    amount: Number(r.amount) || 0,
    category: r.category,
    method: r.method == null ? "" : r.method,
  }));
  const budgets = (input.budgets || []).map((b) => ({ month: String(b.month).slice(0, 7), amount: Number(b.amount) || 0 }));
  const today = input.today || todayKST();

  let range = null;
  if (rows.length) {
    let min = rows[0].date;
    let max = rows[0].date;
    for (const r of rows) {
      if (r.date < min) min = r.date;
      if (r.date > max) max = r.date;
    }
    range = { min, max };
  }

  const parsed = parsePeriods(question, today, range);
  const periods = parsed.periods;
  const periodNote = periods.map((p) => p.note).join("; ");

  const withData = [];
  const noData = [];
  for (const p of periods) {
    const sub = inRange(rows, p.from, p.to);
    if (sub.length) withData.push({ p, rows: sub });
    else noData.push(p);
  }
  const labelOf = (p) => (p.from && p.to ? `${p.label} (${rangeText(p)})` : p.label);
  const noDataText = noData.length ? `${noData.map(labelOf).join(", ")}에는 기록이 없어요.` : "";

  const base = { periods, periodNote, defaultUsed: parsed.defaultUsed, range, noDataText, noDataPeriods: noData };

  if (withData.length === 0) {
    let answer;
    if (!range) answer = "아직 저장된 내역이 없어요.";
    else answer = `${noDataText} 기록이 있는 기간은 ${range.min} ~ ${range.max}예요.`;
    return { ...base, hasData: false, tables: [], answer };
  }

  // 이름이 정확히 들어 있는 카테고리·결제수단 (사용자 전체 자료 기준)
  const cats = [...new Set(rows.map((r) => r.category).filter(Boolean))].filter((c) => question.includes(c));
  const meths = [...new Set(rows.map((r) => r.method).filter(Boolean))].filter((m) => question.includes(m));

  const kinds = pickKinds(question);
  const perPeriod = withData.map(({ p, rows: sub }) => {
    const exp = sub.filter((r) => r.kind === "지출");
    const list = [summaryTable(p, sub, budgets)];
    if (exp.length) {
      if (kinds.has("category")) list.push(categoryTable(p, exp));
      if (kinds.has("items")) list.push(itemTable(p, exp));
      if (kinds.has("method")) list.push(methodTable(p, exp));
      if (kinds.has("monthly") && p.from.slice(0, 7) !== p.to.slice(0, 7)) list.push(monthlyTable(p, exp));
      for (const c of cats.slice(0, 2)) {
        const f = exp.filter((r) => r.category === c);
        if (f.length) list.push(itemTable(p, f, `‘${cleanText(c, 20)}’`));
      }
      for (const m of meths.slice(0, 2)) {
        const f = exp.filter((r) => r.method === m);
        if (f.length) list.push(itemTable(p, f, `‘${cleanText(m, 20)}’ 결제`));
      }
    }
    return list;
  });

  // 기간이 여러 개면 비교표를 앞에 두고, 기간별 표를 번갈아 담아 최대 6개로 자르기
  const tables = [];
  if (periods.length >= 2 && withData.length >= 2) tables.push(comparisonTable(withData));
  for (let i = 0; tables.length < MAX_TABLES; i++) {
    let added = false;
    for (const list of perPeriod) {
      if (i < list.length && tables.length < MAX_TABLES) {
        tables.push(list[i]);
        added = true;
      }
    }
    if (!added) break;
  }

  return { ...base, hasData: true, tables, answer: "" };
}

// Gemini에 보낼 표 글자 (화면에 보이는 표와 똑같은 내용만)
function tablesToText(tables) {
  return tables
    .map((t) => {
      const lines = [`[${t.title}]`, t.columns.join(" | ")];
      for (const r of t.rows) lines.push(r.join(" | "));
      if (t.note) lines.push(`(참고: ${t.note})`);
      return lines.join("\n");
    })
    .join("\n\n");
}

module.exports = { todayKST, parsePeriods, analyze, tablesToText, fmtWon, fmtCount, fmtPct, cleanText };
