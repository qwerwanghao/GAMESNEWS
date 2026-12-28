import { defineWebModule } from "@gamesnews/web/modules";
import { IconCalendar, IconChart, IconGamepad, IconGift, IconGrid } from "@gamesnews/web/components/icons.tsx";
import { gameDiscovery } from "./module.ts";

const releases = { to: "/releases", label: "发售日历", labelEn: "Releases", icon: IconCalendar };
const games = { to: "/games", label: "游戏库", labelEn: "Games", icon: IconGrid };
const rankings = { to: "/rankings", label: "排行榜", labelEn: "Rankings", icon: IconChart };
const picks = { to: "/picks", label: "游戏推荐", labelEn: "Game Picks", icon: IconGamepad };
const freebies = { to: "/freebies", label: "喜加一", labelEn: "Freebies", icon: IconGift };

export const gameDiscoveryWeb = defineWebModule({
  name: gameDiscovery.name,
  sidebar: { section: "内容", before: "/topics", items: [releases, games, rankings, picks, freebies] },
  tabs: [{ key: "freebies", ...freebies }],
  tools: [
    { ...releases, icon: <IconCalendar size={20} />, detail: "即将发售与近期新游", detailEn: "Upcoming & recent releases" },
    { ...games, icon: <IconGrid size={20} />, detail: "价格、榜单与资讯聚合", detailEn: "Prices, ranks & news hub" },
    { ...rankings, icon: <IconChart size={20} />, detail: "20 类热度前十", detailEn: "Top 10 across 20 genres" },
    { ...picks, icon: <IconGamepad size={20} />, detail: "必玩清单与评测", detailEn: "Must-play lists & reviews" },
  ],
  topicIndex: () => import("./web/TopicIndex.tsx"),
});
