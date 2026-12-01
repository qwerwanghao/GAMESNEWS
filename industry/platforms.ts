// 按平台找：五组两级。匹配不依赖数据库新字段，标签、标题和原文域名一起判断，旧文也能直接用。
// 主机、掌机、手游、VR 的组页是子平台的并集；PC 组还包含 Steam 等商店。

export interface PlatformRule {
  key: string;
  label: string;
  /** Any of these tags matches. */
  tags?: readonly string[];
  /** Title expression (case-insensitive). */
  title?: string;
  /** Title exclusion expression (case-insensitive). */
  excludeTitle?: string;
  /** Original page hosts that belong to it. */
  hosts?: readonly string[];
}

export interface PlatformGroup {
  key: string;
  label: string;
  blurb: string;
  platforms: readonly PlatformRule[];
}

export const PLATFORM_GROUPS = [
  {
    key: "pc", label: "PC", blurb: "PC 游戏与各数字商店",
    platforms: [
      { key: "steam", label: "Steam", tags: ["Steam"], title: "Steam|蒸汽平台", hosts: ["store.steampowered.com", "steamcommunity.com", "steampowered.com"] },
      { key: "epic", label: "Epic", tags: ["Epic Games"], title: "Epic(?: Games)?(?: Store)?|堡垒之夜|虚幻引擎", hosts: ["epicgames.com", "store.epicgames.com"] },
      { key: "ubisoft", label: "Ubisoft", tags: ["育碧"], title: "育碧|Ubisoft|刺客信条", hosts: ["ubisoft.com"] },
      { key: "gog", label: "GOG", tags: ["GOG"], title: "GOG", hosts: ["gog.com"] },
      { key: "ea-app", label: "EA App", tags: ["EA"], title: "EA App|Origin|艺电|Electronic Arts", hosts: ["ea.com", "origin.com"] },
      { key: "battlenet", label: "Battle.net", tags: ["暴雪"], title: "战网|Battle\\.net|暴雪", hosts: ["battle.net", "blizzard.com"] },
      { key: "pc-other", label: "其他 PC", tags: ["PC"], title: "(?<![A-Za-z])PC(?![A-Za-z])|电脑|单机|端游", hosts: [] },
    ],
  },
  {
    key: "console", label: "主机", blurb: "PlayStation 与 Xbox",
    platforms: [
      { key: "playstation", label: "PlayStation", tags: ["PlayStation"], title: "PlayStation|PS5|PS4|索尼互动娱乐", hosts: ["playstation.com", "blog.playstation.com"] },
      { key: "xbox", label: "Xbox", tags: ["Xbox"], title: "Xbox|微软游戏", hosts: ["xbox.com", "news.xbox.com"] },
      { key: "console-other", label: "其他主机", tags: ["主机"], title: "主机|console", hosts: [] },
    ],
  },
  {
    key: "mobile", label: "手游", blurb: "Google Play 与 App Store",
    platforms: [
      { key: "google-play", label: "Google Play", tags: ["Google Play"], title: "Google Play|谷歌商店|安卓|Android", hosts: ["play.google.com"] },
      { key: "apple-store", label: "App Store", tags: ["Apple Store", "App Store"], title: "Apple Store|App Store|Apple Arcade|苹果商店|(?<![A-Za-z])iOS(?![A-Za-z])|iPhone", hosts: ["apps.apple.com", "itunes.apple.com"] },
      { key: "mobile-other", label: "其他手游", tags: ["手游"], title: "手游|手机游戏|移动端", hosts: [] },
    ],
  },
  {
    key: "handheld", label: "掌机", blurb: "Switch、Steam Deck 与 PS Vita",
    platforms: [
      { key: "switch", label: "Switch", tags: ["Switch"], title: "(?<![A-Za-z])Switch(?![A-Za-z])", hosts: [] },
      { key: "switch2", label: "Switch 2", tags: ["Switch 2"], title: "Switch\\s?2(?![0-9])", hosts: [] },
      { key: "steam-deck", label: "Steam Deck", tags: ["Steam Deck"], title: "Steam Deck", hosts: ["steamdeck.com"] },
      { key: "ps-vita", label: "PS Vita", tags: ["PS Vita"], title: "PS\\s?Vita|PSV", hosts: [] },
      { key: "handheld-other", label: "其他掌机", tags: ["掌机"], title: "掌机|ROG Ally|Legion Go|AYANEO|GPD", hosts: [] },
    ],
  },
  {
    key: "vr", label: "VR", blurb: "Meta Quest、PS VR2、SteamVR 与 PICO",
    platforms: [
      { key: "meta-quest", label: "Meta Quest", tags: ["Meta Quest"], title: "Meta ?Quest|(?<![A-Za-z])Oculus(?![A-Za-z])|(?<![A-Za-z])Quest ?(?:2|3|3S|Pro|Store)(?![A-Za-z0-9])", hosts: ["oculus.com"] },
      { key: "ps-vr2", label: "PS VR2", tags: ["PS VR2", "PSVR2", "PlayStation VR"], title: "PS ?VR ?2?|PlayStation ?VR ?2?", hosts: [] },
      { key: "steamvr", label: "SteamVR", tags: ["SteamVR"], title: "Steam ?VR|Valve ?Index", hosts: [] },
      { key: "pico", label: "PICO", tags: ["PICO"], title: "(?<![A-Za-z])PICO ?(?:4|Neo|XR|Store|VR|头显|一体机)|字节.{0,6}(?<![A-Za-z])PICO(?![A-Za-z0-9-])", hosts: ["picoxr.com"] },
      { key: "vr-other", label: "其他 VR", tags: ["VR"], title: "(?<![A-Za-z])(?:VR|WebXR)(?![A-Za-z])|VRChat|虚拟现实|Vision ?Pro|HTC ?Vive|Bigscreen ?Beyond|混合现实头显|VR ?头显", hosts: ["uploadvr.com", "roadtovr.com"] },
    ],
  },
] as const satisfies readonly PlatformGroup[];

const HW_LAPTOP_TITLE = "笔记本|筆記本|笔电|筆電|轻薄本|輕薄本|游戏本|遊戲本|全能本|创作本|(?<![A-Za-z])(?:laptop|notebook|ultrabook|IdeaPad|ThinkPad|ThinkBook|MacBook|ZenBook|VivoBook|Zephyrus|Alienware m[0-9]|Legion [579]|Blade [0-9]{2}|InfinityBook|Surface Laptop)(?![A-Za-z])";
const HW_DESKTOP_CORE_TITLE = "台式机|台式电脑|桌上型电脑|桌机|桌機|品牌整机|游戏整机|整机|整機|迷你主机|迷你電腦|(?<![A-Za-z])(?:Mini ?PC|desktop PC|gaming PC|gaming desktop|prebuilt PC|NUC)(?![A-Za-z])";
const HW_DESKTOP_TITLE = `${HW_DESKTOP_CORE_TITLE}|(?<![A-Za-z])Steam Machine(?![A-Za-z])`;
const HW_SYSTEM_EXCLUDE = `${HW_LAPTOP_TITLE}|${HW_DESKTOP_TITLE}`;
const HW_CASE_TITLE = "机箱(?!风扇|扇)|機箱(?!風扇|扇)|机壳|機殼|海景房|(?<![A-Za-z])(?:PC case|chassis|mid-?tower|full-?tower|ITX ?case)(?![A-Za-z])";
const HW_MEMORY_TITLE = "内存|記憶體|(?<![A-Za-z])(?:DDR[456]|LPDDR[56]|RAM|DIMM|SO-DIMM|CAMM2)(?![A-Za-z0-9])";
const HW_GPU_DRIVER_TITLE = "显卡驱动|(?:NVIDIA|英伟达|GeForce|AMD|Radeon).{0,24}(?:驱动|热修复|熱修復|Hotfix)";

export const HARDWARE_PC_GROUP = {
  key: "hw-pc", label: "PC", blurb: "PC 游戏硬件与外设",
  platforms: [
    { key: "hw-gpu", label: "显卡", tags: [], title: `(?<![A-Za-z])(?:GPU|RTX|GTX|DLSS|FSR|GeForce|Radeon|RX ?[0-9]{3,4}|Arc ?[AB][0-9]{3})(?![A-Za-z])|显卡|顯卡|显存|顯存|图形处理器|獨顯|独显|核显|光追|光线追踪|${HW_GPU_DRIVER_TITLE}`, excludeTitle: `${HW_SYSTEM_EXCLUDE}|${HW_CASE_TITLE}`, hosts: [] },
    { key: "hw-cpu", label: "CPU", tags: [], title: "(?<![A-Za-z])(?:CPU|Ryzen|Core Ultra|Threadripper|Xeon|APU|i[3579]-[0-9]{4,5})(?![A-Za-z])|处理器|處理器|锐龙|銳龍|酷睿", excludeTitle: `${HW_SYSTEM_EXCLUDE}|${HW_CASE_TITLE}`, hosts: [] },
    { key: "hw-motherboard", label: "主板", tags: [], title: "主板|主機板|(?<![A-Za-z])(?:motherboard|mainboard|AM5|LGA ?1851|LGA ?1700|X870E?|B850|Z890|Z790|B650E?)(?![A-Za-z0-9])", excludeTitle: HW_SYSTEM_EXCLUDE, hosts: [] },
    { key: "hw-memory", label: "内存", tags: [], title: HW_MEMORY_TITLE, excludeTitle: HW_SYSTEM_EXCLUDE, hosts: [] },
    { key: "hw-storage", label: "硬盘", tags: [], title: "硬盘|硬碟|固态|固態|存储卡|記憶卡|移动硬盘|(?<![A-Za-z])(?:SSD|NVMe|HDD|MicroSD|SDXC)(?![A-Za-z])", excludeTitle: `${HW_LAPTOP_TITLE}|${HW_DESKTOP_CORE_TITLE}|${HW_GPU_DRIVER_TITLE}`, hosts: [] },
    { key: "hw-psu", label: "电源", tags: [], title: "电源|電源|(?<![A-Za-z])(?:PSU|SFX-?L?|ATX ?3\\.[01]|12V-2x6|80 ?PLUS)(?![A-Za-z])", hosts: [] },
    { key: "hw-case", label: "机箱", tags: [], title: HW_CASE_TITLE, hosts: [] },
    { key: "hw-cooler", label: "散热", tags: [], title: "散热|散熱|水冷|风冷|風冷|冷排|冷头|硅脂|導熱|(?<![A-Za-z])(?:AIO|cooler|heatsink|liquid cool|water cool)(?![A-Za-z])", excludeTitle: `${HW_SYSTEM_EXCLUDE}|${HW_CASE_TITLE}|${HW_MEMORY_TITLE}`, hosts: [] },
    { key: "hw-fan", label: "风扇", tags: [], title: "(?<![双雙三四])风扇|(?<![双雙三四])風扇|机箱扇|冷排扇|(?<![A-Za-z])(?:case fan|cooling fan|RGB fan|PWM fan|Noctua)(?![A-Za-z])", hosts: [] },
    { key: "hw-monitor", label: "显示器", tags: [], title: "显示器|顯示器|电竞屏|電競螢幕|(?<![A-Za-z])(?:gaming monitor|OLED monitor|QD-OLED|WOLED|G-Sync|FreeSync)(?![A-Za-z])", excludeTitle: HW_SYSTEM_EXCLUDE, hosts: [] },
    { key: "hw-laptop", label: "笔记本", tags: [], title: HW_LAPTOP_TITLE, hosts: [] },
    { key: "hw-desktop", label: "整机", tags: [], title: HW_DESKTOP_TITLE, excludeTitle: `${HW_LAPTOP_TITLE}|扩展底座|擴充底座`, hosts: [] },
    { key: "hw-keyboard", label: "键盘", tags: [], title: "键盘|鍵盤|磁轴|磁軸|机械轴|機械軸|键帽|鍵帽|(?<![A-Za-z])(?:keyboard|keycap|hall effect)(?![A-Za-z])", hosts: [] },
    { key: "hw-mouse", label: "鼠标", tags: [], title: "鼠标|滑鼠|鼠标垫|滑鼠墊|(?<![A-Za-z])(?:gaming mouse|wireless mouse|mousepad)(?![A-Za-z])", hosts: [] },
    { key: "hw-audio", label: "音响耳机", tags: [], title: "耳机|耳機|耳麦|耳麥|音响|音響|音箱|扬声器|揚聲器|声卡|聲卡|麦克风|麥克風|(?<![A-Za-z])(?:headset|headphone|earbud|IEM|soundbar|speaker|DAC|microphone)(?![A-Za-z])", hosts: [] },
    { key: "hw-controller", label: "手柄", tags: [], title: "手柄|手把|摇杆|搖桿|控制器|方向盘|方向盤|飞行摇杆|街机摇杆|(?<![A-Za-z])(?:controller|gamepad|DualSense|Pro Controller|Elite Series|joystick|arcade stick|fighting stick)(?![A-Za-z])", hosts: [] },
    { key: "hw-pc-other", label: "其他 PC 硬件", tags: ["PC"], title: "(?<![A-Za-z])(?:PC|NVIDIA|AMD|Intel)(?![A-Za-z])|电脑|台式机|整机|笔记本|游戏本|装机|驱动", hosts: [] },
  ],
} as const satisfies PlatformGroup;

export const HARDWARE_PLATFORM_GROUPS = [
  HARDWARE_PC_GROUP,
  PLATFORM_GROUPS[1],
  PLATFORM_GROUPS[3],
  PLATFORM_GROUPS[4],
] as const satisfies readonly PlatformGroup[];

const ALL_PLATFORM_GROUPS = [...PLATFORM_GROUPS, HARDWARE_PC_GROUP] as const;

type PlatformEntry = PlatformRule & { group: string };
export const PLATFORMS: readonly PlatformEntry[] = ALL_PLATFORM_GROUPS.flatMap((g) => g.platforms.map((p) => ({ ...p, group: g.key })));
export const PLATFORM_KEYS = [...ALL_PLATFORM_GROUPS.map((g) => g.key), ...PLATFORMS.map((p) => p.key)] as unknown as readonly [string, ...string[]];

export type PlatformKey = (typeof ALL_PLATFORM_GROUPS)[number]["key"] | (typeof ALL_PLATFORM_GROUPS)[number]["platforms"][number]["key"];
export type PlatformGroupKey = (typeof ALL_PLATFORM_GROUPS)[number]["key"];

const KEYS = new Set<string>(PLATFORM_KEYS);
export function isPlatformKey(value: unknown): value is PlatformKey {
  return typeof value === "string" && KEYS.has(value);
}

export function isHardwarePlatformView(section?: string | null, category?: string | null): boolean {
  return section === "platform" || category === "platform-offers";
}

export function platformGroupsFor(section?: string | null, category?: string | null): readonly PlatformGroup[] {
  return isHardwarePlatformView(section, category) ? HARDWARE_PLATFORM_GROUPS : PLATFORM_GROUPS;
}

export function hasPlatformInGroups(key: string | null | undefined, groups: readonly PlatformGroup[]): boolean {
  return !!key && groups.some((g) => g.key === key || g.platforms.some((p) => p.key === key));
}

export function platformLabelOf(key: string | null | undefined): string | null {
  if (!key) return null;
  for (const g of ALL_PLATFORM_GROUPS) {
    if (g.key === key) return g.label;
    const child = g.platforms.find((p) => p.key === key);
    if (child) return child.label;
  }
  return null;
}

export function platformGroup(key: PlatformGroupKey) {
  return ALL_PLATFORM_GROUPS.find((g) => g.key === key)!;
}

/** A platform key and, for a group, its children: the rules a filter matches. */
export function platformRules(key: PlatformKey): readonly PlatformRule[] {
  const group = ALL_PLATFORM_GROUPS.find((g) => g.key === key);
  return group ? group.platforms : PLATFORMS.filter((p) => p.key === key);
}

/** Match the host of an HTTP URL, including subdomains. Used by PostgreSQL and Pages. */
export function platformHostPattern(hosts: readonly string[]): string {
  const domains = hosts.map((host) => host.replaceAll(".", "\\.")).join("|");
  return `^https?://(?:[^/?#@\\\\\\s]*@)?(?:[a-z0-9-]+\\.)*(?:${domains})\\.?(?::[0-9]+)?(?:[/?#]|$)`;
}

function matchesRule(rule: PlatformRule, input: { title: string; tags: readonly string[]; url?: string | null }): boolean {
  if (rule.excludeTitle && new RegExp(rule.excludeTitle, "i").test(input.title)) return false;
  if (rule.tags?.some((t) => input.tags.includes(t))) return true;
  if (rule.title && new RegExp(rule.title, "i").test(input.title)) return true;
  return !!input.url && !!rule.hosts?.length && new RegExp(platformHostPattern(rule.hosts), "i").test(input.url);
}

/** Every platform key an item belongs to, the group keys included. */
export function platformKeysOf(input: { title: string; tags: readonly string[]; url?: string | null }): PlatformKey[] {
  const out = new Set<PlatformKey>();
  for (const group of ALL_PLATFORM_GROUPS) {
    for (const rule of group.platforms) {
      if (!matchesRule(rule, input)) continue;
      out.add(rule.key);
      out.add(group.key);
    }
  }
  return [...out];
}

/** Whether an item belongs to the platform filter. */
export function inPlatform(key: PlatformKey, input: { title: string; tags: readonly string[]; url?: string | null }): boolean {
  return platformRules(key).some((rule) => matchesRule(rule, input));
}
