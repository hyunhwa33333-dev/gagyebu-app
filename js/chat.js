// AI 가계부 도우미 화면 — 메시지는 메모리에만 있고, 로그아웃하면 사라진다.
const SUGGESTIONS = ["이번 달 지출 얼마야?", "지난달 카테고리별 순위 알려줘", "11월에 가장 많이 쓴 항목은?"];
const INTRO = "내 가계부 기록에 대해 물어보세요. 숫자는 서버가 계산한 표로 보여 드려요.";
const MSG_LOGIN = "로그인이 필요해요. 다시 로그인해 주세요.";
const MSG_RETRY = "잠시 뒤에 다시 해 주세요.";
const MSG_NET = "연결이 잘 안 돼요. 잠시 뒤에 다시 해 주세요.";

const $ = (id) => document.getElementById(id);
let getToken = async () => null;
let bound = false;
let available = false; // 로그인한 사람에게만 true
let busy = false;
let controller = null; // 진행 중인 요청 취소용

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function scrollDown() {
  const box = $("chat-messages");
  if (box) box.scrollTop = box.scrollHeight;
}

function addMessage(node) {
  const box = $("chat-messages");
  if (!box) return;
  box.appendChild(node);
  scrollDown();
}

function showIntro() {
  const box = $("chat-messages");
  if (box) box.replaceChildren(el("p", "chat-intro", INTRO));
}

function clearIntro() {
  const intro = document.querySelector("#chat-messages .chat-intro");
  if (intro) intro.remove();
}

function setBusy(value) {
  busy = value;
  const send = $("chat-send");
  if (send) send.disabled = value;
}

/* ───────── 답변 그리기 (textContent만 사용) ───────── */
function buildTable(t) {
  const box = el("div", "chat-table-box");
  if (t.title) box.appendChild(el("div", "chat-table-title", String(t.title)));
  const scroll = el("div", "chat-table-scroll");
  const table = el("table", "chat-table");
  const align = Array.isArray(t.align) ? t.align : [];
  const cls = (i) => {
    const a = align[i];
    return a === "right" ? "is-right" : a === "center" ? "is-center" : "is-left";
  };
  const thead = el("thead");
  const hr = el("tr");
  (Array.isArray(t.columns) ? t.columns : []).forEach((c, i) => {
    const th = el("th", cls(i), String(c));
    th.scope = "col";
    hr.appendChild(th);
  });
  thead.appendChild(hr);
  const tbody = el("tbody");
  (Array.isArray(t.rows) ? t.rows : []).forEach((row) => {
    const tr = el("tr");
    (Array.isArray(row) ? row : []).forEach((cell, i) => tr.appendChild(el("td", cls(i), String(cell))));
    tbody.appendChild(tr);
  });
  table.append(thead, tbody);
  scroll.appendChild(table);
  box.appendChild(scroll);
  if (t.note) box.appendChild(el("p", "chat-table-note", String(t.note)));
  return box;
}

function buildAnswer(data) {
  const msg = el("div", "chat-msg chat-msg--bot");
  if (data.periodNote) msg.appendChild(el("p", "chat-period", String(data.periodNote)));
  if (data.answer) msg.appendChild(el("p", "chat-answer", String(data.answer)));
  const tables = Array.isArray(data.tables) ? data.tables : [];
  tables.forEach((t) => msg.appendChild(buildTable(t || {})));
  if (tables.length) {
    msg.appendChild(
      el(
        "p",
        "chat-foot",
        data.ai ? "표의 숫자는 서버가 계산했고, 설명은 AI(Gemini)가 썼어요." : "AI 설명 없이 계산 결과만 보여 드려요."
      )
    );
  }
  return msg;
}

/* ───────── 질문 보내기 ───────── */
async function ask(question) {
  const q = String(question || "").trim().slice(0, 300);
  if (!q || busy || !available) return;
  clearIntro();
  const chipBox = $("chat-suggestions");
  if (chipBox) chipBox.hidden = true; // 대화가 시작되면 추천 질문은 접어서 자리를 넓힌다
  addMessage(el("div", "chat-msg chat-msg--user", q));
  const input = $("chat-input");
  if (input) input.value = "";
  const pending = el("div", "chat-msg chat-msg--bot chat-msg--pending", "답을 만드는 중…");
  addMessage(pending);
  setBusy(true);

  const mine = new AbortController();
  controller = mine;
  const fail = (text) => {
    if (mine.signal.aborted) return;
    pending.className = "chat-msg chat-msg--bot chat-msg--error";
    pending.textContent = text;
  };
  try {
    const token = await getToken();
    if (mine.signal.aborted) return;
    if (!token) return fail(MSG_LOGIN);
    let res;
    try {
      res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ question: q }),
        signal: mine.signal,
      });
    } catch {
      return fail(MSG_NET);
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* 본문이 JSON이 아님 */
    }
    if (mine.signal.aborted) return;
    if (res.status === 401) return fail(MSG_LOGIN);
    if (!res.ok || !data) return fail(data && typeof data.error === "string" ? data.error : MSG_RETRY);
    pending.replaceWith(buildAnswer(data));
  } catch {
    fail(MSG_RETRY);
  } finally {
    if (controller === mine) {
      controller = null;
      setBusy(false);
      if (!mine.signal.aborted) scrollDown();
    }
  }
}

/* ───────── 열기 / 닫기 ───────── */
function openPanel() {
  const panel = $("chat-panel");
  const launcher = $("chat-launcher");
  if (!panel || !available) return;
  panel.hidden = false;
  if (launcher) {
    launcher.hidden = true;
    launcher.setAttribute("aria-expanded", "true");
  }
  const input = $("chat-input");
  if (input) input.focus();
  scrollDown();
}

function closePanel() {
  const panel = $("chat-panel");
  const launcher = $("chat-launcher");
  if (!panel || panel.hidden) return;
  panel.hidden = true;
  if (launcher && available) {
    launcher.hidden = false;
    launcher.setAttribute("aria-expanded", "false");
    launcher.focus();
  }
}

export function initChat(options) {
  if (bound) return;
  bound = true;
  if (options && typeof options.getToken === "function") getToken = options.getToken;

  const launcher = $("chat-launcher");
  const panel = $("chat-panel");
  const form = $("chat-form");
  if (!launcher || !panel || !form) return; // 옛 화면이 캐시에 남아 있어도 멈추지 않게

  showIntro();
  const chips = $("chat-suggestions");
  if (chips) {
    SUGGESTIONS.forEach((text) => {
      const b = el("button", "chip", text);
      b.type = "button";
      b.addEventListener("click", () => ask(text));
      chips.appendChild(b);
    });
  }
  launcher.addEventListener("click", openPanel);
  const closeBtn = $("chat-close");
  if (closeBtn) closeBtn.addEventListener("click", closePanel);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = $("chat-input");
    if (input) ask(input.value);
  });
  panel.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closePanel();
    }
  });
}

// 로그인한 사람에게 런처를 보여 준다
export function showChat() {
  available = true;
  const panel = $("chat-panel");
  const launcher = $("chat-launcher");
  if (launcher && panel && panel.hidden) launcher.hidden = false;
}

// 로그아웃 등: 모두 숨기고 대화·입력을 지우고 요청을 취소한다
export function hideChat() {
  available = false;
  if (controller) controller.abort();
  controller = null;
  setBusy(false);
  const launcher = $("chat-launcher");
  const panel = $("chat-panel");
  if (launcher) {
    launcher.hidden = true;
    launcher.setAttribute("aria-expanded", "false");
  }
  if (panel) panel.hidden = true;
  showIntro();
  const chipBox = $("chat-suggestions");
  if (chipBox) chipBox.hidden = false;
  const input = $("chat-input");
  if (input) input.value = "";
}
