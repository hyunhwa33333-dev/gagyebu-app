// 가계부 앱 — 화면 전체를 지휘하는 파일 (상태 하나 + render() 하나)
import * as store from "./store.js";
import { parseFiles } from "./importer.js";
import { renderDonut, renderBars, renderTrend } from "./charts.js";
import { CATEGORIES, INCOME_CATEGORIES, METHODS, categoryInfo } from "./categories.js";
import { SAMPLE } from "./sample-data.js";
import { initChat, showChat, hideChat } from "./chat.js";

/* ───────── 작은 도구들 ───────── */
const $ = (id) => document.getElementById(id);
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const pad = (n) => String(n).padStart(2, "0");
const won = (n) => n.toLocaleString("ko-KR") + "원";
const formatNum = (n) => Math.round(n).toLocaleString("ko-KR");
const chartFormat = (n) => n.toLocaleString("ko-KR") + "원";

// 로컬 달력 기준 "YYYY-MM-DD" (toISOString 쓰지 않음)
function dateStr(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function parseDate(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  return dateStr(parseDate(s)) === s;
}
const monthOf = (date) => date.slice(0, 7);
function monthLabel(key) {
  const [y, m] = key.split("-").map(Number);
  return `${y}년 ${m}월`;
}
function shiftMonth(key, delta) {
  const [y, m] = key.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}
function daysInMonth(key) {
  const [y, m] = key.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}
const currentMonth = () => monthOf(dateStr(new Date()));
// "12월 3일 (목)"
function dayLabel(date) {
  const d = parseDate(date);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS[d.getDay()]})`;
}
// 숫자만 남기기
const digitsOf = (s) => String(s).replace(/\D/g, "");
const sum = (list) => list.reduce((a, t) => a + t.amount, 0);

/* ───────── 상태 ───────── */
const state = {
  all: [], // 모든 내역 (날짜 내림차순)
  month: currentMonth(), // "YYYY-MM"
  filterCategory: null,
  search: "",
  budget: null, // 선택된 달의 예산
};
const budgetCache = new Map(); // 달 -> 예산(없으면 null)
let budgetToken = 0; // 늦게 도착한 예산 응답 무시용
let editingId = null; // 수정 중인 내역 id
let importing = false;

function sortAll() {
  // 안정 정렬: 같은 날짜는 기존 순서(새로 넣은 것이 앞) 유지
  state.all.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}
const monthTxs = () => state.all.filter((t) => monthOf(t.date) === state.month);

/* ───────── 토스트 ───────── */
const TOAST_ICONS = { success: "✅", error: "⚠️", info: "💡" };
function toast(message, type = "info") {
  const node = $("tpl-toast").content.firstElementChild.cloneNode(true);
  node.classList.add(`toast--${type}`);
  node.querySelector(".toast-icon").textContent = TOAST_ICONS[type] || "💡";
  node.querySelector(".toast-text").textContent = message;
  $("toasts").appendChild(node);
  setTimeout(() => {
    node.classList.add("is-leaving");
    setTimeout(() => node.remove(), 300);
  }, 3200);
}
const errMsg = (err) => (err && err.message) || "문제가 생겼어요. 잠시 뒤 다시 해 주세요.";

/* ───────── 숫자 카운트업 ───────── */
function setNumber(el, target) {
  const from = el._val ?? 0;
  el._val = target;
  if (el._raf) cancelAnimationFrame(el._raf);
  if (reduceMotion() || from === target) {
    el.textContent = formatNum(target);
    return;
  }
  const start = performance.now();
  const dur = 700;
  const tick = (now) => {
    const t = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - t, 3); // easeOutCubic
    el.textContent = formatNum(from + (target - from) * eased);
    if (t < 1) el._raf = requestAnimationFrame(tick);
    else el.textContent = formatNum(target);
  };
  el._raf = requestAnimationFrame(tick);
}

/* ───────── 화면 전환: 부팅 / 로그인 / 앱 ───────── */
function showAuth(message = "") {
  hideChat(); // 로그인 화면에서는 AI 도우미를 숨기고 대화도 지운다
  $("boot").hidden = true;
  $("app").hidden = true;
  $("auth-screen").hidden = false;
  $("auth-msg").textContent = message;
  $("auth-msg").style.color = "";
  $("auth-password").value = "";
}

function applyModeUI(user) {
  const mode = store.getMode();
  const badge = $("mode-badge");
  const demo = mode === "demo";
  badge.textContent = demo ? "데모" : "클라우드";
  badge.classList.toggle("badge--demo", demo);
  badge.classList.toggle("badge--cloud", !demo);
  $("user-email").textContent = (user && user.email) || "";
  $("demo-banner").hidden = !demo;
  $("btn-go-login").hidden = !(demo && store.isConfigured());
  const logout = $("btn-logout");
  if (demo) {
    logout.hidden = !store.isConfigured();
    logout.textContent = "로그인";
  } else {
    logout.hidden = false;
    logout.textContent = "로그아웃";
  }
}

async function enterApp(user) {
  $("boot").hidden = true;
  $("auth-screen").hidden = true;
  $("app").hidden = false;
  applyModeUI(user);
  // AI 도우미는 클라우드(로그인) 모드에서만 보인다. 둘러보기에서는 숨김
  if (store.getMode() === "supabase") showChat();
  else hideChat();
  const loaded = await loadData(true);
  if (loaded) await seedDefaultData(user);
}

/* ───────── 지정한 계정에 엑셀 자료 자동 올리기 ───────── */
// 이메일을 코드에 그대로 적지 않으려고 지문(SHA-256)으로 비교한다.
const DEFAULT_DATA_ACCOUNTS = ["503464bb62c8bae9141908e6b15a2f7c45ed212a33df307e4f11259ce3ff9074"];
const DEFAULT_DATA_FLAG = "default_data_loaded";

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const sampleRows = () =>
  SAMPLE.map(([date, kind, item, amount, category, method]) => ({ date, kind, item, amount, category, method }));

// 지정 계정이 처음 로그인했고 내역이 비어 있으면, 엑셀 자료(7~12월)를 한 번만 올린다.
async function seedDefaultData(user) {
  if (store.getMode() !== "supabase" || !user || !user.email) return;
  if (state.all.length || importing) return;
  importing = true;
  try {
    const hash = await sha256Hex(user.email.trim().toLowerCase());
    if (!DEFAULT_DATA_ACCOUNTS.includes(hash)) return;
    if (await store.getUserFlag(DEFAULT_DATA_FLAG)) return; // 이미 한 번 넣은 계정
    $("app").classList.add("is-loading");
    await insertRows(sampleRows(), 0);
    await store.setUserFlag(DEFAULT_DATA_FLAG);
  } catch (err) {
    toast(errMsg(err), "error");
  } finally {
    importing = false;
    $("app").classList.remove("is-loading");
  }
}

// 내역·예산 불러오기. jump=true면 첫 화면처럼 달을 고른다
async function loadData(jump) {
  const app = $("app");
  app.classList.add("is-loading");
  try {
    state.all = await store.listAll();
    sortAll();
    budgetCache.clear();
    state.month = currentMonth();
    if (jump && state.all.length && !state.all.some((t) => monthOf(t.date) === state.month)) {
      state.month = state.all.reduce((m, t) => (monthOf(t.date) > m ? monthOf(t.date) : m), "0000-00");
    }
    state.filterCategory = null;
    state.search = "";
    $("tx-search").value = "";
    state.budget = null;
    render();
    await loadBudget();
    return true;
  } catch (err) {
    toast(errMsg(err), "error");
    return false;
  } finally {
    app.classList.remove("is-loading");
  }
}

// 선택된 달의 예산 가져오기
async function loadBudget() {
  const month = state.month;
  if (budgetCache.has(month)) {
    state.budget = budgetCache.get(month);
    renderBudget();
    return;
  }
  const token = ++budgetToken;
  try {
    const value = await store.getBudget(month);
    budgetCache.set(month, value ?? null);
    if (token !== budgetToken) return;
    state.budget = value ?? null;
    renderBudget();
  } catch (err) {
    if (token === budgetToken) toast(errMsg(err), "error");
  }
}

function setMonth(key) {
  if (key === state.month) return;
  state.month = key;
  state.filterCategory = null;
  const cached = budgetCache.has(key) ? budgetCache.get(key) : null;
  state.budget = cached;
  render();
  if (!budgetCache.has(key)) loadBudget();
}

/* ───────── render: 화면 전체 그리기 ───────── */
function render() {
  const txs = monthTxs();
  const cats = new Set(txs.map((t) => t.category));
  if (state.filterCategory && !cats.has(state.filterCategory)) state.filterCategory = null;

  $("month-label").textContent = monthLabel(state.month);
  renderSummary(txs);
  renderBudget();
  renderCharts(txs);
  renderChips(txs);
  renderList();
}

// 요약 숫자
function renderSummary(txs) {
  const expenses = txs.filter((t) => t.kind === "지출");
  const incomes = txs.filter((t) => t.kind === "수입");
  const expense = sum(expenses);
  const income = sum(incomes);

  setNumber($("total-expense"), expense);
  setNumber($("total-income"), income);
  setNumber($("balance"), income - expense);
  $("balance").classList.toggle("is-negative", income - expense < 0);

  const days = state.month === currentMonth() ? new Date().getDate() : daysInMonth(state.month);
  setNumber($("daily-avg"), Math.round(expense / days));

  const top = expenses.reduce((a, t) => (!a || t.amount > a.amount ? t : a), null);
  $("top-item").textContent = top ? top.item : "–";
  $("top-item-amount").textContent = top ? won(top.amount) : "";
  $("tx-count").textContent = String(txs.length);

  renderCompare(expense);
}

// 지난달과 비교
function renderCompare(expense) {
  const chip = $("compare-chip");
  chip.classList.remove("is-up", "is-down");
  const prev = sum(monthTxsOf(shiftMonth(state.month, -1)).filter((t) => t.kind === "지출"));
  if (!prev) {
    chip.textContent = "지난달 자료 없음";
    return;
  }
  const pct = Math.round((Math.abs(expense - prev) / prev) * 100);
  if (expense > prev) {
    chip.textContent = `지난달보다 ${pct}% 더 썼어요 ▲`;
    chip.classList.add("is-up");
  } else if (expense < prev) {
    chip.textContent = `지난달보다 ${pct}% 덜 썼어요 ▼`;
    chip.classList.add("is-down");
  } else {
    chip.textContent = "지난달과 똑같이 썼어요";
  }
}
const monthTxsOf = (key) => state.all.filter((t) => monthOf(t.date) === key);

// 예산 링
function renderBudget() {
  const spent = sum(monthTxs().filter((t) => t.kind === "지출"));
  const ring = $("budget-ring");
  const box = ring.closest(".hero-budget");
  const budget = state.budget;
  if (!budget) {
    ring.setAttribute("stroke-dasharray", "0 100");
    $("budget-percent").textContent = "–";
    $("budget-text").textContent = "예산을 정해 보세요";
    box.classList.remove("is-over");
    return;
  }
  const pct = Math.round((spent / budget) * 100);
  ring.setAttribute("stroke-dasharray", `${Math.min(100, Math.max(0, (spent / budget) * 100))} 100`);
  $("budget-percent").textContent = `${pct}%`;
  const over = spent > budget;
  box.classList.toggle("is-over", over);
  $("budget-text").textContent = over
    ? `예산을 ${won(spent - budget)} 넘었어요`
    : `예산 ${won(budget)} 중 ${won(budget - spent)} 남았어요`;
}

// 차트 3개 + 범례
function renderCharts(txs) {
  const expenses = txs.filter((t) => t.kind === "지출");
  const total = sum(expenses);

  // 도넛: 카테고리별
  const byCat = new Map();
  expenses.forEach((t) => byCat.set(t.category, (byCat.get(t.category) || 0) + t.amount));
  const donut = [...byCat.entries()]
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([name, value]) => ({ label: name, value, color: categoryInfo(name).color }));
  renderDonut($("donut-chart"), donut, {
    centerLabel: "총 지출",
    centerValue: won(total),
    format: chartFormat,
  });
  renderLegend(donut, total);

  // 막대: 날짜별
  const dayCount = daysInMonth(state.month);
  const perDay = new Array(dayCount).fill(0);
  expenses.forEach((t) => {
    const d = Number(t.date.slice(8, 10));
    if (d >= 1 && d <= dayCount) perDay[d - 1] += t.amount;
  });
  const [y, m] = state.month.split("-").map(Number);
  const bars = perDay.map((value, i) => ({
    label: String(i + 1),
    value,
    title: `${m}월 ${i + 1}일 (${WEEKDAYS[new Date(y, m - 1, i + 1).getDay()]})`,
  }));
  renderBars($("daily-chart"), bars, {
    format: chartFormat,
    todayIndex: state.month === currentMonth() ? new Date().getDate() - 1 : -1,
  });

  // 추세: 최근 6개월
  const months = [];
  for (let i = 5; i >= 0; i--) months.push(shiftMonth(state.month, -i));
  const trend = months.map((key, i) => ({
    label: `${Number(key.slice(5))}월`,
    value: sum(monthTxsOf(key).filter((t) => t.kind === "지출")),
    active: i === 5,
  }));
  renderTrend($("trend-chart"), trend, {
    format: chartFormat,
    onSelect: (index) => {
      if (months[index]) setMonth(months[index]);
    },
  });
}

// 범례 (클릭하면 카테고리 필터 토글)
function renderLegend(donut, total) {
  const ul = $("donut-legend");
  ul.replaceChildren();
  const tpl = $("tpl-legend-item");
  donut.forEach((item) => {
    const li = tpl.content.firstElementChild.cloneNode(true);
    li.dataset.category = item.label;
    li.tabIndex = 0;
    li.setAttribute("role", "button");
    li.querySelector(".legend-dot").style.background = item.color;
    li.querySelector(".legend-name").textContent = item.label;
    const pct = Math.round((item.value / total) * 100);
    li.querySelector(".legend-pct").textContent = pct < 1 ? "<1%" : `${pct}%`;
    li.querySelector(".legend-value").textContent = won(item.value);
    const toggle = () => toggleFilter(item.label);
    li.addEventListener("click", toggle);
    li.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle();
      }
    });
    ul.appendChild(li);
  });
  syncLegend();
}
function syncLegend() {
  document.querySelectorAll("#donut-legend .legend-item").forEach((li) => {
    const on = li.dataset.category === state.filterCategory;
    li.classList.toggle("is-active", on);
    li.setAttribute("aria-pressed", String(on));
  });
}
function toggleFilter(name) {
  state.filterCategory = state.filterCategory === name ? null : name;
  syncLegend();
  renderChips(monthTxs());
  renderList();
}

// 필터 칩
function renderChips(txs) {
  const box = $("tx-filters");
  box.replaceChildren();
  if (!txs.length) return;
  const present = new Set(txs.map((t) => t.category));
  const order = [...CATEGORIES, ...INCOME_CATEGORIES].map((c) => c.name);
  const names = [...present].sort((a, b) => {
    const ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  const tpl = $("tpl-chip");
  const make = (text, value) => {
    const chip = tpl.content.firstElementChild.cloneNode(true);
    chip.textContent = text;
    chip.classList.toggle("is-active", state.filterCategory === value);
    chip.addEventListener("click", () => {
      state.filterCategory = value;
      syncLegend();
      renderChips(monthTxs());
      renderList();
    });
    box.appendChild(chip);
  };
  make("전체", null);
  names.forEach((name) => make(`${categoryInfo(name).emoji} ${name}`, name));
}

// 내역 목록
function renderList() {
  const txs = monthTxs();
  const list = $("tx-list");
  list.replaceChildren();
  $("tx-empty").hidden = txs.length > 0;
  list.hidden = txs.length === 0;
  if (!txs.length) return;

  const q = state.search.trim().toLowerCase();
  const shown = txs.filter((t) => {
    if (state.filterCategory && t.category !== state.filterCategory) return false;
    if (!q) return true;
    return [t.item, t.category, t.method].some((s) => String(s || "").toLowerCase().includes(q));
  });
  if (!shown.length) {
    const li = document.createElement("li");
    li.className = "tx-none";
    li.textContent = "조건에 맞는 내역이 없어요";
    list.appendChild(li);
    return;
  }

  // 날짜별로 묶기 (최근 날짜가 위)
  const groups = new Map();
  shown.forEach((t) => {
    if (!groups.has(t.date)) groups.set(t.date, []);
    groups.get(t.date).push(t);
  });
  const dates = [...groups.keys()].sort().reverse();
  const gTpl = $("tpl-tx-group");
  const rTpl = $("tpl-tx-row");
  dates.forEach((date) => {
    const items = groups.get(date);
    const g = gTpl.content.firstElementChild.cloneNode(true);
    g.querySelector(".tx-group-date").textContent = dayLabel(date);
    const net = sum(items.filter((t) => t.kind === "수입")) - sum(items.filter((t) => t.kind === "지출"));
    g.querySelector(".tx-group-sum").textContent = net > 0 ? `+${won(net)}` : net < 0 ? `-${won(-net)}` : "0원";
    const rows = g.querySelector(".tx-rows");
    items.forEach((t) => rows.appendChild(buildRow(rTpl, t)));
    list.appendChild(g);
  });
}

function buildRow(tpl, t) {
  const row = tpl.content.firstElementChild.cloneNode(true);
  const info = categoryInfo(t.category);
  const income = t.kind === "수입";
  row.classList.add(income ? "is-income" : "is-expense");
  const icon = row.querySelector(".tx-icon");
  icon.textContent = info.emoji;
  icon.style.setProperty("--c", info.color);
  row.querySelector(".tx-item").textContent = t.item;
  row.querySelector(".tx-meta").textContent = t.method ? `${t.category} · ${t.method}` : t.category;
  row.querySelector(".tx-amount").textContent = (income ? "+" : "-") + won(t.amount);
  row.addEventListener("click", () => openTxDialog(t));
  row.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openTxDialog(t);
    }
  });
  return row;
}

/* ───────── 금액 입력칸: 쓰는 동안 천 단위 쉼표 ───────── */
function bindAmountInput(input) {
  input.addEventListener("input", () => {
    const d = digitsOf(input.value).replace(/^0+(?=\d)/, "").slice(0, 12);
    input.value = d ? Number(d).toLocaleString("ko-KR") : "";
  });
}

/* ───────── 내역 추가/수정 창 ───────── */
function fillCategoryOptions(kind, selected) {
  const select = $("tx-category");
  const list = kind === "수입" ? INCOME_CATEGORIES : CATEGORIES;
  select.replaceChildren();
  list.forEach((c) => select.appendChild(new Option(`${c.emoji} ${c.name}`, c.name)));
  if (selected && !list.some((c) => c.name === selected)) {
    // 목록에 없는 이름(가져온 자료)도 그대로 보여 주기
    select.appendChild(new Option(`${categoryInfo(selected).emoji} ${selected}`, selected));
  }
  select.value = selected && [...select.options].some((o) => o.value === selected) ? selected : list[0].name;
}
function fillMethodOptions(selected) {
  const select = $("tx-method");
  select.replaceChildren();
  METHODS.forEach((m) => select.appendChild(new Option(m, m)));
  if (selected && !METHODS.includes(selected)) select.appendChild(new Option(selected, selected));
  select.value = selected || METHODS[0];
}
const currentKind = () => document.querySelector('#tx-form input[name="kind"]:checked').value;

function openTxDialog(tx) {
  editingId = tx ? tx.id : null;
  const kind = tx ? tx.kind : "지출";
  document.querySelector(`#tx-form input[name="kind"][value="${kind}"]`).checked = true;
  fillCategoryOptions(kind, tx ? tx.category : null);
  fillMethodOptions(tx ? tx.method : null);
  $("tx-dialog-title").textContent = tx ? "내역 수정" : "내역 추가";
  $("tx-amount").value = tx ? tx.amount.toLocaleString("ko-KR") : "";
  $("tx-item").value = tx ? tx.item : "";
  $("tx-date").value = tx ? tx.date : state.month === currentMonth() ? dateStr(new Date()) : `${state.month}-01`;
  $("tx-msg").textContent = "";
  $("tx-delete").hidden = !tx;
  $("tx-save").disabled = false;
  $("tx-dialog").showModal();
  $("tx-amount").focus();
}

async function submitTx(e) {
  e.preventDefault();
  const msg = $("tx-msg");
  const amount = Number(digitsOf($("tx-amount").value));
  const item = $("tx-item").value.trim();
  const date = $("tx-date").value;
  if (!amount) return void (msg.textContent = "금액을 1원 이상으로 적어 주세요.");
  if (!item) return void (msg.textContent = "항목을 적어 주세요. 예) 시장 장보기");
  if (!isValidDate(date)) return void (msg.textContent = "날짜를 골라 주세요.");
  msg.textContent = "";

  const data = {
    date,
    kind: currentKind(),
    item,
    amount,
    category: $("tx-category").value,
    method: $("tx-method").value,
  };
  const saveBtn = $("tx-save");
  saveBtn.disabled = true; // 두 번 눌림 방지
  try {
    if (editingId) {
      const saved = await store.update(editingId, data);
      state.all = state.all.map((t) => (t.id === editingId ? saved : t));
      toast("수정했어요", "success");
    } else {
      const saved = await store.add(data);
      state.all.unshift(saved);
      toast("저장했어요", "success");
    }
    sortAll();
    $("tx-dialog").close();
    const savedMonth = monthOf(date);
    if (savedMonth !== state.month) setMonth(savedMonth);
    else render();
  } catch (err) {
    msg.textContent = errMsg(err);
  } finally {
    saveBtn.disabled = false;
  }
}

async function deleteTx() {
  if (!editingId) return;
  if (!confirm("이 내역을 지울까요?")) return;
  const btn = $("tx-delete");
  btn.disabled = true;
  try {
    await store.remove(editingId);
    state.all = state.all.filter((t) => t.id !== editingId);
    $("tx-dialog").close();
    render();
    toast("지웠어요", "info");
  } catch (err) {
    $("tx-msg").textContent = errMsg(err);
  } finally {
    btn.disabled = false;
  }
}

/* ───────── 예산 창 ───────── */
function openBudgetDialog() {
  $("budget-dialog-month").textContent = monthLabel(state.month);
  $("budget-input").value = state.budget ? state.budget.toLocaleString("ko-KR") : "";
  $("budget-dialog").showModal();
  $("budget-input").focus();
}
async function submitBudget(e) {
  e.preventDefault();
  const digits = digitsOf($("budget-input").value);
  const value = digits ? Number(digits) : 0;
  const amount = value > 0 ? value : null; // 비우면 예산 지우기
  const month = state.month;
  const btn = $("budget-form").querySelector('[type="submit"]');
  btn.disabled = true;
  try {
    await store.setBudget(month, amount);
    budgetCache.set(month, amount);
    if (month === state.month) state.budget = amount;
    $("budget-dialog").close();
    renderBudget();
    toast(amount ? "예산을 저장했어요" : "예산을 지웠어요", "success");
  } catch (err) {
    toast(errMsg(err), "error");
  } finally {
    btn.disabled = false;
  }
}

/* ───────── 가져오기 (엑셀 / 연습용 자료) ───────── */
const dupKey = (t) => `${t.date}|${t.item}|${t.amount}|${t.kind}`;

// rows를 저장하고 안내 토스트. invalidSkipped = 읽다가 건너뛴 줄 수
async function insertRows(rows, invalidSkipped) {
  const existing = new Set(state.all.map(dupKey));
  const fresh = rows.filter((r) => !existing.has(dupKey(r)));
  const dupes = rows.length - fresh.length;
  const extra = [];
  if (dupes) extra.push(`겹치는 ${dupes}건`);
  if (invalidSkipped) extra.push(`읽지 못한 ${invalidSkipped}건`);
  const tail = extra.length ? ` · ${extra.join(", ")}은 건너뛰었어요` : "";

  if (!fresh.length) {
    toast(`새로 가져올 내역이 없어요${tail}`, "info");
    return;
  }
  const saved = await store.addMany(fresh);
  state.all = [...saved, ...state.all];
  sortAll();
  const months = [...new Set(saved.map((t) => monthOf(t.date)))].sort();
  const latest = months[months.length - 1];
  const label = months.length > 1 ? `${monthLabel(months[0])} ~ ${monthLabel(latest)}` : monthLabel(latest);
  state.month = latest;
  state.filterCategory = null;
  state.budget = budgetCache.has(latest) ? budgetCache.get(latest) : null;
  render();
  if (!budgetCache.has(latest)) loadBudget();
  toast(`${saved.length}건을 가져왔어요 (${label})${tail}`, "success");
}

async function importFiles(files) {
  if (importing || !files.length) return;
  importing = true;
  $("app").classList.add("is-loading");
  try {
    const result = await parseFiles(files);
    await insertRows(result.rows, result.skipped);
  } catch (err) {
    toast(errMsg(err), "error");
  } finally {
    importing = false;
    $("app").classList.remove("is-loading");
  }
}

async function addSample() {
  if (importing) return;
  importing = true;
  const btn = $("btn-sample");
  btn.disabled = true;
  $("app").classList.add("is-loading");
  try {
    await insertRows(sampleRows(), 0);
  } catch (err) {
    toast(errMsg(err), "error");
  } finally {
    importing = false;
    btn.disabled = false;
    $("app").classList.remove("is-loading");
  }
}

/* ───────── 로그인 화면 ───────── */
let authMode = "signin";
function setAuthTab(mode) {
  authMode = mode;
  document.querySelectorAll("[data-auth-tab]").forEach((tab) => {
    tab.classList.toggle("is-active", tab.dataset.authTab === mode);
    tab.setAttribute("aria-selected", String(tab.dataset.authTab === mode));
  });
  $("auth-submit").textContent = mode === "signin" ? "로그인" : "회원가입";
  $("auth-password").autocomplete = mode === "signin" ? "current-password" : "new-password";
  $("auth-msg").textContent = "";
  $("auth-msg").style.color = "";
}

async function submitAuth(e) {
  e.preventDefault();
  const msg = $("auth-msg");
  const email = $("auth-email").value.trim();
  const password = $("auth-password").value;
  msg.style.color = "";
  if (!email || !email.includes("@")) return void (msg.textContent = "이메일을 확인해 주세요.");
  if (password.length < 6) return void (msg.textContent = "비밀번호는 6자 이상으로 적어 주세요.");
  msg.textContent = "";

  const btn = $("auth-submit");
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "잠시만요…";
  try {
    if (authMode === "signin") {
      const user = await store.signIn(email, password);
      await enterApp(user);
    } else {
      const res = await store.signUp(email, password);
      if (res.needsEmailConfirm) {
        setAuthTab("signin");
        msg.textContent = "가입 확인 메일을 보냈어요. 메일함에서 확인한 뒤 로그인해 주세요.";
        msg.style.color = "var(--green, #4ade80)";
        $("auth-password").value = "";
      } else {
        await enterApp(res);
      }
    }
  } catch (err) {
    msg.textContent = errMsg(err);
  } finally {
    btn.disabled = false;
    btn.textContent = authMode === "signin" ? "로그인" : "회원가입";
    if (!label) btn.textContent = "로그인";
  }
}

// Google 로그인 버튼: 성공하면 Google 화면으로 넘어가므로 여기로 돌아오지 않는다
async function startGoogleLogin() {
  const btn = $("auth-google");
  const msg = $("auth-msg");
  msg.textContent = "";
  msg.style.color = "";
  btn.disabled = true;
  try {
    await store.signInWithGoogle();
  } catch (err) {
    msg.textContent = errMsg(err);
    btn.disabled = false;
  }
}

async function handleLogout() {
  const btn = $("btn-logout");
  btn.disabled = true;
  try {
    hideChat();
    if (store.getMode() === "supabase") await store.signOut();
    else store.leaveDemo();
    state.all = [];
    showAuth();
  } catch (err) {
    toast(errMsg(err), "error");
  } finally {
    btn.disabled = false;
  }
}

/* ───────── 이벤트 연결 ───────── */
function bindDialogBackdrop(dialog) {
  // 누른 곳과 뗀 곳이 모두 배경일 때만 닫기 (글자 드래그 중 실수 방지)
  let downOnBackdrop = false;
  dialog.addEventListener("mousedown", (e) => (downOnBackdrop = e.target === dialog));
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog && downOnBackdrop) dialog.close();
    downOnBackdrop = false;
  });
}

function bindDragAndDrop() {
  const overlay = $("drop-overlay");
  let depth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
  const canImport = () => !$("app").hidden && !document.querySelector("dialog[open]");

  window.addEventListener("dragenter", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    if (canImport()) overlay.hidden = false;
  });
  window.addEventListener("dragover", (e) => {
    if (hasFiles(e)) e.preventDefault(); // 브라우저가 파일을 열어 버리지 않게
  });
  window.addEventListener("dragleave", (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) overlay.hidden = true;
  });
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    overlay.hidden = true;
    if (canImport()) importFiles(Array.from(e.dataTransfer.files));
  });
}

function bindKeyboard() {
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if ($("app").hidden || document.querySelector("dialog[open]")) return;
    const t = e.target;
    if (t && (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable)) return;
    if (e.key === "n" || e.key === "N") {
      e.preventDefault();
      openTxDialog(null);
    } else if (e.key === "ArrowLeft") {
      setMonth(shiftMonth(state.month, -1));
    } else if (e.key === "ArrowRight") {
      setMonth(shiftMonth(state.month, 1));
    }
  });
}

function bindEvents() {
  // 로그인
  document.querySelectorAll("[data-auth-tab]").forEach((tab) =>
    tab.addEventListener("click", () => setAuthTab(tab.dataset.authTab))
  );
  $("auth-form").addEventListener("submit", submitAuth);
  const googleBtn = $("auth-google"); // 옛 화면이 캐시에 남아 버튼이 없어도 앱이 멈추지 않게
  if (googleBtn) googleBtn.addEventListener("click", startGoogleLogin);
  // 뒤로 가기로 돌아왔을 때 버튼이 잠긴 채 남지 않게
  window.addEventListener("pageshow", () => { if (googleBtn) googleBtn.disabled = false; });
  $("auth-demo").addEventListener("click", async () => {
    store.useDemo();
    hideChat();
    await enterApp(null);
  });

  // 상단 바
  $("btn-logout").addEventListener("click", handleLogout);
  $("btn-go-login").addEventListener("click", handleLogout);
  $("month-prev").addEventListener("click", () => setMonth(shiftMonth(state.month, -1)));
  $("month-next").addEventListener("click", () => setMonth(shiftMonth(state.month, 1)));

  // 검색
  $("tx-search").addEventListener("input", (e) => {
    state.search = e.target.value;
    renderList();
  });

  // 가져오기
  const fileInput = $("file-input");
  $("btn-import").addEventListener("click", () => fileInput.click());
  $("btn-import-empty").addEventListener("click", () => fileInput.click());
  $("btn-sample").addEventListener("click", addSample);
  fileInput.addEventListener("change", () => {
    const files = Array.from(fileInput.files);
    fileInput.value = "";
    importFiles(files);
  });

  // 내역 창
  $("fab-add").addEventListener("click", () => openTxDialog(null));
  $("tx-form").addEventListener("submit", submitTx);
  $("tx-cancel").addEventListener("click", () => $("tx-dialog").close());
  $("tx-delete").addEventListener("click", deleteTx);
  document.querySelectorAll('#tx-form input[name="kind"]').forEach((r) =>
    r.addEventListener("change", () => fillCategoryOptions(currentKind(), null))
  );
  bindAmountInput($("tx-amount"));
  bindDialogBackdrop($("tx-dialog"));

  // 예산 창
  $("btn-budget").addEventListener("click", openBudgetDialog);
  $("budget-form").addEventListener("submit", submitBudget);
  $("budget-cancel").addEventListener("click", () => $("budget-dialog").close());
  bindAmountInput($("budget-input"));
  bindDialogBackdrop($("budget-dialog"));

  bindDragAndDrop();
  bindKeyboard();
}

/* ───────── 시작 ───────── */
async function boot() {
  bindEvents();
  initChat({ getToken: store.getAccessToken });
  const returnError = store.takeAuthReturnError(); // Google에서 오류와 함께 돌아온 경우
  try {
    const { mode, user } = await store.init();
    if (mode === "none") showAuth(returnError);
    else await enterApp(user);
  } catch (err) {
    showAuth(errMsg(err));
  }
}
boot();
