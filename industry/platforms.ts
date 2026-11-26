// 按平台找：五组两级。匹配不依赖数据库新字段，标签、标题和原文域名一起判断，旧文也能直接用。
// 主机、掌机、手游、VR 的组页是子平台的并集；PC 组还包含 Steam 等商店。

export interface PlatformRule {
  key: string;
  label: string;
  /** Any of these tags matches. */
  tags?: readonly string[];
  /** Title expression (case-insensitive). */
  title?: string;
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
    key: "mobile", label: "手游", blurb: "Google Play 与 Apple Store",
    platforms: [
      { key: "google-play", label: "Google Play", tags: ["Google Play"], title: "Google Play|谷歌商店|安卓|Android", hosts: ["play.google.com"] },
      { key: "apple-store", label: "Apple Store", tags: ["Apple Store", "App Store"], title: "Apple Store|App Store|Apple Arcade|苹果商店|(?<![A-Za-z])iOS(?![A-Za-z])|iPhone", hosts: ["apps.apple.com", "itunes.apple.com"] },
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

type PlatformEntry = PlatformRule & { group: string };
export const PLATFORMS: readonly PlatformEntry[] = PLATFORM_GROUPS.flatMap((g) => g.platforms.map((p) => ({ ...p, group: g.key })));
export const PLATFORM_KEYS = [...PLATFORM_GROUPS.map((g) => g.key), ...PLATFORMS.map((p) => p.key)] as unknown as readonly [string, ...string[]];

export type PlatformKey = (typeof PLATFORM_GROUPS)[number]["key"] | (typeof PLATFORM_GROUPS)[number]["platforms"][number]["key"];
export type PlatformGroupKey = (typeof PLATFORM_GROUPS)[number]["key"];

const KEYS = new Set<string>(PLATFORM_KEYS);
export function isPlatformKey(value: unknown): value is PlatformKey {
  return typeof value === "string" && KEYS.has(value);
}

export function platformGroup(key: PlatformGroupKey) {
  return PLATFORM_GROUPS.find((g) => g.key === key)!;
}

/** A platform key and, for a group, its children: the rules a filter matches. */
export function platformRules(key: PlatformKey): readonly PlatformRule[] {
  const group = PLATFORM_GROUPS.find((g) => g.key === key);
  return group ? group.platforms : PLATFORMS.filter((p) => p.key === key);
}

/** Match the host of an HTTP URL, including subdomains. Used by PostgreSQL and Pages. */
export function platformHostPattern(hosts: readonly string[]): string {
  const domains = hosts.map((host) => host.replaceAll(".", "\\.")).join("|");
  return `^https?://(?:[^/?#@\\\\\\s]*@)?(?:[a-z0-9-]+\\.)*(?:${domains})\\.?(?::[0-9]+)?(?:[/?#]|$)`;
}

function matchesRule(rule: PlatformRule, input: { title: string; tags: readonly string[]; url?: string | null }): boolean {
  if (rule.tags?.some((t) => input.tags.includes(t))) return true;
  if (rule.title && new RegExp(rule.title, "i").test(input.title)) return true;
  return !!input.url && !!rule.hosts?.length && new RegExp(platformHostPattern(rule.hosts), "i").test(input.url);
}

/** Every platform key an item belongs to, the group keys included. */
export function platformKeysOf(input: { title: string; tags: readonly string[]; url?: string | null }): PlatformKey[] {
  const out = new Set<PlatformKey>();
  for (const group of PLATFORM_GROUPS) {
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
