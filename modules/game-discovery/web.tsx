import { defineWebModule } from "@gamesnews/web/modules";
import { IconChart, IconGamepad, IconGift } from "@gamesnews/web/components/icons.tsx";
import { gameDiscovery } from "./module.ts";

const rankings = { to: "/rankings", label: "排行榜", labelEn: "Rankings", icon: IconChart };
const picks = { to: "/picks", label: "游戏推荐", labelEn: "Game Picks", icon: IconGamepad };
const freebies = { to: "/freebies", label: "喜加一", labelEn: "Freebies", icon: IconGift };

export const gameDiscoveryWeb = defineWebModule({
  name: gameDiscovery.name,
  sidebar: { section: "内容", before: "/topics", items: [rankings, picks, freebies] },
  tabs: [{ key: "freebies", ...freebies }],
  tools: [
    { ...rankings, icon: <IconChart size={20} />, detail: "20 类热度前十", detailEn: "Top 10 across 20 genres" },
    { ...picks, icon: <IconGamepad size={20} />, detail: "必玩清单与评测", detailEn: "Must-play lists & reviews" },
  ],
  topicIndex: () => import("./web/TopicIndex.tsx"),
});
