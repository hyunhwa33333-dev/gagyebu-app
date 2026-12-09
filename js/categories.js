// 카테고리·결제수단 목록과 색/아이콘. 화면과 차트가 함께 씁니다.
export const CATEGORIES = [
  { name: "식비",   emoji: "🍚", color: "#fb7185" },
  { name: "주거",   emoji: "🏠", color: "#7c5cff" },
  { name: "공과금", emoji: "💡", color: "#fbbf24" },
  { name: "통신",   emoji: "📱", color: "#22d3ee" },
  { name: "교통",   emoji: "🚌", color: "#38bdf8" },
  { name: "생활",   emoji: "🧺", color: "#34d399" },
  { name: "교육",   emoji: "📚", color: "#a78bfa" },
  { name: "의료",   emoji: "💊", color: "#f472b6" },
  { name: "보험",   emoji: "🛡️", color: "#60a5fa" },
  { name: "문화",   emoji: "🎬", color: "#e879f9" },
  { name: "여행",   emoji: "✈️", color: "#2dd4bf" },
  { name: "경조사", emoji: "🎁", color: "#fb923c" },
  { name: "기타",   emoji: "✨", color: "#94a3b8" },
];
export const INCOME_CATEGORIES = [
  { name: "월급", emoji: "💰", color: "#4ade80" },
  { name: "용돈", emoji: "🪙", color: "#a3e635" },
  { name: "기타수입", emoji: "🌱", color: "#86efac" },
];
export const METHODS = ["신용카드", "체크카드", "계좌이체", "현금", "교통카드"];

const ALL = [...CATEGORIES, ...INCOME_CATEGORIES];
const FALLBACK = CATEGORIES[CATEGORIES.length - 1];
/** 이름으로 카테고리 정보 찾기. 모르는 이름이면 "기타" 모양(이름은 그대로)으로 돌려준다. */
export function categoryInfo(name) {
  return ALL.find((c) => c.name === name) || { ...FALLBACK, name: name || "기타" };
}
