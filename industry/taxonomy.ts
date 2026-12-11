// GAMESNEWS 的类别、标签和主体词表。类别 key 同时用于网页、RSS、API 和 MCP。
export const CATEGORIES = [
  { key: "game-releases", tagColor: "indigo", label: "新作", labelEn: "Releases", feedLabel: "新作与发售", feedLabelEn: "New Releases", section: "新作与发售", sectionEn: "New Releases", guide: "新游戏的正式公布、发售日期、公开试玩、发售、抢先体验或首次登陆重要平台。同一游戏的临时试玩与正式发售是不同阶段；游戏官方公布的最低/推荐 PC 配置要求或掌机兼容认证也按正文所处阶段归入新作或更新，不归游戏硬件；新作发售附带首发折扣时保留新作分类并加“优惠”标签。旧作新增内容归更新。" },
  { key: "game-updates", tagColor: "turquoise", label: "更新", labelEn: "Updates", feedLabel: "更新与 DLC", feedLabelEn: "Updates & DLC", section: "更新与 DLC", sectionEn: "Updates & DLC", guide: "已有游戏的扩展包、赛季、模式、大型补丁、跨平台联机、性能与无障碍改进、配合更新开启的免费周末/试玩或附带折扣、已有游戏新增掌机兼容认证与画质档位，以及游戏服务的重大变更。" },
  { key: "game-offers", tagColor: "blue", label: "优惠与订阅", labelEn: "Deals & Subs", feedLabel: "优惠与订阅", feedLabelEn: "Deals & Subscriptions", section: "优惠与订阅", sectionEn: "Deals & Subscriptions", guide: "专门报道游戏折扣促销、条件优惠（买二送一、满减、游戏捆绑包）、数字商店大促、限时免费领取/免费游戏、Game Pass/PS Plus/Switch Online 等游戏订阅阵容增减，以及黑五/网一等零售商临时硬件优惠。附带于新作发售或版本更新的折扣/免费周末保留新作或更新分类并加“优惠”标签；非优惠类的设备新品、硬件实测、官方定价调价、系统固件与驱动归游戏硬件；订阅涨价或商店规则变更归行业。" },
  { key: "platform-offers", tagColor: "violet", label: "游戏硬件", labelEn: "Hardware", feedLabel: "游戏硬件", feedLabelEn: "Gaming Hardware", section: "游戏硬件", sectionEn: "Gaming Hardware", guide: "仅限游戏主机、掌机、VR 头显及 PC 游戏硬件与外设（显卡、CPU、主板、内存、硬盘、电源、机箱、散热、风扇、显示器、笔记本、整机、键盘、鼠标、音响耳机、手柄等）的设备新品发布、硬件评测/实测、官方定价/官方调价、系统固件、驱动与游戏图形技术更新。单作 PC 配置要求、Steam Deck Verified 等兼容认证、单款游戏免费周末/试玩/打折促销、条件优惠、订阅阵容及零售商临时硬件优惠不归此类。" },
  { key: "industry", tagColor: "orange", label: "行业", labelEn: "Industry", feedLabel: "行业动态", feedLabelEn: "Industry", section: "行业动态", sectionEn: "Industry", guide: "已发生的工作室裁员/重组/并购/破产与高管人事变动、公司财报与销量/在线数据、诉讼/监管与商店/订阅平台规则变更、行业展会发布会与游戏奖项、重大电竞赛事，以及游戏引擎、开发工具与底层技术动态。设备新品、硬件实测、官方定价与驱动固件归游戏硬件，具体新作公布与设定情报归新作，周边玩偶、模型、衍生动画与主播花边不收。" },
  { key: "tip", tagColor: "green", label: "攻略", labelEn: "Guides", section: "攻略与评测", sectionEn: "Guides & Reviews", guide: "有清楚前提和可复现方法的玩法、性能或无障碍指南，重点是解决具体问题。例行攻略、兑换码和刷榜合集不收。", commentary: true },
  { key: "opinion", tagColor: "purple", label: "评测与分析", labelEn: "Reviews & Analysis", section: "攻略与评测", sectionEn: "Guides & Reviews", guide: "提供实测信息的独立评测、有事实支持的行业分析和访谈。只写个人反应、预测或复述公告的文章不收。", commentary: true },
] as const satisfies ReadonlyArray<{ key: string; tagColor: string; label: string; labelEn?: string; feedLabel?: string; feedLabelEn?: string; section: string; sectionEn?: string; guide: string; commentary?: true }>;

// 只有实际发售或正式开启抢先体验的条目计入报头，公告、预约和试玩不计。
export const RELEASE: { category: string; tag: string; unit: string; unitEn: string } | null = { category: "game-releases", tag: "游戏发售", unit: "款新作", unitEn: "new releases" };

export const PLAIN_TERMS: readonly string[] = ["pc", "dlc", "rpg", "fps", "mmo", "pvp", "pve", "vr", "ceo", "ipo"];

// 与内容理解的枚举及评分权重表同步。
export const ITEM_TYPES = ["game_release", "game_update", "platform_offer", "technical_report", "industry_event", "opinion_analysis", "tutorial_explainer"] as const;

export const CATEGORY_TAGS = [
  "新作公布", "游戏发售", "游戏更新", "DLC", "平台动态", "优惠", "行业动态", "政策/监管", "测试/试玩", "评测", "攻略", "其他",
] as const;

export const TOPIC_TAGS = [
  "PC", "主机", "手游", "掌机", "VR", "Switch", "游戏硬件", "独立游戏", "RPG", "动作游戏", "策略游戏", "多人联机", "跨平台", "抢先体验", "游戏订阅", "限时免费", "游戏推荐", "电竞", "无障碍", "开发工具",
] as const;

export const TAG_LABELS_EN: Readonly<Record<string, string>> = {
  新作公布: "Announcement",
  游戏发售: "Release",
  游戏更新: "Update",
  DLC: "DLC",
  平台动态: "Platform",
  优惠: "Deals",
  行业动态: "Industry",
  "政策/监管": "Policy",
  "测试/试玩": "Playtest",
  评测: "Review",
  攻略: "Guide",
  其他: "Other",
  PC: "PC",
  主机: "Console",
  手游: "Mobile",
  掌机: "Handheld",
  VR: "VR",
  Switch: "Switch",
  游戏硬件: "Hardware",
  独立游戏: "Indie",
  RPG: "RPG",
  动作游戏: "Action",
  策略游戏: "Strategy",
  多人联机: "Multiplayer",
  跨平台: "Cross-Platform",
  抢先体验: "Early Access",
  游戏订阅: "Subscription",
  限时免费: "Free to Keep",
  游戏推荐: "Game Picks",
  电竞: "Esports",
  无障碍: "Accessibility",
  开发工具: "Dev Tools",
  Steam: "Steam",
  PlayStation: "PlayStation",
  Xbox: "Xbox",
  任天堂: "Nintendo",
  "Epic Games": "Epic Games",
  拳头游戏: "Riot Games",
  Supercell: "Supercell",
  米哈游: "HoYoverse",
  腾讯游戏: "Tencent Games",
  网易游戏: "NetEase Games",
  暴雪: "Blizzard",
  卡普空: "Capcom",
  "Square Enix": "Square Enix",
  世嘉: "SEGA",
  万代南梦宫: "Bandai Namco",
  "Rockstar Games": "Rockstar Games",
  育碧: "Ubisoft",
  EA: "EA",
  Bungie: "Bungie",
  NVIDIA: "NVIDIA",
  AMD: "AMD",
  FromSoftware: "FromSoftware",
  "CD Projekt RED": "CD Projekt RED",
  拉瑞安: "Larian Studios",
  游戏科学: "Game Science",
  KRAFTON: "KRAFTON",
};

export function localizeTag(tag: string, lang: "en" | "zh"): string {
  return lang === "en" ? (TAG_LABELS_EN[tag] ?? tag) : tag;
}

export const TAG_SYNONYMS: Readonly<Record<string, string>> = {
  新作: "新作公布", 游戏公布: "新作公布", 发售: "游戏发售", 已发售: "游戏发售", 更新: "游戏更新", 补丁: "游戏更新", 赛季更新: "游戏更新",
  扩展包: "DLC", 资料片: "DLC", dlc: "DLC", 折扣: "优惠", 促销: "优惠", 限免: "限时免费", 免费领取: "限时免费",
  测试: "测试/试玩", 试玩: "测试/试玩", 指南: "攻略", 行业: "行业动态", 并购: "行业动态", 监管: "政策/监管",
  pc: "PC", 电脑: "PC", 移动端: "手游", 手机游戏: "手游", iphone: "手游", android: "手游", ios: "手游",
  vr: "VR", 虚拟现实: "VR", psvr: "VR", psvr2: "VR", "ps vr2": "VR", steamvr: "VR", "meta quest": "VR",
  switch: "Switch", "switch 2": "Switch", 任天堂主机: "Switch", ps5: "PlayStation", playstation: "PlayStation", xbox: "Xbox",
  steam: "Steam", rpg: "RPG", 跨平台联机: "跨平台", 订阅: "游戏订阅", 电竞赛事: "电竞",
};

export const ENTITIES: Record<string, { name: string; displayTag: string | null; aliases: string[]; orgNames?: string[]; otherNames?: string[] }> = {
  valve: { name: "Valve / Steam", displayTag: "Steam", aliases: ["Valve", "Steam", "Steam Deck", "SteamOS", "SteamVR", "Valve Index", "V 社"], orgNames: ["Valve Corporation", "Valve"], otherNames: ["Steamworks"] },
  playstation: { name: "PlayStation / 索尼互动娱乐", displayTag: "PlayStation", aliases: ["PlayStation", "索尼互动娱乐", "Sony Interactive Entertainment", "PlayStation Studios", "PS5", "PS VR2", "PlayStation VR2"], orgNames: ["Sony Interactive Entertainment", "索尼互动娱乐"] },
  xbox: { name: "Xbox / 微软游戏", displayTag: "Xbox", aliases: ["Xbox", "Microsoft Gaming", "微软游戏", "Xbox Game Studios", "Xbox Game Pass"], orgNames: ["Xbox Game Studios", "Microsoft Gaming", "微软游戏"] },
  nintendo: { name: "任天堂 / Nintendo", displayTag: "任天堂", aliases: ["任天堂", "Nintendo", "Nintendo Switch", "Nintendo Switch 2"], orgNames: ["任天堂", "Nintendo"] },
  epic: { name: "Epic Games", displayTag: "Epic Games", aliases: ["Epic Games", "Epic Games Store", "Fortnite", "堡垒之夜", "虚幻引擎", "Unreal Engine", "Rocket League", "火箭联盟"], orgNames: ["Epic Games"] },
  riot: { name: "拳头游戏 / Riot Games", displayTag: "拳头游戏", aliases: ["拳头游戏", "Riot Games", "League of Legends", "英雄联盟", "VALORANT", "无畏契约", "Wild Rift", "Teamfight Tactics"], orgNames: ["拳头游戏", "Riot Games"] },
  supercell: { name: "Supercell", displayTag: "Supercell", aliases: ["Supercell", "Brawl Stars", "荒野乱斗", "Clash of Clans", "部落冲突", "Clash Royale", "皇室战争"], orgNames: ["Supercell"] },
  hoyoverse: { name: "米哈游 / HoYoverse", displayTag: "米哈游", aliases: ["米哈游", "HoYoverse", "miHoYo", "原神", "Genshin Impact", "崩坏：星穹铁道", "Honkai: Star Rail", "星穹铁道", "绝区零", "Zenless Zone Zero"], orgNames: ["米哈游", "HoYoverse"] },
  tencent: { name: "腾讯游戏", displayTag: "腾讯游戏", aliases: ["腾讯游戏", "Tencent Games", "腾讯", "Tencent", "Level Infinite", "王者荣耀", "三角洲行动", "Delta Force"], orgNames: ["腾讯游戏", "Tencent Games"] },
  netease: { name: "网易游戏", displayTag: "网易游戏", aliases: ["网易游戏", "NetEase Games", "网易", "NetEase", "漫威争锋", "Marvel Rivals", "永劫无间", "燕云十六声"], orgNames: ["网易游戏", "NetEase Games"] },
  blizzard: { name: "暴雪 / Blizzard Entertainment", displayTag: "暴雪", aliases: ["暴雪", "Blizzard Entertainment", "Blizzard", "魔兽世界", "World of Warcraft", "暗黑破坏神", "Diablo", "守望先锋", "Overwatch", "炉石传说", "Hearthstone"], orgNames: ["暴雪娱乐", "Blizzard Entertainment"] },
  capcom: { name: "卡普空 / Capcom", displayTag: "卡普空", aliases: ["卡普空", "Capcom", "Monster Hunter", "怪物猎人", "生化危机", "Resident Evil", "街头霸王", "Street Fighter"], orgNames: ["卡普空", "Capcom"] },
  "square-enix": { name: "史克威尔艾尼克斯 / Square Enix", displayTag: "Square Enix", aliases: ["Square Enix", "史克威尔艾尼克斯", "最终幻想", "Final Fantasy"], orgNames: ["Square Enix", "史克威尔艾尼克斯"] },
  sega: { name: "世嘉 / SEGA", displayTag: "世嘉", aliases: ["世嘉", "SEGA", "Sega", "Atlus", "索尼克", "Sonic", "如龙", "人中之龙", "Like a Dragon", "女神异闻录", "Persona", "真·女神转生", "Shin Megami Tensei", "暗喻幻想", "Metaphor: ReFantazio", "全面战争", "Total War"], orgNames: ["世嘉", "SEGA", "Atlus"] },
  "bandai-namco": { name: "万代南梦宫 / Bandai Namco", displayTag: "万代南梦宫", aliases: ["万代南梦宫", "Bandai Namco", "铁拳", "Tekken"], orgNames: ["万代南梦宫娱乐", "Bandai Namco Entertainment"] },
  rockstar: { name: "Rockstar Games", displayTag: "Rockstar Games", aliases: ["Rockstar Games", "Rockstar", "R 星", "Grand Theft Auto", "GTA", "GTA 6", "GTA VI", "荒野大镖客", "Red Dead Redemption"], orgNames: ["Rockstar Games"] },
  ubisoft: { name: "育碧 / Ubisoft", displayTag: "育碧", aliases: ["育碧", "Ubisoft", "刺客信条", "Assassin's Creed", "彩虹六号", "Rainbow Six"], orgNames: ["育碧", "Ubisoft"] },
  ea: { name: "艺电 / Electronic Arts", displayTag: "EA", aliases: ["Electronic Arts", "艺电", "EA", "EA Sports", "EA SPORTS FC", "Apex Legends", "Battlefield", "战地风云"], orgNames: ["艺电", "Electronic Arts"] },
  bungie: { name: "Bungie", displayTag: "Bungie", aliases: ["Bungie", "命运 2", "Destiny 2"], orgNames: ["Bungie"] },
  ggg: { name: "Grinding Gear Games", displayTag: null, aliases: ["Grinding Gear Games", "Path of Exile", "流放之路"], orgNames: ["Grinding Gear Games"] },
  nvidia: { name: "NVIDIA / 英伟达", displayTag: "NVIDIA", aliases: ["NVIDIA", "英伟达", "GeForce", "GeForce RTX", "DLSS", "GeForce NOW"], orgNames: ["NVIDIA", "英伟达"] },
  amd: { name: "AMD", displayTag: "AMD", aliases: ["AMD", "Radeon", "Ryzen", "锐龙", "FSR"], orgNames: ["AMD", "Advanced Micro Devices", "超威半导体"] },
  fromsoftware: { name: "FromSoftware", displayTag: "FromSoftware", aliases: ["FromSoftware", "From Software", "FS 社", "艾尔登法环", "Elden Ring", "黑暗之魂", "Dark Souls", "只狼", "Sekiro", "装甲核心", "Armored Core"], orgNames: ["FromSoftware"] },
  cdpr: { name: "CD Projekt RED", displayTag: "CD Projekt RED", aliases: ["CD Projekt RED", "CD Projekt", "CDPR", "赛博朋克 2077", "Cyberpunk 2077", "巫师", "The Witcher"], orgNames: ["CD Projekt RED", "CD Projekt"] },
  larian: { name: "拉瑞安工作室 / Larian Studios", displayTag: "拉瑞安", aliases: ["Larian Studios", "Larian", "拉瑞安工作室", "拉瑞安", "博德之门 3", "Baldur's Gate 3", "神界：原罪", "Divinity"], orgNames: ["Larian Studios", "拉瑞安工作室"] },
  "game-science": { name: "游戏科学 / Game Science", displayTag: "游戏科学", aliases: ["游戏科学", "Game Science", "黑神话：悟空", "Black Myth: Wukong", "黑神话：钟馗", "Black Myth: Zhong Kui", "黑神话"], orgNames: ["游戏科学", "Game Science"] },
  krafton: { name: "KRAFTON / 魁匠团", displayTag: "KRAFTON", aliases: ["KRAFTON", "魁匠团", "PUBG", "绝地求生", "PUBG Studios", "inZOI"], orgNames: ["KRAFTON", "魁匠团"] },
};

export const ENTITY_TAGS = Object.values(ENTITIES).flatMap(({ displayTag }) => displayTag ? [displayTag] : []);

export const IDENTITY_LEXICON: ReadonlyArray<{ id: string; name: string; patterns: RegExp[] }> = [
  { id: "valve", name: "Valve / Steam", patterns: [/\bValve\b|\bSteam(?:OS|VR)?\b|V\s?社/u] },
  { id: "playstation", name: "PlayStation", patterns: [/\b(?:playstation|ps[45]|ps\s?vr2?|sony interactive entertainment)\b|索尼互动娱乐/iu] },
  { id: "xbox", name: "Xbox", patterns: [/\bxbox\b|microsoft gaming|微软游戏/iu] },
  { id: "nintendo", name: "任天堂", patterns: [/\bnintendo\b|任天堂|\bSwitch\s*2\b/iu] },
  { id: "epic", name: "Epic Games", patterns: [/epic games|\bfortnite\b|rocket league|unreal engine|堡垒之夜|虚幻引擎|火箭联盟/iu] },
  { id: "riot", name: "拳头游戏", patterns: [/riot games|拳头游戏|\bvalorant\b|无畏契约|英雄联盟|league of legends/iu] },
  { id: "supercell", name: "Supercell", patterns: [/\bsupercell\b|brawl stars|荒野乱斗|clash of clans|部落冲突/iu] },
  { id: "hoyoverse", name: "米哈游", patterns: [/\b(?:hoyoverse|mihoyo|genshin impact|honkai: star rail|zenless zone zero)\b|米哈游|原神|星穹铁道|绝区零/iu] },
  { id: "tencent", name: "腾讯游戏", patterns: [/\btencent\b|level infinite|delta force|腾讯|王者荣耀|三角洲行动/iu] },
  { id: "netease", name: "网易游戏", patterns: [/\bnetease\b|marvel rivals|网易|漫威争锋|永劫无间|燕云十六声/iu] },
  { id: "blizzard", name: "暴雪", patterns: [/blizzard entertainment|\b(?:blizzard|world of warcraft|diablo|overwatch|hearthstone)\b|暴雪|魔兽世界|暗黑破坏神|守望先锋|炉石传说/iu] },
  { id: "capcom", name: "卡普空", patterns: [/\b(?:capcom|resident evil|street fighter)\b|怪物猎人|monster hunter|卡普空|生化危机|街头霸王/iu] },
  { id: "square-enix", name: "Square Enix", patterns: [/square enix|史克威尔艾尼克斯|最终幻想|final fantasy/iu] },
  { id: "sega", name: "世嘉", patterns: [/\b(?:sega|atlus|persona|sonic|like a dragon|shin megami tensei|total war)\b|metaphor:\s*refantazio|世嘉|人中之龙|如龙|女神异闻录|真[·・]?女神转生|暗喻幻想|全面战争/iu] },
  { id: "bandai-namco", name: "万代南梦宫", patterns: [/bandai namco|万代南梦宫|\btekken\b|铁拳/iu] },
  { id: "rockstar", name: "Rockstar Games", patterns: [/rockstar games|grand theft auto|\bgta\s*(?:6|vi|v|5|online)\b|red dead redemption|R\s?星|荒野大镖客/iu] },
  { id: "ubisoft", name: "育碧", patterns: [/\bubisoft\b|assassin's creed|rainbow six|育碧|刺客信条|彩虹六号/iu] },
  { id: "ea", name: "Electronic Arts", patterns: [/electronic arts|艺电|\b(?:EA SPORTS FC|Apex Legends|Battlefield)\b|战地风云/iu, /\bEA(?: Sports)?\b/u] },
  { id: "bungie", name: "Bungie", patterns: [/\bbungie\b|destiny 2|命运\s?2/iu] },
  { id: "ggg", name: "Grinding Gear Games", patterns: [/grinding gear games|path of exile|流放之路/iu] },
  { id: "nvidia", name: "NVIDIA", patterns: [/\b(?:nvidia|geforce|dlss)\b|英伟达/iu] },
  { id: "amd", name: "AMD", patterns: [/\b(?:amd|radeon|ryzen|fsr)\b|超威半导体|锐龙/iu] },
  { id: "fromsoftware", name: "FromSoftware", patterns: [/from\s?software|FS\s?社|elden ring|艾尔登法环|dark souls|黑暗之魂|\bsekiro\b|只狼|armored core|装甲核心/iu] },
  { id: "cdpr", name: "CD Projekt RED", patterns: [/cd projekt(?:\s+red)?|\bcdpr\b|cyberpunk\s*2077|赛博朋克\s*2077|the witcher|巫师\s*[34三四]/iu] },
  { id: "larian", name: "拉瑞安", patterns: [/\blarian(?:\s+studios)?\b|拉瑞安|baldur's gate\s*3|博德之门\s*3|divinity:\s*original sin|神界：原罪/iu] },
  { id: "game-science", name: "游戏科学", patterns: [/game science|游戏科学|black myth|黑神话/iu] },
  { id: "krafton", name: "KRAFTON", patterns: [/\bkrafton\b|魁匠团|\bpubg\b|绝地求生|\binzoi\b/iu] },
];

// 商店与社区可以托管第三方内容，因此 Steam 链接本身不能证明 Valve 是新闻主体。
export const PUBLISHER_DOMAINS: ReadonlyArray<{ entityId: string; domains: readonly string[] }> = [
  { entityId: "valve", domains: ["valvesoftware.com"] },
  { entityId: "playstation", domains: ["blog.playstation.com", "blog.zh-hant.playstation.com"] },
  { entityId: "xbox", domains: ["news.xbox.com"] },
  { entityId: "nintendo", domains: ["nintendo.com", "nintendo.co.jp"] },
  { entityId: "riot", domains: ["riotgames.com", "leagueoflegends.com", "playvalorant.com"] },
  { entityId: "supercell", domains: ["supercell.com"] },
  { entityId: "hoyoverse", domains: ["hoyoverse.com", "mihoyo.com"] },
  { entityId: "bungie", domains: ["bungie.net"] },
  { entityId: "ggg", domains: ["pathofexile.com"] },
  { entityId: "rockstar", domains: ["rockstargames.com"] },
  { entityId: "sega", domains: ["sega.com", "sega.co.jp", "atlus.com", "atlus.co.jp"] },
  { entityId: "nvidia", domains: ["nvidia.com"] },
  { entityId: "amd", domains: ["amd.com"] },
  { entityId: "blizzard", domains: ["blizzard.com"] },
  { entityId: "capcom", domains: ["capcom.com", "capcom.co.jp"] },
  { entityId: "square-enix", domains: ["square-enix.com", "square-enix-games.com"] },
  { entityId: "ubisoft", domains: ["ubisoft.com"] },
  { entityId: "ea", domains: ["ea.com"] },
  { entityId: "fromsoftware", domains: ["fromsoftware.jp"] },
  { entityId: "cdpr", domains: ["cdprojektred.com", "cdprojekt.com"] },
  { entityId: "larian", domains: ["larian.com"] },
  { entityId: "game-science", domains: ["gamesci.com.cn"] },
  { entityId: "krafton", domains: ["krafton.com", "pubg.com"] },
];

export const IDENTITY_CONTEXT_ALIASES: ReadonlyArray<{ entityId: string; pattern: RegExp }> = [
  { entityId: "xbox", pattern: /@Xbox(?:Wire)?\b/i },
  { entityId: "playstation", pattern: /@PlayStation\b/i },
  { entityId: "nintendo", pattern: /@Nintendo(?:America|Europe)?\b/i },
];
