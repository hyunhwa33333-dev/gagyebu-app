// 엑셀/CSV 가져오기: 열 이름으로 찾아서 내역 목록으로 바꿈
const XLSX_CDN = "https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs";
const SHEET_NAME = "지출내역";

// 머리글 이름(공백 제거 후) -> 필드
const HEADER_ALIASES = {
  date: ["날짜", "일자", "date"],
  kind: ["구분", "종류", "kind"],
  item: ["항목", "내용", "item"],
  amount: ["금액", "amount"],
  category: ["카테고리", "분류", "category"],
  method: ["결제수단", "결제방법", "결제", "method"],
};

const pad = (n) => String(n).padStart(2, "0");

function ymd(y, m, d) {
  y = Number(y);
  m = Number(m);
  d = Number(d);
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  // 실제 있는 날짜인지 확인 (UTC로 계산해 시간대 영향 없음)
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

// 엑셀 일련번호 -> YYYY-MM-DD (1899-12-30 기준, 시간대 없음)
function fromSerial(n) {
  if (!(n >= 1 && n < 2958466)) return null;
  const t = new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000);
  return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

export function parseDate(v) {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) {
    if (isNaN(v)) return null;
    // 달력 날짜는 로컬 기준으로 읽음 (toISOString 사용 안 함)
    return ymd(v.getFullYear(), v.getMonth() + 1, v.getDate());
  }
  if (typeof v === "number") return fromSerial(v);
  const s = String(v).trim();
  if (!s) return null;
  let m;
  // 2026-11-01, 2026.11.1, 2026/11/01 (뒤에 시간이 붙어도 됨)
  if ((m = s.match(/^(\d{4})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})(?!\d)/))) return ymd(m[1], m[2], m[3]);
  // 2026년 11월 1일
  if ((m = s.match(/^(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일?/))) return ymd(m[1], m[2], m[3]);
  // 20261101
  if ((m = s.match(/^(\d{4})(\d{2})(\d{2})$/))) return ymd(m[1], m[2], m[3]);
  // 11/1/26 (월/일/연), 11/1/2026
  if ((m = s.match(/^(\d{1,2})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{2}|\d{4})$/))) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return ymd(y, m[1], m[2]);
  }
  // 글자로 된 일련번호 "46327"
  if (/^\d{5}(\.\d+)?$/.test(s)) return fromSerial(Number(s));
  return null;
}

export function parseAmount(v) {
  if (typeof v === "number") return isFinite(v) ? Math.round(v) : 0;
  if (v === null || v === undefined) return 0;
  const s = String(v).replace(/[,\s원₩]/g, "").replace(/^\+/, "");
  if (!/^-?\d+(\.\d+)?$/.test(s)) return 0;
  return Math.round(Number(s));
}

const norm = (v) => String(v ?? "").replace(/\s+/g, "").toLowerCase();

// 머리글 줄 찾기: 날짜·항목·금액이 모두 있는 첫 줄 (앞쪽 20줄 안)
function findHeader(aoa) {
  const limit = Math.min(aoa.length, 20);
  for (let r = 0; r < limit; r++) {
    const cells = (aoa[r] || []).map(norm);
    const cols = {};
    for (const [field, names] of Object.entries(HEADER_ALIASES)) {
      const i = cells.findIndex((c) => names.includes(c));
      if (i >= 0) cols[field] = i;
    }
    if (cols.date !== undefined && cols.item !== undefined && cols.amount !== undefined) {
      return { row: r, cols };
    }
  }
  return null;
}

// 배열의 배열(aoa) -> { rows, skipped, months }
export function normalizeRows(aoa) {
  const header = findHeader(aoa || []);
  if (!header) throw new Error("엑셀에서 '날짜·항목·금액' 열을 찾지 못했어요. 첫 줄에 열 이름이 있는지 확인해 주세요.");
  const { row: hr, cols } = header;
  const rows = [];
  let skipped = 0;
  for (let r = hr + 1; r < aoa.length; r++) {
    const line = aoa[r] || [];
    if (line.every((c) => c === null || c === undefined || String(c).trim() === "")) continue; // 빈 줄은 세지 않음
    const get = (f) => (cols[f] === undefined ? "" : line[cols[f]]);
    const date = parseDate(get("date"));
    const item = String(get("item") ?? "").trim();
    const amount = parseAmount(get("amount"));
    if (!date || !item || !(amount > 0)) {
      skipped++;
      continue;
    }
    const kindText = String(get("kind") ?? "").trim();
    rows.push({
      date,
      kind: kindText === "수입" ? "수입" : "지출",
      item,
      amount,
      category: String(get("category") ?? "").trim() || "기타",
      method: String(get("method") ?? "").trim(),
    });
  }
  const months = [...new Set(rows.map((x) => x.date.slice(0, 7)))].sort();
  return { rows, skipped, months };
}

// 통합 문서 -> 배열의 배열. 날짜는 일련번호 그대로(시간대 문제 방지)
export function workbookToAoa(XLSX, buffer) {
  const wb = XLSX.read(buffer, { type: "array", cellDates: false });
  const name = wb.SheetNames.includes(SHEET_NAME) ? SHEET_NAME : wb.SheetNames[0];
  if (!name) throw new Error("엑셀에 시트가 없어요.");
  return XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: "" });
}

export async function parseFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) throw new Error("가져올 파일을 골라 주세요.");
  let XLSX;
  try {
    XLSX = await import(XLSX_CDN);
  } catch {
    throw new Error("엑셀 읽기 도구를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.");
  }
  const rows = [];
  let skipped = 0;
  for (const file of files) {
    let result;
    try {
      const buffer = await file.arrayBuffer();
      result = normalizeRows(workbookToAoa(XLSX, buffer));
    } catch (err) {
      const msg = err && err.message ? err.message : "파일을 읽지 못했어요.";
      const hasKorean = /[가-힣]/.test(msg);
      throw new Error(`${file.name}: ${hasKorean ? msg : "파일을 읽지 못했어요. 엑셀(.xlsx) 또는 CSV 파일인지 확인해 주세요."}`);
    }
    rows.push(...result.rows);
    skipped += result.skipped;
  }
  const months = [...new Set(rows.map((x) => x.date.slice(0, 7)))].sort();
  return { rows, skipped, months };
}
