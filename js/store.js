// 데이터 저장소: Supabase(클라우드) 또는 데모(이 브라우저의 localStorage)
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

const KEY_TX = "gagyebu.demo.tx";
const KEY_BUDGETS = "gagyebu.demo.budgets";
const KEY_CHOSEN = "gagyebu.demo.chosen";
const SUPABASE_CDN = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

let mode = "none"; // "supabase" | "demo" | "none"
let client = null;
let clientPromise = null;
let currentEmail = "";

// ---------- 공통 도우미 ----------
export function isConfigured() {
  return Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
}

export function getMode() {
  return mode;
}

function ls() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function lsGet(key) {
  try {
    return ls()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function lsSet(key, value) {
  try {
    ls().setItem(key, value);
  } catch {
    throw new Error("이 브라우저에 저장하지 못했어요. 저장 공간을 확인해 주세요.");
  }
}

function lsRemove(key) {
  try {
    ls()?.removeItem(key);
  } catch {
    /* 무시 */
  }
}

function newId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return "id-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

// 글자·금액·구분 정리
function clean(tx) {
  const t = tx || {};
  const date = String(t.date ?? "").trim().slice(0, 10);
  return {
    date,
    kind: String(t.kind ?? "").trim() === "수입" ? "수입" : "지출",
    item: String(t.item ?? "").trim(),
    amount: Math.max(0, Math.round(Number(t.amount) || 0)),
    category: String(t.category ?? "").trim() || "기타",
    method: String(t.method ?? "").trim(),
  };
}

// 고칠 값(patch)은 들어온 항목만 정리
function cleanPatch(patch) {
  const p = patch || {};
  const out = {};
  if ("date" in p) out.date = String(p.date ?? "").trim().slice(0, 10);
  if ("kind" in p) out.kind = String(p.kind ?? "").trim() === "수입" ? "수입" : "지출";
  if ("item" in p) out.item = String(p.item ?? "").trim();
  if ("amount" in p) out.amount = Math.max(0, Math.round(Number(p.amount) || 0));
  if ("category" in p) out.category = String(p.category ?? "").trim() || "기타";
  if ("method" in p) out.method = String(p.method ?? "").trim();
  return out;
}

function validate(c) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(c.date)) throw new Error("날짜를 확인해 주세요.");
  if (!c.item) throw new Error("항목을 입력해 주세요.");
}

// 서버 행 -> 앱용 tx
function toTx(row) {
  return {
    id: String(row.id),
    date: String(row.date).slice(0, 10),
    kind: row.kind,
    item: row.item,
    amount: Number(row.amount),
    category: row.category,
    method: row.method ?? "",
  };
}

// ---------- 오류 메시지 한글화 ----------
function friendly(err, fallback = "문제가 생겼어요. 잠시 뒤에 다시 해 주세요.") {
  if (!err) return new Error(fallback);
  if (err.__friendly) return err;
  const raw = String(err.message || err.error_description || err || "");
  const msg = raw.toLowerCase();
  const code = String(err.code || err.error_code || "");
  const status = err.status;
  let out = fallback;
  if (/invalid login credentials/.test(msg) || code === "invalid_credentials") {
    out = "이메일 또는 비밀번호가 맞지 않아요.";
  } else if (/already registered|already been registered|user_already_exists/.test(msg) || code === "user_already_exists") {
    out = "이미 가입된 이메일이에요. 로그인해 주세요.";
  } else if (/password/.test(msg) && /(at least|short|weak|characters|least)/.test(msg) || code === "weak_password") {
    out = "비밀번호가 너무 약해요. 6자 이상으로 정해 주세요.";
  } else if (/email not confirmed/.test(msg) || code === "email_not_confirmed") {
    out = "이메일 인증이 아직이에요. 메일함의 확인 링크를 눌러 주세요.";
  } else if (/email rate limit/.test(msg) || code === "over_email_send_rate_limit") {
    out = "확인 메일을 너무 많이 보냈어요. 한 시간쯤 뒤에 다시 해 주세요.";
  } else if (/rate limit|too many|over_request_rate_limit/.test(msg) || status === 429) {
    out = "요청이 너무 많아요. 잠시 뒤에 다시 해 주세요.";
  } else if (/invalid email|unable to validate email|email address .* invalid/.test(msg)) {
    out = "이메일 주소를 다시 확인해 주세요. 오타가 없는지 봐 주세요.";
  } else if (/failed to fetch|networkerror|network request failed|load failed|fetch failed|failed to load/.test(msg)) {
    out = "인터넷 연결을 확인해 주세요.";
  } else if (/jwt|not authenticated|not authorized|permission denied|row-level security/.test(msg)) {
    out = "로그인이 필요해요. 다시 로그인해 주세요.";
  } else if (/relation .* does not exist|could not find the table|schema cache/.test(msg)) {
    out = "Supabase에 표가 아직 없어요. supabase/schema.sql 을 먼저 실행해 주세요.";
  }
  const e = new Error(out);
  e.__friendly = true;
  return e;
}

// 서버 호출을 감싸서 오류를 한글로 바꿈
async function guard(fn, fallback) {
  try {
    return await fn();
  } catch (err) {
    throw friendly(err, fallback);
  }
}

// ---------- Supabase 클라이언트 (필요할 때만 불러옴) ----------
async function getClient() {
  if (client) return client;
  if (!clientPromise) {
    clientPromise = import(SUPABASE_CDN)
      .then((mod) => {
        client = mod.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
        return client;
      })
      .catch((err) => {
        clientPromise = null;
        throw err;
      });
  }
  return clientPromise;
}

async function requireUserId() {
  const c = await getClient();
  const { data, error } = await c.auth.getSession();
  if (error) throw error;
  const id = data?.session?.user?.id;
  if (!id) throw new Error("not authenticated");
  return id;
}

// ---------- 모드/로그인 ----------
export async function init() {
  if (!isConfigured()) {
    mode = "demo";
    currentEmail = "";
    return { mode: "demo", user: null };
  }
  // 둘러보기를 골랐던 사람은 네트워크 없이 바로 시작
  if (lsGet(KEY_CHOSEN) === "1") {
    mode = "demo";
    return { mode: "demo", user: null };
  }
  try {
    const c = await getClient();
    const { data } = await c.auth.getSession();
    const user = data?.session?.user;
    if (user) {
      mode = "supabase";
      currentEmail = user.email || "";
      return { mode: "supabase", user: { email: currentEmail } };
    }
  } catch {
    /* 연결 실패: 로그인 화면으로 */
  }
  mode = "none";
  return { mode: "none", user: null };
}

export async function signIn(email, password) {
  const e = String(email ?? "").trim();
  if (!e || !password) throw new Error("이메일과 비밀번호를 입력해 주세요.");
  return guard(async () => {
    const c = await getClient();
    const { data, error } = await c.auth.signInWithPassword({ email: e, password });
    if (error) throw error;
    currentEmail = data?.user?.email || e;
    mode = "supabase";
    return { email: currentEmail };
  }, "로그인하지 못했어요. 잠시 뒤에 다시 해 주세요.");
}

export async function signUp(email, password) {
  const e = String(email ?? "").trim();
  if (!e || !password) throw new Error("이메일과 비밀번호를 입력해 주세요.");
  return guard(async () => {
    const c = await getClient();
    const { data, error } = await c.auth.signUp({ email: e, password });
    if (error) throw error;
    // 이미 가입된 이메일이면 identities 가 비어 돌아옴
    if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      throw new Error("이미 가입된 이메일이에요. 로그인해 주세요.");
    }
    const needsEmailConfirm = !data?.session;
    if (!needsEmailConfirm) {
      currentEmail = data.user?.email || e;
      mode = "supabase";
    }
    return { email: data?.user?.email || e, needsEmailConfirm };
  }, "회원가입하지 못했어요. 잠시 뒤에 다시 해 주세요.");
}

// Google 로그인: Google 화면으로 갔다가 이 주소로 돌아온다. 권한은 기본(이메일·프로필)만 요청한다.
export async function signInWithGoogle() {
  if (!isConfigured()) throw new Error("아직 로그인 기능이 연결되지 않았어요.");
  await guard(async () => {
    const c = await getClient();
    const { error } = await c.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.origin, queryParams: { prompt: "select_account" } },
    });
    if (error) throw error;
  }, "Google 로그인으로 이동하지 못했어요. 잠시 뒤에 다시 해 주세요.");
}

// Google에서 돌아왔을 때 주소에 실린 오류를 읽어 안내 문장으로 바꾸고, 주소는 깨끗하게 지운다.
export function takeAuthReturnError() {
  if (typeof window === "undefined") return "";
  const q = new URLSearchParams(window.location.search);
  const h = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const code = q.get("error_code") || h.get("error_code") || q.get("error") || h.get("error") || "";
  const desc = q.get("error_description") || h.get("error_description") || "";
  if (!code && !desc) return "";
  window.history.replaceState(null, "", window.location.pathname);
  if (/access_denied/.test(code) && !/signup|disabled|banned/i.test(desc)) return "Google 로그인을 취소했어요.";
  return "Google 로그인에 실패했어요. 다시 해 주세요.";
}

// 계정에 붙여 두는 작은 표시 (예: 기본 자료를 이미 넣었는지). 로그인 모드에서만 쓴다.
export async function getUserFlag(name) {
  if (mode !== "supabase") return false;
  return guard(async () => {
    const c = await getClient();
    const { data, error } = await c.auth.getUser();
    if (error) throw error;
    return Boolean(data?.user?.user_metadata?.[name]);
  });
}

export async function setUserFlag(name) {
  if (mode !== "supabase") return;
  await guard(async () => {
    const c = await getClient();
    const { error } = await c.auth.updateUser({ data: { [name]: true } });
    if (error) throw error;
  });
}

export async function signOut() {
  lsRemove(KEY_CHOSEN);
  try {
    if (client) {
      const { error } = await client.auth.signOut();
      if (error) throw error;
    }
  } catch (err) {
    throw friendly(err, "로그아웃하지 못했어요.");
  } finally {
    currentEmail = "";
    mode = "none";
  }
}

// AI 도우미 서버에 보낼 로그인 확인표(토큰). 로그인 모드가 아니면 null
export async function getAccessToken() {
  if (mode !== "supabase") return null;
  try {
    const c = await getClient();
    const { data } = await c.auth.getSession();
    return data?.session?.access_token || null;
  } catch {
    return null;
  }
}

export function useDemo() {
  try {
    ls()?.setItem(KEY_CHOSEN, "1");
  } catch {
    /* 저장 안 돼도 이번 접속은 데모로 */
  }
  mode = "demo";
  currentEmail = "";
}

export function leaveDemo() {
  lsRemove(KEY_CHOSEN);
  mode = "none";
}

// ---------- 데모 저장소 ----------
function demoRead() {
  try {
    const arr = JSON.parse(lsGet(KEY_TX) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function demoWrite(arr) {
  lsSet(KEY_TX, JSON.stringify(arr));
}

function demoBudgets() {
  try {
    const o = JSON.parse(lsGet(KEY_BUDGETS) || "{}");
    return o && typeof o === "object" && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}

// ---------- 내역 ----------
function requireMode() {
  if (mode === "none") throw new Error("먼저 로그인해 주세요.");
}

export async function listAll() {
  requireMode();
  if (mode === "demo") {
    // 저장은 오래된 것부터 쌓이므로 뒤집은 뒤 날짜 내림차순(안정 정렬)
    return demoRead()
      .map(toTx)
      .reverse()
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }
  return guard(async () => {
    const c = await getClient();
    const out = [];
    const step = 1000;
    for (let from = 0; ; from += step) {
      const { data, error } = await c
        .from("transactions")
        .select("id,date,kind,item,amount,category,method")
        .order("date", { ascending: false })
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, from + step - 1);
      if (error) throw error;
      const rows = data || [];
      for (const r of rows) out.push(toTx(r));
      if (rows.length < step) break;
    }
    return out;
  }, "내역을 불러오지 못했어요.");
}

export async function add(tx) {
  const [saved] = await addMany([tx]);
  return saved;
}

export async function addMany(txs) {
  requireMode();
  const list = (txs || []).map(clean);
  list.forEach(validate);
  if (!list.length) return [];
  if (mode === "demo") {
    const saved = list.map((c) => ({ id: newId(), ...c }));
    const all = demoRead();
    all.push(...saved);
    demoWrite(all);
    return saved.map(toTx);
  }
  return guard(async () => {
    const c = await getClient();
    const out = [];
    for (let i = 0; i < list.length; i += 500) {
      const chunk = list.slice(i, i + 500);
      const { data, error } = await c
        .from("transactions")
        .insert(chunk)
        .select("id,date,kind,item,amount,category,method");
      if (error) throw error;
      out.push(...(data || []).map(toTx));
    }
    return out;
  }, "저장하지 못했어요.");
}

export async function update(id, patch) {
  requireMode();
  const p = cleanPatch(patch);
  if ("date" in p && !/^\d{4}-\d{2}-\d{2}$/.test(p.date)) throw new Error("날짜를 확인해 주세요.");
  if ("item" in p && !p.item) throw new Error("항목을 입력해 주세요.");
  if (mode === "demo") {
    const all = demoRead();
    const i = all.findIndex((t) => t.id === id);
    if (i < 0) throw new Error("수정할 내역을 찾지 못했어요.");
    all[i] = { ...all[i], ...p, id: all[i].id };
    demoWrite(all);
    return toTx(all[i]);
  }
  return guard(async () => {
    const c = await getClient();
    const { data, error } = await c
      .from("transactions")
      .update(p)
      .eq("id", id)
      .select("id,date,kind,item,amount,category,method");
    if (error) throw error;
    if (!data || !data.length) throw new Error("수정할 내역을 찾지 못했어요.");
    return toTx(data[0]);
  }, "수정하지 못했어요.");
}

export async function remove(id) {
  requireMode();
  if (mode === "demo") {
    demoWrite(demoRead().filter((t) => t.id !== id));
    return;
  }
  return guard(async () => {
    const c = await getClient();
    const { error } = await c.from("transactions").delete().eq("id", id);
    if (error) throw error;
  }, "지우지 못했어요.");
}

// ---------- 예산 ----------
export async function getBudget(month) {
  requireMode();
  if (mode === "demo") {
    const v = demoBudgets()[month];
    return v === undefined || v === null ? null : Number(v);
  }
  return guard(async () => {
    const c = await getClient();
    const { data, error } = await c.from("budgets").select("amount").eq("month", month).maybeSingle();
    if (error) throw error;
    return data ? Number(data.amount) : null;
  }, "예산을 불러오지 못했어요.");
}

export async function setBudget(month, amount) {
  requireMode();
  const clear = amount === null || amount === undefined || amount === "";
  const value = clear ? null : Math.max(0, Math.round(Number(amount) || 0));
  if (mode === "demo") {
    const b = demoBudgets();
    if (value === null) delete b[month];
    else b[month] = value;
    lsSet(KEY_BUDGETS, JSON.stringify(b));
    return;
  }
  return guard(async () => {
    const c = await getClient();
    if (value === null) {
      const { error } = await c.from("budgets").delete().eq("month", month);
      if (error) throw error;
      return;
    }
    const userId = await requireUserId();
    const { error } = await c
      .from("budgets")
      .upsert({ user_id: userId, month, amount: value }, { onConflict: "user_id,month" });
    if (error) throw error;
  }, "예산을 저장하지 못했어요.");
}
