// 按平台找：五组两级。匹配不依赖数据库新字段，标签、标题和原文域名一起判断，旧文也能直接用。
// 主机、掌机、手游、VR 的组页是子平台的并集；PC 组还包含 Steam 等商店。

import { sectionOf } from "./sections.ts";

export interface PlatformRule {
  key: string;
  label: string;
  /** Any of these tags matches. */
  tags?: readonly string[];
  /** Title expression (case-insensitive). */
  title?: string;
  /** Title exclusion expression (case-insensitive). */
  excludeTitle?: string;
  /** Console/handheld scope exclusion on title, bypassable only when scopeRescueTitle/Summary matches. */
  scopeExcludeTitle?: string;
  /** Explicit PC or multi-platform evidence on title that keeps scoped hardware under PC as well. */
  scopeRescueTitle?: string;
  /** Title negation/exclusion that blocks scopeRescueTitle from rescuing scoped hardware under PC. */
  scopeRescueExcludeTitle?: string;
  /** Explicit PC or multi-platform evidence in summary that keeps scoped hardware under PC as well. */
  scopeRescueSummary?: string;
  /** Summary negation/exclusion that blocks scopeRescueSummary from rescuing scoped hardware under PC. */
  scopeRescueExcludeSummary?: string;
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
const HW_DESKTOP_CORE_TITLE = "台式机|台式电脑|桌上型电脑|桌机|桌機|品牌整机|游戏整机|整机|整機|迷你.{0,6}主机|迷你.{0,6}電腦|迷你.{0,6}电脑|AI ?(?:迷你)?主机|(?<![A-Za-z])(?:Mini ?PC|AI ?PC|desktop PC|gaming PC|gaming desktop|prebuilt PC|NUC)(?![A-Za-z])";
const HW_DESKTOP_TITLE = `${HW_DESKTOP_CORE_TITLE}|(?<![A-Za-z])Steam Machine(?![A-Za-z])`;
const HW_SYSTEM_EXCLUDE = `${HW_LAPTOP_TITLE}|${HW_DESKTOP_TITLE}`;
const HW_CASE_TITLE = "机箱(?!风扇|扇)|機箱(?!風扇|扇)|机壳|機殼|海景房|(?<![A-Za-z])(?:PC case|chassis|mid-?tower|full-?tower|ITX ?case)(?![A-Za-z])";
const HW_MEMORY_TITLE = "内存|記憶體|(?<![A-Za-z])(?:DDR[456]|LPDDR[56]|RAM|DIMM|SO-DIMM|CAMM2)(?![A-Za-z0-9])";
const HW_GPU_DRIVER_TITLE = "显卡驱动|(?:NVIDIA|英伟达|GeForce|AMD|Radeon).{0,24}(?:驱动|热修复|熱修復|Hotfix)";
const HW_MONITOR_TITLE = "显示器|顯示器|电竞屏|電競螢幕|(?<![A-Za-z])(?:gaming monitor|OLED monitor|QD-OLED|WOLED|G-Sync|FreeSync)(?![A-Za-z])";
const HW_DISPLAY_PANEL_EXCLUDE = "显示器|顯示器|电竞屏|電競螢幕|(?<![A-Za-z])(?:gaming monitor|OLED monitor|QD-OLED|WOLED)(?![A-Za-z])|(?:显示|顯示|游戏|遊戲|电竞|電競|OLED|LCD|Mini ?LED|Micro ?LED|氧化物).{0,4}面板";
const HW_NON_HARDWARE_EXCLUDE = "会免|會免|喜加一|免费周末|免費週末|免费游玩|免費遊玩|试玩同乐会|試玩同樂會|游戏库|遊戲庫|订阅库|訂閱庫|加入.{0,12}(?:Game Pass|PS Plus|Switch Online|NSO|Classics|Game Trials)|登陆.{0,10}(?:Game Pass|PS Plus|Switch Online|Netflix)|(?:PS Plus|Game Pass|Switch Online|NSO).{0,20}(?:会免|會免|免费游戏|免費遊戲|试玩|試玩|新增|阵容|陣容|游戏汇总|遊戲彙總|每月游戏)|年度游戏|年度最佳|奖项提名|獎項提名|玩家之声|玩家選擇|Steam ?大奖|Steam ?Awards|VR Forever Awards|大奖|大獎|Awards|投票|玩偶|公仔|模型|复制品|複製版|海报|海報|补货.{0,8}实体版|实体版.{0,10}(?:史低|降价|促销|补货)|数字版.{0,10}(?:降价|促销|打折|史低)|电影|電影|演唱会|演唱會|音乐会|音樂會|原声|原聲|动画|動畫|同时在线|同時在線|Steam ?新品节|Steam ?Next ?Fest|Steam ?社区市场|VR ?游戏节|SteamVR ?节|游戏节|遊戲節|好价盘点|好價盤點|游戏促销|遊戲促銷|促销汇总|促銷彙總|折扣精选|折扣精選|买二送一|买 ?2 ?送 ?1|满减|游戏捆绑包|免费领取|免費領取|积分|積分|抽奖|抽獎|可抽|神秘捆绑包|游戏钥匙|遊戲鑰匙|(?:硬件)?配置(?:要求|需求)|最低(?:硬件)?配置|推荐(?:硬件)?配置|PC ?配置|系统需求|system requirements|Steam ?Deck.{0,30}(?:Verified|认证|認證|可玩|兼容|平均帧率|畅玩)|Verified ?认证";
const HW_PC_TARGET = "(?:(?<![A-Za-z])PC(?![A-Za-z]| ?(?:Gamer|World|GamesN|Games|Mag|Watch|Hardware))|(?<![A-Za-z])Windows(?![A-Za-z])|电脑|電腦)";
const HW_MULTIPLATFORM_PC_EVIDENCE = [
  `(?<![不未非无無难難])(?:支持|支援|兼容|相容|适配|適配|适用|適用|面向|用于|用於|直连|直連|连接|連接|接入|登陆|登陸|新增|加入|开放|開放|含|包括)[^，,。；;、？?！!不未非无無难難仅僅只]{0,8}${HW_PC_TARGET}`,
  `(?<![A-Za-z])(?:supports?|compatible with|works? (?:on|with)|built for|made for|designed for|for) ?(?:both )?${HW_PC_TARGET}`,
  `${HW_PC_TARGET}(?: ?(?:端|版|平台))? ?(?:与|與|和|、|及|/|&|and) ?(?:主机|主機|掌机|掌機|Switch|PS ?[45]|PlayStation|Xbox|Steam ?Deck|手机|手機|Android|iOS|Mac)`,
  `(?:主机|主機|掌机|掌機|Switch ?2?|PS ?[45]|PlayStation|Xbox|Steam ?Deck|手机|手機|Android|iOS|Mac)(?: ?(?:端|版|平台))? ?(?:与|與|和|、|及|/|&|and) ?${HW_PC_TARGET}`,
  `${HW_PC_TARGET}(?: ?(?:端|版))?[^，,。；;？?！!不未非无無难難]{0,4}(?:驱动|驅動|固件|韌體|适配|適配|兼容|相容|支持|支援|模式|连接|連接|接收器|有线|有線|蓝牙|藍牙|直连|直連|扩容|擴容|装机|裝機|通用|双模|雙模|三模)`,
].join("|");
const HW_MULTIPLATFORM_PC_NEGATION = [
  `(?:不支持|不支援|不兼容|不相容|不适配|不適配|不适用|不適用|不含|不包含|不可用于|不可用於|无法用于|無法用於|无法连接|無法連接|无法直连|無法直連|无法在|無法在|未能支持|未支持|未适配|未兼容|不再支持|不再兼容|暂不支持|暫不支持|暂停支持|移除|取消|放弃|放棄|停止)[^，,。；;？?！!]{0,8}${HW_PC_TARGET}`,
  `(?:并非|並非|不是|而非|非) ?${HW_PC_TARGET}`,
  `(?:无|無|没有|沒有|暂无|暫無|缺乏|缺少) ?(?:官方)? ?${HW_PC_TARGET} ?(?:支持|支援|兼容|驱动|驅動|适配|適配)`,
  `${HW_PC_TARGET}(?: ?(?:端|版|平台|驱动|驅動))?[^，,。；;？?！!]{0,6}(?:不支持|不支援|不兼容|不相容|不适配|不適配|不可用|无法使用|無法使用|无法连接|無法連接|无法识别|無法識別|暂不支持|暫不支持|不再支持|无支持|無支持)`,
  `(?<![A-Za-z])(?:not|no|never|doesn't|does not|won't|will not|cannot|can't|unsupported)[^,.;!?]{0,16}${HW_PC_TARGET}`,
  `${HW_PC_TARGET}[^,.;!?]{0,12}(?:not supported|unsupported|incompatible)`,
].join("|");
const HW_MULTIPLATFORM_PC_TITLE = HW_MULTIPLATFORM_PC_EVIDENCE;
const HW_MULTIPLATFORM_PC_SUMMARY = HW_MULTIPLATFORM_PC_EVIDENCE;

export const HARDWARE_PC_GROUP = {
  key: "hw-pc", label: "PC", blurb: "PC 游戏硬件与外设",
  platforms: [
    { key: "hw-gpu", label: "显卡", tags: [], title: `(?<![A-Za-z])(?:GPU|RTX|GTX|DLSS|FSR|GeForce|Radeon|RX ?[0-9]{3,4}|Arc ?[AB][0-9]{3})(?![A-Za-z])|显卡|顯卡|显存|顯存|图形处理器|獨顯|独显|核显|光追|光线追踪|${HW_GPU_DRIVER_TITLE}`, excludeTitle: `${HW_SYSTEM_EXCLUDE}|${HW_CASE_TITLE}|${HW_NON_HARDWARE_EXCLUDE}|GeForce[ -]?NOW`, hosts: [] },
    { key: "hw-cpu", label: "CPU", tags: [], title: "(?<![A-Za-z])(?:CPU|Ryzen|Core Ultra|Threadripper|Xeon|APU|i[3579]-[0-9]{4,5})(?![A-Za-z])|处理器|處理器|锐龙|銳龍|酷睿", excludeTitle: `${HW_SYSTEM_EXCLUDE}|${HW_CASE_TITLE}|${HW_NON_HARDWARE_EXCLUDE}`, hosts: [] },
    { key: "hw-motherboard", label: "主板", tags: [], title: "主板|主機板|(?<![A-Za-z])(?:motherboard|mainboard|AM5|LGA ?1851|LGA ?1700|X870E?|B850|Z890|Z790|B650E?)(?![A-Za-z0-9])", excludeTitle: `${HW_SYSTEM_EXCLUDE}|${HW_NON_HARDWARE_EXCLUDE}`, hosts: [] },
    { key: "hw-memory", label: "内存", tags: [], title: HW_MEMORY_TITLE, excludeTitle: `${HW_SYSTEM_EXCLUDE}|${HW_NON_HARDWARE_EXCLUDE}`, hosts: [] },
    { key: "hw-storage", label: "硬盘", tags: [], title: "硬盘|硬碟|固态|固態|存储卡|記憶卡|移动硬盘|(?<![A-Za-z])(?:SSD|NVMe|HDD|MicroSD|SDXC)(?![A-Za-z])", excludeTitle: `${HW_LAPTOP_TITLE}|${HW_DESKTOP_CORE_TITLE}|${HW_GPU_DRIVER_TITLE}|${HW_NON_HARDWARE_EXCLUDE}|安装体积|安装容量|安装包|所需空间|预留.{0,8}(?:硬盘|SSD|空间)`, scopeExcludeTitle: "(?<![A-Za-z])(?:Switch ?2?|Nintendo|Steam ?Deck|ROG ?(?:Xbox )?Ally|PS ?[45]|PlayStation|Xbox)(?![A-Za-z])|任天堂|索尼|微软|掌机|主机", scopeRescueTitle: `${HW_MULTIPLATFORM_PC_TITLE}|(?<![A-Za-z])Steam Machine(?![A-Za-z])|台式机|装机`, scopeRescueExcludeTitle: HW_MULTIPLATFORM_PC_NEGATION, scopeRescueSummary: HW_MULTIPLATFORM_PC_SUMMARY, scopeRescueExcludeSummary: HW_MULTIPLATFORM_PC_NEGATION, hosts: [] },
    { key: "hw-psu", label: "电源", tags: [], title: "电源|電源|(?<![A-Za-z])(?:PSU|SFX-?L?|ATX ?3\\.[01]|12V-2x6|80 ?PLUS)(?![A-Za-z])", excludeTitle: HW_NON_HARDWARE_EXCLUDE, hosts: [] },
    { key: "hw-case", label: "机箱", tags: [], title: HW_CASE_TITLE, excludeTitle: HW_NON_HARDWARE_EXCLUDE, hosts: [] },
    { key: "hw-cooler", label: "散热", tags: [], title: "散热|散熱|水冷|风冷|風冷|冷排|冷头|硅脂|導熱|(?<![A-Za-z])(?:AIO|cooler|heatsink|liquid cool|water cool)(?![A-Za-z])", excludeTitle: `${HW_SYSTEM_EXCLUDE}|${HW_CASE_TITLE}|${HW_MEMORY_TITLE}|${HW_NON_HARDWARE_EXCLUDE}`, hosts: [] },
    { key: "hw-fan", label: "风扇", tags: [], title: "(?<![双雙三四])风扇|(?<![双雙三四])風扇|机箱扇|冷排扇|(?<![A-Za-z])(?:case fan|cooling fan|RGB fan|PWM fan|Noctua)(?![A-Za-z])", excludeTitle: HW_NON_HARDWARE_EXCLUDE, hosts: [] },
    { key: "hw-monitor", label: "显示器", tags: [], title: HW_MONITOR_TITLE, excludeTitle: `${HW_SYSTEM_EXCLUDE}|${HW_NON_HARDWARE_EXCLUDE}`, hosts: [] },
    { key: "hw-laptop", label: "笔记本", tags: [], title: HW_LAPTOP_TITLE, excludeTitle: HW_NON_HARDWARE_EXCLUDE, hosts: [] },
    { key: "hw-desktop", label: "整机", tags: [], title: HW_DESKTOP_TITLE, excludeTitle: `${HW_LAPTOP_TITLE}|${HW_NON_HARDWARE_EXCLUDE}|扩展底座|擴充底座|(?<![A-Za-z])Steam ?Machine.{0,12}(?:Verified|认证|認證)`, hosts: [] },
    { key: "hw-keyboard", label: "键盘", tags: [], title: "键盘|鍵盤|磁轴|磁軸|机械轴|機械軸|键帽|鍵帽|(?<![A-Za-z])(?:keyboard|keycap|hall effect)(?![A-Za-z])", excludeTitle: HW_NON_HARDWARE_EXCLUDE, hosts: [] },
    { key: "hw-mouse", label: "鼠标", tags: [], title: "鼠标|滑鼠|鼠标垫|滑鼠墊|(?<![A-Za-z])(?:gaming mouse|wireless mouse|mousepad)(?![A-Za-z])", excludeTitle: HW_NON_HARDWARE_EXCLUDE, hosts: [] },
    { key: "hw-audio", label: "音响耳机", tags: [], title: "耳机|耳機|耳麦|耳麥|音响|音響|音箱|扬声器|揚聲器|声卡|聲卡|麦克风|麥克風|(?<![A-Za-z])(?:headset|headphone|earbud|IEM|soundbar|speaker|DAC|microphone)(?![A-Za-z])", excludeTitle: HW_NON_HARDWARE_EXCLUDE, hosts: [] },
    { key: "hw-controller", label: "手柄", tags: [], title: "手柄|手把|摇杆|搖桿|控制器|方向盘|方向盤|飞行摇杆|街机摇杆|(?<![A-Za-z])(?:controller|gamepad|DualSense|Pro Controller|Elite Series|joystick|arcade stick|fighting stick)(?![A-Za-z])", excludeTitle: HW_NON_HARDWARE_EXCLUDE, scopeExcludeTitle: "(?<![A-Za-z])(?:DualSense|DualShock|Joy-?Con|PS ?[45]|PlayStation|Xbox ?(?:Series|Wireless|Elite)|Switch ?2?|Nintendo|Steam ?Deck|ROG ?(?:Xbox )?Ally|Legion Go|MSI Claw|Meta ?Quest|PS ?VR2|iPhone|Android)(?![A-Za-z])|任天堂|微软|索尼|手机手柄|手游手柄|拉伸手柄", scopeRescueTitle: HW_MULTIPLATFORM_PC_TITLE, scopeRescueExcludeTitle: HW_MULTIPLATFORM_PC_NEGATION, scopeRescueSummary: HW_MULTIPLATFORM_PC_SUMMARY, scopeRescueExcludeSummary: HW_MULTIPLATFORM_PC_NEGATION, hosts: [] },
    { key: "hw-pc-other", label: "其他 PC 硬件", tags: [], title: "(?<![A-Za-z])(?:NVIDIA|AMD|Intel|PCIe|BIOS|UEFI|USB4|Thunderbolt|eGPU|Steam ?Input)(?![A-Za-z])|(?:PC|电脑|桌面|装机).{0,10}(?:硬件|外设|配件|驱动|固件|芯片|扩展坞|采集卡|网卡|声卡|配置单|装机)|(?:硬件|外设|配件|驱动|固件|扩展坞|采集卡).{0,10}(?:PC|电脑)|图形技术|显卡驱动", excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|GeForce[ -]?NOW|(?<![A-Za-z])(?:RTX|GTX|GPU)(?![A-Za-z])|(?<![A-Za-z])RX ?[0-9]{3,4}(?![A-Za-z])|显卡|顯卡|(?<![A-Za-z])(?:PC ?Gamer|PCWorld|PCGamesN|PCMag|PC ?Games)(?![A-Za-z])|(?:并非|不是|而非|非) ?PC|(?<![A-Za-z])(?:Switch ?2?|PS ?[45]|PlayStation|Xbox ?(?:Series|Elite)|Steam ?Deck|ROG ?(?:Xbox )?Ally|Legion Go|MSI Claw|Meta ?Quest|PS ?VR2|PICO)(?![A-Za-z])`, hosts: [] },
  ],
} as const satisfies PlatformGroup;

export const HARDWARE_CONSOLE_GROUP = {
  key: "hw-console", label: "主机", blurb: "PlayStation 与 Xbox 主机、系统固件与官方配件",
  platforms: [
    { key: "hw-playstation", label: "PlayStation", tags: [], title: "(?:(?:PlayStation|PS5|PS4|DualSense|PS Portal|PlayStation Portal).{0,24}(?:主机|主機|Pro|Slim|手柄|手把|控制器|固件|韌體|系统更新|系統更新|配件|外设|拆解|维修|維修|故障|散热|散熱|芯片|晶片|专利|專利|画质|畫質|PSSR|QSSR|定价|定價|涨价|漲價|降价|降價|套装|套裝|捆绑|捆綁|同捆|缺货|缺貨|性能|实测|實測|显卡|GPU|光追|头显|頭顯|掌机|掌機|型号|型號|修订版|修訂版|电池|電池|蓝牙|藍牙|耳机|耳機|底座|存储|存儲|SSD|主板|无线|無線))|(?:(?:主机|主機|手柄|手把|控制器|固件|韌體|系统更新|系統更新|配件|拆解|拆机|电池|電池|修订版|修訂版|缺货|缺貨).{0,20}(?:PlayStation|PS5|PS4|DualSense))|(?<![A-Za-z])(?:DualSense|PlayStation Portal|PS5 Pro|PS5 Slim|PS6)(?![A-Za-z])", excludeTitle: HW_NON_HARDWARE_EXCLUDE, hosts: [] },
    { key: "hw-xbox", label: "Xbox", tags: [], title: "(?:(?:Xbox|微软游戏|微軟遊戲).{0,24}(?:主机|主機|Series [XS]|手柄|手把|控制器|固件|韌體|系统更新|系統更新|配件|外设|拆解|维修|維修|故障|芯片|晶片|定价|定價|涨价|漲價|降价|降價|套装|套裝|捆绑|捆綁|同捆|缺货|缺貨|性能|实测|實測|掌机|掌機|原型机|原型機|型号|型號|电池|電池|耳机|耳機|无线|無線))|(?:(?:主机|主機|手柄|手把|控制器|固件|韌體|系统更新|系統更新|配件|拆解|原型机|原型機|缺货|缺貨).{0,20}(?:Xbox))|(?<![A-Za-z])(?:Xbox Elite|Xbox Series [XS])(?![A-Za-z])", excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|ROG Xbox Ally`, hosts: [] },
    { key: "hw-console-other", label: "其他主机", tags: [], title: "(?:主机|主機).{0,16}(?:发布|發布|发售|發售|曝光|泄露|洩露|固件|韌體|系统更新|系統更新|拆解|硬件|硬體|芯片|晶片|涨价|漲價|降价|降價|补货|補貨|缺货|缺貨|手柄|手把|控制器|配件)", excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|${HW_SYSTEM_EXCLUDE}|迷你.{0,6}主机|迷你.{0,6}電腦|迷你.{0,6}电脑|AI ?(?:迷你)?主机|(?<![A-Za-z])(?:PC|Mini ?PC|AI ?PC|Steam ?Machine|Steam ?Deck|Switch ?2?|ROG ?(?:Xbox )?Ally|Legion Go|MSI Claw|Meta ?Quest|PS ?VR2|PICO|PS ?[45]|PlayStation|Xbox)(?![A-Za-z])|掌机|掌機|任天堂|索尼|微软|头显|頭顯|桌面`, hosts: [] },
  ],
} as const satisfies PlatformGroup;

export const HARDWARE_HANDHELD_GROUP = {
  key: "hw-handheld", label: "掌机", blurb: "Switch、Steam Deck、ROG Ally 与各类游戏掌机硬件",
  platforms: [
    { key: "hw-switch", label: "Switch", tags: [], title: "(?:(?<![A-Za-z])Switch(?![A-Za-z0-9\\s]?2)(?![A-Za-z]).{0,24}(?:主机|主機|掌机|掌機|OLED|Lite|手柄|手把|Joy-?Con|固件|韌體|系统|系統|拆解|电池|電池|配件|底座|官翻|补货|補貨|停产|停產|定价|定價|降价|降價|硬件|硬體))|(?:(?:拆解|固件|韌體|手柄|手把|Joy-?Con|配件|底座|官翻).{0,16}(?<![A-Za-z])Switch(?![A-Za-z0-9\\s]?2)(?![A-Za-z]))", excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|《[^》]+》.{0,12}Switch`, hosts: [] },
    { key: "hw-switch2", label: "Switch 2", tags: [], title: "(?:Switch\\s?2(?![0-9]).{0,24}(?:主机|主機|掌机|掌機|手柄|手把|Pro ?手柄|Joy-?Con|固件|韌體|系统|系統|拆解|电池|電池|修订版|修訂版|配件|保护|存储卡|記憶卡|MicroSD|套装|套裝|捆绑|捆綁|同捆|官翻|补货|補貨|定价|定價|价格|價格|售价|售價|降价|降價|折扣|性价比|性價比|屏幕|螢幕|续航|續航|底座|性能|实测|實測|硬件|硬體|耳机|耳機|蓝牙|藍牙))|(?:(?:拆解|拆机|修订版|修訂版|兼容|配件|手柄|手把|官翻|补货|補貨|捆绑|捆綁|同捆|套装|套裝|存储卡|記憶卡|性价比|性價比|价格|價格|售价|售價).{0,20}Switch\\s?2(?![0-9]))", excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|《[^》]+》.{0,12}Switch\\s?2`, hosts: [] },
    { key: "hw-steam-deck", label: "Steam Deck", tags: [], title: "(?<![A-Za-z])(?:Steam Deck|SteamOS)(?![A-Za-z])", excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|《[^》]+》`, hosts: [] },
    { key: "hw-handheld-other", label: "其他掌机", tags: [], title: "掌机|掌機|(?<![A-Za-z])(?:ROG Ally|ROG Xbox Ally|Legion Go|AYANEO|GPD Win|OneXPlayer|MSI Claw|PS ?Vita|PSV|Playdate|Analogue Pocket|Retroid|Ayn Odin|Anbernic)(?![A-Za-z])", excludeTitle: HW_NON_HARDWARE_EXCLUDE, hosts: [] },
  ],
} as const satisfies PlatformGroup;

export const HARDWARE_VR_GROUP = {
  key: "hw-vr", label: "VR", blurb: "Meta Quest、PS VR2、PICO、Steam Frame 等 VR/XR 头显与系统",
  platforms: [
    { key: "hw-meta-quest", label: "Meta Quest", tags: [], title: "(?:Meta ?Quest|(?<![A-Za-z])Oculus(?![A-Za-z])|(?<![A-Za-z])Quest ?(?:2|3|3S|Pro)(?![A-Za-z0-9])).{0,24}(?:头显|頭顯|一体机|一體機|设备|設備|硬件|硬體|手柄|控制器|固件|韌體|系统|系統|Horizon OS|拆解|发布|發布|发售|發售|曝光|泄露|洩露|降价|降價|优惠|優惠|促销|促銷|定价|定價|配件|电池|電池|芯片|晶片|镜片|鏡片)|(?:头显|頭顯|设备|設備|硬件|硬體|固件|韌體|系统|系統|拆解).{0,20}(?:Meta ?Quest|(?<![A-Za-z])Quest ?(?:2|3|3S|Pro)(?![A-Za-z0-9]))", excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|TV ?应用|TV ?應用|移动应用|移動應用|Worlds`, hosts: [] },
    { key: "hw-ps-vr2", label: "PS VR2", tags: [], title: "PS ?VR ?2?|PlayStation ?VR ?2?", excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|《[^》]+》|游戏阵容|遊戲陣容|独占大作|獨佔大作|登陆|登陸`, hosts: [] },
    { key: "hw-steamvr", label: "SteamVR", tags: [], title: "(?<![A-Za-z])(?:Steam ?Frame|Valve ?Index|SteamVR ?(?:Beta|[0-9]))(?![A-Za-z])|Steam ?VR.{0,12}(?:头显|頭顯|更新|驱动|驅動|硬件|硬體|控制器|手柄)", excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|认证游戏|認證遊戲`, hosts: [] },
    { key: "hw-pico", label: "PICO", tags: [], title: "(?<![A-Za-z])PICO.{0,12}(?:4|Neo|Space|XR|VR|头显|頭顯|一体机|一體機)|字节.{0,6}(?<![A-Za-z])PICO(?![A-Za-z0-9-])", excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|PICO-8|PICO PARK|商店新增游戏`, hosts: [] },
    { key: "hw-vr-other", label: "其他 VR", tags: [], title: "VR ?头显|VR ?頭顯|XR ?头显|XR ?頭顯|MR ?头显|MR ?頭顯|混合现实头显|虚拟现实头显|XR ?眼镜|XR ?眼鏡|AR ?眼镜|AR ?眼鏡|(?<![A-Za-z])(?:Vision ?Pro|HTC ?Vive|Bigscreen ?Beyond|Pimax|Viture|XREAL|Rokid|Android XR|OpenXR)(?![A-Za-z])", excludeTitle: HW_NON_HARDWARE_EXCLUDE, hosts: [] },
  ],
} as const satisfies PlatformGroup;

export const HARDWARE_PLATFORM_GROUPS = [
  HARDWARE_PC_GROUP,
  HARDWARE_CONSOLE_GROUP,
  HARDWARE_HANDHELD_GROUP,
  HARDWARE_VR_GROUP,
] as const satisfies readonly PlatformGroup[];

export const INDUSTRY_PLATFORM_GROUPS = [
  {
    key: "ind-studio", label: "厂商与人事", blurb: "工作室裁员、重组、并购、融资、破产与管理层人事变动",
    platforms: [
      { key: "ind-studio-other", label: "厂商与人事", tags: [], title: "裁员|裁員|解雇|解僱|重组|重組|收购|收購|并购|併購|破产|破產|融资|融資|离职|離職|任命|转岗|轉崗|接任|升任|领衔|領銜|高管|总监|總監|制作人|製作人|设立|設立|成立|更名|归入|歸入|关停|關停|停业|停業|关闭|關閉|终止开发|終止開發|取消开发|取消開發|工作室|发行商|發行商|开发商|開發商|被裁|救助基金|下线.{0,8}官网|撤下.{0,8}官网", hosts: [] },
    ],
  },
  {
    key: "ind-sales", label: "财报与销量", blurb: "公司财报、销量榜单、玩家数与同时在线人数纪录",
    platforms: [
      { key: "ind-sales-other", label: "财报与销量", tags: [], title: "销量|銷量|出货|出貨|财报|財報|营收|營收|收入|利润|利潤|股价|股價|市值|玩家数|玩家數|同时在线|同時在線|在线人数|在線人數|在线峰值|在線峰值|榜首|榜单|榜單|登顶|登頂|排行|破千万|破百万|破亿|突破.{0,6}万|游玩时长|遊玩時長|Circana|MediaCreate|Billboard", hosts: [] },
    ],
  },
  {
    key: "ind-policy", label: "政策与法务", blurb: "诉讼、版权监管、商店与订阅平台规则变更、安全泄露",
    platforms: [
      { key: "ind-policy-other", label: "政策与法务", tags: ["政策/监管"], title: "诉讼|訴訟|控告|起诉|起訴|索赔|索賠|赔偿|賠償|求偿|求償|二审|二審|一审|一審|定谳|定讞|究责|究責|版权|版權|侵权|侵權|私服|监管|監管|立法|法案|法院|FTC|欧盟|歐盟|审查|審查|下架|反垄断|反壟斷|封禁|入侵|泄露|洩露|泄密|道歉|争议|爭議|商店.{0,12}(?:政策|规则|規則|分成|审核|審核|改版)|交易商开发者|联络资讯|聯絡資訊|平台规则|平台政策|Steam ?社区市场|取消.{0,12}Steam ?(?:Next Fest|新品)", hosts: [] },
    ],
  },
  {
    key: "ind-events", label: "展会与奖项", blurb: "TGA 等游戏奖项、Direct 发布会、展会与试玩节活动",
    platforms: [
      { key: "ind-events-other", label: "展会与奖项", tags: [], title: "TGA|The Game Awards|年度游戏|年度最佳|玩家之声|玩家選擇|Steam ?大奖|Steam ?Awards|Direct|Showcase|State of Play|直面会|直面會|发布会|發表會|发表会|展会|展會|TGS|科隆|夏日游戏节|新品节|新品遊戲節|Next Fest|GDC|参展|參展|提名|获奖|獲獎|颁奖|頒獎|40 ?周年|周年", hosts: [] },
    ],
  },
  {
    key: "ind-esports", label: "电竞赛事", blurb: "电子竞技赛事、战队、选手、赛程与奖金动态",
    platforms: [
      { key: "ind-esports-other", label: "电竞赛事", tags: ["电竞"], title: "电竞|電競|世界赛|世界賽|冠军赛|冠軍賽|锦标赛|錦標賽|总决赛|總決賽|战队|戰隊|选手|選手|赛程|賽程|赛制|賽制|奖金|獎金|夺冠|奪冠|见面会|見面會|(?<![A-Za-z])(?:PGC|VCT|LPL|LCK|LEC|LCS|MSI|ESL|IEM|EVO|FGC|T1|Faker)(?![A-Za-z])", excludeTitle: "TGA|The Game Awards|玩家之声|玩家選擇|Players.? Voice|年度游戏|年度最佳", hosts: [] },
    ],
  },
  {
    key: "ind-tech", label: "开发与技术", blurb: "游戏引擎、兼容层工具、开发标准与芯片底层技术",
    platforms: [
      { key: "ind-tech-other", label: "开发与技术", tags: ["开发工具"], title: "引擎|(?<![A-Za-z])(?:Unreal|Unity|Godot|RPG Maker|Live2D|Wine|Proton|vkd3d|DXVK|OpenXR|OpenMouse|Nvdriver|Linux|Rust|SDK|API|Mod|AI ?辅助|生成式 ?AI)(?![A-Za-z])|开源|開源|开发工具|開發工具|技术|技術|专利|專利|芯片|晶片|量产|量產|供应链|供應鏈|源码|源碼", excludeTitle: HW_DISPLAY_PANEL_EXCLUDE, hosts: [] },
    ],
  },
] as const satisfies readonly PlatformGroup[];

const ALL_PLATFORM_GROUPS = [...PLATFORM_GROUPS, ...HARDWARE_PLATFORM_GROUPS, ...INDUSTRY_PLATFORM_GROUPS] as const;

type PlatformEntry = PlatformRule & { group: string };
export const PLATFORMS: readonly PlatformEntry[] = ALL_PLATFORM_GROUPS.flatMap((g) => g.platforms.map((p) => ({ ...p, group: g.key })));
export const PLATFORM_KEYS = [...ALL_PLATFORM_GROUPS.map((g) => g.key), ...PLATFORMS.map((p) => p.key)] as unknown as readonly [string, ...string[]];

export type PlatformKey = (typeof ALL_PLATFORM_GROUPS)[number]["key"] | (typeof ALL_PLATFORM_GROUPS)[number]["platforms"][number]["key"];
export type PlatformGroupKey = (typeof ALL_PLATFORM_GROUPS)[number]["key"];
export type PlatformViewMode = "game" | "hardware" | "industry";

const KEYS = new Set<string>(PLATFORM_KEYS);
export function isPlatformKey(value: unknown): value is PlatformKey {
  return typeof value === "string" && KEYS.has(value);
}

export function platformViewMode(section?: string | null, category?: string | null): PlatformViewMode {
  if (section === "platform" || category === "platform-offers") return "hardware";
  if (section === "industry" || category === "industry") return "industry";
  return "game";
}

export function isHardwarePlatformView(section?: string | null, category?: string | null): boolean {
  return platformViewMode(section, category) === "hardware";
}

export function platformGroupsFor(section?: string | null, category?: string | null): readonly PlatformGroup[] {
  const mode = platformViewMode(section, category);
  if (mode === "hardware") return HARDWARE_PLATFORM_GROUPS;
  if (mode === "industry") return INDUSTRY_PLATFORM_GROUPS;
  return PLATFORM_GROUPS;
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

export interface PlatformMatchInput {
  title: string;
  summary?: string | null;
  tags: readonly string[];
  url?: string | null;
  category?: string | null;
  section?: string | null;
}

const HARDWARE_GROUP_KEY_SET = new Set<string>(HARDWARE_PLATFORM_GROUPS.map((g) => g.key));
const HARDWARE_KEY_SET = new Set<string>(
  HARDWARE_PLATFORM_GROUPS.flatMap((g) => [g.key, ...g.platforms.map((p) => p.key)]),
);

export function isHardwarePlatformKey(key: string): boolean {
  return HARDWARE_KEY_SET.has(key);
}

function allowsHardwarePlatforms(input: PlatformMatchInput): boolean {
  if (input.section !== undefined) return input.section === "platform";
  if (input.category !== undefined) return sectionOf({ category: input.category }) === "platform";
  return true;
}

function matchesRule(rule: PlatformRule, input: PlatformMatchInput): boolean {
  if (rule.excludeTitle && new RegExp(rule.excludeTitle, "i").test(input.title)) return false;
  if (rule.scopeExcludeTitle && new RegExp(rule.scopeExcludeTitle, "i").test(input.title)) {
    const rescuedByTitle = !!rule.scopeRescueTitle
      && new RegExp(rule.scopeRescueTitle, "i").test(input.title)
      && !(rule.scopeRescueExcludeTitle && new RegExp(rule.scopeRescueExcludeTitle, "i").test(input.title));
    const rescuedBySummary = !!rule.scopeRescueSummary
      && !!input.summary
      && new RegExp(rule.scopeRescueSummary, "i").test(input.summary)
      && !(rule.scopeRescueExcludeSummary && new RegExp(rule.scopeRescueExcludeSummary, "i").test(input.summary));
    if (!rescuedByTitle && !rescuedBySummary) return false;
  }
  if (rule.tags?.some((t) => input.tags.includes(t))) return true;
  if (rule.title && new RegExp(rule.title, "i").test(input.title)) return true;
  return !!input.url && !!rule.hosts?.length && new RegExp(platformHostPattern(rule.hosts), "i").test(input.url);
}

/** Every platform key an item belongs to, the group keys included. */
export function platformKeysOf(input: PlatformMatchInput): PlatformKey[] {
  const allowHardware = allowsHardwarePlatforms(input);
  const out = new Set<PlatformKey>();
  for (const group of ALL_PLATFORM_GROUPS) {
    if (!allowHardware && HARDWARE_GROUP_KEY_SET.has(group.key)) continue;
    for (const rule of group.platforms) {
      if (!matchesRule(rule, input)) continue;
      out.add(rule.key);
      out.add(group.key);
    }
  }
  return [...out];
}

/** Whether an item belongs to the platform filter. */
export function inPlatform(key: PlatformKey, input: PlatformMatchInput): boolean {
  if (isHardwarePlatformKey(key) && !allowsHardwarePlatforms(input)) return false;
  return platformRules(key).some((rule) => matchesRule(rule, input));
}
