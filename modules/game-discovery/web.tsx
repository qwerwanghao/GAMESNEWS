import { defineWebModule } from "@aihot/web/modules";
import { IconChart, IconGamepad, IconGift } from "@aihot/web/components/icons.tsx";
import { gameDiscovery } from "./module.ts";

const rankings = { to: "/rankings", label: "排行榜", icon: IconChart };
const picks = { to: "/picks", label: "游戏推荐", icon: IconGamepad };
const freebies = { to: "/freebies", label: "喜加一", icon: IconGift };

export const gameDiscoveryWeb = defineWebModule({
  name: gameDiscovery.name,
  sidebar: { section: "内容", before: "/topics", items: [rankings, picks, freebies] },
  tabs: [{ key: "freebies", ...freebies }],
  tools: [
    { ...rankings, icon: <IconChart size={20} />, detail: "20 类热度前十" },
    { ...picks, icon: <IconGamepad size={20} />, detail: "必玩清单与评测" },
  ],
  topicIndex: () => import("./web/TopicIndex.tsx"),
});
