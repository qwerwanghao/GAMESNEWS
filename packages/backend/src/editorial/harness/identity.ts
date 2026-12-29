// Company/brand identity guard for the harness. Unlike the older lexicon it matches only organisation
// and brand names (never game titles such as Battlefield or Apex Legends), uses word boundaries for
// Latin names, and extracts the allowed entities from the full material the model received.
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function termPattern(term: string): RegExp {
  const escaped = escapeRegex(term);
  const startsLatin = /^[A-Za-z0-9]/.test(term);
  const endsLatin = /[A-Za-z0-9]$/.test(term);
  const start = startsLatin ? "(?<![A-Za-z0-9])" : "";
  const end = endsLatin ? "(?![A-Za-z0-9])" : "";
  return new RegExp(`${start}${escaped}${end}`, "iu");
}

/** Organisation/brand names per entity id. Game titles are deliberately absent. */
const BRAND_TERMS: Record<string, string[]> = {
  valve: ["Valve", "Valve Corporation", "Steam Deck", "SteamOS", "SteamVR", "Valve Index", "V 社", "Steamworks"],
  playstation: ["PlayStation", "Sony Interactive Entertainment", "索尼互动娱乐", "PlayStation Studios", "PS5", "PS4", "PS VR2", "PlayStation VR2", "Sony"],
  xbox: ["Xbox", "Microsoft Gaming", "微软游戏", "Xbox Game Studios", "Xbox Game Pass", "Microsoft", "微软"],
  nintendo: ["任天堂", "Nintendo", "Nintendo Switch", "Switch 2", "Switch Lite"],
  epic: ["Epic Games", "Epic Games Store"],
  riot: ["拳头游戏", "Riot Games", "Riot"],
  supercell: ["Supercell"],
  hoyoverse: ["米哈游", "HoYoverse", "miHoYo"],
  tencent: ["腾讯游戏", "Tencent Games", "腾讯", "Tencent", "Level Infinite"],
  netease: ["网易游戏", "NetEase Games", "网易", "NetEase"],
  blizzard: ["暴雪", "Blizzard Entertainment", "Blizzard", "暴雪娱乐"],
  capcom: ["卡普空", "Capcom"],
  "square-enix": ["Square Enix", "史克威尔艾尼克斯"],
  sega: ["世嘉", "SEGA", "Sega", "Atlus"],
  "bandai-namco": ["万代南梦宫", "Bandai Namco", "万代南梦宫娱乐", "Bandai Namco Entertainment"],
  rockstar: ["Rockstar Games", "Rockstar", "R 星", "R星"],
  ubisoft: ["育碧", "Ubisoft"],
  ea: ["EA", "Electronic Arts", "艺电", "EA Sports", "EA SPORTS FC"],
  bungie: ["Bungie"],
  ggg: ["Grinding Gear Games", "GGG"],
  nvidia: ["NVIDIA", "英伟达", "GeForce", "GeForce RTX", "DLSS", "GeForce NOW"],
  amd: ["AMD", "Radeon", "Ryzen", "锐龙", "超威半导体", "Advanced Micro Devices", "FSR"],
  fromsoftware: ["FromSoftware", "From Software", "FS 社"],
  cdpr: ["CD Projekt RED", "CD Projekt", "CDPR"],
  larian: ["Larian Studios", "Larian", "拉瑞安工作室", "拉瑞安"],
  "game-science": ["游戏科学", "Game Science"],
  krafton: ["KRAFTON", "魁匠团", "PUBG Studios"],
};

const BRAND_PATTERNS: Array<{ id: string; patterns: RegExp[] }> = Object.keys(BRAND_TERMS).map((id) => ({
  id,
  patterns: [
    ...BRAND_TERMS[id]!.map(termPattern),
    // Bare "Steam" matches Valve's storefront ("Steam"/"STEAM" only so lowercase common noun
    // "steam" is ignored), while excluding "<Noun> of Steam" titles such as "New World of Steam".
    ...(id === "valve"
      ? [/(?<![A-Za-z0-9])(?<!\b(?:World|Age|Era|City|Land|Empire|Kingdom|Realm|Tales|Chronicles)\s+of\s+)(?:Steam|STEAM)(?![A-Za-z0-9])/u]
      : []),
    // Bare "索尼" must not match the game character "索尼克" (Sonic).
    ...(id === "playstation" ? [/索尼(?!克)/u] : []),
    // Bare "Epic" (word boundary) is how sources often name the company; "Epic"/"EPIC" only so the
    // English adjective "epic" is not mistaken for a company. "Epic Games"/"Epic Games Store" above
    // remain case-insensitive.
    ...(id === "epic" ? [/(?<![A-Za-z0-9])(?:Epic|EPIC)(?![A-Za-z0-9])/u] : []),
  ],
}));

/** Entity ids whose organisation/brand names appear in any of the texts. */
export function matchBrandEntities(texts: Array<string | null | undefined>): string[] {
  const joined = texts.filter((t): t is string => typeof t === "string" && t.trim().length > 0).join("\n");
  if (!joined) return [];
  return BRAND_PATTERNS.filter((entity) => entity.patterns.some((pattern) => pattern.test(joined))).map((entity) => entity.id);
}

export interface IdentityMaterial {
  title: string;
  body?: string | null;
  excerpt?: string | null;
  xPostText?: string | null;
  quotedText?: string | null;
  sourceName?: string | null;
  author?: string | null;
  sourceOwnerEntityId?: string | null;
}

/** Every known entity the full input material (including source name/author/owner) names. */
export function allowedEntityIds(material: IdentityMaterial): string[] {
  const ids = matchBrandEntities([
    material.title, material.body, material.excerpt, material.xPostText, material.quotedText,
    material.sourceName, material.author,
  ]);
  if (material.sourceOwnerEntityId && BRAND_TERMS[material.sourceOwnerEntityId] && !ids.includes(material.sourceOwnerEntityId)) {
    ids.push(material.sourceOwnerEntityId);
  }
  return [...new Set(ids)];
}

/** Known entities named in one copy field that the input does not support. */
export function unsupportedEntitiesIn(text: string | null | undefined, allowed: readonly string[]): string[] {
  if (!text) return [];
  const allowedSet = new Set(allowed);
  return matchBrandEntities([text]).filter((id) => !allowedSet.has(id));
}
