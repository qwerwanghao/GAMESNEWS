import { renderToStaticMarkup } from "react-dom/server";
import { Link, MemoryRouter, PrefetchPageLinks, UNSAFE_DataRouterContext, UNSAFE_FrameworkContext, useHref, useLocation } from "react-router";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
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
//#endregion
//#region packages/contracts/src/time.ts
function addDays(date, days) {
	const t = Date.parse(`${date}T00:00:00Z`) + days * 864e5;
	return new Date(t).toISOString().slice(0, 10);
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
const WEEKDAYS_SHORT_EN = [
	"Sun",
	"Mon",
	"Tue",
	"Wed",
	"Thu",
	"Fri",
	"Sat"
];
function beijingWeekdayShort(date, lang = "zh") {
	const idx = (/* @__PURE__ */ new Date(`${date}T00:00:00Z`)).getUTCDay();
	return lang === "en" ? WEEKDAYS_SHORT_EN[idx] : WEEKDAYS[idx].replace("星期", "周");
}
/** ISO week label (e.g. 2026-W38) of a calendar date. */
function isoWeekLabel(date) {
	const d = /* @__PURE__ */ new Date(`${date}T00:00:00Z`);
	const day = (d.getUTCDay() + 6) % 7;
	d.setUTCDate(d.getUTCDate() - day + 3);
	const year = d.getUTCFullYear();
	const firstThursday = new Date(Date.UTC(year, 0, 4));
	const firstDay = (firstThursday.getUTCDay() + 6) % 7;
	firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDay + 3);
	const week = 1 + Math.round((d.getTime() - firstThursday.getTime()) / 6048e5);
	return `${year}-W${String(week).padStart(2, "0")}`;
}
/** Monday..Sunday calendar dates of an ISO week label. */
function isoWeekRange(label) {
	const m = /^(\d{4})-W(\d{2})$/.exec(label);
	if (!m) return null;
	const year = Number(m[1]);
	const week = Number(m[2]);
	if (week < 1 || week > 53) return null;
	const jan4 = new Date(Date.UTC(year, 0, 4));
	const mondayWeek1 = new Date(jan4);
	mondayWeek1.setUTCDate(jan4.getUTCDate() - (jan4.getUTCDay() + 6) % 7);
	const start = new Date(mondayWeek1);
	start.setUTCDate(mondayWeek1.getUTCDate() + (week - 1) * 7);
	const startDate = start.toISOString().slice(0, 10);
	if (isoWeekLabel(startDate) !== label) return null;
	return {
		start: startDate,
		end: addDays(startDate, 6)
	};
}
//#endregion
//#region packages/contracts/src/site.ts
/** What each kind of report is called. */
const REPORT_NAMES = {
	daily: "日报",
	weekly: "周报",
	monthly: "月报"
};
const REPORT_NAMES_EN = {
	daily: "Daily",
	weekly: "Weekly",
	monthly: "Monthly"
};
function reportName(kind, lang = "zh") {
	return lang === "en" ? REPORT_NAMES_EN[kind] : REPORT_NAMES[kind];
}
//#endregion
//#region apps/web/app/lib/hydration.ts
let hydrated = false;
/** True once the page has hydrated: a component mounting now is not part of the server's HTML. */
function isHydrated() {
	return hydrated;
}
/** True when this component mounted after the first hydration, so an entrance animation is safe. */
function useEntrance() {
	const [entrance] = useState(isHydrated);
	return entrance;
}
//#endregion
//#region apps/web/app/lib/motion.ts
/** Whether the reader asked for reduced motion: still drawings, no animations, instant jumps. */
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
//#endregion
//#region apps/web/app/components/ui/Tabs.tsx
/** Where each switch's thumb sat when it last left, relative to its track. */
const thumbs = /* @__PURE__ */ new Map();
function placeOf(el) {
	const tab = el.parentElement.getBoundingClientRect();
	const track = el.closest("[data-pill-track]")?.getBoundingClientRect();
	return {
		left: tab.left - (track?.left ?? 0),
		width: tab.width,
		at: Date.now()
	};
}
/**
* The white thumb inside the chosen option. It is rendered in place (so it is right without
* JavaScript) and, when the choice moves, glides over from where the previous thumb was.
*/
function Thumb({ id }) {
	const ref = useRef(null);
	const entrance = useEntrance();
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		const now = placeOf(el);
		const prev = thumbs.get(id);
		if (entrance && !reducedMotion() && prev && now.at - prev.at < 1e3 && (prev.left !== now.left || prev.width !== now.width) && el.animate) el.animate([{
			transform: `translateX(${prev.left - now.left}px)`,
			width: `${prev.width}px`
		}, {
			transform: "translateX(0)",
			width: `${now.width}px`
		}], {
			duration: 300,
			easing: "cubic-bezier(0.25, 1, 0.5, 1)"
		});
		return () => {
			thumbs.set(id, placeOf(el));
		};
	}, [id, entrance]);
	return /* @__PURE__ */ jsx("span", {
		ref,
		className: "absolute inset-0 rounded-full bg-surface shadow-[var(--shadow-thumb)] ring-1 ring-line dark:bg-raised"
	});
}
const SIZES = {
	md: "h-11 px-4 text-[14px] lg:h-9",
	sm: "h-11 px-3.5 text-[13px] lg:h-8",
	xs: "h-11 px-3 text-[12.5px] lg:h-7"
};
/**
* The site's one switch control: a grey pill track with a white thumb that glides to the chosen
* option. Boards, categories, sources, report kinds, page sections and language all use it, so every
* switch looks and moves the same. Scrolls sideways when it runs out of room; `fill` spreads the
* options evenly across the available width.
*/
function PillTabs({ items, active, onSelect, layoutId, size = "md", label, fill = false, wrap = false, className = "" }) {
	const links = items.some((t) => t.to);
	const Track = links ? "nav" : "div";
	const tabRefs = useRef([]);
	const activeIndex = items.findIndex((t) => t.key === active);
	const focusableIndex = activeIndex >= 0 ? activeIndex : 0;
	const onTabKeyDown = (event, index) => {
		if (!items.length) return;
		let next = -1;
		if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % items.length;
		else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + items.length) % items.length;
		else if (event.key === "Home") next = 0;
		else if (event.key === "End") next = items.length - 1;
		if (next < 0) return;
		event.preventDefault();
		tabRefs.current[next]?.focus();
		onSelect?.(items[next].key);
	};
	return /* @__PURE__ */ jsx("div", {
		className: `scrollbar-none max-w-full ${wrap ? "" : "overflow-x-auto"} ${fill ? "w-full" : ""} ${className}`,
		children: /* @__PURE__ */ jsx(Track, {
			"data-pill-track": "",
			"aria-label": label,
			role: links ? void 0 : "tablist",
			className: `${fill ? "grid w-full" : wrap ? "flex w-fit max-w-full flex-wrap" : "inline-flex w-max"} gap-0.5 ${wrap ? "rounded-card" : "rounded-full"} bg-well p-0.5 lg:p-[3px] ring-1 ring-inset ring-line-soft`,
			style: fill ? { gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` } : void 0,
			children: items.map((t, index) => {
				const on = t.key === active;
				const inner = /* @__PURE__ */ jsxs(Fragment, { children: [on && /* @__PURE__ */ jsx(Thumb, { id: layoutId }), /* @__PURE__ */ jsxs("span", {
					className: "relative inline-flex items-center gap-1",
					children: [t.label, t.count !== void 0 && t.count !== null && /* @__PURE__ */ jsx("span", {
						className: `num text-[0.86em] font-normal ${on ? "text-ink-3" : "text-ink-4"}`,
						children: t.count
					})]
				})] });
				const cls = `relative inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-full font-medium outline-offset-1 transition-colors duration-150 active:scale-[0.98] ${SIZES[size]} ${on ? "text-ink" : "text-ink-3 hover:text-ink"}`;
				const TabLink = t.prefetchOnPress ? IntentLink : Link;
				return t.to ? /* @__PURE__ */ jsx(TabLink, {
					to: t.to,
					"data-tab-key": t.key,
					replace: t.replace,
					preventScrollReset: !t.resetScroll,
					"aria-current": on ? "page" : void 0,
					className: cls,
					children: inner
				}, t.key) : /* @__PURE__ */ jsx("button", {
					ref: (el) => {
						tabRefs.current[index] = el;
					},
					type: "button",
					role: "tab",
					"data-tab-key": t.key,
					"aria-selected": on,
					tabIndex: index === focusableIndex ? 0 : -1,
					onClick: () => onSelect?.(t.key),
					onKeyDown: (event) => onTabKeyDown(event, index),
					className: cls,
					children: inner
				}, t.key);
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
const IconChevronRight = (p) => /* @__PURE__ */ jsx(Svg, {
	...p,
	children: /* @__PURE__ */ jsx("path", { d: "M9 6l6 6-6 6" })
});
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
KEYS.starred;
KEYS.read;
KEYS.unreadOnly;
KEYS.theme;
KEYS.font;
const subscribeLang = subscribeKey(KEYS.lang);
KEYS.changelogSeen;
KEYS.recentSearches;
const cache = /* @__PURE__ */ new Map();
function invalidate(key) {
	cache.delete(key);
	emit(key);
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
//#region apps/web/app/lib/format.ts
/** Short weekday label ("Sat" or "周六") for a calendar date (YYYY-MM-DD). */
function weekdayShort(date, lang = "en") {
	return beijingWeekdayShort(date, lang);
}
//#endregion
//#region apps/web/app/features/report/format.ts
const KINDS = [
	"daily",
	"weekly",
	"monthly"
];
const KIND_PATH = {
	daily: "/daily",
	weekly: "/weekly",
	monthly: "/monthly"
};
function reportPath(kind, key) {
	return `${KIND_PATH[kind]}/${key}`;
}
const MONTHS_SHORT_EN = [
	"",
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
const MONTHS_LONG_EN = [
	"",
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December"
];
/**
* The archive column: days grouped by month, weeks by the month their Monday falls in, months by year.
*/
function archiveGroups(kind, index, lang = "en") {
	const groups = [];
	const push = (id, label, e) => {
		const g = groups[groups.length - 1];
		if (g && g.id === id) g.entries.push(e);
		else groups.push({
			id,
			label,
			entries: [e]
		});
	};
	if (kind === "weekly") {
		const byMonth = /* @__PURE__ */ new Map();
		for (const e of index) {
			const m = isoWeekRange(e.key).start.slice(0, 7);
			byMonth.set(m, [...byMonth.get(m) ?? [], e.key]);
		}
		for (const e of index) {
			const m = isoWeekRange(e.key).start.slice(0, 7);
			const wk = [...byMonth.get(m)].sort().indexOf(e.key) + 1;
			const label = lang === "en" ? `${MONTHS_LONG_EN[Number(m.slice(5))]} ${m.slice(0, 4)}` : `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;
			const short = lang === "en" ? `W${wk}` : `第${wk}周`;
			push(m, label, {
				...e,
				short
			});
		}
		return groups;
	}
	for (const e of index) if (kind === "daily") {
		const mNum = Number(e.key.slice(5, 7));
		const dNum = Number(e.key.slice(8, 10));
		const label = lang === "en" ? `${MONTHS_LONG_EN[mNum]} ${e.key.slice(0, 4)}` : `${e.key.slice(0, 4)} 年 ${mNum} 月`;
		const short = lang === "en" ? String(dNum) : `${dNum} 日`;
		push(e.key.slice(0, 7), label, {
			...e,
			short
		});
	} else {
		const mNum = Number(e.key.slice(5, 7));
		const label = lang === "en" ? e.key.slice(0, 4) : `${e.key.slice(0, 4)} 年`;
		const short = lang === "en" ? MONTHS_SHORT_EN[mNum] : `${mNum} 月`;
		push(e.key.slice(0, 4), label, {
			...e,
			short
		});
	}
	return groups;
}
/** An issue's mark in the archive column: a large number over a small word (a month's number stands alone). */
function archiveMark(kind, key, lang = "en") {
	if (kind === "daily") return {
		big: key.slice(8, 10),
		small: weekdayShort(key, lang)
	};
	if (kind === "weekly") {
		const { start } = isoWeekRange(key);
		const m = Number(start.slice(5, 7));
		const d = Number(start.slice(8, 10));
		return {
			big: key.slice(6),
			small: lang === "en" ? `${MONTHS_SHORT_EN[m]} ${d}` : `${m}.${d} 起`
		};
	}
	return {
		big: lang === "en" ? MONTHS_SHORT_EN[Number(key.slice(5, 7))] : key.slice(5, 7),
		small: null
	};
}
//#endregion
//#region apps/web/app/features/report/ReportNav.tsx
function KindSwitch({ kind, phone = false, layoutId = phone ? "report-kind-phone" : "report-kind" }) {
	const lang = useLang();
	return /* @__PURE__ */ jsx(PillTabs, {
		fill: !phone,
		size: phone ? "sm" : "md",
		layoutId,
		label: t(lang, "Switch report frequency", "切换日报、周报、月报"),
		active: kind,
		items: KINDS.map((k) => ({
			key: k,
			label: reportName(k, lang),
			to: KIND_PATH[k],
			resetScroll: phone,
			prefetchOnPress: true
		}))
	});
}
/** Wide desktop archive column: every issue of this kind, grouped, the current one highlighted. */
function ReportArchive({ kind, index, current }) {
	const lang = useLang();
	const groups = archiveGroups(kind, index, lang);
	const openId = groups.find((g) => g.entries.some((e) => e.key === current))?.id ?? groups[0]?.id;
	return /* @__PURE__ */ jsxs("aside", {
		className: "sticky top-0 hidden h-dvh w-[280px] shrink-0 flex-col border-r border-line bg-[color-mix(in_srgb,var(--sidebar)_50%,var(--surface))] pl-5 pr-3 side:flex dark:bg-[color-mix(in_srgb,var(--sidebar)_50%,var(--bg))]",
		children: [
			/* @__PURE__ */ jsx("div", {
				className: "pb-4 pt-8",
				children: /* @__PURE__ */ jsx(KindSwitch, { kind })
			}),
			/* @__PURE__ */ jsx("div", {
				className: "border-b border-line-strong pb-2 pl-1 text-[11.5px] font-semibold tracking-[0.3em] text-ink",
				children: t(lang, "ARCHIVE", "往期")
			}),
			/* @__PURE__ */ jsx("nav", {
				"aria-label": t(lang, `${reportName(kind, lang)} history`, `${reportName(kind, lang)}历史`),
				className: "scrollbar-thin -mr-3 flex-1 overflow-y-auto pb-6 pr-3",
				children: groups.map((g) => /* @__PURE__ */ jsx(ArchiveGroup, {
					g,
					kind,
					current,
					initiallyOpen: g.id === openId
				}, g.id))
			}),
			kind === "daily" && /* @__PURE__ */ jsxs(IntentLink, {
				to: "/daily/archive",
				className: "flex h-12 shrink-0 items-center justify-between border-t border-line pl-1 pr-1.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:text-accent",
				children: [
					t(lang, "Full Daily Archive", "日报合订本"),
					" ",
					/* @__PURE__ */ jsx(IconChevronRight, { size: 14 })
				]
			})
		]
	});
}
/** Closed daily months keep only keys; titles load when opened, and the full archive is SSR. */
function ArchiveGroup({ g, kind, current, initiallyOpen }) {
	const lang = useLang();
	const [open, setOpen] = useState(initiallyOpen);
	useEffect(() => setOpen(initiallyOpen), [initiallyOpen]);
	const [loaded, setLoaded] = useState(null);
	useEffect(() => {
		if (!open || loaded || kind !== "daily" || !g.entries.some((e) => e.title === void 0)) return;
		const controller = new AbortController();
		fetch(`/api/site/reports/daily/months/${g.id}`, { signal: controller.signal }).then((r) => r.ok ? r.json() : null).then((data) => {
			if (data && !controller.signal.aborted) setLoaded(data.items);
		}).catch(() => {});
		return () => controller.abort();
	}, [
		open,
		kind,
		g.id,
		loaded
	]);
	const entries = loaded ?? g.entries;
	const mark = (key) => archiveMark(kind, key, lang);
	return /* @__PURE__ */ jsxs("details", {
		open,
		onToggle: (event) => setOpen(event.currentTarget.open),
		className: "disclosure group/month border-b border-line",
		children: [
			/* @__PURE__ */ jsxs("summary", {
				className: "flex h-11 items-center gap-1.5 pl-1 pr-1.5 text-[13px] text-ink transition-colors hover:text-accent",
				children: [
					/* @__PURE__ */ jsx(IconChevronRight, {
						size: 14,
						className: "text-ink-4 transition-transform duration-200 group-open/month:rotate-90"
					}),
					/* @__PURE__ */ jsx("span", {
						className: "flex-1 font-semibold",
						children: g.label
					}),
					/* @__PURE__ */ jsx("span", {
						className: "num text-[11.5px] text-ink-4",
						children: g.entries.length
					})
				]
			}),
			(kind !== "daily" || open) && /* @__PURE__ */ jsx("ul", {
				className: "space-y-0.5 pb-3",
				children: entries.map((e) => {
					const on = e.key === current;
					const entryTitle = pickLocalized(lang, e.titleEn, e.title);
					return /* @__PURE__ */ jsx("li", { children: /* @__PURE__ */ jsxs(IntentLink, {
						to: reportPath(kind, e.key),
						"aria-current": on ? "page" : void 0,
						title: entryTitle ?? void 0,
						className: `group flex gap-3 rounded-tile py-2.5 pl-2.5 pr-2 transition-colors ${on ? "bg-accent-soft" : "hover:bg-bg-sunk"}`,
						children: [/* @__PURE__ */ jsxs("span", {
							className: "flex w-8 shrink-0 flex-col items-center",
							children: [/* @__PURE__ */ jsx("span", {
								className: `num text-[19px] font-black leading-none tracking-[-0.03em] ${on ? "text-accent" : "text-ink"}`,
								children: mark(e.key).big
							}), mark(e.key).small && /* @__PURE__ */ jsx("span", {
								className: "mt-1 whitespace-nowrap text-[10px] leading-none text-ink-4",
								children: mark(e.key).small
							})]
						}), /* @__PURE__ */ jsx("span", {
							className: `line-clamp-2 min-w-0 text-[12.5px] leading-[18px] transition-colors ${on ? "font-semibold text-ink" : "text-ink-2 group-hover:text-ink"}`,
							children: entryTitle ?? `${reportName(kind, lang)} ${e.key}`
						})]
					}) }, e.key);
				})
			}),
			kind === "daily" && !open && /* @__PURE__ */ jsx("noscript", { children: /* @__PURE__ */ jsx("a", {
				href: "/daily/archive",
				children: t(lang, "View full daily archive", "查看完整日报归档")
			}) })
		]
	});
}
//#endregion
//#region deploy/pages/archive-renderer.tsx
function renderReportArchive(kind, index, current, lang = "en") {
	return renderToStaticMarkup(/* @__PURE__ */ jsx(LanguageProvider, {
		initialLang: lang,
		children: /* @__PURE__ */ jsx(MemoryRouter, { children: /* @__PURE__ */ jsx(ReportArchive, {
			kind,
			index,
			current
		}) })
	}));
}
//#endregion
export { renderReportArchive };
