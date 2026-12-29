import { renderToStaticMarkup } from "react-dom/server";
import { Link, MemoryRouter, PrefetchPageLinks, UNSAFE_DataRouterContext, UNSAFE_FrameworkContext, useHref, useLocation } from "react-router";
import { cloneElement, createContext, memo, useCallback, useContext, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { createPortal } from "react-dom";
//#region apps/web/app/components/ui/Presence.tsx
function Presence({ show, children, enter, exit, duration }) {
	const [phase, setPhase] = useState(show ? "still" : "gone");
	const last = useRef(children);
	if (show) last.current = children;
	const mounted = useRef(false);
	useEffect(() => {
		if (!mounted.current) {
			mounted.current = true;
			return;
		}
		if (show) {
			setPhase("in");
			return;
		}
		setPhase((p) => p === "gone" ? p : "out");
		const timer = setTimeout(() => setPhase((p) => p === "out" ? "gone" : p), duration);
		return () => clearTimeout(timer);
	}, [show, duration]);
	if (!show && phase === "gone") return null;
	const child = show ? children : last.current;
	const cls = !show ? exit : phase === "still" ? "" : enter;
	return cloneElement(child, { className: `${child.props.className ?? ""} ${cls}`.trim() });
}
/**
* A block that opens to its natural height and closes to nothing (grid rows 0fr ↔ 1fr). Only the height
* is clipped, so rows inside may still reach past its sides (phone rows run to the screen's edges).
*/
function Collapse({ open, children, duration = 240, className = "" }) {
	return /* @__PURE__ */ jsx(Presence, {
		show: open,
		enter: "anim-collapse-in",
		exit: "anim-collapse-out",
		duration,
		children: /* @__PURE__ */ jsx("div", {
			className: `grid grid-cols-[minmax(0,1fr)] ${className}`,
			style: { "--anim-ms": `${duration}ms` },
			children: /* @__PURE__ */ jsx("div", {
				className: "min-h-0 overflow-x-visible overflow-y-clip",
				children
			})
		})
	});
}
//#endregion
//#region apps/web/app/components/icons.tsx
function Svg({ size = 18, children, ...rest }) {
	return /* @__PURE__ */ jsx("svg", {
		width: size,
		height: size,
		viewBox: "0 0 24 24",
		fill: "none",
		stroke: "currentColor",
		strokeWidth: 1.7,
		strokeLinecap: "round",
		strokeLinejoin: "round",
		"aria-hidden": "true",
		...rest,
		children
	});
}
const IconBookmark = (p) => {
	const { filled, ...rest } = p;
	return /* @__PURE__ */ jsx(Svg, {
		...rest,
		children: /* @__PURE__ */ jsx("path", {
			d: "M6 3.5h12v17l-6-4-6 4z",
			fill: filled ? "currentColor" : "none"
		})
	});
};
const IconArrowLeft = (p) => /* @__PURE__ */ jsx(Svg, {
	...p,
	children: /* @__PURE__ */ jsx("path", { d: "M19 12H5M11 18l-6-6 6-6" })
});
const IconArrowRight = (p) => /* @__PURE__ */ jsx(Svg, {
	...p,
	children: /* @__PURE__ */ jsx("path", { d: "M5 12h14M13 6l6 6-6 6" })
});
const IconArrowUpRight = (p) => /* @__PURE__ */ jsx(Svg, {
	...p,
	children: /* @__PURE__ */ jsx("path", { d: "M7 17L17 7M8 7h9v9" })
});
const IconChevronDown = (p) => /* @__PURE__ */ jsx(Svg, {
	...p,
	children: /* @__PURE__ */ jsx("path", { d: "M6 9l6 6 6-6" })
});
const IconChevronRight = (p) => /* @__PURE__ */ jsx(Svg, {
	...p,
	children: /* @__PURE__ */ jsx("path", { d: "M9 6l6 6-6 6" })
});
const IconClose = (p) => /* @__PURE__ */ jsx(Svg, {
	...p,
	children: /* @__PURE__ */ jsx("path", { d: "M6 6l12 12M18 6L6 18" })
});
const IconCheck = (p) => /* @__PURE__ */ jsx(Svg, {
	...p,
	children: /* @__PURE__ */ jsx("path", { d: "M5 12.5l4.5 4.5L19 7.5" })
});
//#endregion
//#region apps/web/app/components/ui/Controls.tsx
/**
* A filter that combines with others: a pill with its own small check mark, so a row of them reads
* as "pick any" rather than the one-of-many `PillTabs` switch.
*/
function ToggleChip({ on, onToggle, children }) {
	return /* @__PURE__ */ jsxs("button", {
		type: "button",
		"aria-pressed": on,
		onClick: onToggle,
		className: `inline-flex h-11 shrink-0 lg:h-8 select-none items-center gap-1.5 whitespace-nowrap rounded-full border pl-2 pr-3.5 text-[13px] font-medium transition-colors duration-150 active:scale-[0.98] ${on ? "border-accent/35 bg-accent-soft text-accent" : "border-line-strong bg-surface text-ink-2 hover:border-ink-4 hover:text-ink"}`,
		children: [/* @__PURE__ */ jsx("span", {
			"aria-hidden": "true",
			className: `inline-flex size-4 items-center justify-center rounded-full border transition-colors duration-150 ${on ? "border-accent bg-accent text-accent-contrast" : "border-line-strong"}`,
			children: on && /* @__PURE__ */ jsx(IconCheck, {
				size: 11,
				strokeWidth: 3
			})
		}), children]
	});
}
//#endregion
//#region packages/contracts/src/addresses.ts
const BARE_URL = /https?:\/\/[^\s<>"^`{|}\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef\u3040-\u30ff\uac00-\ud7af\u2600-\u27bf\ufe0f\u200d\u{1f300}-\u{1faff}]+/gu;
const TRAILING_PUNCT = /[.,;:!?*'"”’»…、。，；：！？）\]】}」』》]+$/;
/** An address without a closing bracket it never opened ("(see https://a.b/c)" keeps its ")"). */
function balanced(url) {
	let u = url;
	while (u.endsWith(")") && (u.match(/\(/g)?.length ?? 0) < (u.match(/\)/g)?.length ?? 0)) u = u.slice(0, -1);
	return u;
}
/** The bare addresses in a text, where each starts, as a reader means them. */
function* bareAddresses(text) {
	for (const m of text.matchAll(BARE_URL)) {
		const url = balanced(m[0].replace(TRAILING_PUNCT, "").replace(/['’]s$/, ""));
		if (/^https?:\/\/[^/]+\.[^/]/.test(url)) yield {
			at: m.index,
			url
		};
	}
}
/** An address as X shows it: no scheme, no www, no lone trailing slash, at most 30 characters. */
function shownAddress(url) {
	const bare = Array.from(url.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/^([^/]+)\/$/, "$1"));
	return bare.length > 30 ? `${bare.slice(0, 29).join("")}…` : bare.join("");
}
/** A text as runs: plain stretches, and each address shown short, linking to itself. */
function addressRuns(text) {
	const runs = [];
	let at = 0;
	for (const { at: start, url } of bareAddresses(text)) {
		if (start > at) runs.push(text.slice(at, start));
		runs.push({
			text: shownAddress(url),
			href: url
		});
		at = start + url.length;
	}
	if (at < text.length) runs.push(text.slice(at));
	return runs;
}
/** A text with its addresses shown short, for a place a link cannot sit (a card that is a link as a whole). */
function shortAddresses(text) {
	return addressRuns(text).map((run) => typeof run === "string" ? run : run.text).join("");
}
/** Normalize any query/header/stored locale value to `"en"` or `"zh"`. */
function normalizeLang(value, fallback = "en") {
	if (typeof value !== "string") return fallback;
	const v = value.trim().toLowerCase().replaceAll("_", "-");
	if (!v) return fallback;
	if (v === "zh" || v.startsWith("zh-")) return "zh";
	if (v === "en" || v.startsWith("en-")) return "en";
	return fallback;
}
/** Pick localized copy with graceful fallback to the other language when unbackfilled. */
function pickLocalized(lang, en, zh) {
	const e = typeof en === "string" ? en.trim() : "";
	const z = typeof zh === "string" ? zh.trim() : "";
	return lang === "en" ? e || z : z || e;
}
/** Whether arbitrary text is predominantly Chinese (Han script, not Japanese/Korean). */
function isChineseText(text) {
	return !!text && /\p{Script=Han}/u.test(text) && !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
}
//#endregion
//#region apps/web/app/lib/page-reuse.ts
const pages = /* @__PURE__ */ new Map();
const addressOf = (url) => url.pathname + url.search;
const deadlineOf = (value) => value?.expiresAt ?? 0;
function hasFreshPage(url) {
	return deadlineOf(pages.get(addressOf(url))) > Date.now();
}
//#endregion
//#region apps/web/app/components/ui/IntentLink.tsx
/**
* Prefetches when the reader presses the link: a mouse or pen button going down, or a touch held
* still for a moment; scrolling over a card does not. The click follows a press by about a tenth
* of a second, so the page still arrives early; hovering does not prefetch, because a pointer
* passing over a list rests on far more links than the reader opens.
*/
function IntentLink({ onPointerDown, onTouchStart, onTouchMove, onTouchEnd, onTouchCancel, ...props }) {
	const location = useLocation();
	const [pressedOn, setPressedOn] = useState(null);
	const ready = pressedOn === location.key;
	const href = useHref(props.to);
	const context = useContext(UNSAFE_DataRouterContext);
	const framework = useContext(UNSAFE_FrameworkContext);
	const target = new URL(href, "http://page.local");
	const differentPage = target.pathname + target.search !== location.pathname + location.search;
	const shouldPrefetch = ready && differentPage && !hasFreshPage(target);
	const clients = shouldPrefetch && href.startsWith("/") && !href.startsWith("//") ? context?.router.match(href)?.filter((m) => framework?.manifest.routes[m.route.id]?.hasLoader && framework.manifest.routes[m.route.id]?.hasClientLoader).map((m) => m.route.id) ?? [] : [];
	target.hash = "";
	target.pathname += target.pathname.endsWith("/") ? "_.data" : ".data";
	target.searchParams.set("_routes", clients.join(","));
	const timer = useRef(null);
	const clear = () => {
		if (timer.current !== null) clearTimeout(timer.current);
		timer.current = null;
	};
	const cancel = () => {
		clear();
		setPressedOn(null);
	};
	useEffect(() => {
		cancel();
		return clear;
	}, [props.to]);
	return /* @__PURE__ */ jsxs(Fragment, { children: [
		/* @__PURE__ */ jsx(Link, {
			...props,
			prefetch: "none",
			onPointerDown: (e) => {
				onPointerDown?.(e);
				if (!e.defaultPrevented && e.pointerType !== "touch" && e.button === 0) setPressedOn(location.key);
			},
			onTouchStart: (e) => {
				onTouchStart?.(e);
				if (e.defaultPrevented) return;
				clear();
				const on = location.key;
				timer.current = setTimeout(() => {
					timer.current = null;
					setPressedOn(on);
				}, 100);
			},
			onTouchMove: (e) => {
				onTouchMove?.(e);
				cancel();
			},
			onTouchEnd: (e) => {
				onTouchEnd?.(e);
				cancel();
			},
			onTouchCancel: (e) => {
				onTouchCancel?.(e);
				cancel();
			}
		}),
		shouldPrefetch && /* @__PURE__ */ jsx(PrefetchPageLinks, { page: href }),
		clients.length > 0 && /* @__PURE__ */ jsx("link", {
			rel: "prefetch",
			as: "fetch",
			href: target.pathname + target.search
		})
	] });
}
//#endregion
//#region industry/taxonomy.ts
const CATEGORIES = [
	{
		key: "releases",
		tagColor: "indigo",
		label: "新作发售",
		labelEn: "Releases",
		feedLabel: "新作发售",
		feedLabelEn: "New Releases",
		section: "新作发售",
		sectionEn: "New Releases",
		defaultSubtype: "新作公布",
		subtypes: [
			"新作公布",
			"测试/试玩",
			"抢先体验",
			"游戏发售"
		],
		guide: "未发售或刚发售的新作全周期：新作正式公布、立项、公布发售日期、公开测试/试玩、开启抢先体验、正式发售或首次登陆重要平台。游戏官方公布的最低/推荐 PC 配置要求或掌机兼容认证若围绕新作发售前宣传一并归入此类；新作发售附带首发折扣时保留 releases 并加“附带优惠”话题标签。非新作的已有游戏新增内容归 updates；评测、访谈、深度解析归 reviews。"
	},
	{
		key: "updates",
		tagColor: "turquoise",
		label: "版本更新",
		labelEn: "Updates",
		feedLabel: "版本更新与 DLC",
		feedLabelEn: "Updates & DLC",
		section: "版本更新",
		sectionEn: "Updates & DLC",
		defaultSubtype: "版本更新",
		subtypes: [
			"版本更新",
			"DLC/资料片",
			"服务变更"
		],
		guide: "已发售具体游戏的持续演进：扩展包、DLC、资料片、新赛季、新模式、大型补丁、跨平台联机、性能与无障碍改进、已有游戏新增掌机兼容认证，以及停服、合服、运营方式变更。配合更新开启的免费周末或附带折扣保留 updates 并加“附带优惠”标签。非具体游戏、属于平台客户端或 OS 的功能更新归 hardware。"
	},
	{
		key: "deals",
		tagColor: "blue",
		label: "优惠与订阅",
		labelEn: "Deals & Subs",
		feedLabel: "优惠与订阅",
		feedLabelEn: "Deals & Subscriptions",
		section: "优惠与订阅",
		sectionEn: "Deals & Subscriptions",
		defaultSubtype: "折扣促销",
		subtypes: [
			"限时免费",
			"折扣促销",
			"订阅阵容"
		],
		guide: "省钱玩游戏与订阅阵容动态：高价值游戏折扣促销、买二送一与捆绑包等条件优惠、数字商店大促、零门槛限时免费领取/免费周末活动，以及 Game Pass / PS Plus / Switch Online 等游戏订阅阵容增减（含零售商临时游戏硬件降价促销）。附带于新作发售或版本更新的折扣保留 releases 或 updates；订阅涨价或商店规则变更归 industry；游戏硬件新品与官方永久调价归 hardware。"
	},
	{
		key: "hardware",
		tagColor: "violet",
		label: "硬件与平台",
		labelEn: "Hardware",
		feedLabel: "硬件与平台",
		feedLabelEn: "Hardware & Platforms",
		section: "硬件与平台",
		sectionEn: "Hardware & Platforms",
		defaultSubtype: "硬件新品",
		subtypes: [
			"硬件新品",
			"系统与驱动",
			"平台功能"
		],
		guide: "游戏主机、掌机、VR 头显及 PC 游戏硬件外设（显卡、CPU、主板、内存、硬盘、电源、机箱、散热、显示器、游戏本/整机、键鼠、耳机、手柄）的新品发布、官方定价与调价；主机/掌机系统固件（如 SteamOS）、显卡驱动与图形技术（DLSS/FSR/Reflex/SteamVR）；以及 Steam/PlayStation/Xbox 等游戏平台客户端、商店功能与云游戏服务更新。单作 PC 配置要求与掌机兼容认证归 releases/updates；硬件独立评测实测归 reviews；非游戏通用/商用硬件不收。"
	},
	{
		key: "industry",
		tagColor: "orange",
		label: "行业与赛事",
		labelEn: "Industry",
		feedLabel: "行业与赛事",
		feedLabelEn: "Industry & Esports",
		section: "行业与赛事",
		sectionEn: "Industry & Esports",
		defaultSubtype: "行业动态",
		subtypes: [
			"行业动态",
			"电竞赛事",
			"展会与奖项",
			"政策监管",
			"开发技术"
		],
		guide: "工作室裁员/重组/并购/关停与高管人事变动、公司财报与销量/在线数据、政策监管与诉讼、商店或订阅平台商业规则与涨价变更、TGA 等行业展会发布会与游戏奖项、重大电竞赛事，以及游戏引擎、开发工具与底层研发技术动态。具体新作公布归 releases；游戏改编影视/动画及衍生玩偶不收。"
	},
	{
		key: "reviews",
		tagColor: "purple",
		label: "评测与深度",
		labelEn: "Reviews",
		feedLabel: "评测与深度",
		feedLabelEn: "Reviews & Guides",
		section: "评测与深度",
		sectionEn: "Reviews & Guides",
		defaultSubtype: "深度分析",
		subtypes: [
			"评测实测",
			"专访",
			"深度分析",
			"实用攻略"
		],
		guide: "非公告类原创深度内容：独立游戏/硬件评测与性能帧率实测、开发者/从业者专访访谈、有事实支撑的深度专题解析与开发复盘，以及有清楚前提和可复现方法的实用玩法/性能/无障碍攻略。纯公告复述、个人主观情绪输出、例行兑换码和刷榜合集不收。",
		commentary: true
	}
];
Object.fromEntries(CATEGORIES.map((c) => [c.key, c.subtypes]));
Object.fromEntries(CATEGORIES.map((c) => [c.key, c.defaultSubtype]));
CATEGORIES.flatMap((c) => c.subtypes);
Object.fromEntries(CATEGORIES.flatMap((c) => c.subtypes.map((sub) => [sub, c.key])));
/** 卡片展示时与主分类名称同义或重复的默认细分标签。 */
const CARD_REDUNDANT_SUBTYPES = {
	updates: "版本更新",
	industry: "行业动态"
};
const TAG_LABELS_EN = {
	新作公布: "Announcement",
	"测试/试玩": "Playtest",
	抢先体验: "Early Access",
	游戏发售: "Release",
	版本更新: "Update",
	"DLC/资料片": "DLC & Expansion",
	服务变更: "Service Change",
	限时免费: "Free to Keep",
	折扣促销: "Deals",
	订阅阵容: "Subscription",
	硬件新品: "Hardware",
	系统与驱动: "OS & Drivers",
	平台功能: "Platform Feature",
	行业动态: "Industry",
	电竞赛事: "Esports",
	展会与奖项: "Events & Awards",
	政策监管: "Policy",
	开发技术: "Dev Tech",
	评测实测: "Review",
	专访: "Interview",
	深度分析: "Deep Dive",
	实用攻略: "Guide",
	PC: "PC",
	主机: "Console",
	掌机: "Handheld",
	手游: "Mobile",
	VR: "VR",
	独立游戏: "Indie",
	RPG: "RPG",
	动作游戏: "Action",
	策略游戏: "Strategy",
	多人联机: "Multiplayer",
	跨平台: "Cross-Platform",
	无障碍: "Accessibility",
	附带优惠: "Launch Deal",
	硬件外设: "Hardware & Peripherals",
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
	KRAFTON: "KRAFTON"
};
function localizeTag(tag, lang) {
	return lang === "en" ? TAG_LABELS_EN[tag] ?? tag : tag;
}
function isRedundantCardTag(category, tag, lang = "zh") {
	if (!category) return false;
	if (CARD_REDUNDANT_SUBTYPES[category] === tag) return true;
	const cat = CATEGORIES.find((c) => c.key === category);
	if (!cat) return false;
	const catLabel = lang === "en" ? cat.labelEn : cat.label;
	return localizeTag(tag, lang) === catLabel;
}
Object.values({
	valve: {
		name: "Valve / Steam",
		displayTag: "Steam",
		aliases: [
			"Valve",
			"Steam",
			"Steam Deck",
			"SteamOS",
			"SteamVR",
			"Valve Index",
			"V 社"
		],
		orgNames: ["Valve Corporation", "Valve"],
		otherNames: ["Steamworks"]
	},
	playstation: {
		name: "PlayStation / 索尼互动娱乐",
		displayTag: "PlayStation",
		aliases: [
			"PlayStation",
			"索尼互动娱乐",
			"Sony Interactive Entertainment",
			"PlayStation Studios",
			"PS5",
			"PS VR2",
			"PlayStation VR2"
		],
		orgNames: ["Sony Interactive Entertainment", "索尼互动娱乐"]
	},
	xbox: {
		name: "Xbox / 微软游戏",
		displayTag: "Xbox",
		aliases: [
			"Xbox",
			"Microsoft Gaming",
			"微软游戏",
			"Xbox Game Studios",
			"Xbox Game Pass"
		],
		orgNames: [
			"Xbox Game Studios",
			"Microsoft Gaming",
			"微软游戏"
		]
	},
	nintendo: {
		name: "任天堂 / Nintendo",
		displayTag: "任天堂",
		aliases: [
			"任天堂",
			"Nintendo",
			"Nintendo Switch",
			"Nintendo Switch 2"
		],
		orgNames: ["任天堂", "Nintendo"]
	},
	epic: {
		name: "Epic Games",
		displayTag: "Epic Games",
		aliases: [
			"Epic Games",
			"Epic Games Store",
			"Fortnite",
			"堡垒之夜",
			"虚幻引擎",
			"Unreal Engine",
			"Rocket League",
			"火箭联盟"
		],
		orgNames: ["Epic Games"]
	},
	riot: {
		name: "拳头游戏 / Riot Games",
		displayTag: "拳头游戏",
		aliases: [
			"拳头游戏",
			"Riot Games",
			"League of Legends",
			"英雄联盟",
			"VALORANT",
			"无畏契约",
			"Wild Rift",
			"Teamfight Tactics"
		],
		orgNames: ["拳头游戏", "Riot Games"]
	},
	supercell: {
		name: "Supercell",
		displayTag: "Supercell",
		aliases: [
			"Supercell",
			"Brawl Stars",
			"荒野乱斗",
			"Clash of Clans",
			"部落冲突",
			"Clash Royale",
			"皇室战争"
		],
		orgNames: ["Supercell"]
	},
	hoyoverse: {
		name: "米哈游 / HoYoverse",
		displayTag: "米哈游",
		aliases: [
			"米哈游",
			"HoYoverse",
			"miHoYo",
			"原神",
			"Genshin Impact",
			"崩坏：星穹铁道",
			"Honkai: Star Rail",
			"星穹铁道",
			"绝区零",
			"Zenless Zone Zero"
		],
		orgNames: ["米哈游", "HoYoverse"]
	},
	tencent: {
		name: "腾讯游戏",
		displayTag: "腾讯游戏",
		aliases: [
			"腾讯游戏",
			"Tencent Games",
			"腾讯",
			"Tencent",
			"Level Infinite",
			"王者荣耀",
			"三角洲行动",
			"Delta Force"
		],
		orgNames: ["腾讯游戏", "Tencent Games"]
	},
	netease: {
		name: "网易游戏",
		displayTag: "网易游戏",
		aliases: [
			"网易游戏",
			"NetEase Games",
			"网易",
			"NetEase",
			"漫威争锋",
			"Marvel Rivals",
			"永劫无间",
			"燕云十六声"
		],
		orgNames: ["网易游戏", "NetEase Games"]
	},
	blizzard: {
		name: "暴雪 / Blizzard Entertainment",
		displayTag: "暴雪",
		aliases: [
			"暴雪",
			"Blizzard Entertainment",
			"Blizzard",
			"魔兽世界",
			"World of Warcraft",
			"暗黑破坏神",
			"Diablo",
			"守望先锋",
			"Overwatch",
			"炉石传说",
			"Hearthstone"
		],
		orgNames: ["暴雪娱乐", "Blizzard Entertainment"]
	},
	capcom: {
		name: "卡普空 / Capcom",
		displayTag: "卡普空",
		aliases: [
			"卡普空",
			"Capcom",
			"Monster Hunter",
			"怪物猎人",
			"生化危机",
			"Resident Evil",
			"街头霸王",
			"Street Fighter"
		],
		orgNames: ["卡普空", "Capcom"]
	},
	"square-enix": {
		name: "史克威尔艾尼克斯 / Square Enix",
		displayTag: "Square Enix",
		aliases: [
			"Square Enix",
			"史克威尔艾尼克斯",
			"最终幻想",
			"Final Fantasy"
		],
		orgNames: ["Square Enix", "史克威尔艾尼克斯"]
	},
	sega: {
		name: "世嘉 / SEGA",
		displayTag: "世嘉",
		aliases: [
			"世嘉",
			"SEGA",
			"Sega",
			"Atlus",
			"索尼克",
			"Sonic",
			"如龙",
			"人中之龙",
			"Like a Dragon",
			"女神异闻录",
			"Persona",
			"真·女神转生",
			"Shin Megami Tensei",
			"暗喻幻想",
			"Metaphor: ReFantazio",
			"全面战争",
			"Total War"
		],
		orgNames: [
			"世嘉",
			"SEGA",
			"Atlus"
		]
	},
	"bandai-namco": {
		name: "万代南梦宫 / Bandai Namco",
		displayTag: "万代南梦宫",
		aliases: [
			"万代南梦宫",
			"Bandai Namco",
			"铁拳",
			"Tekken"
		],
		orgNames: ["万代南梦宫娱乐", "Bandai Namco Entertainment"]
	},
	rockstar: {
		name: "Rockstar Games",
		displayTag: "Rockstar Games",
		aliases: [
			"Rockstar Games",
			"Rockstar",
			"R 星",
			"Grand Theft Auto",
			"GTA",
			"GTA 6",
			"GTA VI",
			"荒野大镖客",
			"Red Dead Redemption"
		],
		orgNames: ["Rockstar Games"]
	},
	ubisoft: {
		name: "育碧 / Ubisoft",
		displayTag: "育碧",
		aliases: [
			"育碧",
			"Ubisoft",
			"刺客信条",
			"Assassin's Creed",
			"彩虹六号",
			"Rainbow Six"
		],
		orgNames: ["育碧", "Ubisoft"]
	},
	ea: {
		name: "艺电 / Electronic Arts",
		displayTag: "EA",
		aliases: [
			"Electronic Arts",
			"艺电",
			"EA",
			"EA Sports",
			"EA SPORTS FC",
			"Apex Legends",
			"Battlefield",
			"战地风云"
		],
		orgNames: ["艺电", "Electronic Arts"]
	},
	bungie: {
		name: "Bungie",
		displayTag: "Bungie",
		aliases: [
			"Bungie",
			"命运 2",
			"Destiny 2"
		],
		orgNames: ["Bungie"]
	},
	ggg: {
		name: "Grinding Gear Games",
		displayTag: null,
		aliases: [
			"Grinding Gear Games",
			"Path of Exile",
			"流放之路"
		],
		orgNames: ["Grinding Gear Games"]
	},
	nvidia: {
		name: "NVIDIA / 英伟达",
		displayTag: "NVIDIA",
		aliases: [
			"NVIDIA",
			"英伟达",
			"GeForce",
			"GeForce RTX",
			"DLSS",
			"GeForce NOW"
		],
		orgNames: ["NVIDIA", "英伟达"]
	},
	amd: {
		name: "AMD",
		displayTag: "AMD",
		aliases: [
			"AMD",
			"Radeon",
			"Ryzen",
			"锐龙",
			"FSR"
		],
		orgNames: [
			"AMD",
			"Advanced Micro Devices",
			"超威半导体"
		]
	},
	fromsoftware: {
		name: "FromSoftware",
		displayTag: "FromSoftware",
		aliases: [
			"FromSoftware",
			"From Software",
			"FS 社",
			"艾尔登法环",
			"Elden Ring",
			"黑暗之魂",
			"Dark Souls",
			"只狼",
			"Sekiro",
			"装甲核心",
			"Armored Core"
		],
		orgNames: ["FromSoftware"]
	},
	cdpr: {
		name: "CD Projekt RED",
		displayTag: "CD Projekt RED",
		aliases: [
			"CD Projekt RED",
			"CD Projekt",
			"CDPR",
			"赛博朋克 2077",
			"Cyberpunk 2077",
			"巫师",
			"The Witcher"
		],
		orgNames: ["CD Projekt RED", "CD Projekt"]
	},
	larian: {
		name: "拉瑞安工作室 / Larian Studios",
		displayTag: "拉瑞安",
		aliases: [
			"Larian Studios",
			"Larian",
			"拉瑞安工作室",
			"拉瑞安",
			"博德之门 3",
			"Baldur's Gate 3",
			"神界：原罪",
			"Divinity"
		],
		orgNames: ["Larian Studios", "拉瑞安工作室"]
	},
	"game-science": {
		name: "游戏科学 / Game Science",
		displayTag: "游戏科学",
		aliases: [
			"游戏科学",
			"Game Science",
			"黑神话：悟空",
			"Black Myth: Wukong",
			"黑神话：钟馗",
			"Black Myth: Zhong Kui",
			"黑神话"
		],
		orgNames: ["游戏科学", "Game Science"]
	},
	krafton: {
		name: "KRAFTON / 魁匠团",
		displayTag: "KRAFTON",
		aliases: [
			"KRAFTON",
			"魁匠团",
			"PUBG",
			"绝地求生",
			"PUBG Studios",
			"inZOI"
		],
		orgNames: ["KRAFTON", "魁匠团"]
	}
}).flatMap(({ displayTag }) => displayTag ? [displayTag] : []);
//#endregion
//#region site/site.ts
/**
* 日报、周报、月报什么时候出（北京时间，HH:mm）：日报收这个时间之前的 24 小时，周报在每个自然周之后的周一出，
* 月报在每月 1 日出。排程、成刊时间窗口、缺期告警和所有提到时间的文案都读它（public/ 里的文件写占位
* {{dailyTime}}、{{weeklyTime}}、{{monthlyTime}}）；排程每半小时检查一次，所以写整点或半点。
*/
const EDITION_TIMES = {
	daily: "08:00",
	weekly: "10:00",
	monthly: "10:30"
};
/** “每天 08:00”“每周一 10:00”“每月 1 日 10:30”：写进句子里的出刊时间。 */
const EDITION_WHEN = {
	daily: `每天 ${EDITION_TIMES.daily}`,
	weekly: `每周一 ${EDITION_TIMES.weekly}`,
	monthly: `每月 1 日 ${EDITION_TIMES.monthly}`
};
const EDITION_WHEN_EN = {
	daily: `daily at ${EDITION_TIMES.daily}`,
	weekly: `Mondays at ${EDITION_TIMES.weekly}`,
	monthly: `1st of each month at ${EDITION_TIMES.monthly}`
};
const SITE = {
	/** 站名：导航、页面标题、分享图、RSS、MCP、后台都用它。 */
	name: "GAMESNEWS",
	/**
	* 行业词：拼进默认说法里，比如“AI 日报”“AI 动态”。
	* 改成“法律”“HR”“黄金”之类，页面上就会变成“法律日报”“法律动态”。
	*/
	subject: "游戏",
	/** 首页的完整标题（浏览器标签、搜索结果）。 */
	homeTitle: "GAMESNEWS — 游戏新闻、热点与日报",
	/** 主题目录页（/topics）的标题。 */
	topicsTitle: "游戏主题：平台、工作室与游戏类型的最新动态",
	/** 反馈表单输入框里的示例。 */
	feedbackExample: "例如：这条发售消息的地区或时间需要更正……",
	/**
	* 免费领取页的“更多赠品”外链（选填）：只提供入口，不采集、不显示本站收录数或核查状态。
	* 第三方活动的资格、地区和期限以原站为准。
	*/
	moreFreeGames: {
		name: "GamerPower",
		url: "https://www.gamerpower.com/giveaways",
		note: "第三方赠品汇总，活动条件以原站为准"
	},
	/** 反馈页标题下面的一句话。 */
	feedbackLead: "发现 bug、想要的功能、看不顺眼的地方，都可以告诉我们。",
	/** 反馈表单邮箱框里的提示。 */
	feedbackEmailHint: "留下邮箱，我们可以回信联系你",
	/** 一句话介绍：搜索引擎、分享卡片、RSS、llms.txt 会用。 */
	description: `从全球 PC、主机和手游的官方公告与游戏媒体精选资讯，汇总同一事件的报道，${EDITION_WHEN.daily} 出一份日报。`,
	/** llms.txt 里一句话介绍下面的一段详细介绍（选填）。 */
	llmsIntro: null,
	/** 一行小字：分享图、海报下方。 */
	tagline: "值得关注的游戏动态",
	/** 搜索引擎读到的关键词（首页结构化数据）。 */
	keywords: [
		"游戏资讯",
		"游戏新闻",
		"游戏日报",
		"PC 游戏",
		"主机游戏",
		"手游",
		"喜加一",
		"Steam 史低",
		"TGA"
	],
	/**
	* 搜索引擎站长平台的网站验证（选填）：meta 名 → 平台给的验证码，放在首页的 head 里。
	* 比如 "baidu-site-verification": "codeva-…"、"msvalidate.01": "…"。验证通过后也要留着，平台会定期复查。
	*/
	siteVerification: { "baidu-site-verification": "codeva-hNZD5imyw8" },
	/** 网站开始收录的年份（结构化数据的时间范围，选填）。 */
	since: null,
	/** 界面语言（HTML lang、og:locale）。 */
	locale: "zh-CN",
	/** 默认域名，只在没设置 SITE_URL 时使用。 */
	defaultUrl: "http://localhost:3000",
	/** 标准图标（favicon.ico、icon.png、icon-192.png、apple-icon.png、logo.svg）以外也放在网站根目录的图标，site/brand/ 里的文件名（选填）；manifest.webmanifest 或外站引用了它们时用。 */
	rootIcons: [],
	/**
	* MCP 工具名的前缀（小写字母、数字、下划线），工具会叫 gamesnews_get_latest、gamesnews_search……
	* 已经有人接入后就不要再改。
	*/
	mcpPrefix: "gamesnews",
	/**
	* 公开接口（MCP、OpenAPI、llms.txt）的版本号，只升不降。
	* 改了接口里已有的字段或含义时升主版本，并在部署说明里写清。
	*/
	interfaceVersion: "6.0.0",
	/** 对外联系邮箱（选填）：llms.txt 和给 Agent 的使用说明里会写。 */
	contactEmail: null,
	/** 关于页底部的一行小字（选填）。 */
	footerNote: "基于 AIHOT 开源框架",
	/** 中国大陆网站的 ICP 备案号（选填），填了就显示在侧栏底部和“我的”页底部，并链接到工信部备案系统。 */
	icp: null,
	/** 中国大陆网站的公安备案信息（选填），填了显示在侧栏底部和“我的”页底部。 */
	psb: null,
	/** 源码的 GitHub 仓库地址（选填），填了就在侧栏底部和“我的”页底部显示“GitHub 开源”。 */
	github: null,
	/** 页脚的“由 X 驱动”（选填）：填了就在侧栏底部和“我的”页底部显示，链到它的网址。默认链回上游 AIHOT，不想要就写 null。 */
	poweredBy: null,
	/** 结构化数据里的网站运营者（搜索引擎用）。 */
	organization: {
		name: "GAMESNEWS",
		/** 创始人（选填）。 */
		founder: null
	},
	/** 抓取信源时报上的名字和版本（User-Agent 里用），不要冒用别的站。 */
	crawlerName: "GAMESNEWSBot/1.0"
};
const SITE_EN = {
	name: SITE.name,
	subject: "Gaming",
	homeTitle: "GAMESNEWS — Gaming News, Trending Topics & Daily Briefings",
	topicsTitle: "Gaming Topics: Platforms, Studios & Genres",
	feedbackExample: "e.g., The release region or date on this announcement needs a correction…",
	moreFreeGames: {
		name: "GamerPower",
		url: "https://www.gamerpower.com/giveaways",
		note: "Third-party giveaway directory; eligibility and region terms apply on the source site"
	},
	feedbackLead: "Report a bug, suggest a feature, or let us know anything that feels off.",
	feedbackEmailHint: "Optional email if you'd like a reply",
	description: `Curated official announcements and media coverage across global PC, console, and mobile gaming, grouped by event and published ${EDITION_WHEN_EN.daily} (UTC+8).`,
	llmsIntro: null,
	tagline: "Gaming news worth your time",
	keywords: [
		"gaming news",
		"game releases",
		"daily gaming briefing",
		"PC gaming",
		"console gaming",
		"mobile gaming",
		"free games",
		"Steam historical lows",
		"TGA"
	],
	since: SITE.since,
	locale: "en",
	footerNote: "Powered by the open-source AIHOT framework",
	organization: SITE.organization
};
/** 使用规则和隐私说明两页（正文在 pages/ 里）。 */
const POLICY = {
	terms: {
		/** 页面名：导航、页脚、页面标题都用它。 */
		name: "使用规则",
		description: "本站网页、RSS、公开 API 与 MCP 的使用规则。",
		/** llms.txt 里对这一页的一句说明（选填）。 */
		covers: null,
		/** Agent 接入页的 RSS、API 两栏各自提醒的使用规则（选填）。 */
		notes: null,
		/**
		* 讲清哪些用途要先取得授权的话（选填）：llms 接在 llms.txt“使用说明”的版权说明后面，
		* agent 写在给 Agent 的使用说明“使用规则”一节的开头。
		*/
		license: null,
		/**
		* 公开 API、RSS 和 OpenAPI 文件声明使用规则的响应头（选填）：原样附上，再加一个指向这一页的
		* Link 头（rel="terms-of-service"）；浏览器里的调用方也读得到它们。
		*/
		headers: null
	},
	privacy: {
		description: "本站如何处理浏览器本地数据、反馈资料与访问日志。",
		/** llms.txt 里对这一页的一句说明（选填）。 */
		covers: null
	},
	/**
	* X 帖子本身的文字和图片算不算全文：算的话，只在这篇允许站内全文时显示（信源允许全文、正文也取到了）；
	* 不算的话总是显示，和标题、摘要一样。
	*/
	xPostIsFullText: true
};
POLICY.terms.covers, POLICY.terms.notes, POLICY.terms.license, POLICY.terms.headers, POLICY.privacy.covers, POLICY.xPostIsFullText;
/** 条目卡片和详情页上的几处说法和显示。 */
const ITEM_COPY = {
	/** 模型写的那句理由叫什么：卡片、详情页、Markdown 导出、给 Agent 的回答和群推送都用它。 */
	reasonLabel: "推荐理由",
	/** 读者在网页和分享图上看不看得到 AI 评分。只管显示：公开 API 和 MCP 的数据照样带 score，后台照常显示。 */
	showScore: true
};
const ITEM_COPY_EN = {
	reasonLabel: "Why it matters",
	showScore: ITEM_COPY.showScore
};
function itemCopy(lang = "zh") {
	return lang === "en" ? ITEM_COPY_EN : ITEM_COPY;
}
/** 关于页的文案。数字（信源数、收录数、精选数、日报期数）来自站内实时统计，不用写在这里。 */
const ABOUT = {
	kicker: `关于 ${SITE.name}`,
	/** 页面描述（搜索结果、分享卡片）。 */
	description: `关于 ${SITE.name}：${SITE.description}`,
	/** 大标题：第一行正常颜色，第二行强调色。 */
	headline: ["全球游戏动态，", "每天看重点。"],
	/** 标题下面的一段话。{sources} 会换成实时的信源数（两边自动加空格，所以 {sources} 两边不写空格）；统计没取到时换成 sourcesFallback。 */
	lead: `${SITE.name} 替你盯着{sources}个信源：抓取、归并、打分、精选，${EDITION_WHEN.daily} 出一份日报。免费，不用注册。`,
	sourcesFallback: "十几",
	/** 信源河动画下面的四个环节。 */
	steps: {
		collect: "跟踪平台、厂商与游戏媒体的公开公告和订阅，覆盖 PC、主机和手游。",
		store: "抓到的都存下来，同一件事的报道归到一起，热点榜就是从这里算出来的。",
		select: `按发售、更新、优惠与行业影响评估新闻价值，再写中文标题、摘要和${ITEM_COPY.reasonLabel}；合并重复报道，过滤无可靠来源的传闻和营销稿。`,
		publish: `${EDITION_WHEN.daily} 出日报，${EDITION_WHEN.weekly} 出周报，${EDITION_WHEN.monthly} 出月报。`
	},
	/**
	* 作者块（选填），null 就不显示。
	* avatarSourceId：一个 X 账号信源的 id，头像取它的（选填）。
	* 二维码在后台“设置”里上传，或者放进 site/brand/contact/；没有二维码就不显示那张卡片。
	*/
	maker: null,
	/** 页面底部的版权与下架说明，中间接“反馈页”的链接。 */
	copyright: [`${SITE.name} 是聚合摘要和阅读索引，原文版权归各来源所有。如果你是来源方，希望更正、下架或调整展示方式，可以通过`, "联系我们。"],
	/** 页面底部“使用规则”链接的锚点 id（选填）：外部文档写死过这个锚点就填上，以后不要改。 */
	termsAnchor: null
};
`${SITE.name}`, `${SITE.name}${SITE_EN.description}`, `${SITE.name}${EDITION_WHEN_EN.daily}`, `${EDITION_WHEN_EN.daily}${EDITION_WHEN_EN.weekly}${EDITION_WHEN_EN.monthly}`, ABOUT.maker, `${SITE.name}`, ABOUT.termsAnchor;
/** 日报、周报、月报版面上的说法。 */
const REPORTS = {
	/** 报头下面的出版者一行。 */
	imprint: SITE.name.toUpperCase(),
	/** 报头旁边的一个词。 */
	motto: SITE.subject,
	/** 每种报告页面的描述（搜索结果、分享卡片），不带句号；llms.txt 介绍周报、月报时也用它。 */
	descriptions: {
		daily: `${SITE.name} ${subjectAfter(`${EDITION_WHEN.daily}（北京时间）发布的`, "资讯日报")}`,
		weekly: subjectAfter("每周", "行业综合回顾"),
		monthly: subjectAfter("每月", "行业盘点")
	},
	/**
	* 一期里的一条怎么称呼（“4 件大事”）：没有头条时的标题（“这一天的 4 件 AI 大事”）、报头和往期目录的条数、
	* 周报月报没有总述时的那句话，以及订阅说明里的“按栏目分好的大事”都用它。
	*/
	entry: {
		measure: "件",
		noun: "大事"
	},
	/** 报头上其余几个数字后面的说法；精选数和日报期数在关于页、主题页也这样写。 */
	metricUnits: {
		sourcesCount: "个来源",
		firstPartyEvents: "件一手发布",
		selectedCount: "条精选",
		reportsCovered: "期日报"
	},
	/** 报告分享图上“共几条”的说法。 */
	shareUnit: "件大事",
	/** 日报时段内有资料经过评判、但没有新大事时的标题与导语。 */
	quiet: {
		title: "本期暂无重要游戏动态",
		titleEn: "No Major Gaming News Today",
		paragraph: `${subjectAfter("北京时间 {start} 至 {end}，没有新的", "大事")}。`,
		paragraphEn: "No major gaming developments were published between {start} and {end} (UTC+8)."
	}
};
SITE.name.toUpperCase(), `${SITE.name}${EDITION_WHEN_EN.daily}`, REPORTS.quiet;
subjectAfter("每日", "精选"), SITE.tagline, SITE.description, subjectAfter("全部", "动态"), withSubject("日报"), subjectAfter(`每天 ${spokenTime(EDITION_TIMES.daily)}，一份读得完的`, "日报"), `${subjectAfter("前一天值得关注的", "动态")}`, withSubject("周报"), `${REPORTS.entry.noun}`, withSubject("月报"), `${SITE.name}`, SITE.description, `${SITE.name}`, `${SITE.name}`, `${SITE.name}`, `${SITE.name}`;
/**
* 公开接口（API、RSS、MCP）里和网页不同的类别（选填）。上线后不要改：接口参数和订阅地址里有类别的 key。
* merge：并进另一类发布的类别，key 是行业包里的类别，值是它并进的类别（公开接口比网页少一类时用）；
* feedLabels：分类 RSS 标题里的名字，替换行业包里的 feedLabel（并进了别的类别时，名字常常也要跟着改）。
*/
const PUBLIC_CATEGORIES = {
	merge: {},
	feedLabels: {}
};
/** “AI 日报”这类说法：行业词和名词之间，英文词加空格，中文词不加。 */
function withSubject(noun, lang = "zh") {
	const subject = lang === "en" ? SITE_EN.subject : SITE.subject;
	return /[A-Za-z0-9]$/.test(subject) || /^[A-Za-z0-9]/.test(noun) ? `${subject} ${noun}` : `${subject}${noun}`;
}
/** “按主题看 AI”“往期 AI 日报”这类说法：行业词接在中文后面，英文词前加空格，中文词不加；noun 照 withSubject 接上。 */
function subjectAfter(text, noun, lang = "zh") {
	const subject = lang === "en" ? SITE_EN.subject : SITE.subject;
	return `${text}${/^[A-Za-z0-9]/.test(subject) ? " " : ""}${noun ? withSubject(noun, lang) : subject}`;
}
/** “8 点”“10 点 30 分”：口语里的 HH:mm。 */
function spokenTime(time) {
	const [hour, minute] = time.split(":").map(Number);
	return `${hour} 点${minute ? ` ${minute} 分` : ""}`;
}
`${withSubject("热点榜")}`, `${subjectAfter("最新", "动态")}`, `${withSubject("资讯")}`, `${SITE.name}${SITE.tagline}`;
`${SITE.name}${SITE_EN.tagline}`;
CATEGORIES.map((c) => c.key);
/** Website tab labels. */
const CATEGORY_LABELS = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.label]));
const CATEGORY_LABELS_EN = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.labelEn || c.label]));
Object.fromEntries(CATEGORIES.map((c) => [c.section, c.sectionEn || c.section]));
const MERGE = PUBLIC_CATEGORIES.merge;
PUBLIC_CATEGORIES.feedLabels;
CATEGORIES.filter((c) => !Object.hasOwn(MERGE, c.key)).map((c) => c.key);
function categoryLabel(key, lang = "zh") {
	return lang === "en" ? CATEGORY_LABELS_EN[key] : CATEGORY_LABELS[key];
}
//#endregion
//#region packages/contracts/src/time.ts
const OFFSET_MS = 288e5;
const MONTHS_EN = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec"
];
/** YYYY-MM-DD of the instant in Beijing time. */
function beijingDate(instant) {
	return new Date(new Date(instant).getTime() + OFFSET_MS).toISOString().slice(0, 10);
}
/** HH:mm of the instant in Beijing time. */
function beijingTime(instant) {
	return new Date(new Date(instant).getTime() + OFFSET_MS).toISOString().slice(11, 16);
}
/**
* "9月28日" / "Sep 28" of a calendar date (YYYY-MM-DD). Given `today` (YYYY-MM-DD, Beijing), a day of another year
* carries its year, so an archived item is not read as this year's: "2019年2月19日" / "Feb 19, 2019".
*/
function monthDay$1(date, today, lang = "zh") {
	const year = date.slice(0, 4);
	const m = Number(date.slice(5, 7));
	const d = Number(date.slice(8, 10));
	const diffYear = Boolean(today && year !== today.slice(0, 4));
	if (lang === "en") {
		const base = `${MONTHS_EN[m - 1] ?? date.slice(5, 7)} ${d}`;
		return diffYear ? `${base}, ${year}` : base;
	}
	return `${diffYear ? `${year}年` : ""}${m}月${d}日`;
}
const WEEKDAYS = [
	"星期日",
	"星期一",
	"星期二",
	"星期三",
	"星期四",
	"星期五",
	"星期六"
];
const WEEKDAYS_EN = [
	"Sunday",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday"
];
const WEEKDAYS_SHORT_EN = [
	"Sun",
	"Mon",
	"Tue",
	"Wed",
	"Thu",
	"Fri",
	"Sat"
];
function beijingWeekday(date, lang = "zh") {
	const idx = (/* @__PURE__ */ new Date(`${date}T00:00:00Z`)).getUTCDay();
	return lang === "en" ? WEEKDAYS_EN[idx] : WEEKDAYS[idx];
}
function beijingWeekdayShort(date, lang = "zh") {
	const idx = (/* @__PURE__ */ new Date(`${date}T00:00:00Z`)).getUTCDay();
	return lang === "en" ? WEEKDAYS_SHORT_EN[idx] : WEEKDAYS[idx].replace("星期", "周");
}
//#endregion
//#region apps/web/app/lib/local-state.ts
const KEYS = {
	starred: "gamesnews-starred-items",
	read: "gamesnews-read-items",
	unreadOnly: "gamesnews-unread-only",
	theme: "gamesnews-theme",
	font: "gamesnews-font",
	lang: "gamesnews-lang",
	changelogSeen: "gamesnews-changelog-seen-version",
	feedbackDraft: "gamesnews-feedback-draft-v1",
	recentSearches: "gamesnews-recent-searches"
};
const STARRED_LIMIT = 500;
const READ_LIMIT = 5e3;
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
function storage(kind) {
	try {
		return kind === "local" ? window.localStorage : window.sessionStorage;
	} catch {
		return null;
	}
}
/** A stored string; null when it is missing or storage is unavailable. */
function readRaw(key, kind = "local") {
	try {
		return storage(kind)?.getItem(key) ?? null;
	} catch {
		return null;
	}
}
/** A stored JSON value; null when it is missing, unreadable or not JSON. */
function readJson(key, kind = "local") {
	const raw = readRaw(key, kind);
	if (!raw) return null;
	try {
		return JSON.parse(raw);
	} catch {
		return null;
	}
}
/** Stores a string, or removes the key for null; false when nothing was saved (storage full or unavailable). */
function writeRaw(key, value, kind = "local") {
	try {
		const s = storage(kind);
		if (!s) return false;
		if (value === null) s.removeItem(key);
		else s.setItem(key, value);
		return true;
	} catch {
		return false;
	}
}
/** The keys in this browser's storage; none when it is unavailable. */
function storedKeys(kind) {
	const s = storage(kind);
	return s ? Array.from({ length: s.length }, (_, i) => s.key(i)) : [];
}
const listeners = /* @__PURE__ */ new Map();
let subscribers = 0;
function emit(key) {
	for (const [subscribedKey, callbacks] of listeners) if (key === void 0 || key === subscribedKey) for (const callback of callbacks) callback();
}
function onStorage(event) {
	if (event.storageArea && event.storageArea !== storage("local")) return;
	if (event.key === null || event.key === KEYS.font) unsavedFont = void 0;
	if (event.key === null || event.key === KEYS.unreadOnly) unsavedUnreadOnly = void 0;
	if (event.key === null || event.key === KEYS.lang) unsavedLang = void 0;
	if (event.key === null) cache.clear();
	else cache.delete(event.key);
	emit(event.key ?? void 0);
}
function subscribeKey(key) {
	return (listener) => {
		let callbacks = listeners.get(key);
		if (!callbacks) listeners.set(key, callbacks = /* @__PURE__ */ new Set());
		callbacks.add(listener);
		if (subscribers++ === 0) window.addEventListener("storage", onStorage);
		return () => {
			callbacks.delete(listener);
			if (callbacks.size === 0) listeners.delete(key);
			if (--subscribers === 0) window.removeEventListener("storage", onStorage);
		};
	};
}
const subscribeStarred = subscribeKey(KEYS.starred);
const subscribeRead = subscribeKey(KEYS.read);
KEYS.unreadOnly;
KEYS.theme;
KEYS.font;
const subscribeLang = subscribeKey(KEYS.lang);
KEYS.changelogSeen;
KEYS.recentSearches;
const cache = /* @__PURE__ */ new Map();
function cached(key, compute) {
	if (!cache.has(key)) cache.set(key, compute());
	return cache.get(key);
}
function invalidate(key) {
	cache.delete(key);
	emit(key);
}
function editLocalData(change) {
	cache.clear();
	return change();
}
function isStarredItem(v) {
	if (!v || typeof v !== "object") return false;
	const o = v;
	return typeof o.id === "string" && ID_PATTERN.test(o.id) && typeof o.title === "string";
}
function isDisplayableDate(value) {
	if (typeof value !== "string") return false;
	try {
		beijingDate(value);
		return true;
	} catch {
		return false;
	}
}
function normalizeStarred(v) {
	return {
		id: String(v.id),
		title: String(v.title),
		summary: typeof v.summary === "string" ? v.summary : null,
		sourceName: typeof v.sourceName === "string" ? v.sourceName : "",
		savedAt: isDisplayableDate(v.savedAt) ? v.savedAt : (/* @__PURE__ */ new Date()).toISOString(),
		publishedAt: isDisplayableDate(v.publishedAt) ? v.publishedAt : null,
		score: typeof v.score === "number" ? v.score : null,
		aiSelected: v.aiSelected === true
	};
}
function getStarred() {
	return cached(KEYS.starred, () => {
		const parsed = readJson(KEYS.starred);
		return Array.isArray(parsed) ? parsed.filter(isStarredItem).map((v) => normalizeStarred(v)) : [];
	});
}
const starredSetCache = {
	items: null,
	ids: /* @__PURE__ */ new Set()
};
function isStarred(id) {
	const items = getStarred();
	if (starredSetCache.items !== items) {
		starredSetCache.items = items;
		starredSetCache.ids = new Set(items.map((item) => item.id));
	}
	return starredSetCache.ids.has(id);
}
function toggleStar(item) {
	return editLocalData(() => {
		if (starredUnreadable()) return false;
		const list = getStarred();
		const exists = list.some((s) => s.id === item.id);
		const next = exists ? list.filter((s) => s.id !== item.id) : [{
			...item,
			savedAt: (/* @__PURE__ */ new Date()).toISOString()
		}, ...list].slice(0, list.length > STARRED_LIMIT ? list.length + 1 : STARRED_LIMIT);
		const saved = writeRaw(KEYS.starred, JSON.stringify(next));
		invalidate(KEYS.starred);
		return saved && !exists;
	});
}
function getReadIds() {
	return cached(KEYS.read, () => {
		const parsed = readJson(KEYS.read);
		return Array.isArray(parsed) ? parsed.filter((v) => typeof v === "string" && ID_PATTERN.test(v)).slice(0, READ_LIMIT) : [];
	});
}
const readSetCache = {
	ids: null,
	set: /* @__PURE__ */ new Set()
};
function getReadSet() {
	const ids = getReadIds();
	if (readSetCache.ids !== ids) {
		readSetCache.ids = ids;
		readSetCache.set = new Set(ids);
	}
	return readSetCache.set;
}
let unsavedUnreadOnly;
let unsavedFont;
let unsavedLang;
function getLangPreference() {
	if (unsavedLang !== void 0) return unsavedLang;
	const v = readRaw(KEYS.lang);
	return v === "en" || v === "zh" ? v : null;
}
function setLangPreference(lang) {
	const next = lang === null ? null : normalizeLang(lang);
	unsavedLang = writeRaw(KEYS.lang, next) ? void 0 : next;
	invalidate(KEYS.lang);
}
const THEME_COLOR = {
	light: "#faf9f6",
	dark: "#13191c"
};
`${KEYS.lang}${KEYS.lang}${KEYS.font}${KEYS.theme}${THEME_COLOR.dark}${THEME_COLOR.light}`;
/** Stored stars that cannot be read (not JSON, not a list): an import must not write over them. */
function starredUnreadable() {
	const raw = readRaw(KEYS.starred);
	if (!raw) return false;
	try {
		return !Array.isArray(JSON.parse(raw));
	} catch {
		return true;
	}
}
const EMPTY_SET = /* @__PURE__ */ new Set();
function useIsStarred(id) {
	return useSyncExternalStore(subscribeStarred, () => isStarred(id), () => false);
}
function useReadSet() {
	return useSyncExternalStore(subscribeRead, getReadSet, () => EMPTY_SET);
}
function useLangPreference() {
	return useSyncExternalStore(subscribeLang, getLangPreference, () => null);
}
//#endregion
//#region apps/web/app/lib/i18n.tsx
const LanguageContext = createContext("en");
const LanguageSetterContext = createContext(() => {});
function applyDocumentLang(lang) {
	if (typeof document === "undefined") return;
	document.documentElement.dataset.lang = lang;
	document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
}
function LanguageProvider({ initialLang, children }) {
	const [lang, setLangState] = useState(initialLang);
	const storedLang = useLangPreference();
	const prevStoredRef = useRef(storedLang);
	useEffect(() => {
		const queryParam = new URLSearchParams(window.location.search).get("lang");
		const explicitQuery = queryParam === "en" || queryParam === "zh" ? queryParam : null;
		const resolved = explicitQuery ?? getLangPreference() ?? initialLang;
		if (explicitQuery && getLangPreference() !== explicitQuery) setLangPreference(explicitQuery);
		prevStoredRef.current = getLangPreference();
		setLangState(resolved);
		applyDocumentLang(resolved);
	}, [initialLang]);
	useEffect(() => {
		if (storedLang && storedLang !== prevStoredRef.current) {
			prevStoredRef.current = storedLang;
			setLangState(storedLang);
			applyDocumentLang(storedLang);
		} else prevStoredRef.current = storedLang;
	}, [storedLang]);
	const setLang = useCallback((next) => {
		const normalized = normalizeLang(next);
		setLangPreference(normalized);
		setLangState(normalized);
		applyDocumentLang(normalized);
		if (typeof window !== "undefined") {
			const url = new URL(window.location.href);
			if (url.searchParams.has("lang")) {
				url.searchParams.delete("lang");
				const clean = url.pathname + (url.searchParams.toString() ? `?${url.searchParams.toString()}` : "") + url.hash;
				window.history.replaceState(window.history.state, "", clean);
			}
		}
	}, []);
	return /* @__PURE__ */ jsx(LanguageContext.Provider, {
		value: lang,
		children: /* @__PURE__ */ jsx(LanguageSetterContext.Provider, {
			value: setLang,
			children
		})
	});
}
function useLang() {
	return useContext(LanguageContext);
}
function t(lang, en, zh) {
	return lang === "zh" ? zh : en;
}
function itemTitle(item, lang) {
	const originalEn = item.originalTitle && !isChineseText(item.originalTitle) ? item.originalTitle : null;
	return pickLocalized(lang, item.titleEn ?? originalEn, item.title) ?? item.title;
}
function itemSummary(item, lang) {
	return pickLocalized(lang, item.summaryEn, item.summary);
}
function itemReason(item, lang) {
	return pickLocalized(lang, item.reasonEn, item.reason);
}
//#endregion
//#region apps/web/app/components/ui/Badge.tsx
const TONES = {
	selected: "bg-amber-soft text-amber-ink",
	accent: "bg-accent-soft text-accent",
	amber: "bg-amber-soft text-amber-ink",
	hot: "bg-hot-soft text-hot",
	ok: "bg-ok-soft text-ok",
	neutral: "bg-bg-sunk text-ink-3 border border-line-soft"
};
/** Small label next to a source or title: Featured, statuses, CN source, and counts. */
function Badge({ tone = "neutral", dot = false, children, className = "", title }) {
	return /* @__PURE__ */ jsxs("span", {
		title,
		className: `inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-medium leading-none ${TONES[tone]} ${className}`,
		children: [dot && /* @__PURE__ */ jsx("span", {
			className: "size-[5px] rounded-full bg-current",
			"aria-hidden": "true"
		}), children]
	});
}
/** The Featured mark on a report. */
function SelectedBadge() {
	const lang = useLang();
	return /* @__PURE__ */ jsx(Badge, {
		tone: "selected",
		dot: true,
		children: t(lang, "Featured", "精选")
	});
}
/** A selected report whose fact is shown by another report (the one holding its selected seat). */
function SameEventBadge() {
	const lang = useLang();
	return /* @__PURE__ */ jsx(Badge, {
		title: t(lang, "Another article already holds the featured slot for this event", "这件事已有另一篇入选精选"),
		children: t(lang, "Same event", "同事件")
	});
}
/** Editorial indicator in English mode when the underlying source article was originally published in Chinese. */
function CnSourceBadge({ sourceLanguage }) {
	if (useLang() !== "en" || sourceLanguage !== "zh") return null;
	return /* @__PURE__ */ jsx(Badge, {
		title: "Original source published in Chinese",
		className: "font-mono text-[10px] tracking-[0.02em]",
		children: "CN source"
	});
}
//#endregion
//#region apps/web/app/components/ui/Score.tsx
/**
* The AI score as a small pill, tinted by tier instead of drawn as a bar: strong picks (85+) in a wash of
* warm red, solid ones (70+) in the accent, the rest as quiet text. The score itself is unchanged.
*/
const TIERS = [
	{
		min: 85,
		className: "bg-hot/10 text-hot ring-hot/25"
	},
	{
		min: 70,
		className: "bg-accent-soft text-accent ring-accent/20"
	},
	{
		min: 0,
		className: "text-ink-4 ring-line-soft"
	}
];
/** The score readers see: none when the site keeps scores from them. */
function shownScore(score) {
	return ITEM_COPY.showScore ? score : null;
}
/** "AI Score · 88" / "AI 评分 · 88" on desktop cards; `compact` keeps only the number (phones). */
function ScoreLabel({ score, compact = false }) {
	const lang = useLang();
	const shown = shownScore(score);
	if (shown === null) return null;
	const value = Math.round(shown);
	const tier = TIERS.find((entry) => value >= entry.min);
	return /* @__PURE__ */ jsxs("span", {
		title: t(lang, `AI Score ${value}/100`, `AI 评分 ${value}/100`),
		"aria-label": t(lang, `AI Score ${value}`, `AI 评分 ${value} 分`),
		className: `inline-flex h-[20px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 ring-1 ring-inset ${tier.className}`,
		children: [!compact && /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("span", {
			className: "-translate-y-px text-[11px] font-medium leading-none opacity-80",
			children: t(lang, "AI Score", "AI 评分")
		}), /* @__PURE__ */ jsx("span", {
			className: "h-2.5 w-px bg-current opacity-25",
			"aria-hidden": "true"
		})] }), /* @__PURE__ */ jsx("span", {
			className: "mono translate-y-[0.5px] text-[12.5px] font-bold leading-none tabular-nums",
			children: value
		})]
	});
}
//#endregion
//#region apps/web/app/lib/format.ts
/**
* Formats a calendar date (YYYY-MM-DD) for the active language, adding the year when it differs from `now` (Beijing).
*/
function monthDay(date, now = Date.now(), lang = "en") {
	return monthDay$1(date, beijingDate(now), lang);
}
/** Short weekday label ("Sat" or "周六") for a calendar date (YYYY-MM-DD). */
function weekdayShort(date, lang = "en") {
	return beijingWeekdayShort(date, lang);
}
/** "Dec 6 10:51" / "12月6日 10:51" (Beijing), for lists that span days. */
function monthDayTime(iso, lang = "en") {
	return `${monthDay(beijingDate(iso), Date.now(), lang)} ${beijingTime(iso)}`;
}
function sourceInitial(name) {
	return (name.replace(/^[^\p{L}\p{N}]+/u, "")[0] ?? "A").toUpperCase();
}
//#endregion
//#region apps/web/app/components/ui/SourceAvatar.tsx
/** Round avatar for X accounts (or a source icon); a tinted initial when there is no image. */
function SourceAvatar({ name, iconUrl, avatarUrl, iconSrcSet, avatarSrcSet, size = 18 }) {
	const [failed, setFailed] = useState(false);
	const src = avatarUrl ?? iconUrl;
	if (src && !failed) return /* @__PURE__ */ jsx("img", {
		src,
		srcSet: avatarUrl ? avatarSrcSet : iconSrcSet,
		sizes: `${size}px`,
		decoding: "async",
		alt: "",
		width: size,
		height: size,
		loading: "lazy",
		onError: () => setFailed(true),
		className: "shrink-0 rounded-full bg-bg-sunk object-cover",
		style: {
			width: size,
			height: size
		}
	});
	let h = 0;
	for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
	return /* @__PURE__ */ jsx("span", {
		"aria-hidden": "true",
		className: "inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white",
		style: {
			width: size,
			height: size,
			fontSize: Math.max(9, Math.round(size * .5)),
			background: `oklch(0.6 0.07 ${h})`
		},
		children: sourceInitial(name)
	});
}
//#endregion
//#region apps/web/app/components/ui/modal.ts
const layers = [];
let pageOverflow = "";
function useModal({ open, panel, onClose, initialFocus, returnFocus, onKeyDown }) {
	const current = useRef({
		onClose,
		onKeyDown
	});
	current.current = {
		onClose,
		onKeyDown
	};
	useEffect(() => {
		if (!open || !panel.current) return;
		const element = panel.current;
		element.inert = false;
		const opener = returnFocus ? returnFocus.current : document.activeElement instanceof HTMLElement ? document.activeElement : null;
		const layer = {};
		if (!layers.length) {
			pageOverflow = document.documentElement.style.overflow;
			document.documentElement.style.overflow = "hidden";
		}
		layers.push(layer);
		if (!element.contains(document.activeElement)) (initialFocus?.current ?? element).focus({ preventScroll: true });
		const onKey = (event) => {
			if (layers.at(-1) !== layer) return;
			if (event.key === "Escape") {
				event.preventDefault();
				current.current.onClose();
			} else if (event.key === "Tab") {
				const focusable = [...element.querySelectorAll("a[href], button, input, select, textarea, [tabindex], [contenteditable=\"true\"]")].filter((node) => node.tabIndex >= 0 && !node.matches(":disabled") && !node.closest("[inert]") && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden");
				event.preventDefault();
				if (!focusable.length) return element.focus({ preventScroll: true });
				const at = focusable.indexOf(document.activeElement);
				focusable[event.shiftKey ? at <= 0 ? focusable.length - 1 : at - 1 : (at + 1) % focusable.length].focus();
			} else current.current.onKeyDown?.(event);
		};
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("keydown", onKey);
			element.inert = true;
			const wasTop = layers.at(-1) === layer;
			layers.splice(layers.indexOf(layer), 1);
			if (!layers.length) document.documentElement.style.overflow = pageOverflow;
			if (wasTop && opener?.isConnected) opener.focus({ preventScroll: true });
		};
	}, [
		open,
		panel,
		initialFocus,
		returnFocus
	]);
}
//#endregion
//#region apps/web/app/components/ui/Lightbox.tsx
/**
* Pictures shown full size over the page. While open, keyboard focus stays in the viewer (Tab moves
* between its buttons), the page behind does not scroll, Escape closes it and the arrow keys move
* between pictures; closing puts focus back where it was. On touch screens a picture follows the finger:
* sideways to the next or previous one, down to close; two fingers zoom as the browser does.
*/
function Lightbox({ images, index, onIndex, onClose }) {
	const lang = useLang();
	const open = index !== null && !!images[index];
	const dialog = useRef(null);
	const closeButton = useRef(null);
	const state = useRef({
		index,
		count: images.length,
		onIndex,
		onClose
	});
	state.current = {
		index,
		count: images.length,
		onIndex,
		onClose
	};
	useModal({
		open,
		panel: dialog,
		initialFocus: closeButton,
		onClose,
		onKeyDown: (e) => {
			if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
			const { index: at, count, onIndex: go } = state.current;
			if (at !== null && count > 1) go((at + (e.key === "ArrowRight" ? 1 : -1) + count) % count);
			e.preventDefault();
		}
	});
	const img = useRef(null);
	const drag = useRef(null);
	const suppressTap = useRef(false);
	const zoomed = () => (window.visualViewport?.scale ?? 1) > 1.01;
	const place = (dx, dy, animate) => {
		const el = img.current;
		const backdrop = dialog.current;
		if (!el || !backdrop) return;
		el.style.transition = animate ? "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)" : "none";
		el.style.transform = dx || dy ? `translate(${dx}px, ${dy}px)` : "";
		backdrop.style.backgroundColor = dy > 0 ? `rgba(0, 0, 0, ${Math.max(.3, .85 - dy / 600)})` : "";
	};
	const cancelDrag = () => {
		suppressTap.current = true;
		drag.current = null;
		place(0, 0, true);
	};
	const onTouchStart = (e) => {
		if (e.touches.length !== 1 || zoomed()) return cancelDrag();
		suppressTap.current = false;
		drag.current = e.target instanceof Element && e.target.closest("button") ? null : {
			x: e.touches[0].clientX,
			y: e.touches[0].clientY,
			dx: 0,
			dy: 0,
			axis: null,
			moved: false
		};
	};
	const onTouchMove = (e) => {
		if (e.touches.length !== 1 || zoomed()) return cancelDrag();
		const d = drag.current;
		if (!d) return;
		d.dx = e.touches[0].clientX - d.x;
		d.dy = e.touches[0].clientY - d.y;
		if (!d.axis && Math.hypot(d.dx, d.dy) > 8) d.axis = Math.abs(d.dx) > Math.abs(d.dy) ? "x" : "y";
		if (!d.axis) return;
		d.moved = true;
		if (d.axis === "x" && images.length > 1) place(d.dx, 0, false);
		else if (d.axis === "y") place(0, Math.max(0, d.dy), false);
	};
	const onTouchEnd = (e) => {
		if (e.touches.length || zoomed()) return cancelDrag();
		const d = drag.current;
		if (!d?.moved) return;
		suppressTap.current = true;
		drag.current = null;
		const { index: at, count, onIndex: go, onClose: close } = state.current;
		if (d.axis === "x" && count > 1 && at !== null && Math.abs(d.dx) > 60) {
			place(0, 0, false);
			go((at + (d.dx < 0 ? 1 : -1) + count) % count);
		} else if (d.axis === "y" && d.dy > 110) close();
		else place(0, 0, true);
	};
	const tappedAfterDrag = () => {
		const moved = suppressTap.current;
		suppressTap.current = false;
		drag.current = null;
		return moved;
	};
	const current = open ? images[index] : null;
	const many = images.length > 1;
	const nav = "absolute top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20";
	if (typeof document === "undefined") return null;
	return createPortal(/* @__PURE__ */ jsx(Presence, {
		show: open,
		enter: "anim-fade-in",
		exit: "anim-fade-out",
		duration: 160,
		children: /* @__PURE__ */ jsxs("div", {
			ref: dialog,
			role: "dialog",
			"aria-modal": "true",
			tabIndex: -1,
			"aria-label": many && index !== null ? t(lang, `Image ${index + 1} of ${images.length}`, `图片 ${index + 1} / ${images.length}`) : t(lang, "Image", "图片"),
			onClick: () => {
				if (!tappedAfterDrag()) onClose();
			},
			onTouchStart,
			onTouchMove,
			onTouchEnd,
			onTouchCancel: cancelDrag,
			className: "fixed inset-0 z-[80] grid cursor-zoom-out touch-pinch-zoom place-items-center bg-black/85 p-4 sm:p-10",
			children: [
				current && /* @__PURE__ */ jsx("img", {
					ref: img,
					src: current.src,
					decoding: "async",
					alt: current.alt ?? "",
					className: "lightbox-img anim-zoom-in min-h-0 min-w-0 max-h-[calc(100dvh-5rem)] max-w-full rounded-control object-contain shadow-2xl"
				}, current.src),
				/* @__PURE__ */ jsx("button", {
					ref: closeButton,
					type: "button",
					"aria-label": t(lang, "Close", "关闭"),
					onClick: (e) => {
						e.stopPropagation();
						onClose();
					},
					className: "absolute right-[max(16px,env(safe-area-inset-right))] top-[max(16px,env(safe-area-inset-top))] grid size-11 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20",
					children: /* @__PURE__ */ jsx(IconClose, { size: 18 })
				}),
				many && index !== null && /* @__PURE__ */ jsxs(Fragment, { children: [
					/* @__PURE__ */ jsx("button", {
						type: "button",
						"aria-label": t(lang, "Previous image", "上一张"),
						onClick: (e) => {
							e.stopPropagation();
							onIndex((index - 1 + images.length) % images.length);
						},
						className: `${nav} left-[max(12px,env(safe-area-inset-left))] sm:left-5`,
						children: /* @__PURE__ */ jsx(IconArrowLeft, { size: 18 })
					}),
					/* @__PURE__ */ jsx("button", {
						type: "button",
						"aria-label": t(lang, "Next image", "下一张"),
						onClick: (e) => {
							e.stopPropagation();
							onIndex((index + 1) % images.length);
						},
						className: `${nav} right-[max(12px,env(safe-area-inset-right))] sm:right-5`,
						children: /* @__PURE__ */ jsx(IconArrowRight, { size: 18 })
					}),
					/* @__PURE__ */ jsxs("span", {
						className: "num pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-black/40 px-2.5 py-0.5 text-[12px] text-white/85",
						children: [
							index + 1,
							" / ",
							images.length
						]
					})
				] })
			]
		})
	}), document.body);
}
//#endregion
//#region packages/contracts/src/site.ts
/** The image proxy's AVIF variant of a rendition: its mode with this suffix, under the rendition's own signature. */
const AVIF_MODE_SUFFIX = "-avif";
/** A proxied srcset's candidates as their AVIF variants, for a <picture> source ahead of the img's own. */
function avifCandidates(srcSet) {
	return srcSet.replace(/([?&]mode=[a-z0-9-]+)(?=&)/g, `$1${AVIF_MODE_SUFFIX}`);
}
//#endregion
//#region apps/web/app/components/ui/Picture.tsx
/**
* A proxied image whose responsive set is offered as AVIF first; browsers without AVIF load the img's own
* candidates. The picture lays out as if the img stood alone.
*/
function Picture({ srcSet, sizes, ...img }) {
	if (!srcSet) return /* @__PURE__ */ jsx("img", {
		sizes,
		...img
	});
	return /* @__PURE__ */ jsxs("picture", {
		className: "contents",
		children: [/* @__PURE__ */ jsx("source", {
			type: "image/avif",
			srcSet: avifCandidates(srcSet),
			sizes
		}), /* @__PURE__ */ jsx("img", {
			srcSet,
			sizes,
			...img
		})]
	});
}
//#endregion
//#region apps/web/app/features/feed/parts.tsx
/** The source's name, or, for X, avatar + display name + @handle. */
/** The text colour of a report: grey once this browser has opened it, so the unread ones stand out. */
const readTone = (read, unread) => read ? "text-ink-4" : unread;
function SourceLine({ item, className = "" }) {
	if (item.channel === "x" && item.x) return /* @__PURE__ */ jsxs("span", {
		className: `flex min-w-0 items-center gap-1.5 ${className}`,
		children: [
			/* @__PURE__ */ jsx(SourceAvatar, {
				name: item.x.authorName,
				avatarUrl: item.x.avatarUrl,
				avatarSrcSet: item.x.avatarSrcSet,
				size: 16
			}),
			/* @__PURE__ */ jsx("span", {
				className: "truncate text-ink-3",
				children: item.x.authorName
			}),
			/* @__PURE__ */ jsxs("span", {
				className: "hidden shrink-0 text-ink-4 min-[400px]:inline",
				children: ["@", item.x.handle]
			})
		]
	});
	return /* @__PURE__ */ jsx("span", {
		className: `min-w-0 truncate ${className}`,
		children: item.source.name
	});
}
/** Up to four media thumbnails, kept small in lists (the detail page shows them larger). Videos are stills. */
function MediaThumbs({ media, className = "" }) {
	const lang = useLang();
	const [index, setIndex] = useState(null);
	const images = media.filter((m) => m.kind === "image").map((m) => ({
		src: m.fullUrl ?? m.url,
		alt: m.alt
	}));
	const shown = media.slice(0, 4);
	if (shown.length === 0) return null;
	return /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("div", {
		className: `flex gap-1.5 overflow-hidden ${className}`,
		children: shown.map((m) => {
			const Wrapper = m.kind === "image" ? "button" : "span";
			return /* @__PURE__ */ jsxs(Wrapper, {
				...m.kind === "image" ? {
					type: "button",
					"data-media-zoom": "thumb",
					"aria-label": t(lang, `View image${m.alt ? `: ${m.alt}` : ""}`, `查看图片${m.alt ? `：${m.alt}` : ""}`),
					onClick: (e) => {
						e.preventDefault();
						e.stopPropagation();
						setIndex(images.findIndex((image) => image.src === (m.fullUrl ?? m.url)));
					}
				} : {},
				className: `relative ${m.kind === "image" ? "z-10 cursor-zoom-in" : ""} shrink-0 overflow-hidden rounded-control border border-line-soft bg-bg-sunk ${shown.length === 1 ? "max-w-[240px]" : "w-[112px]"}`,
				children: [/* @__PURE__ */ jsx(Picture, {
					src: m.poster ?? m.url,
					srcSet: m.srcSet,
					sizes: shown.length === 1 ? `${m.width && m.height ? Math.min(240, Math.ceil(112 * m.width / m.height)) : 240}px` : "112px",
					width: m.width ?? void 0,
					height: m.height ?? void 0,
					alt: m.alt ?? "",
					loading: "lazy",
					decoding: "async",
					className: `h-[112px] object-cover ${shown.length === 1 ? "w-auto max-w-[240px]" : "w-[112px]"}`
				}), m.kind === "video" && /* @__PURE__ */ jsx("span", {
					className: "absolute inset-0 grid place-items-center",
					"aria-hidden": "true",
					children: /* @__PURE__ */ jsx("span", {
						className: "grid size-8 place-items-center rounded-full bg-black/55 text-white",
						children: /* @__PURE__ */ jsx("svg", {
							width: "12",
							height: "12",
							viewBox: "0 0 24 24",
							fill: "currentColor",
							className: "ml-px",
							children: /* @__PURE__ */ jsx("path", { d: "M7 4.5v15a1 1 0 001.5.87l13-7.5a1 1 0 000-1.74l-13-7.5A1 1 0 007 4.5z" })
						})
					})
				})]
			}, m.url);
		})
	}), /* @__PURE__ */ jsx(Lightbox, {
		images,
		index,
		onIndex: setIndex,
		onClose: () => setIndex(null)
	})] });
}
/** Whether an item is in this browser's Saved list, a toggle, and a counter that bumps when added. */
function useStar(item) {
	const lang = useLang();
	const on = useIsStarred(item.id);
	const [pulse, setPulse] = useState(0);
	const toggle = () => {
		if (toggleStar({
			id: item.id,
			title: itemTitle(item, lang),
			summary: itemSummary(item, lang),
			sourceName: item.source.name,
			publishedAt: item.publishedAt,
			score: item.score,
			aiSelected: item.selected
		})) setPulse((p) => p + 1);
	};
	return {
		on,
		toggle,
		pulse
	};
}
/** Bookmark toggle kept in this browser (Saved): 26px, or sized by `className`. */
function StarButton({ item, className = "size-[26px]" }) {
	const lang = useLang();
	const { on, toggle, pulse } = useStar(item);
	const label = on ? t(lang, "Remove bookmark", "取消收藏") : t(lang, "Save", "收藏");
	return /* @__PURE__ */ jsx("button", {
		type: "button",
		"data-star-button": "",
		"aria-pressed": on,
		"aria-label": label,
		title: label,
		onClick: (e) => {
			e.preventDefault();
			e.stopPropagation();
			toggle();
		},
		className: `relative z-10 inline-flex shrink-0 items-center justify-center rounded-control transition-colors duration-150 ${on ? "text-accent" : "text-ink-4 hover:bg-bg-sunk hover:text-ink-2"} ${className}`,
		children: /* @__PURE__ */ jsx("span", {
			className: `flex ${pulse ? "anim-bump" : ""}`,
			children: /* @__PURE__ */ jsx(IconBookmark, {
				size: 16,
				filled: on
			})
		}, pulse)
	});
}
//#endregion
//#region apps/web/app/components/ui/Sheet.tsx
const CLOSE_DISTANCE = 110;
const CLOSE_VELOCITY = .6;
function Sheet({ open, onClose, title, children, label, centered = false }) {
	const lang = useLang();
	const titleId = useId();
	const panel = useRef(null);
	const body = useRef(null);
	const handle = useRef(null);
	const close = useRef(onClose);
	close.current = onClose;
	useModal({
		open,
		panel,
		onClose
	});
	useEffect(() => {
		if (!open) return;
		const el = panel.current;
		if (el) el.style.transform = "";
	}, [open]);
	useEffect(() => {
		if (!open) return;
		const el = panel.current;
		const content = body.current;
		const grip = handle.current;
		if (!el || !grip) return;
		let drag = null;
		const begin = (y) => {
			drag = {
				y0: y,
				y,
				t: performance.now(),
				v: 0
			};
			el.style.transition = "none";
		};
		const follow = (y) => {
			if (!drag) return;
			const now = performance.now();
			drag.v = (y - drag.y) / Math.max(1, now - drag.t);
			drag.y = y;
			drag.t = now;
			el.style.transform = `translateY(${Math.max(0, y - drag.y0)}px)`;
		};
		const release = (cancelled = false) => {
			if (!drag) return;
			const moved = drag.y - drag.y0;
			const fast = drag.v > CLOSE_VELOCITY && performance.now() - drag.t < 100;
			drag = null;
			el.style.transition = "transform 260ms cubic-bezier(0.22, 1, 0.36, 1)";
			if (!cancelled && (moved > CLOSE_DISTANCE || fast && moved > 12)) close.current();
			else el.style.transform = "";
		};
		const onGripUp = () => release();
		const cancel = () => release(true);
		const onGripDown = (e) => {
			if (!e.isPrimary) return cancel();
			if (e.pointerType === "mouse" && e.button !== 0) return;
			if (e.target instanceof Element && e.target.closest("button, a")) return;
			grip.setPointerCapture(e.pointerId);
			begin(e.clientY);
		};
		const onGripMove = (e) => follow(e.clientY);
		grip.addEventListener("pointerdown", onGripDown);
		grip.addEventListener("pointermove", onGripMove);
		grip.addEventListener("pointerup", onGripUp);
		grip.addEventListener("pointercancel", cancel);
		let touchY = null;
		const onTouchStart = (e) => {
			if (e.touches.length !== 1) return onTouchCancel();
			touchY = content && content.scrollTop <= 0 ? e.touches[0].clientY : null;
		};
		const onTouchMove = (e) => {
			if (e.touches.length !== 1) return onTouchCancel();
			if (touchY === null) return;
			const y = e.touches[0].clientY;
			if (!drag) {
				if (y - touchY < 6) {
					if (y < touchY) touchY = null;
					return;
				}
				begin(touchY);
			}
			e.preventDefault();
			follow(y);
		};
		const onTouchEnd = () => {
			touchY = null;
			release();
		};
		const onTouchCancel = () => {
			touchY = null;
			cancel();
		};
		content?.addEventListener("touchstart", onTouchStart, { passive: true });
		content?.addEventListener("touchmove", onTouchMove, { passive: false });
		content?.addEventListener("touchend", onTouchEnd);
		content?.addEventListener("touchcancel", onTouchCancel);
		return () => {
			grip.removeEventListener("pointerdown", onGripDown);
			grip.removeEventListener("pointermove", onGripMove);
			grip.removeEventListener("pointerup", onGripUp);
			grip.removeEventListener("pointercancel", cancel);
			content?.removeEventListener("touchstart", onTouchStart);
			content?.removeEventListener("touchmove", onTouchMove);
			content?.removeEventListener("touchend", onTouchEnd);
			content?.removeEventListener("touchcancel", onTouchCancel);
		};
	}, [open]);
	if (typeof document === "undefined") return null;
	return createPortal(/* @__PURE__ */ jsx(Presence, {
		show: open,
		enter: "anim-fade-in",
		exit: "anim-fade-out",
		duration: 220,
		children: /* @__PURE__ */ jsxs("div", {
			className: `fixed inset-0 z-[70] flex flex-col justify-end ${centered ? "sm:items-center sm:justify-center sm:p-6" : ""}`,
			children: [/* @__PURE__ */ jsx("button", {
				type: "button",
				"aria-label": t(lang, "Close", "关闭"),
				tabIndex: -1,
				onClick: onClose,
				className: "absolute inset-0 cursor-default bg-[rgba(8,14,15,0.42)]"
			}), /* @__PURE__ */ jsxs("div", {
				ref: panel,
				role: "dialog",
				"aria-modal": "true",
				"aria-labelledby": title ? titleId : void 0,
				"aria-label": title ? void 0 : label,
				tabIndex: -1,
				className: `sheet-panel anim-sheet-in relative mx-auto flex max-h-[88dvh] w-full max-w-[640px] flex-col rounded-t-sheet bg-surface shadow-[0_-12px_40px_rgba(0,0,0,0.16)] outline-none ${centered ? "sm:w-auto sm:min-w-[400px] sm:rounded-sheet sm:pb-2" : ""}`,
				children: [/* @__PURE__ */ jsxs("div", {
					ref: handle,
					className: "touch-none select-none",
					children: [/* @__PURE__ */ jsx("span", {
						"aria-hidden": "true",
						className: `mx-auto mt-[7px] block h-[5px] w-9 rounded-full bg-line-strong ${centered ? "sm:invisible" : ""}`
					}), title && /* @__PURE__ */ jsxs("div", {
						className: "flex min-h-12 items-center gap-3 pl-5 pr-2",
						children: [/* @__PURE__ */ jsx("h2", {
							id: titleId,
							className: "min-w-0 flex-1 text-[17px] font-bold leading-snug text-ink",
							children: title
						}), /* @__PURE__ */ jsx("button", {
							type: "button",
							"aria-label": t(lang, "Close", "关闭"),
							onClick: onClose,
							className: "grid size-11 shrink-0 place-items-center rounded-full text-ink-3",
							children: /* @__PURE__ */ jsx("span", {
								className: "grid size-[30px] place-items-center rounded-full bg-bg-sunk dark:bg-bg-muted",
								children: /* @__PURE__ */ jsx(IconClose, {
									size: 15,
									strokeWidth: 2
								})
							})
						})]
					})]
				}), /* @__PURE__ */ jsx("div", {
					ref: body,
					className: "min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(16px,env(safe-area-inset-bottom))]",
					children
				})]
			})]
		})
	}), document.body);
}
//#endregion
//#region apps/web/app/components/ui/ContentImage.tsx
/**
* Cap responsive width candidates to what this slot can actually render, keeping non-`w` descriptors
* and falling back to the narrowest `w` candidate if every candidate exceeds `maxWidth`.
*/
function capSrcSet(srcSet, maxWidth) {
	if (!srcSet || !maxWidth) return srcSet;
	const parts = srcSet.split(",").map((part) => part.trim()).filter(Boolean);
	if (!parts.length) return srcSet;
	const parsed = parts.map((part) => {
		const match = part.match(/\s(\d+)w$/);
		return {
			part,
			width: match ? Number(match[1]) : null
		};
	});
	const kept = parsed.filter((entry) => entry.width === null || entry.width <= maxWidth).map((entry) => entry.part);
	if (kept.length) return kept.join(", ");
	return parsed.reduce((best, entry) => (best.width ?? Infinity) <= (entry.width ?? Infinity) ? best : entry).part;
}
/** Content artwork, never an avatar or a decorative substitute for a missing picture. */
function ContentImage({ image, alt, sizes = "(min-width: 700px) 640px, calc(100vw - 32px)", priority = false, eager = false, maxWidth, linked = true, nativeRatio = false, className = "" }) {
	const lang = useLang();
	const [failed, setFailed] = useState(null);
	const [loaded, setLoaded] = useState(null);
	if (!image) return null;
	const width = image.width && image.width > 0 ? image.width : 640;
	const height = image.height && image.height > 0 ? image.height : 360;
	const description = image.alt?.trim() || alt;
	const broken = failed === image.url;
	const srcSet = capSrcSet(image.srcSet, maxWidth);
	const hasDims = Boolean(image.width && image.width > 0 && image.height && image.height > 0);
	const ratio = hasDims ? image.width / image.height : 16 / 9;
	const needsContain = !nativeRatio && hasDims && (image.type === "game-cover" ? ratio < 1.55 || ratio > 1.95 : ratio < 1.4 || ratio > 2.05);
	const picture = broken ? /* @__PURE__ */ jsx("span", {
		role: "status",
		className: "flex size-full items-center justify-center px-2 text-center text-[12px] text-ink-4",
		children: t(lang, "Image unavailable", "图片暂不可用")
	}) : /* @__PURE__ */ jsxs(Fragment, { children: [needsContain && /* @__PURE__ */ jsx("img", {
		src: image.url,
		alt: "",
		"aria-hidden": "true",
		loading: "lazy",
		decoding: "async",
		referrerPolicy: "no-referrer",
		className: "pointer-events-none absolute inset-0 size-full scale-110 object-cover opacity-40 blur-md"
	}), /* @__PURE__ */ jsx(Picture, {
		src: image.url,
		srcSet,
		sizes,
		width,
		height,
		alt: description,
		loading: priority || eager ? "eager" : "lazy",
		fetchPriority: priority ? "high" : "auto",
		decoding: "async",
		onLoad: () => setLoaded(image.url),
		onError: () => setFailed(image.url),
		className: needsContain ? "relative z-[1] size-full object-contain" : "size-full object-cover"
	})] });
	return /* @__PURE__ */ jsx("span", {
		"data-content-image": "",
		"data-image-status": broken ? "error" : loaded === image.url ? "loaded" : "pending",
		className: `relative block shrink-0 overflow-hidden rounded-control bg-bg-sunk ${className}`,
		style: { aspectRatio: nativeRatio ? `${width} / ${height}` : "16 / 9" },
		children: linked ? /* @__PURE__ */ jsx("a", {
			href: image.sourceUrl,
			target: "_blank",
			rel: "noopener noreferrer",
			"aria-label": t(lang, `Image source: ${description}`, `图片来源：${description}`),
			className: "relative z-10 block size-full",
			children: picture
		}) : picture
	});
}
//#endregion
//#region apps/web/app/lib/session-cache.ts
const MAX_MEMORY_ENTRIES = 20;
function sessionCache(prefix, maxAge) {
	const memory = /* @__PURE__ */ new Map();
	const dirty = /* @__PURE__ */ new Map();
	let timer;
	let listening = false;
	/** A stored entry still young enough to use; null when it is missing, unreadable or expired. */
	function stored(storedKey) {
		const value = readJson(storedKey, "session");
		return value && Number.isFinite(value.savedAt) && Date.now() - value.savedAt <= maxAge ? value : null;
	}
	function flush() {
		clearTimeout(timer);
		timer = void 0;
		for (const [key, value] of dirty) writeRaw(prefix + key, JSON.stringify(value), "session");
		dirty.clear();
	}
	function remember(key, value) {
		memory.delete(key);
		memory.set(key, value);
		if (memory.size > MAX_MEMORY_ENTRIES) memory.delete(memory.keys().next().value);
	}
	function peek(key) {
		const value = memory.get(key) ?? dirty.get(key);
		if (!value) return null;
		if (Date.now() - value.savedAt <= maxAge) return value;
		memory.delete(key);
		dirty.delete(key);
		writeRaw(prefix + key, null, "session");
		return null;
	}
	function read(key) {
		const hit = peek(key);
		if (hit) return hit;
		const value = stored(prefix + key);
		if (value) remember(key, value);
		else writeRaw(prefix + key, null, "session");
		return value;
	}
	function set(key, value) {
		remember(key, value);
		dirty.set(key, value);
		if (!listening) {
			listening = true;
			window.addEventListener("pagehide", flush);
			document.addEventListener("visibilitychange", () => {
				if (document.visibilityState === "hidden") flush();
			});
			for (const storedKey of storedKeys("session")) if (storedKey.startsWith(prefix) && !stored(storedKey)) writeRaw(storedKey, null, "session");
		}
		timer ??= setTimeout(flush, 50);
		if (document.visibilityState === "hidden") flush();
	}
	return {
		peek,
		read,
		set,
		flush
	};
}
/**
* True when this document was loaded by the reader's reload. A reload asks for the latest list (the
* home page has no "new items" prompt), so it never restores a saved list; back and forward do.
*/
function isReload() {
	return performance.getEntriesByType("navigation")[0]?.type === "reload";
}
//#endregion
//#region apps/web/app/lib/seo.ts
/**
* A list's address from the parameters it applied (unset ones left out): a page's own address (canonical,
* og:url), and the api list it reads. Tracking and unknown parameters (`?from=timeline`, `utm_*`) never
* become part of it. The page caches keep one copy across such parameters, so the address in that copy
* must not depend on them either.
*/
function listPath(path, params) {
	const sp = new URLSearchParams();
	for (const [k, v] of Object.entries(params)) if (v !== null && v !== void 0 && v !== "") sp.set(k, String(v));
	const qs = sp.toString();
	return qs ? `${path}?${qs}` : path;
}
/** Feed filters as list address parameters: the default channel and unset filters are left out. */
function filterParams(f) {
	return {
		channel: f.channel === "all" ? null : f.channel,
		category: f.category,
		tag: f.tag
	};
}
//#endregion
//#region apps/web/app/features/feed/ReadingGroup.tsx
const reportsUrl = (factId, filters) => listPath(`/api/site/groups/${encodeURIComponent(factId)}/reports`, filters ? filterParams(filters) : {});
const labelOf = (group, lang) => group.additionalSourceCount > 0 ? t(lang, `${group.additionalSourceCount} more ${group.additionalSourceCount === 1 ? "source" : "sources"}`, `另外 ${group.additionalSourceCount} 家也报道了`) : t(lang, `${group.reportCount} articles`, `${group.reportCount} 篇报道`);
const openGroups = sessionCache("gamesnews:open-groups:", 18e5);
/** Keeps what an open group shows for its history entry; `undefined` forgets a closed one. */
function remember(entry, key, reports) {
	const groups = openGroups.peek(entry)?.groups;
	if (reports === void 0 && !(groups && key in groups)) return;
	const next = { ...groups ?? openGroups.read(entry)?.groups };
	if (reports === void 0) delete next[key];
	else next[key] = reports;
	openGroups.set(entry, {
		savedAt: Date.now(),
		groups: next
	});
}
/**
* A fact's reports under the list's filters, read by `load`. Read `again` (on return), the rows shown stay
* until the new ones arrive, and a group with no reports left shows none.
*/
function useReports(url, saved = null) {
	const [state, setState] = useState({
		url,
		reports: saved,
		loading: false,
		error: false
	});
	const request = useRef(null);
	useEffect(() => () => request.current?.abort(), [url]);
	const current = state.url === url ? state : {
		url,
		reports: null,
		loading: false,
		error: false
	};
	const load = async (again = false) => {
		request.current?.abort();
		const controller = request.current = new AbortController();
		setState((s) => ({
			url,
			reports: s.url === url ? s.reports : null,
			loading: true,
			error: false
		}));
		try {
			const res = await fetch(url, { signal: controller.signal });
			if (!res.ok && !(again && res.status === 404)) throw new Error(String(res.status));
			const reports = res.ok ? (await res.json()).reports : [];
			if (!controller.signal.aborted) setState({
				url,
				reports,
				loading: false,
				error: false
			});
		} catch {
			if (!controller.signal.aborted) setState((s) => ({
				...s,
				loading: false,
				error: !s.reports
			}));
		}
	};
	const restore = (reports) => setState({
		url,
		reports,
		loading: false,
		error: false
	});
	return {
		...current,
		load,
		restore
	};
}
function Toggle({ open, onToggle, children }) {
	return /* @__PURE__ */ jsxs("button", {
		type: "button",
		"data-group-toggle": "",
		"aria-expanded": open,
		onClick: (e) => {
			e.preventDefault();
			e.stopPropagation();
			onToggle();
		},
		className: "relative z-10 inline-flex items-center gap-0.5 text-ink-4 transition-colors hover:text-accent text-[12.5px]",
		children: [children, /* @__PURE__ */ jsx(IconChevronDown, {
			size: 13,
			className: `transition-transform duration-200 ${open ? "rotate-180" : ""}`
		})]
	});
}
function Panel({ open, children }) {
	return /* @__PURE__ */ jsx(Collapse, {
		open,
		className: "relative z-10",
		children: /* @__PURE__ */ jsx("div", {
			className: "mt-2 rounded-control bg-well px-3 py-2",
			children
		})
	});
}
function LoadState({ loading, error, onRetry, empty }) {
	const lang = useLang();
	if (loading && empty) return /* @__PURE__ */ jsx("div", {
		className: "space-y-2 py-1",
		children: [0, 1].map((i) => /* @__PURE__ */ jsx("div", { className: "skeleton h-4" }, i))
	});
	if (error) return /* @__PURE__ */ jsx("button", {
		type: "button",
		onClick: onRetry,
		className: "min-h-11 py-1 text-[12.5px] text-hot lg:min-h-0",
		children: t(lang, "Failed to load. Tap to retry", "暂时无法加载，点此重试")
	});
	return null;
}
/** Related reports behind a toggle. */
function GroupSources({ group, filters, parentId }) {
	const lang = useLang();
	const entry = useLocation().key;
	const key = `${group.factId}|${parentId}`;
	const saved = openGroups.peek(entry)?.groups[key];
	const [open, setOpen] = useState(saved !== void 0);
	const reports = useReports(reportsUrl(group.factId, filters), saved);
	useEffect(() => {
		const inMemory = openGroups.peek(entry)?.groups[key];
		const restored = inMemory !== void 0 ? inMemory : isReload() ? void 0 : openGroups.read(entry)?.groups[key];
		if (restored === void 0) return;
		if (inMemory === void 0) {
			setOpen(true);
			reports.restore(restored);
		}
		reports.load(true);
	}, [entry, key]);
	useEffect(() => {
		remember(entry, key, open ? reports.reports : void 0);
	}, [
		entry,
		key,
		open,
		reports.reports
	]);
	const others = (reports.reports ?? []).filter((r) => r.id !== parentId);
	const read = useReadSet();
	return /* @__PURE__ */ jsxs("div", { children: [/* @__PURE__ */ jsx(Toggle, {
		open,
		onToggle: () => {
			setOpen(!open);
			if (!open && !reports.reports && !reports.loading) reports.load();
		},
		children: labelOf(group, lang)
	}), /* @__PURE__ */ jsxs(Panel, {
		open,
		children: [/* @__PURE__ */ jsx("ul", {
			className: "divide-y divide-line-soft",
			children: others.map((r) => {
				const titleText = itemTitle(r, lang);
				return /* @__PURE__ */ jsxs("li", {
					className: "flex items-center gap-2 py-1.5 text-[13px]",
					children: [
						/* @__PURE__ */ jsx(ContentImage, {
							image: r.image,
							alt: t(lang, `${titleText} illustration`, `${titleText}配图`),
							maxWidth: 336,
							sizes: "48px",
							className: "w-12 max-h-12"
						}),
						/* @__PURE__ */ jsx("span", {
							className: "w-[108px] shrink-0 truncate text-ink-4",
							children: r.source.name
						}),
						/* @__PURE__ */ jsx(CnSourceBadge, { sourceLanguage: r.sourceLanguage }),
						/* @__PURE__ */ jsx(Link, {
							to: `/items/${r.id}`,
							className: `min-w-0 flex-1 truncate hover:text-accent ${readTone(read.has(r.id), "text-ink-2")}`,
							children: titleText
						}),
						/* @__PURE__ */ jsx("a", {
							href: r.originalUrl,
							target: "_blank",
							rel: "noopener noreferrer",
							"aria-label": t(lang, "Open original article", "打开原文"),
							className: "shrink-0 text-ink-4 hover:text-accent",
							children: /* @__PURE__ */ jsx(IconArrowUpRight, { size: 13 })
						})
					]
				}, r.id);
			})
		}), /* @__PURE__ */ jsx(LoadState, {
			loading: reports.loading,
			error: reports.error,
			empty: others.length === 0,
			onRetry: () => reports.load()
		})]
	})] });
}
/** Phones: the same duplicate reports as the desktop expansion. */
function GroupButton({ group, filters, parentId }) {
	const lang = useLang();
	const [open, setOpen] = useState(false);
	const [mounted, setMounted] = useState(false);
	return /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsxs("button", {
		type: "button",
		"data-group-toggle": "",
		onClick: (e) => {
			e.preventDefault();
			e.stopPropagation();
			setMounted(true);
			setOpen(true);
		},
		"aria-expanded": open,
		"aria-haspopup": "dialog",
		className: "relative z-10 mt-2 flex min-h-11 w-full items-center justify-between rounded-tile bg-well px-3 py-2 text-left text-[12.5px] text-ink-4 transition-colors active:bg-bg-muted lg:hidden",
		children: [labelOf(group, lang), /* @__PURE__ */ jsx(IconChevronRight, { size: 14 })]
	}), mounted && /* @__PURE__ */ jsx(GroupSheet, {
		open,
		onClose: () => setOpen(false),
		group,
		filters,
		parentId
	})] });
}
function GroupSheet({ open, onClose, group, filters, parentId }) {
	const lang = useLang();
	const reports = useReports(reportsUrl(group.factId, filters));
	useEffect(() => {
		if (open && !reports.reports && !reports.loading && !reports.error) reports.load();
	}, [open]);
	const others = (reports.reports ?? []).filter((r) => r.id !== parentId);
	const read = useReadSet();
	return /* @__PURE__ */ jsx(Sheet, {
		open,
		onClose,
		title: t(lang, "Other coverage", "这件事的其他报道"),
		children: /* @__PURE__ */ jsxs("div", {
			className: "px-5",
			children: [/* @__PURE__ */ jsx("ul", {
				className: "divide-y divide-line-soft",
				children: others.map((r) => {
					const titleText = itemTitle(r, lang);
					return /* @__PURE__ */ jsxs("li", {
						className: "flex items-start gap-2 py-3",
						children: [
							/* @__PURE__ */ jsx(ContentImage, {
								image: r.image,
								alt: t(lang, `${titleText} illustration`, `${titleText}配图`),
								maxWidth: 336,
								sizes: "64px",
								className: "mt-1 w-16 max-h-16"
							}),
							/* @__PURE__ */ jsxs(Link, {
								to: `/items/${r.id}`,
								className: "min-w-0 flex-1 active:opacity-60",
								children: [/* @__PURE__ */ jsxs("span", {
									className: "flex flex-wrap items-center gap-1.5 text-[12.5px] text-ink-4",
									children: [
										/* @__PURE__ */ jsx("span", { children: r.source.name }),
										/* @__PURE__ */ jsx(CnSourceBadge, { sourceLanguage: r.sourceLanguage }),
										/* @__PURE__ */ jsx("span", { children: "·" }),
										/* @__PURE__ */ jsx("span", {
											className: "num",
											children: monthDayTime(r.timelineAt, lang)
										})
									]
								}), /* @__PURE__ */ jsx("span", {
									className: `mt-0.5 line-clamp-2 text-[15px] leading-[1.5] ${readTone(read.has(r.id), "text-ink-2")}`,
									children: titleText
								})]
							}),
							/* @__PURE__ */ jsx("a", {
								href: r.originalUrl,
								target: "_blank",
								rel: "noopener noreferrer",
								"aria-label": t(lang, "Open original article", "打开原文"),
								className: "-mr-2 grid size-11 shrink-0 place-items-center rounded-full text-ink-4 active:bg-bg-sunk",
								children: /* @__PURE__ */ jsx(IconArrowUpRight, { size: 16 })
							})
						]
					}, r.id);
				})
			}), /* @__PURE__ */ jsx("div", {
				className: "py-2",
				children: /* @__PURE__ */ jsx(LoadState, {
					loading: reports.loading,
					error: reports.error,
					empty: others.length === 0,
					onRetry: () => reports.load()
				})
			})]
		})
	});
}
//#endregion
//#region apps/web/app/features/item/QuotedPost.tsx
function Author({ quoted }) {
	const lang = useLang();
	return /* @__PURE__ */ jsxs(Fragment, { children: [
		/* @__PURE__ */ jsx("span", {
			className: "text-ink-4",
			children: t(lang, "Quoted", "引用")
		}),
		/* @__PURE__ */ jsx("span", {
			className: "font-semibold text-ink-2",
			children: quoted.authorName || `@${quoted.handle}`
		}),
		quoted.authorName && quoted.handle && /* @__PURE__ */ jsxs("span", {
			className: "text-ink-4",
			children: ["@", quoted.handle]
		})
	] });
}
/** Feed card: who is quoted and the start of what they said. */
function QuotedLine({ quoted }) {
	const text = useLang() === "zh" ? quoted.translation ?? quoted.text : quoted.text;
	return /* @__PURE__ */ jsxs("div", {
		className: "mt-2.5 rounded-tile border border-line-soft px-3 py-2 text-[13px] leading-[1.6]",
		children: [/* @__PURE__ */ jsx("div", {
			className: "flex flex-wrap items-baseline gap-x-1.5",
			children: /* @__PURE__ */ jsx(Author, { quoted })
		}), /* @__PURE__ */ jsx("p", {
			className: "mt-0.5 line-clamp-2 text-ink-3",
			children: shortAddresses(text)
		})]
	});
}
//#endregion
//#region apps/web/app/features/item/preview.ts
const previews = /* @__PURE__ */ new Map();
const MAX_PREVIEWS = 40;
function rememberPreview(item) {
	previews.delete(item.id);
	previews.set(item.id, item);
	if (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value);
}
//#endregion
//#region apps/web/app/features/feed/FeedItem.tsx
const FeedItem = memo(function FeedItem({ item, group, filters, read = false, onOpen, showTags = false, at, imagePriority }) {
	const lang = useLang();
	const isX = item.channel === "x" && !!item.x;
	const open = () => {
		rememberPreview(item);
		onOpen?.(item.id);
	};
	const showSources = !!group && (group.additionalSourceCount > 0 || group.reportCount > 1);
	const tags = showTags ? item.tags.filter((tag, index) => !(index === 0 && isRedundantCardTag(item.category, tag, lang))).slice(0, 3) : [];
	const titleText = itemTitle(item, lang);
	const summaryText = itemSummary(item, lang);
	const reasonText = itemReason(item, lang);
	const sameTitle = item.sameEvent ? pickLocalized(lang, item.sameEvent.titleEn, item.sameEvent.title) ?? item.sameEvent.title : null;
	return /* @__PURE__ */ jsxs("article", {
		className: "relative min-w-0 lg:card lg:card-hover lg:px-[18px] lg:pb-[14px] lg:pt-[15px]",
		"data-item-id": item.id,
		children: [
			/* @__PURE__ */ jsxs("header", {
				className: "flex min-h-[22px] items-center gap-1.5 text-[12.5px] leading-[18px] text-ink-4 lg:min-h-[18px] lg:gap-2",
				children: [
					/* @__PURE__ */ jsx(SourceLine, {
						item,
						className: "text-ink-4"
					}),
					/* @__PURE__ */ jsx(CnSourceBadge, { sourceLanguage: item.sourceLanguage }),
					at && /* @__PURE__ */ jsxs("time", {
						dateTime: at,
						className: "mono shrink-0 text-[12px] lg:hidden",
						children: ["· ", beijingTime(at)]
					}),
					item.selected && /* @__PURE__ */ jsx("span", {
						className: "hidden lg:inline-flex",
						children: item.sameEvent ? /* @__PURE__ */ jsx(SameEventBadge, {}) : /* @__PURE__ */ jsx(SelectedBadge, {})
					}),
					/* @__PURE__ */ jsxs("span", {
						className: "ml-auto flex shrink-0 items-center gap-1 pl-2 lg:gap-1.5",
						children: [
							/* @__PURE__ */ jsx("span", {
								className: "hidden lg:inline-flex",
								children: /* @__PURE__ */ jsx(ScoreLabel, { score: item.score })
							}),
							/* @__PURE__ */ jsx("span", {
								className: "lg:hidden",
								children: /* @__PURE__ */ jsx(ScoreLabel, {
									score: item.score,
									compact: true
								})
							}),
							/* @__PURE__ */ jsx("span", {
								className: "-my-[11px] -mr-3 inline-flex lg:-my-1 lg:mr-0",
								children: /* @__PURE__ */ jsx(StarButton, {
									item,
									className: "size-11 lg:size-[26px]"
								})
							})
						]
					})
				]
			}),
			isX ? summaryText ? /* @__PURE__ */ jsx("p", {
				className: `mt-1.5 whitespace-pre-line text-[15px] leading-[1.75] line-clamp-5 lg:mt-2 lg:line-clamp-4 ${readTone(read, "text-ink")}`,
				children: /* @__PURE__ */ jsx(IntentLink, {
					to: `/items/${item.id}`,
					onClick: open,
					className: "after:absolute after:inset-0 after:content-['']",
					children: shortAddresses(summaryText)
				})
			}) : /* @__PURE__ */ jsx(IntentLink, {
				to: `/items/${item.id}`,
				onClick: open,
				"aria-label": t(lang, `View post by ${item.x.authorName}`, `查看 ${item.x.authorName} 的帖子`),
				className: "absolute inset-0"
			}) : /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("h3", {
				className: `mt-1.5 line-clamp-2 text-[17px] font-[650] leading-[1.5] lg:mt-2 lg:line-clamp-none lg:leading-[1.55] ${readTone(read, "text-ink")}`,
				children: /* @__PURE__ */ jsx(IntentLink, {
					to: `/items/${item.id}`,
					onClick: open,
					className: "after:absolute after:inset-0 after:content-['']",
					children: titleText
				})
			}), summaryText && /* @__PURE__ */ jsx("p", {
				className: "mt-1 line-clamp-2 text-[14.5px] leading-[1.7] text-ink-3 lg:mt-2 lg:line-clamp-3 lg:text-[15px] lg:leading-[1.75]",
				children: shortAddresses(summaryText)
			})] }),
			!isX && /* @__PURE__ */ jsx(ContentImage, {
				image: item.image,
				alt: t(lang, `${titleText} illustration`, `${titleText}配图`),
				priority: imagePriority === "high",
				eager: imagePriority === "eager",
				maxWidth: 720,
				sizes: "(min-width: 700px) 240px, 160px",
				className: "mt-2.5 w-40 lg:w-60"
			}),
			isX && item.x.media.length > 0 && /* @__PURE__ */ jsx(MediaThumbs, {
				media: item.x.media,
				className: "mt-2.5"
			}),
			isX && item.x.quoted?.text && /* @__PURE__ */ jsx(QuotedLine, { quoted: item.x.quoted }),
			(tags.length > 0 || showTags && item.category) && /* @__PURE__ */ jsxs("div", {
				className: "relative z-10 mt-2 hidden flex-wrap gap-x-2.5 gap-y-1 text-[12px] text-ink-4 lg:flex",
				children: [showTags && item.category && /* @__PURE__ */ jsx(Link, {
					to: `/all?category=${item.category}`,
					className: "hover:text-accent",
					children: categoryLabel(item.category, lang)
				}), tags.map((tag) => /* @__PURE__ */ jsxs(Link, {
					to: `/all?tag=${encodeURIComponent(tag)}`,
					className: "hover:text-accent",
					children: ["#", localizeTag(tag, lang)]
				}, tag))]
			}),
			item.sameEvent && /* @__PURE__ */ jsxs("p", {
				className: "relative z-10 mt-2 line-clamp-1 text-[12.5px] text-ink-4",
				children: [t(lang, "Same event featured in ", "同一件事，精选收录的是"), /* @__PURE__ */ jsx(Link, {
					to: `/items/${item.sameEvent.id}`,
					className: "text-ink-3 transition-colors hover:text-accent",
					children: lang === "zh" ? `《${sameTitle}》` : sameTitle
				})]
			}),
			group && showSources && /* @__PURE__ */ jsx("div", {
				className: "mt-2 hidden lg:block",
				children: /* @__PURE__ */ jsx(GroupSources, {
					group,
					filters,
					parentId: item.id
				})
			}),
			reasonText && /* @__PURE__ */ jsx("div", {
				className: "mt-1 lg:mt-3 lg:border-t lg:border-line-soft lg:pt-3",
				children: /* @__PURE__ */ jsxs("p", {
					className: "line-clamp-1 text-[13px] leading-[1.65] text-note lg:line-clamp-none lg:leading-[1.75]",
					children: [`${itemCopy(lang).reasonLabel}${t(lang, ": ", "：")}`, reasonText]
				})
			}),
			group && showSources && /* @__PURE__ */ jsx(GroupButton, {
				group,
				filters,
				parentId: item.id
			})
		]
	});
});
//#endregion
//#region apps/web/app/features/feed/Timeline.tsx
/**
* Sticky day header under the phone bar: a quiet row on desktop, a grey full-width bar on phones. `aside`
* ends the row; on phones it sits beside the count unless `asideOnPhone` is false (a control: there the
* whole bar is the fold button).
*/
function DayHeader({ day, today, count, collapsed, onToggle, aside, asideOnPhone = true }) {
	const lang = useLang();
	const date = monthDay$1(day, today, lang);
	const weekday = beijingWeekday(day, lang);
	const short = weekdayShort(day, lang);
	const countNode = count !== null && (lang === "en" ? /* @__PURE__ */ jsxs("span", { children: [
		/* @__PURE__ */ jsx("span", {
			className: "num",
			children: count
		}),
		" ",
		count === 1 ? "item" : "items"
	] }) : /* @__PURE__ */ jsxs("span", { children: [/* @__PURE__ */ jsx("span", {
		className: "num",
		children: count
	}), " 条"] }));
	const phoneInner = /* @__PURE__ */ jsxs(Fragment, { children: [
		/* @__PURE__ */ jsx("span", {
			className: "text-[14px] font-bold text-ink",
			children: day === today ? t(lang, "Today", "今天") : date
		}),
		day === today && /* @__PURE__ */ jsx("span", {
			className: "text-[12.5px] text-ink-4",
			children: date
		}),
		/* @__PURE__ */ jsx("span", {
			className: "text-[12.5px] text-ink-4",
			children: short
		}),
		/* @__PURE__ */ jsxs("span", {
			className: "ml-auto flex items-center gap-1 text-[12.5px] text-ink-4",
			children: [countNode, onToggle && /* @__PURE__ */ jsx(IconChevronDown, {
				size: 15,
				className: `transition-transform duration-200 ${collapsed ? "-rotate-90" : ""}`
			})]
		})
	] });
	const phoneAside = asideOnPhone && aside ? /* @__PURE__ */ jsx("div", {
		className: "shrink-0 pl-1",
		children: aside
	}) : null;
	return /* @__PURE__ */ jsxs("div", {
		className: "bleed sticky top-[var(--bar-h)] z-20 bg-daybar lg:mx-0 lg:bg-bg lg:px-0",
		children: [onToggle ? /* @__PURE__ */ jsxs("div", {
			className: "flex h-11 w-full items-center gap-2 lg:hidden",
			children: [/* @__PURE__ */ jsx("button", {
				type: "button",
				onClick: onToggle,
				"aria-expanded": !collapsed,
				"aria-label": t(lang, `${collapsed ? "Expand" : "Collapse"} ${date}`, `${collapsed ? "展开" : "收起"}${date}`),
				className: "flex h-11 min-w-0 flex-1 items-center gap-2 text-left",
				children: phoneInner
			}), phoneAside]
		}) : /* @__PURE__ */ jsxs("div", {
			className: "flex h-9 items-center gap-2 lg:hidden",
			children: [/* @__PURE__ */ jsx("div", {
				className: "flex min-w-0 flex-1 items-center gap-2",
				children: phoneInner
			}), phoneAside]
		}), /* @__PURE__ */ jsxs("div", {
			className: "hidden h-11 items-center gap-3 lg:flex",
			children: [
				onToggle ? /* @__PURE__ */ jsx("button", {
					type: "button",
					onClick: onToggle,
					"aria-expanded": !collapsed,
					className: "whitespace-nowrap text-left text-[18px] font-semibold leading-6 text-ink",
					children: date
				}) : /* @__PURE__ */ jsx("time", {
					dateTime: day,
					className: "whitespace-nowrap text-[18px] font-semibold leading-6 text-ink",
					children: date
				}),
				onToggle ? /* @__PURE__ */ jsx("button", {
					type: "button",
					onClick: onToggle,
					"aria-expanded": !collapsed,
					"aria-label": t(lang, `${collapsed ? "Expand" : "Collapse"} ${date}`, collapsed ? `展开${date}` : `收起${date}`),
					className: "grid size-6 place-items-center justify-self-center rounded-full text-ink-4 transition-colors hover:bg-bg-sunk hover:text-ink",
					children: /* @__PURE__ */ jsx(IconChevronDown, {
						size: 14,
						className: `transition-transform duration-200 ${collapsed ? "-rotate-90" : ""}`
					})
				}) : null,
				/* @__PURE__ */ jsxs("span", {
					className: "text-[13px] text-ink-4",
					children: [weekday, countNode && /* @__PURE__ */ jsxs(Fragment, { children: [" · ", countNode] })]
				}),
				aside && /* @__PURE__ */ jsx("span", {
					className: "ml-auto text-[12px] text-ink-4",
					children: aside
				})
			]
		})]
	});
}
/**
* One dated slot: the time, the rail (desktop) and the item. As on the original timeline, the rail is a
* 1px line from this node's centre to the next one's, so the day reads as one continuous thread.
*/
function TimelineSlot({ at, children, fresh = false, delay = 0, dataKey }) {
	return /* @__PURE__ */ jsx("li", {
		"data-card-key": dataKey,
		className: `group/slot bleed touch:has-[a:active]:bg-bg-sunk/70 lg:mx-0 lg:px-0 lg:touch:has-[a:active]:bg-transparent ${fresh ? "animate-fade-up" : ""}`,
		style: fresh ? { animationDelay: `${delay}ms` } : void 0,
		children: /* @__PURE__ */ jsxs("div", {
			className: "grid grid-cols-[minmax(0,1fr)] border-b border-line-soft py-3.5 group-last/slot:border-b-0 lg:grid-cols-[64px_22px_minmax(0,1fr)] lg:border-b-0 lg:py-0 lg:pb-3 lg:group-last/slot:pb-0",
			children: [
				/* @__PURE__ */ jsx("time", {
					dateTime: at,
					className: "mono hidden text-ink-3 lg:block lg:pt-[17px] lg:text-[12.5px] lg:font-semibold lg:leading-6",
					children: beijingTime(at)
				}),
				/* @__PURE__ */ jsxs("span", {
					"aria-hidden": "true",
					className: "relative hidden lg:block",
					children: [/* @__PURE__ */ jsx("span", { className: "absolute -bottom-[41px] left-[10.5px] top-[29px] w-px bg-line-strong group-last/slot:hidden" }), /* @__PURE__ */ jsx("span", { className: "absolute left-[7.5px] top-[25.5px] size-[7px] rounded-full bg-accent shadow-[0_0_0_4px_var(--bg)] transition-transform duration-300 group-hover/slot:scale-[1.15]" })]
				}),
				children
			]
		})
	});
}
//#endregion
//#region deploy/pages/timeline-renderer.tsx
function renderTimelineSlot(card, filters, imagePriority, lang = "en") {
	return renderToStaticMarkup(/* @__PURE__ */ jsx(LanguageProvider, {
		initialLang: lang,
		children: /* @__PURE__ */ jsx(MemoryRouter, { children: /* @__PURE__ */ jsx(TimelineSlot, {
			dataKey: card.key,
			at: card.anchorAt,
			children: /* @__PURE__ */ jsx(FeedItem, {
				item: card.item,
				group: card.group,
				filters,
				showTags: true,
				at: card.anchorAt,
				imagePriority
			})
		}) })
	}));
}
function renderTimelineSection(day, today, count, first, lang = "en") {
	return renderToStaticMarkup(/* @__PURE__ */ jsx(LanguageProvider, {
		initialLang: lang,
		children: /* @__PURE__ */ jsxs("section", {
			"aria-label": day,
			className: "lg:mb-1",
			children: [/* @__PURE__ */ jsx(DayHeader, {
				day,
				today,
				count,
				collapsed: false,
				onToggle: () => {},
				asideOnPhone: first,
				aside: first ? /* @__PURE__ */ jsx(ToggleChip, {
					on: false,
					onToggle: () => {},
					children: lang === "zh" ? "只看未读" : "Unread only"
				}) : void 0
			}), /* @__PURE__ */ jsx("div", {
				className: "grid grid-cols-[minmax(0,1fr)]",
				style: { "--anim-ms": "240ms" },
				children: /* @__PURE__ */ jsx("div", {
					className: "min-h-0 overflow-x-visible overflow-y-clip",
					children: /* @__PURE__ */ jsx("ol", { className: "lg:pt-1" })
				})
			})]
		})
	}));
}
//#endregion
export { renderTimelineSection, renderTimelineSlot };
