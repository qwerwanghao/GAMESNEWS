import { defineServerModule } from "@gamesnews/backend/modules";
import type { OgCard } from "@gamesnews/backend/media/og";
import { withSubject } from "@gamesnews/site";
import { registerGameDiscoveryRoutes } from "./api/routes.ts";
import { primeGameDiscovery, schedules } from "./backend/jobs/schedules.ts";
import { prepareOffersMedia, preparePicksMedia, prepareRankingsMedia, prepareReleasesMedia } from "./backend/media.ts";
import { discoveryEntries } from "./backend/publication/discovery.ts";
import { PICKS } from "./picks.ts";
import { gameDiscovery } from "./module.ts";

const pageCards: Record<string, OgCard> = {
  freebies: { kicker: "喜加一 · Steam 史低", title: "能白拿的先拿，想买的等史低", subtitle: "已核实的官方限时免费领取、Steam 国区热销史低与热门游戏价格跟踪。", accent: "amber" },
  rankings: { kicker: withSubject("排行榜"), title: "20 大游戏类型，Steam 当前热销前十", subtitle: "按动作、角色扮演、射击、类魂、策略等完整类型每日同步国区热销与口碑。" },
  picks: { kicker: withSubject("推荐"), title: "10 套场景必玩清单与历年 TGA 年度游戏", subtitle: "覆盖 3A 入门、单人剧情、国产精品、双人合作、掌机必玩等专题，附权威评测简述。" },
  releases: { kicker: withSubject("发售日历"), title: "即将发售与近期重点新游追踪", subtitle: "每日同步 Steam 热门即将发售与近期新游，合并主机独占与多平台官方前瞻。" },
  games: { kicker: withSubject("游戏库"), title: "一站聚合价格、榜单、评测与站内资讯", subtitle: "打通喜加一、史低、全类型热销榜、编辑推荐与发售日历的游戏百科索引。" },
};

export const gameDiscoveryServer = defineServerModule({
  name: gameDiscovery.name,
  http: registerGameDiscoveryRoutes,
  pageCards,
  sitemap: { section: "pages", entries: discoveryEntries },
  workerStart: primeGameDiscovery,
  schedules,
  mediaSurfaces: { offers: prepareOffersMedia, rankings: prepareRankingsMedia, picks: preparePicksMedia, releases: prepareReleasesMedia },
  topics: { index: () => PICKS.map(({ slug, label, labelEn, title, titleEn }) => ({ slug, label, labelEn, title, titleEn })) },
});
