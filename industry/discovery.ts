// Reader shortcuts open the full public pool, independently of editorial categories.
export const DISCOVERY_GROUPS = [
  { name: "平台", links: [
    { label: "PC游戏", tag: "PC" }, { label: "主机游戏", tag: "主机" }, { label: "手游", tag: "手游" },
    { label: "掌机", tag: "掌机" }, { label: "VR", tag: "VR" }, { label: "PlayStation", tag: "PlayStation" }, { label: "Xbox", tag: "Xbox" },
    { label: "Switch", tag: "Switch" }, { label: "Steam", tag: "Steam" },
  ] },
  { name: "内容", links: [
    { label: "游戏硬件", tag: "游戏硬件" }, { label: "限时免费", tag: "限时免费" },
    { label: "电竞", tag: "电竞" }, { label: "独立游戏", tag: "独立游戏" },
  ] },
] as const;

// Older reports predate the hardware tag. Match explicit hardware terms in their title, not every
// mention of a console or a manufacturer: a game's PS5 release is not itself hardware news.
// Keep this expression compatible with both JavaScript and PostgreSQL regex syntax.
export const HARDWARE_TITLE_PATTERN = "显卡|图形处理器|游戏硬件|游戏掌机|游戏主机|游戏显示器|电竞显示器|电竞鼠标|游戏鼠标|机械键盘|游戏键盘|无线手柄|游戏手柄|手柄评测|手柄[：:]|桌面 ?CPU|Steam Deck|ROG Xbox Ally|GeForce|Radeon|GPU|RTX[ -]?[0-9]|RX[ -]?[0-9]|VR ?头显|MR ?头显|混合现实头显|虚拟现实头显|Valve ?Index";
export const HARDWARE_EXCLUDE_PATTERN = "奖品|奖池|抽奖|中奖|奖项|GeForce[ -]?NOW|销量|登陆|登录|(?:硬件)?配置(?:要求|需求)|最低(?:硬件)?配置|推荐(?:硬件)?配置|PC ?配置|系统需求|system requirements|Steam ?Deck.{0,30}(?:Verified|认证|認證|可玩|兼容|帧率|幀率|畅玩|排行榜|Top ?[0-9])|Steam ?Machine.{0,12}(?:Verified|认证|認證)|平均帧率";

export function isHardwareReport(title: string, tags: readonly string[]): boolean {
  return tags.includes("游戏硬件") || (new RegExp(HARDWARE_TITLE_PATTERN, "i").test(title) && !new RegExp(HARDWARE_EXCLUDE_PATTERN, "i").test(title));
}
