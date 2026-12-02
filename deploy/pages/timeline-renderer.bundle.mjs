import { renderToStaticMarkup } from "react-dom/server";
import { Link, MemoryRouter, PrefetchPageLinks, UNSAFE_DataRouterContext, UNSAFE_FrameworkContext, useHref, useLocation } from "react-router";
import { cloneElement, memo, useContext, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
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
		key: "game-releases",
		tagColor: "indigo",
		label: "新作",
		feedLabel: "新作与发售",
		section: "新作与发售",
		guide: "新游戏的正式公布、发售日期、公开试玩、发售、抢先体验或首次登陆重要平台。同一游戏的临时试玩与正式发售是不同阶段；游戏官方公布的最低/推荐 PC 配置要求或掌机兼容认证也按正文所处阶段归入新作或更新，不归游戏硬件；新作发售附带首发折扣时保留新作分类并加“优惠”标签。旧作新增内容归更新。"
	},
	{
		key: "game-updates",
		tagColor: "turquoise",
		label: "更新",
		feedLabel: "更新与 DLC",
		section: "更新与 DLC",
		guide: "已有游戏的扩展包、赛季、模式、大型补丁、跨平台联机、性能与无障碍改进、配合更新开启的免费周末/试玩或附带折扣、已有游戏新增掌机兼容认证与画质档位，以及游戏服务的重大变更。"
	},
	{
		key: "game-offers",
		tagColor: "blue",
		label: "优惠与订阅",
		feedLabel: "优惠与订阅",
		section: "优惠与订阅",
		guide: "专门报道游戏折扣促销、条件优惠（买二送一、满减、游戏捆绑包）、数字商店大促、限时免费领取/免费游戏、Game Pass/PS Plus/Switch Online 等游戏订阅阵容增减，以及黑五/网一等零售商临时硬件优惠。附带于新作发售或版本更新的折扣/免费周末保留新作或更新分类并加“优惠”标签；非优惠类的设备新品、硬件实测、官方定价调价、系统固件与驱动归游戏硬件；订阅涨价或商店规则变更归行业。"
	},
	{
		key: "platform-offers",
		tagColor: "violet",
		label: "游戏硬件",
		feedLabel: "游戏硬件",
		section: "游戏硬件",
		guide: "仅限游戏主机、掌机、VR 头显及 PC 游戏硬件与外设（显卡、CPU、主板、内存、硬盘、电源、机箱、散热、风扇、显示器、笔记本、整机、键盘、鼠标、音响耳机、手柄等）的设备新品发布、硬件评测/实测、官方定价/官方调价、系统固件、驱动与游戏图形技术更新。单作 PC 配置要求、Steam Deck Verified 等兼容认证、单款游戏免费周末/试玩/打折促销、条件优惠、订阅阵容及零售商临时硬件优惠不归此类。"
	},
	{
		key: "industry",
		tagColor: "orange",
		label: "行业",
		feedLabel: "行业动态",
		section: "行业动态",
		guide: "已发生的工作室裁员/重组/并购/破产与高管人事变动、公司财报与销量/在线数据、诉讼/监管与商店/订阅平台规则变更、行业展会发布会与游戏奖项、重大电竞赛事，以及游戏引擎、开发工具与底层技术动态。设备新品、硬件实测、官方定价与驱动固件归游戏硬件，具体新作公布与设定情报归新作，周边玩偶、模型、衍生动画与主播花边不收。"
	},
	{
		key: "tip",
		tagColor: "green",
		label: "攻略",
		section: "攻略与评测",
		guide: "有清楚前提和可复现方法的玩法、性能或无障碍指南，重点是解决具体问题。例行攻略、兑换码和刷榜合集不收。",
		commentary: true
	},
	{
		key: "opinion",
		tagColor: "purple",
		label: "评测与分析",
		section: "攻略与评测",
		guide: "提供实测信息的独立评测、有事实支持的行业分析和访谈。只写个人反应、预测或复述公告的文章不收。",
		commentary: true
	}
];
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
[
	{
		key: "releases",
		label: "新作发售",
		title: "新作与发售",
		blurb: "新作公布、定档、开启试玩、抢先体验与正式发售。",
		categories: ["game-releases"]
	},
	{
		key: "updates",
		label: "版本更新",
		title: "版本更新与 DLC",
		blurb: "已有游戏的新赛季、资料片、大型补丁与服务重大变更。",
		categories: ["game-updates"]
	},
	{
		key: "offers",
		label: "优惠与订阅",
		title: "优惠与订阅",
		blurb: "游戏折扣促销、买二送一与捆绑包条件优惠、数字商店大促、限时免费领取及 Game Pass / PS Plus 等订阅阵容动态。",
		categories: ["game-offers"]
	},
	{
		key: "platform",
		label: "游戏硬件",
		title: "游戏硬件",
		blurb: "PC 硬件与外设（显卡、CPU、主板、内存、硬盘、电源、机箱、散热、风扇、显示器、笔记本、整机、键鼠、音响耳机、手柄等）、主机、掌机、VR 头显及系统驱动更新。",
		categories: ["platform-offers"]
	},
	{
		key: "industry",
		label: "行业与赛事",
		title: "行业动态与赛事",
		blurb: "厂商与人事、财报销量、政策法务与商店规则、展会奖项、电竞赛事及游戏开发技术。",
		categories: ["industry"]
	},
	{
		key: "reviews",
		label: "评测与深度",
		title: "评测、分析与指南",
		blurb: "独立评测、技术性能实测、深度分析、行业访谈与实用攻略。",
		categories: ["opinion", "tip"]
	}
].map((s) => s.key);
//#endregion
//#region industry/platforms.ts
const PLATFORM_GROUPS = [
	{
		key: "pc",
		label: "PC",
		blurb: "PC 游戏与各数字商店",
		platforms: [
			{
				key: "steam",
				label: "Steam",
				tags: ["Steam"],
				title: "Steam|蒸汽平台",
				hosts: [
					"store.steampowered.com",
					"steamcommunity.com",
					"steampowered.com"
				]
			},
			{
				key: "epic",
				label: "Epic",
				tags: ["Epic Games"],
				title: "Epic(?: Games)?(?: Store)?|堡垒之夜|虚幻引擎",
				hosts: ["epicgames.com", "store.epicgames.com"]
			},
			{
				key: "ubisoft",
				label: "Ubisoft",
				tags: ["育碧"],
				title: "育碧|Ubisoft|刺客信条",
				hosts: ["ubisoft.com"]
			},
			{
				key: "gog",
				label: "GOG",
				tags: ["GOG"],
				title: "GOG",
				hosts: ["gog.com"]
			},
			{
				key: "ea-app",
				label: "EA App",
				tags: ["EA"],
				title: "EA App|Origin|艺电|Electronic Arts",
				hosts: ["ea.com", "origin.com"]
			},
			{
				key: "battlenet",
				label: "Battle.net",
				tags: ["暴雪"],
				title: "战网|Battle\\.net|暴雪",
				hosts: ["battle.net", "blizzard.com"]
			},
			{
				key: "pc-other",
				label: "其他 PC",
				tags: ["PC"],
				title: "(?<![A-Za-z])PC(?![A-Za-z])|电脑|单机|端游",
				hosts: []
			}
		]
	},
	{
		key: "console",
		label: "主机",
		blurb: "PlayStation 与 Xbox",
		platforms: [
			{
				key: "playstation",
				label: "PlayStation",
				tags: ["PlayStation"],
				title: "PlayStation|PS5|PS4|索尼互动娱乐",
				hosts: ["playstation.com", "blog.playstation.com"]
			},
			{
				key: "xbox",
				label: "Xbox",
				tags: ["Xbox"],
				title: "Xbox|微软游戏",
				hosts: ["xbox.com", "news.xbox.com"]
			},
			{
				key: "console-other",
				label: "其他主机",
				tags: ["主机"],
				title: "主机|console",
				hosts: []
			}
		]
	},
	{
		key: "mobile",
		label: "手游",
		blurb: "Google Play 与 App Store",
		platforms: [
			{
				key: "google-play",
				label: "Google Play",
				tags: ["Google Play"],
				title: "Google Play|谷歌商店|安卓|Android",
				hosts: ["play.google.com"]
			},
			{
				key: "apple-store",
				label: "App Store",
				tags: ["Apple Store", "App Store"],
				title: "Apple Store|App Store|Apple Arcade|苹果商店|(?<![A-Za-z])iOS(?![A-Za-z])|iPhone",
				hosts: ["apps.apple.com", "itunes.apple.com"]
			},
			{
				key: "mobile-other",
				label: "其他手游",
				tags: ["手游"],
				title: "手游|手机游戏|移动端",
				hosts: []
			}
		]
	},
	{
		key: "handheld",
		label: "掌机",
		blurb: "Switch、Steam Deck 与 PS Vita",
		platforms: [
			{
				key: "switch",
				label: "Switch",
				tags: ["Switch"],
				title: "(?<![A-Za-z])Switch(?![A-Za-z])",
				hosts: []
			},
			{
				key: "switch2",
				label: "Switch 2",
				tags: ["Switch 2"],
				title: "Switch\\s?2(?![0-9])",
				hosts: []
			},
			{
				key: "steam-deck",
				label: "Steam Deck",
				tags: ["Steam Deck"],
				title: "Steam Deck",
				hosts: ["steamdeck.com"]
			},
			{
				key: "ps-vita",
				label: "PS Vita",
				tags: ["PS Vita"],
				title: "PS\\s?Vita|PSV",
				hosts: []
			},
			{
				key: "handheld-other",
				label: "其他掌机",
				tags: ["掌机"],
				title: "掌机|ROG Ally|Legion Go|AYANEO|GPD",
				hosts: []
			}
		]
	},
	{
		key: "vr",
		label: "VR",
		blurb: "Meta Quest、PS VR2、SteamVR 与 PICO",
		platforms: [
			{
				key: "meta-quest",
				label: "Meta Quest",
				tags: ["Meta Quest"],
				title: "Meta ?Quest|(?<![A-Za-z])Oculus(?![A-Za-z])|(?<![A-Za-z])Quest ?(?:2|3|3S|Pro|Store)(?![A-Za-z0-9])",
				hosts: ["oculus.com"]
			},
			{
				key: "ps-vr2",
				label: "PS VR2",
				tags: [
					"PS VR2",
					"PSVR2",
					"PlayStation VR"
				],
				title: "PS ?VR ?2?|PlayStation ?VR ?2?",
				hosts: []
			},
			{
				key: "steamvr",
				label: "SteamVR",
				tags: ["SteamVR"],
				title: "Steam ?VR|Valve ?Index",
				hosts: []
			},
			{
				key: "pico",
				label: "PICO",
				tags: ["PICO"],
				title: "(?<![A-Za-z])PICO ?(?:4|Neo|XR|Store|VR|头显|一体机)|字节.{0,6}(?<![A-Za-z])PICO(?![A-Za-z0-9-])",
				hosts: ["picoxr.com"]
			},
			{
				key: "vr-other",
				label: "其他 VR",
				tags: ["VR"],
				title: "(?<![A-Za-z])(?:VR|WebXR)(?![A-Za-z])|VRChat|虚拟现实|Vision ?Pro|HTC ?Vive|Bigscreen ?Beyond|混合现实头显|VR ?头显",
				hosts: ["uploadvr.com", "roadtovr.com"]
			}
		]
	}
];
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
	`${HW_PC_TARGET}(?: ?(?:端|版))?[^，,。；;？?！!不未非无無难難]{0,4}(?:驱动|驅動|固件|韌體|适配|適配|兼容|相容|支持|支援|模式|连接|連接|接收器|有线|有線|蓝牙|藍牙|直连|直連|扩容|擴容|装机|裝機|通用|双模|雙模|三模)`
].join("|");
const HW_MULTIPLATFORM_PC_NEGATION = [
	`(?:不支持|不支援|不兼容|不相容|不适配|不適配|不适用|不適用|不含|不包含|不可用于|不可用於|无法用于|無法用於|无法连接|無法連接|无法直连|無法直連|无法在|無法在|未能支持|未支持|未适配|未兼容|不再支持|不再兼容|暂不支持|暫不支持|暂停支持|移除|取消|放弃|放棄|停止)[^，,。；;？?！!]{0,8}${HW_PC_TARGET}`,
	`(?:并非|並非|不是|而非|非) ?${HW_PC_TARGET}`,
	`(?:无|無|没有|沒有|暂无|暫無|缺乏|缺少) ?(?:官方)? ?${HW_PC_TARGET} ?(?:支持|支援|兼容|驱动|驅動|适配|適配)`,
	`${HW_PC_TARGET}(?: ?(?:端|版|平台|驱动|驅動))?[^，,。；;？?！!]{0,6}(?:不支持|不支援|不兼容|不相容|不适配|不適配|不可用|无法使用|無法使用|无法连接|無法連接|无法识别|無法識別|暂不支持|暫不支持|不再支持|无支持|無支持)`,
	`(?<![A-Za-z])(?:not|no|never|doesn't|does not|won't|will not|cannot|can't|unsupported)[^,.;!?]{0,16}${HW_PC_TARGET}`,
	`${HW_PC_TARGET}[^,.;!?]{0,12}(?:not supported|unsupported|incompatible)`
].join("|");
const HW_MULTIPLATFORM_PC_TITLE = HW_MULTIPLATFORM_PC_EVIDENCE;
const HW_MULTIPLATFORM_PC_SUMMARY = HW_MULTIPLATFORM_PC_EVIDENCE;
const HARDWARE_PLATFORM_GROUPS = [
	{
		key: "hw-pc",
		label: "PC",
		blurb: "PC 游戏硬件与外设",
		platforms: [
			{
				key: "hw-gpu",
				label: "显卡",
				tags: [],
				title: `(?<![A-Za-z])(?:GPU|RTX|GTX|DLSS|FSR|GeForce|Radeon|RX ?[0-9]{3,4}|Arc ?[AB][0-9]{3})(?![A-Za-z])|显卡|顯卡|显存|顯存|图形处理器|獨顯|独显|核显|光追|光线追踪|${HW_GPU_DRIVER_TITLE}`,
				excludeTitle: `${HW_SYSTEM_EXCLUDE}|${HW_CASE_TITLE}|${HW_NON_HARDWARE_EXCLUDE}|GeForce[ -]?NOW`,
				hosts: []
			},
			{
				key: "hw-cpu",
				label: "CPU",
				tags: [],
				title: "(?<![A-Za-z])(?:CPU|Ryzen|Core Ultra|Threadripper|Xeon|APU|i[3579]-[0-9]{4,5})(?![A-Za-z])|处理器|處理器|锐龙|銳龍|酷睿",
				excludeTitle: `${HW_SYSTEM_EXCLUDE}|${HW_CASE_TITLE}|${HW_NON_HARDWARE_EXCLUDE}`,
				hosts: []
			},
			{
				key: "hw-motherboard",
				label: "主板",
				tags: [],
				title: "主板|主機板|(?<![A-Za-z])(?:motherboard|mainboard|AM5|LGA ?1851|LGA ?1700|X870E?|B850|Z890|Z790|B650E?)(?![A-Za-z0-9])",
				excludeTitle: `${HW_SYSTEM_EXCLUDE}|${HW_NON_HARDWARE_EXCLUDE}`,
				hosts: []
			},
			{
				key: "hw-memory",
				label: "内存",
				tags: [],
				title: HW_MEMORY_TITLE,
				excludeTitle: `${HW_SYSTEM_EXCLUDE}|${HW_NON_HARDWARE_EXCLUDE}`,
				hosts: []
			},
			{
				key: "hw-storage",
				label: "硬盘",
				tags: [],
				title: "硬盘|硬碟|固态|固態|存储卡|記憶卡|移动硬盘|(?<![A-Za-z])(?:SSD|NVMe|HDD|MicroSD|SDXC)(?![A-Za-z])",
				excludeTitle: `${HW_LAPTOP_TITLE}|${HW_DESKTOP_CORE_TITLE}|${HW_GPU_DRIVER_TITLE}|${HW_NON_HARDWARE_EXCLUDE}|安装体积|安装容量|安装包|所需空间|预留.{0,8}(?:硬盘|SSD|空间)`,
				scopeExcludeTitle: "(?<![A-Za-z])(?:Switch ?2?|Nintendo|Steam ?Deck|ROG ?(?:Xbox )?Ally|PS ?[45]|PlayStation|Xbox)(?![A-Za-z])|任天堂|索尼|微软|掌机|主机",
				scopeRescueTitle: `${HW_MULTIPLATFORM_PC_TITLE}|(?<![A-Za-z])Steam Machine(?![A-Za-z])|台式机|装机`,
				scopeRescueExcludeTitle: HW_MULTIPLATFORM_PC_NEGATION,
				scopeRescueSummary: HW_MULTIPLATFORM_PC_SUMMARY,
				scopeRescueExcludeSummary: HW_MULTIPLATFORM_PC_NEGATION,
				hosts: []
			},
			{
				key: "hw-psu",
				label: "电源",
				tags: [],
				title: "电源|電源|(?<![A-Za-z])(?:PSU|SFX-?L?|ATX ?3\\.[01]|12V-2x6|80 ?PLUS)(?![A-Za-z])",
				excludeTitle: HW_NON_HARDWARE_EXCLUDE,
				hosts: []
			},
			{
				key: "hw-case",
				label: "机箱",
				tags: [],
				title: HW_CASE_TITLE,
				excludeTitle: HW_NON_HARDWARE_EXCLUDE,
				hosts: []
			},
			{
				key: "hw-cooler",
				label: "散热",
				tags: [],
				title: "散热|散熱|水冷|风冷|風冷|冷排|冷头|硅脂|導熱|(?<![A-Za-z])(?:AIO|cooler|heatsink|liquid cool|water cool)(?![A-Za-z])",
				excludeTitle: `${HW_SYSTEM_EXCLUDE}|${HW_CASE_TITLE}|${HW_MEMORY_TITLE}|${HW_NON_HARDWARE_EXCLUDE}`,
				hosts: []
			},
			{
				key: "hw-fan",
				label: "风扇",
				tags: [],
				title: "(?<![双雙三四])风扇|(?<![双雙三四])風扇|机箱扇|冷排扇|(?<![A-Za-z])(?:case fan|cooling fan|RGB fan|PWM fan|Noctua)(?![A-Za-z])",
				excludeTitle: HW_NON_HARDWARE_EXCLUDE,
				hosts: []
			},
			{
				key: "hw-monitor",
				label: "显示器",
				tags: [],
				title: HW_MONITOR_TITLE,
				excludeTitle: `${HW_SYSTEM_EXCLUDE}|${HW_NON_HARDWARE_EXCLUDE}`,
				hosts: []
			},
			{
				key: "hw-laptop",
				label: "笔记本",
				tags: [],
				title: HW_LAPTOP_TITLE,
				excludeTitle: HW_NON_HARDWARE_EXCLUDE,
				hosts: []
			},
			{
				key: "hw-desktop",
				label: "整机",
				tags: [],
				title: HW_DESKTOP_TITLE,
				excludeTitle: `${HW_LAPTOP_TITLE}|${HW_NON_HARDWARE_EXCLUDE}|扩展底座|擴充底座|(?<![A-Za-z])Steam ?Machine.{0,12}(?:Verified|认证|認證)`,
				hosts: []
			},
			{
				key: "hw-keyboard",
				label: "键盘",
				tags: [],
				title: "键盘|鍵盤|磁轴|磁軸|机械轴|機械軸|键帽|鍵帽|(?<![A-Za-z])(?:keyboard|keycap|hall effect)(?![A-Za-z])",
				excludeTitle: HW_NON_HARDWARE_EXCLUDE,
				hosts: []
			},
			{
				key: "hw-mouse",
				label: "鼠标",
				tags: [],
				title: "鼠标|滑鼠|鼠标垫|滑鼠墊|(?<![A-Za-z])(?:gaming mouse|wireless mouse|mousepad)(?![A-Za-z])",
				excludeTitle: HW_NON_HARDWARE_EXCLUDE,
				hosts: []
			},
			{
				key: "hw-audio",
				label: "音响耳机",
				tags: [],
				title: "耳机|耳機|耳麦|耳麥|音响|音響|音箱|扬声器|揚聲器|声卡|聲卡|麦克风|麥克風|(?<![A-Za-z])(?:headset|headphone|earbud|IEM|soundbar|speaker|DAC|microphone)(?![A-Za-z])",
				excludeTitle: HW_NON_HARDWARE_EXCLUDE,
				hosts: []
			},
			{
				key: "hw-controller",
				label: "手柄",
				tags: [],
				title: "手柄|手把|摇杆|搖桿|控制器|方向盘|方向盤|飞行摇杆|街机摇杆|(?<![A-Za-z])(?:controller|gamepad|DualSense|Pro Controller|Elite Series|joystick|arcade stick|fighting stick)(?![A-Za-z])",
				excludeTitle: HW_NON_HARDWARE_EXCLUDE,
				scopeExcludeTitle: "(?<![A-Za-z])(?:DualSense|DualShock|Joy-?Con|PS ?[45]|PlayStation|Xbox ?(?:Series|Wireless|Elite)|Switch ?2?|Nintendo|Steam ?Deck|ROG ?(?:Xbox )?Ally|Legion Go|MSI Claw|Meta ?Quest|PS ?VR2|iPhone|Android)(?![A-Za-z])|任天堂|微软|索尼|手机手柄|手游手柄|拉伸手柄",
				scopeRescueTitle: HW_MULTIPLATFORM_PC_TITLE,
				scopeRescueExcludeTitle: HW_MULTIPLATFORM_PC_NEGATION,
				scopeRescueSummary: HW_MULTIPLATFORM_PC_SUMMARY,
				scopeRescueExcludeSummary: HW_MULTIPLATFORM_PC_NEGATION,
				hosts: []
			},
			{
				key: "hw-pc-other",
				label: "其他 PC 硬件",
				tags: [],
				title: "(?<![A-Za-z])(?:NVIDIA|AMD|Intel|PCIe|BIOS|UEFI|USB4|Thunderbolt|eGPU|Steam ?Input)(?![A-Za-z])|(?:PC|电脑|桌面|装机).{0,10}(?:硬件|外设|配件|驱动|固件|芯片|扩展坞|采集卡|网卡|声卡|配置单|装机)|(?:硬件|外设|配件|驱动|固件|扩展坞|采集卡).{0,10}(?:PC|电脑)|图形技术|显卡驱动",
				excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|GeForce[ -]?NOW|(?<![A-Za-z])(?:RTX|GTX|GPU)(?![A-Za-z])|(?<![A-Za-z])RX ?[0-9]{3,4}(?![A-Za-z])|显卡|顯卡|(?<![A-Za-z])(?:PC ?Gamer|PCWorld|PCGamesN|PCMag|PC ?Games)(?![A-Za-z])|(?:并非|不是|而非|非) ?PC|(?<![A-Za-z])(?:Switch ?2?|PS ?[45]|PlayStation|Xbox ?(?:Series|Elite)|Steam ?Deck|ROG ?(?:Xbox )?Ally|Legion Go|MSI Claw|Meta ?Quest|PS ?VR2|PICO)(?![A-Za-z])`,
				hosts: []
			}
		]
	},
	{
		key: "hw-console",
		label: "主机",
		blurb: "PlayStation 与 Xbox 主机、系统固件与官方配件",
		platforms: [
			{
				key: "hw-playstation",
				label: "PlayStation",
				tags: [],
				title: "(?:(?:PlayStation|PS5|PS4|DualSense|PS Portal|PlayStation Portal).{0,24}(?:主机|主機|Pro|Slim|手柄|手把|控制器|固件|韌體|系统更新|系統更新|配件|外设|拆解|维修|維修|故障|散热|散熱|芯片|晶片|专利|專利|画质|畫質|PSSR|QSSR|定价|定價|涨价|漲價|降价|降價|套装|套裝|捆绑|捆綁|同捆|缺货|缺貨|性能|实测|實測|显卡|GPU|光追|头显|頭顯|掌机|掌機|型号|型號|修订版|修訂版|电池|電池|蓝牙|藍牙|耳机|耳機|底座|存储|存儲|SSD|主板|无线|無線))|(?:(?:主机|主機|手柄|手把|控制器|固件|韌體|系统更新|系統更新|配件|拆解|拆机|电池|電池|修订版|修訂版|缺货|缺貨).{0,20}(?:PlayStation|PS5|PS4|DualSense))|(?<![A-Za-z])(?:DualSense|PlayStation Portal|PS5 Pro|PS5 Slim|PS6)(?![A-Za-z])",
				excludeTitle: HW_NON_HARDWARE_EXCLUDE,
				hosts: []
			},
			{
				key: "hw-xbox",
				label: "Xbox",
				tags: [],
				title: "(?:(?:Xbox|微软游戏|微軟遊戲).{0,24}(?:主机|主機|Series [XS]|手柄|手把|控制器|固件|韌體|系统更新|系統更新|配件|外设|拆解|维修|維修|故障|芯片|晶片|定价|定價|涨价|漲價|降价|降價|套装|套裝|捆绑|捆綁|同捆|缺货|缺貨|性能|实测|實測|掌机|掌機|原型机|原型機|型号|型號|电池|電池|耳机|耳機|无线|無線))|(?:(?:主机|主機|手柄|手把|控制器|固件|韌體|系统更新|系統更新|配件|拆解|原型机|原型機|缺货|缺貨).{0,20}(?:Xbox))|(?<![A-Za-z])(?:Xbox Elite|Xbox Series [XS])(?![A-Za-z])",
				excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|ROG Xbox Ally`,
				hosts: []
			},
			{
				key: "hw-console-other",
				label: "其他主机",
				tags: [],
				title: "(?:主机|主機).{0,16}(?:发布|發布|发售|發售|曝光|泄露|洩露|固件|韌體|系统更新|系統更新|拆解|硬件|硬體|芯片|晶片|涨价|漲價|降价|降價|补货|補貨|缺货|缺貨|手柄|手把|控制器|配件)",
				excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|${HW_SYSTEM_EXCLUDE}|迷你.{0,6}主机|迷你.{0,6}電腦|迷你.{0,6}电脑|AI ?(?:迷你)?主机|(?<![A-Za-z])(?:PC|Mini ?PC|AI ?PC|Steam ?Machine|Steam ?Deck|Switch ?2?|ROG ?(?:Xbox )?Ally|Legion Go|MSI Claw|Meta ?Quest|PS ?VR2|PICO|PS ?[45]|PlayStation|Xbox)(?![A-Za-z])|掌机|掌機|任天堂|索尼|微软|头显|頭顯|桌面`,
				hosts: []
			}
		]
	},
	{
		key: "hw-handheld",
		label: "掌机",
		blurb: "Switch、Steam Deck、ROG Ally 与各类游戏掌机硬件",
		platforms: [
			{
				key: "hw-switch",
				label: "Switch",
				tags: [],
				title: "(?:(?<![A-Za-z])Switch(?![A-Za-z0-9\\s]?2)(?![A-Za-z]).{0,24}(?:主机|主機|掌机|掌機|OLED|Lite|手柄|手把|Joy-?Con|固件|韌體|系统|系統|拆解|电池|電池|配件|底座|官翻|补货|補貨|停产|停產|定价|定價|降价|降價|硬件|硬體))|(?:(?:拆解|固件|韌體|手柄|手把|Joy-?Con|配件|底座|官翻).{0,16}(?<![A-Za-z])Switch(?![A-Za-z0-9\\s]?2)(?![A-Za-z]))",
				excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|《[^》]+》.{0,12}Switch`,
				hosts: []
			},
			{
				key: "hw-switch2",
				label: "Switch 2",
				tags: [],
				title: "(?:Switch\\s?2(?![0-9]).{0,24}(?:主机|主機|掌机|掌機|手柄|手把|Pro ?手柄|Joy-?Con|固件|韌體|系统|系統|拆解|电池|電池|修订版|修訂版|配件|保护|存储卡|記憶卡|MicroSD|套装|套裝|捆绑|捆綁|同捆|官翻|补货|補貨|定价|定價|价格|價格|售价|售價|降价|降價|折扣|性价比|性價比|屏幕|螢幕|续航|續航|底座|性能|实测|實測|硬件|硬體|耳机|耳機|蓝牙|藍牙))|(?:(?:拆解|拆机|修订版|修訂版|兼容|配件|手柄|手把|官翻|补货|補貨|捆绑|捆綁|同捆|套装|套裝|存储卡|記憶卡|性价比|性價比|价格|價格|售价|售價).{0,20}Switch\\s?2(?![0-9]))",
				excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|《[^》]+》.{0,12}Switch\\s?2`,
				hosts: []
			},
			{
				key: "hw-steam-deck",
				label: "Steam Deck",
				tags: [],
				title: "(?<![A-Za-z])(?:Steam Deck|SteamOS)(?![A-Za-z])",
				excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|《[^》]+》`,
				hosts: []
			},
			{
				key: "hw-handheld-other",
				label: "其他掌机",
				tags: [],
				title: "掌机|掌機|(?<![A-Za-z])(?:ROG Ally|ROG Xbox Ally|Legion Go|AYANEO|GPD Win|OneXPlayer|MSI Claw|PS ?Vita|PSV|Playdate|Analogue Pocket|Retroid|Ayn Odin|Anbernic)(?![A-Za-z])",
				excludeTitle: HW_NON_HARDWARE_EXCLUDE,
				hosts: []
			}
		]
	},
	{
		key: "hw-vr",
		label: "VR",
		blurb: "Meta Quest、PS VR2、PICO、Steam Frame 等 VR/XR 头显与系统",
		platforms: [
			{
				key: "hw-meta-quest",
				label: "Meta Quest",
				tags: [],
				title: "(?:Meta ?Quest|(?<![A-Za-z])Oculus(?![A-Za-z])|(?<![A-Za-z])Quest ?(?:2|3|3S|Pro)(?![A-Za-z0-9])).{0,24}(?:头显|頭顯|一体机|一體機|设备|設備|硬件|硬體|手柄|控制器|固件|韌體|系统|系統|Horizon OS|拆解|发布|發布|发售|發售|曝光|泄露|洩露|降价|降價|优惠|優惠|促销|促銷|定价|定價|配件|电池|電池|芯片|晶片|镜片|鏡片)|(?:头显|頭顯|设备|設備|硬件|硬體|固件|韌體|系统|系統|拆解).{0,20}(?:Meta ?Quest|(?<![A-Za-z])Quest ?(?:2|3|3S|Pro)(?![A-Za-z0-9]))",
				excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|TV ?应用|TV ?應用|移动应用|移動應用|Worlds`,
				hosts: []
			},
			{
				key: "hw-ps-vr2",
				label: "PS VR2",
				tags: [],
				title: "PS ?VR ?2?|PlayStation ?VR ?2?",
				excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|《[^》]+》|游戏阵容|遊戲陣容|独占大作|獨佔大作|登陆|登陸`,
				hosts: []
			},
			{
				key: "hw-steamvr",
				label: "SteamVR",
				tags: [],
				title: "(?<![A-Za-z])(?:Steam ?Frame|Valve ?Index|SteamVR ?(?:Beta|[0-9]))(?![A-Za-z])|Steam ?VR.{0,12}(?:头显|頭顯|更新|驱动|驅動|硬件|硬體|控制器|手柄)",
				excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|认证游戏|認證遊戲`,
				hosts: []
			},
			{
				key: "hw-pico",
				label: "PICO",
				tags: [],
				title: "(?<![A-Za-z])PICO.{0,12}(?:4|Neo|Space|XR|VR|头显|頭顯|一体机|一體機)|字节.{0,6}(?<![A-Za-z])PICO(?![A-Za-z0-9-])",
				excludeTitle: `${HW_NON_HARDWARE_EXCLUDE}|PICO-8|PICO PARK|商店新增游戏`,
				hosts: []
			},
			{
				key: "hw-vr-other",
				label: "其他 VR",
				tags: [],
				title: "VR ?头显|VR ?頭顯|XR ?头显|XR ?頭顯|MR ?头显|MR ?頭顯|混合现实头显|虚拟现实头显|XR ?眼镜|XR ?眼鏡|AR ?眼镜|AR ?眼鏡|(?<![A-Za-z])(?:Vision ?Pro|HTC ?Vive|Bigscreen ?Beyond|Pimax|Viture|XREAL|Rokid|Android XR|OpenXR)(?![A-Za-z])",
				excludeTitle: HW_NON_HARDWARE_EXCLUDE,
				hosts: []
			}
		]
	}
];
const INDUSTRY_PLATFORM_GROUPS = [
	{
		key: "ind-studio",
		label: "厂商与人事",
		blurb: "工作室裁员、重组、并购、融资、破产与管理层人事变动",
		platforms: [{
			key: "ind-studio-other",
			label: "厂商与人事",
			tags: [],
			title: "裁员|裁員|解雇|解僱|重组|重組|收购|收購|并购|併購|破产|破產|融资|融資|离职|離職|任命|转岗|轉崗|接任|升任|领衔|領銜|高管|总监|總監|制作人|製作人|设立|設立|成立|更名|归入|歸入|关停|關停|停业|停業|关闭|關閉|终止开发|終止開發|取消开发|取消開發|工作室|发行商|發行商|开发商|開發商|被裁|救助基金|下线.{0,8}官网|撤下.{0,8}官网",
			hosts: []
		}]
	},
	{
		key: "ind-sales",
		label: "财报与销量",
		blurb: "公司财报、销量榜单、玩家数与同时在线人数纪录",
		platforms: [{
			key: "ind-sales-other",
			label: "财报与销量",
			tags: [],
			title: "销量|銷量|出货|出貨|财报|財報|营收|營收|收入|利润|利潤|股价|股價|市值|玩家数|玩家數|同时在线|同時在線|在线人数|在線人數|在线峰值|在線峰值|榜首|榜单|榜單|登顶|登頂|排行|破千万|破百万|破亿|突破.{0,6}万|游玩时长|遊玩時長|Circana|MediaCreate|Billboard",
			hosts: []
		}]
	},
	{
		key: "ind-policy",
		label: "政策与法务",
		blurb: "诉讼、版权监管、商店与订阅平台规则变更、安全泄露",
		platforms: [{
			key: "ind-policy-other",
			label: "政策与法务",
			tags: ["政策/监管"],
			title: "诉讼|訴訟|控告|起诉|起訴|索赔|索賠|赔偿|賠償|求偿|求償|二审|二審|一审|一審|定谳|定讞|究责|究責|版权|版權|侵权|侵權|私服|监管|監管|立法|法案|法院|FTC|欧盟|歐盟|审查|審查|下架|反垄断|反壟斷|封禁|入侵|泄露|洩露|泄密|道歉|争议|爭議|商店.{0,12}(?:政策|规则|規則|分成|审核|審核|改版)|交易商开发者|联络资讯|聯絡資訊|平台规则|平台政策|Steam ?社区市场|取消.{0,12}Steam ?(?:Next Fest|新品)",
			hosts: []
		}]
	},
	{
		key: "ind-events",
		label: "展会与奖项",
		blurb: "TGA 等游戏奖项、Direct 发布会、展会与试玩节活动",
		platforms: [{
			key: "ind-events-other",
			label: "展会与奖项",
			tags: [],
			title: "TGA|The Game Awards|年度游戏|年度最佳|玩家之声|玩家選擇|Steam ?大奖|Steam ?Awards|Direct|Showcase|State of Play|直面会|直面會|发布会|發表會|发表会|展会|展會|TGS|科隆|夏日游戏节|新品节|新品遊戲節|Next Fest|GDC|参展|參展|提名|获奖|獲獎|颁奖|頒獎|40 ?周年|周年",
			hosts: []
		}]
	},
	{
		key: "ind-esports",
		label: "电竞赛事",
		blurb: "电子竞技赛事、战队、选手、赛程与奖金动态",
		platforms: [{
			key: "ind-esports-other",
			label: "电竞赛事",
			tags: ["电竞"],
			title: "电竞|電競|世界赛|世界賽|冠军赛|冠軍賽|锦标赛|錦標賽|总决赛|總決賽|战队|戰隊|选手|選手|赛程|賽程|赛制|賽制|奖金|獎金|夺冠|奪冠|见面会|見面會|(?<![A-Za-z])(?:PGC|VCT|LPL|LCK|LEC|LCS|MSI|ESL|IEM|EVO|FGC|T1|Faker)(?![A-Za-z])",
			excludeTitle: "TGA|The Game Awards|玩家之声|玩家選擇|Players.? Voice|年度游戏|年度最佳",
			hosts: []
		}]
	},
	{
		key: "ind-tech",
		label: "开发与技术",
		blurb: "游戏引擎、兼容层工具、开发标准与芯片底层技术",
		platforms: [{
			key: "ind-tech-other",
			label: "开发与技术",
			tags: ["开发工具"],
			title: "引擎|(?<![A-Za-z])(?:Unreal|Unity|Godot|RPG Maker|Live2D|Wine|Proton|vkd3d|DXVK|OpenXR|OpenMouse|Nvdriver|Linux|Rust|SDK|API|Mod|AI ?辅助|生成式 ?AI)(?![A-Za-z])|开源|開源|开发工具|開發工具|技术|技術|专利|專利|芯片|晶片|量产|量產|供应链|供應鏈|源码|源碼",
			excludeTitle: HW_DISPLAY_PANEL_EXCLUDE,
			hosts: []
		}]
	}
];
const ALL_PLATFORM_GROUPS = [
	...PLATFORM_GROUPS,
	...HARDWARE_PLATFORM_GROUPS,
	...INDUSTRY_PLATFORM_GROUPS
];
const PLATFORMS = ALL_PLATFORM_GROUPS.flatMap((g) => g.platforms.map((p) => ({
	...p,
	group: g.key
})));
const PLATFORM_KEYS = [...ALL_PLATFORM_GROUPS.map((g) => g.key), ...PLATFORMS.map((p) => p.key)];
new Set(PLATFORM_KEYS);
new Set(HARDWARE_PLATFORM_GROUPS.map((g) => g.key));
new Set(HARDWARE_PLATFORM_GROUPS.flatMap((g) => [g.key, ...g.platforms.map((p) => p.key)]));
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
const SITE = {
	/** 站名：导航、页面标题、分享图、RSS、MCP、后台都用它。 */
	name: "GAMEHOT",
	/**
	* 行业词：拼进默认说法里，比如“AI 日报”“AI 动态”。
	* 改成“法律”“HR”“黄金”之类，页面上就会变成“法律日报”“法律动态”。
	*/
	subject: "游戏",
	/** 首页的完整标题（浏览器标签、搜索结果）。 */
	homeTitle: "GAMEHOT — 游戏新闻、热点与日报",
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
	siteVerification: {},
	/** 网站开始收录的年份（结构化数据的时间范围，选填）。 */
	since: null,
	/** 界面语言（HTML lang、og:locale）。 */
	locale: "zh-CN",
	/** 默认域名，只在没设置 SITE_URL 时使用。 */
	defaultUrl: "http://localhost:3000",
	/** 标准图标（favicon.ico、icon.png、icon-192.png、apple-icon.png、logo.svg）以外也放在网站根目录的图标，site/brand/ 里的文件名（选填）；manifest.webmanifest 或外站引用了它们时用。 */
	rootIcons: [],
	/**
	* MCP 工具名的前缀（小写字母、数字、下划线），工具会叫 gamehot_get_latest、gamehot_search……
	* 已经有人接入后就不要再改。
	*/
	mcpPrefix: "gamehot",
	/**
	* 公开接口（MCP、OpenAPI、llms.txt）的版本号，只升不降。
	* 改了接口里已有的字段或含义时升主版本，并在部署说明里写清。
	*/
	interfaceVersion: "4.0.0",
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
		name: "GAMEHOT",
		/** 创始人（选填）。 */
		founder: null
	},
	/** 抓取信源时报上的名字和版本（User-Agent 里用），不要冒用别的站。 */
	crawlerName: "GAMEHOTBot/1.0"
};
/** 条目卡片和详情页上的几处说法和显示。 */
const ITEM_COPY = {
	/** 模型写的那句理由叫什么：卡片、详情页、Markdown 导出、给 Agent 的回答和群推送都用它。 */
	reasonLabel: "推荐理由",
	/** 读者在网页和分享图上看不看得到 AI 评分。只管显示：公开 API 和 MCP 的数据照样带 score，后台照常显示。 */
	showScore: true
};
`${SITE.name}`, `${SITE.name}${SITE.description}`, `${SITE.name}${EDITION_WHEN.daily}`, `${ITEM_COPY.reasonLabel}`, `${EDITION_WHEN.daily}${EDITION_WHEN.weekly}${EDITION_WHEN.monthly}`, `${SITE.name}`;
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
		paragraph: `${subjectAfter("北京时间 {start} 至 {end}，没有新的", "大事")}。`
	}
};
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
function withSubject(noun) {
	return /[A-Za-z0-9]$/.test(SITE.subject) ? `${SITE.subject} ${noun}` : `${SITE.subject}${noun}`;
}
/** “按主题看 AI”“往期 AI 日报”这类说法：行业词接在中文后面，英文词前加空格，中文词不加；noun 照 withSubject 接上。 */
function subjectAfter(text, noun) {
	return `${text}${/^[A-Za-z0-9]/.test(SITE.subject) ? " " : ""}${noun ? withSubject(noun) : SITE.subject}`;
}
/** “8 点”“10 点 30 分”：口语里的 HH:mm。 */
function spokenTime(time) {
	const [hour, minute] = time.split(":").map(Number);
	return `${hour} 点${minute ? ` ${minute} 分` : ""}`;
}
`${withSubject("热点榜")}`, `${subjectAfter("最新", "动态")}`, `${withSubject("资讯")}`, `${SITE.name}${SITE.tagline}`;
CATEGORIES.map((c) => c.key);
/** Website tab labels. */
const CATEGORY_LABELS = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.label]));
const MERGE = PUBLIC_CATEGORIES.merge;
PUBLIC_CATEGORIES.feedLabels;
CATEGORIES.filter((c) => !Object.hasOwn(MERGE, c.key)).map((c) => c.key);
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
/** Small label next to a source or title: 精选, statuses and counts. */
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
/** The "精选" mark on a report. */
function SelectedBadge() {
	return /* @__PURE__ */ jsx(Badge, {
		tone: "selected",
		dot: true,
		children: "精选"
	});
}
/** A selected report whose fact is shown by another report (the one holding its selected seat). */
function SameEventBadge() {
	return /* @__PURE__ */ jsx(Badge, {
		title: "这件事已有另一篇入选精选",
		children: "同事件"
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
/** "AI 评分 · 88" on desktop cards; `compact` keeps only the number (phones). */
function ScoreLabel({ score, compact = false }) {
	const shown = shownScore(score);
	if (shown === null) return null;
	const value = Math.round(shown);
	const tier = TIERS.find((t) => value >= t.min);
	return /* @__PURE__ */ jsxs("span", {
		title: `AI 评分 ${value}/100`,
		"aria-label": `AI 评分 ${value} 分`,
		className: `inline-flex h-[20px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 ring-1 ring-inset ${tier.className}`,
		children: [!compact && /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("span", {
			className: "-translate-y-px text-[11px] font-medium leading-none opacity-80",
			children: "AI 评分"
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
//#region packages/contracts/src/time.ts
const OFFSET_MS = 288e5;
/** YYYY-MM-DD of the instant in Beijing time. */
function beijingDate(instant) {
	return new Date(new Date(instant).getTime() + OFFSET_MS).toISOString().slice(0, 10);
}
/** HH:mm of the instant in Beijing time. */
function beijingTime(instant) {
	return new Date(new Date(instant).getTime() + OFFSET_MS).toISOString().slice(11, 16);
}
/**
* "9月28日" of a calendar date (YYYY-MM-DD). Given `today` (YYYY-MM-DD, Beijing), a day of another year carries its
* year, so an archived item is not read as this year's: "2019年2月19日".
*/
function monthDay$1(date, today) {
	return `${today && date.slice(0, 4) !== today.slice(0, 4) ? `${date.slice(0, 4)}年` : ""}${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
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
function beijingWeekday(date) {
	return WEEKDAYS[(/* @__PURE__ */ new Date(`${date}T00:00:00Z`)).getUTCDay()];
}
//#endregion
//#region apps/web/app/lib/format.ts
/**
* "9月28日" of a calendar date (YYYY-MM-DD). A day of another year than `now` (Beijing) carries its year, so an
* archived item is not read as this year's: "2019年2月19日". The engine's monthDay does this only when given today.
*/
function monthDay(date, now = Date.now()) {
	return monthDay$1(date, beijingDate(now));
}
/** "周六" of a calendar date (YYYY-MM-DD). */
function weekdayShort(date) {
	return beijingWeekday(date).replace("星期", "周");
}
/** "9月24日 10:51" (Beijing), for lists that span days. */
function monthDayTime(iso) {
	return `${monthDay(beijingDate(iso))} ${beijingTime(iso)}`;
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
			"aria-label": many && index !== null ? `图片 ${index + 1} / ${images.length}` : "图片",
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
					"aria-label": "关闭",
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
						"aria-label": "上一张",
						onClick: (e) => {
							e.stopPropagation();
							onIndex((index - 1 + images.length) % images.length);
						},
						className: `${nav} left-[max(12px,env(safe-area-inset-left))] sm:left-5`,
						children: /* @__PURE__ */ jsx(IconArrowLeft, { size: 18 })
					}),
					/* @__PURE__ */ jsx("button", {
						type: "button",
						"aria-label": "下一张",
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
//#region apps/web/app/lib/local-state.ts
const KEYS = {
	starred: "aihot-starred-items",
	read: "aihot-read-items",
	unreadOnly: "aihot-unread-only",
	theme: "aihot-theme",
	font: "aihot-font",
	changelogSeen: "aihot-changelog-seen-version",
	feedbackDraft: "aihot-feedback-draft-v1",
	recentSearches: "aihot-recent-searches"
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
const THEME_COLOR = {
	light: "#faf9f6",
	dark: "#13191c"
};
`${KEYS.font}${KEYS.theme}${THEME_COLOR.dark}${THEME_COLOR.light}`;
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
					"aria-label": `查看图片${m.alt ? `：${m.alt}` : ""}`,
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
/** Whether an item is in this browser's 收藏, a toggle, and a counter that bumps when it is added. */
function useStar(item) {
	const on = useIsStarred(item.id);
	const [pulse, setPulse] = useState(0);
	const toggle = () => {
		if (toggleStar({
			id: item.id,
			title: item.title,
			summary: item.summary,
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
/** Bookmark toggle kept in this browser (收藏): 26px, or sized by `className`. */
function StarButton({ item, className = "size-[26px]" }) {
	const { on, toggle, pulse } = useStar(item);
	return /* @__PURE__ */ jsx("button", {
		type: "button",
		"aria-pressed": on,
		"aria-label": on ? "取消收藏" : "收藏",
		title: on ? "取消收藏" : "收藏",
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
				"aria-label": "关闭",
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
							"aria-label": "关闭",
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
	const [failed, setFailed] = useState(null);
	const [loaded, setLoaded] = useState(null);
	if (!image) return null;
	const width = image.width && image.width > 0 ? image.width : 640;
	const height = image.height && image.height > 0 ? image.height : 360;
	const description = image.alt?.trim() || alt;
	const broken = failed === image.url;
	const srcSet = capSrcSet(image.srcSet, maxWidth);
	const picture = broken ? /* @__PURE__ */ jsx("span", {
		role: "status",
		className: "flex size-full items-center justify-center px-2 text-center text-[12px] text-ink-4",
		children: "图片暂不可用"
	}) : /* @__PURE__ */ jsx(Picture, {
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
		className: "size-full object-cover"
	});
	return /* @__PURE__ */ jsx("span", {
		"data-content-image": "",
		"data-image-status": broken ? "error" : loaded === image.url ? "loaded" : "pending",
		className: `relative block shrink-0 overflow-hidden rounded-control bg-bg-sunk ${className}`,
		style: { aspectRatio: nativeRatio ? `${width} / ${height}` : "16 / 9" },
		children: linked ? /* @__PURE__ */ jsx("a", {
			href: image.sourceUrl,
			target: "_blank",
			rel: "noopener noreferrer",
			"aria-label": `图片来源：${description}`,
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
SITE.homeTitle;
SITE.description;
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
		tag: f.tag,
		section: f.section ?? null,
		platform: f.platform ?? null
	};
}
//#endregion
//#region apps/web/app/features/feed/ReadingGroup.tsx
const reportsUrl = (factId, filters) => listPath(`/api/site/groups/${encodeURIComponent(factId)}/reports`, filters ? filterParams(filters) : {});
const labelOf = (group) => group.additionalSourceCount > 0 ? `另外 ${group.additionalSourceCount} 家也报道了` : `${group.reportCount} 篇报道`;
const openGroups = sessionCache("aihot:open-groups:", 18e5);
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
	if (loading && empty) return /* @__PURE__ */ jsx("div", {
		className: "space-y-2 py-1",
		children: [0, 1].map((i) => /* @__PURE__ */ jsx("div", { className: "skeleton h-4" }, i))
	});
	if (error) return /* @__PURE__ */ jsx("button", {
		type: "button",
		onClick: onRetry,
		className: "min-h-11 py-1 text-[12.5px] text-hot lg:min-h-0",
		children: "暂时无法加载，点此重试"
	});
	return null;
}
/** "另外 N 家也报道了": the other reports of the fact the card stands for, behind a toggle. */
function GroupSources({ group, filters, parentId }) {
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
		children: labelOf(group)
	}), /* @__PURE__ */ jsxs(Panel, {
		open,
		children: [/* @__PURE__ */ jsx("ul", {
			className: "divide-y divide-line-soft",
			children: others.map((r) => /* @__PURE__ */ jsxs("li", {
				className: "flex items-center gap-2 py-1.5 text-[13px]",
				children: [
					/* @__PURE__ */ jsx(ContentImage, {
						image: r.image,
						alt: `${r.title}配图`,
						maxWidth: 336,
						sizes: "48px",
						className: "w-12 max-h-12"
					}),
					/* @__PURE__ */ jsx("span", {
						className: "w-[108px] shrink-0 truncate text-ink-4",
						children: r.source.name
					}),
					/* @__PURE__ */ jsx(Link, {
						to: `/items/${r.id}`,
						className: `min-w-0 flex-1 truncate hover:text-accent ${readTone(read.has(r.id), "text-ink-2")}`,
						children: r.title
					}),
					/* @__PURE__ */ jsx("a", {
						href: r.originalUrl,
						target: "_blank",
						rel: "noopener noreferrer",
						"aria-label": "打开原文",
						className: "shrink-0 text-ink-4 hover:text-accent",
						children: /* @__PURE__ */ jsx(IconArrowUpRight, { size: 13 })
					})
				]
			}, r.id))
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
		children: [labelOf(group), /* @__PURE__ */ jsx(IconChevronRight, { size: 14 })]
	}), mounted && /* @__PURE__ */ jsx(GroupSheet, {
		open,
		onClose: () => setOpen(false),
		group,
		filters,
		parentId
	})] });
}
function GroupSheet({ open, onClose, group, filters, parentId }) {
	const reports = useReports(reportsUrl(group.factId, filters));
	useEffect(() => {
		if (open && !reports.reports && !reports.loading && !reports.error) reports.load();
	}, [open]);
	const others = (reports.reports ?? []).filter((r) => r.id !== parentId);
	const read = useReadSet();
	return /* @__PURE__ */ jsx(Sheet, {
		open,
		onClose,
		title: "这件事的其他报道",
		children: /* @__PURE__ */ jsxs("div", {
			className: "px-5",
			children: [/* @__PURE__ */ jsx("ul", {
				className: "divide-y divide-line-soft",
				children: others.map((r) => /* @__PURE__ */ jsxs("li", {
					className: "flex items-start gap-2 py-3",
					children: [
						/* @__PURE__ */ jsx(ContentImage, {
							image: r.image,
							alt: `${r.title}配图`,
							maxWidth: 336,
							sizes: "64px",
							className: "mt-1 w-16 max-h-16"
						}),
						/* @__PURE__ */ jsxs(Link, {
							to: `/items/${r.id}`,
							className: "min-w-0 flex-1 active:opacity-60",
							children: [/* @__PURE__ */ jsxs("span", {
								className: "block text-[12.5px] text-ink-4",
								children: [
									r.source.name,
									" · ",
									/* @__PURE__ */ jsx("span", {
										className: "num",
										children: monthDayTime(r.timelineAt)
									})
								]
							}), /* @__PURE__ */ jsx("span", {
								className: `mt-0.5 line-clamp-2 text-[15px] leading-[1.5] ${readTone(read.has(r.id), "text-ink-2")}`,
								children: r.title
							})]
						}),
						/* @__PURE__ */ jsx("a", {
							href: r.originalUrl,
							target: "_blank",
							rel: "noopener noreferrer",
							"aria-label": "打开原文",
							className: "-mr-2 grid size-11 shrink-0 place-items-center rounded-full text-ink-4 active:bg-bg-sunk",
							children: /* @__PURE__ */ jsx(IconArrowUpRight, { size: 16 })
						})
					]
				}, r.id))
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
	return /* @__PURE__ */ jsxs(Fragment, { children: [
		/* @__PURE__ */ jsx("span", {
			className: "text-ink-4",
			children: "引用"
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
/** Feed card: who is quoted and the start of what they said, addresses short (the card itself opens the item). */
function QuotedLine({ quoted }) {
	return /* @__PURE__ */ jsxs("div", {
		className: "mt-2.5 rounded-tile border border-line-soft px-3 py-2 text-[13px] leading-[1.6]",
		children: [/* @__PURE__ */ jsx("div", {
			className: "flex flex-wrap items-baseline gap-x-1.5",
			children: /* @__PURE__ */ jsx(Author, { quoted })
		}), /* @__PURE__ */ jsx("p", {
			className: "mt-0.5 line-clamp-2 text-ink-3",
			children: shortAddresses(quoted.translation ?? quoted.text)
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
	const isX = item.channel === "x" && !!item.x;
	const open = () => {
		rememberPreview(item);
		onOpen?.(item.id);
	};
	const showSources = !!group && (group.additionalSourceCount > 0 || group.reportCount > 1);
	const tags = showTags ? item.tags.slice(0, 3) : [];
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
			isX ? item.summary ? /* @__PURE__ */ jsx("p", {
				className: `mt-1.5 whitespace-pre-line text-[15px] leading-[1.75] line-clamp-5 lg:mt-2 lg:line-clamp-4 ${readTone(read, "text-ink")}`,
				children: /* @__PURE__ */ jsx(IntentLink, {
					to: `/items/${item.id}`,
					onClick: open,
					className: "after:absolute after:inset-0 after:content-['']",
					children: shortAddresses(item.summary)
				})
			}) : /* @__PURE__ */ jsx(IntentLink, {
				to: `/items/${item.id}`,
				onClick: open,
				"aria-label": `查看 ${item.x.authorName} 的帖子`,
				className: "absolute inset-0"
			}) : /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("h3", {
				className: `mt-1.5 line-clamp-2 text-[17px] font-[650] leading-[1.5] lg:mt-2 lg:line-clamp-none lg:leading-[1.55] ${readTone(read, "text-ink")}`,
				children: /* @__PURE__ */ jsx(IntentLink, {
					to: `/items/${item.id}`,
					onClick: open,
					className: "after:absolute after:inset-0 after:content-['']",
					children: item.title
				})
			}), item.summary && /* @__PURE__ */ jsx("p", {
				className: "mt-1 line-clamp-2 text-[14.5px] leading-[1.7] text-ink-3 lg:mt-2 lg:line-clamp-3 lg:text-[15px] lg:leading-[1.75]",
				children: shortAddresses(item.summary)
			})] }),
			!isX && /* @__PURE__ */ jsx(ContentImage, {
				image: item.image,
				alt: `${item.title}配图`,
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
					children: CATEGORY_LABELS[item.category]
				}), tags.map((t) => /* @__PURE__ */ jsxs(Link, {
					to: `/all?tag=${encodeURIComponent(t)}`,
					className: "hover:text-accent",
					children: ["#", t]
				}, t))]
			}),
			item.sameEvent && /* @__PURE__ */ jsxs("p", {
				className: "relative z-10 mt-2 line-clamp-1 text-[12.5px] text-ink-4",
				children: ["同一件事，精选收录的是", /* @__PURE__ */ jsxs(Link, {
					to: `/items/${item.sameEvent.id}`,
					className: "text-ink-3 transition-colors hover:text-accent",
					children: [
						"《",
						item.sameEvent.title,
						"》"
					]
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
			item.reason && /* @__PURE__ */ jsx("div", {
				className: "mt-1 lg:mt-3 lg:border-t lg:border-line-soft lg:pt-3",
				children: /* @__PURE__ */ jsxs("p", {
					className: "line-clamp-1 text-[13px] leading-[1.65] text-note lg:line-clamp-none lg:leading-[1.75]",
					children: [`${ITEM_COPY.reasonLabel}：`, item.reason]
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
	const date = monthDay$1(day, today);
	const weekday = beijingWeekday(day);
	const short = weekdayShort(day);
	const phoneRow = /* @__PURE__ */ jsxs(Fragment, { children: [
		/* @__PURE__ */ jsx("span", {
			className: "text-[14px] font-bold text-ink",
			children: day === today ? "今天" : date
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
			children: [
				asideOnPhone && aside,
				count !== null && /* @__PURE__ */ jsxs("span", { children: [/* @__PURE__ */ jsx("span", {
					className: "num",
					children: count
				}), " 条"] }),
				onToggle && /* @__PURE__ */ jsx(IconChevronDown, {
					size: 15,
					className: `transition-transform duration-200 ${collapsed ? "-rotate-90" : ""}`
				})
			]
		})
	] });
	return /* @__PURE__ */ jsxs("div", {
		className: "bleed sticky top-[var(--bar-h)] z-20 bg-daybar lg:mx-0 lg:bg-bg lg:px-0",
		children: [onToggle ? /* @__PURE__ */ jsx("button", {
			type: "button",
			onClick: onToggle,
			"aria-expanded": !collapsed,
			"aria-label": `${collapsed ? "展开" : "收起"}${date}`,
			className: "flex h-11 w-full items-center gap-2 text-left lg:hidden",
			children: phoneRow
		}) : /* @__PURE__ */ jsx("div", {
			className: "flex h-9 items-center gap-2 lg:hidden",
			children: phoneRow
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
					"aria-label": collapsed ? `展开${date}` : `收起${date}`,
					className: "grid size-6 place-items-center justify-self-center rounded-full text-ink-4 transition-colors hover:bg-bg-sunk hover:text-ink",
					children: /* @__PURE__ */ jsx(IconChevronDown, {
						size: 14,
						className: `transition-transform duration-200 ${collapsed ? "-rotate-90" : ""}`
					})
				}) : null,
				/* @__PURE__ */ jsxs("span", {
					className: "text-[13px] text-ink-4",
					children: [weekday, count !== null && /* @__PURE__ */ jsxs(Fragment, { children: [
						" · ",
						/* @__PURE__ */ jsx("span", {
							className: "num",
							children: count
						}),
						" 条"
					] })]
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
function renderTimelineSlot(card, filters, imagePriority) {
	return renderToStaticMarkup(/* @__PURE__ */ jsx(MemoryRouter, { children: /* @__PURE__ */ jsx(TimelineSlot, {
		dataKey: card.key,
		at: card.anchorAt,
		children: /* @__PURE__ */ jsx(FeedItem, {
			item: card.item,
			group: card.group,
			filters,
			at: card.anchorAt,
			imagePriority
		})
	}) }));
}
function renderTimelineSection(day, today, count, first) {
	return renderToStaticMarkup(/* @__PURE__ */ jsxs("section", {
		"aria-label": day,
		className: "lg:mb-1",
		children: [/* @__PURE__ */ jsx(DayHeader, {
			day,
			today,
			count,
			collapsed: false,
			onToggle: () => {},
			asideOnPhone: false,
			aside: first ? /* @__PURE__ */ jsx(ToggleChip, {
				on: false,
				onToggle: () => {},
				children: "只看未读"
			}) : void 0
		}), /* @__PURE__ */ jsx("div", {
			className: "grid grid-cols-[minmax(0,1fr)]",
			style: { "--anim-ms": "240ms" },
			children: /* @__PURE__ */ jsx("div", {
				className: "min-h-0 overflow-x-visible overflow-y-clip",
				children: /* @__PURE__ */ jsx("ol", { className: "lg:pt-1" })
			})
		})]
	}));
}
//#endregion
export { renderTimelineSection, renderTimelineSlot };
