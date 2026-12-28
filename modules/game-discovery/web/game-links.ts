// 排行榜、推荐与喜加一卡片跳转到站内动态搜索（/all?q=...，Pages 导出会自动重写为 search/?q=...）。
const EDITION_SUFFIX =
  /(?:\s+|[:：—–-]\s*)(?:终极版|豪华版|增强版|标准版|黄金版|数字版|完全版|年度版|导演剪辑版|Special Edition|Deluxe Edition|Ultimate Edition|Standard Edition|Gold Edition|Enhanced(?: Edition)?|Complete Edition|Game of the Year Edition|Director's Cut)$/i;

/** 将商店或榜单游戏名清洗为更易命中站内中英文资讯标题/摘要的搜索词。 */
export function gameSearchQuery(rawTitle: string): string {
  const raw = rawTitle.trim();
  if (!raw) return "";
  const parts = raw.split(" / ").map((part) => part.trim()).filter(Boolean);
  let title = parts.find((part) => /\p{Script=Han}/u.test(part)) ?? parts[0] ?? raw;
  title = title.replace(/[《》〈〉「」『』【】™®©]/g, "").trim();
  const withoutEdition = title.replace(EDITION_SUFFIX, "").trim();
  if (withoutEdition) title = withoutEdition;
  title = title
    .replace(/[:：·•|｜]+/g, " ")
    .replace(/\s+[-—–]\s+/g, " ")
    .replace(/(\p{Script=Han})(?=[0-9])/gu, "$1 ")
    .replace(/([0-9])(?=\p{Script=Han})/gu, "$1 ")
    .replace(/\s+/g, " ")
    .trim();
  const clipped = [...title].slice(0, 80).join("").trim();
  return clipped || raw;
}

/** 构造跳转到站内游戏动态搜索结果的链接。 */
export function gameNewsHref(rawTitle: string): string {
  const query = gameSearchQuery(rawTitle);
  return query ? `/all?q=${encodeURIComponent(query)}` : "/all";
}

/** 优先跳转到站内游戏详情聚合页（/games/:slug），无 slug 时回退到动态搜索。 */
export function gameHubHref(slug: string | undefined | null, fallbackTitle: string): string {
  const clean = slug?.trim();
  return clean ? `/games/${encodeURIComponent(clean)}` : gameNewsHref(fallbackTitle);
}
