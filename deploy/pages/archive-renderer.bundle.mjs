import { renderToStaticMarkup } from "react-dom/server";
import { Link, MemoryRouter, PrefetchPageLinks, UNSAFE_DataRouterContext, UNSAFE_FrameworkContext, useHref, useLocation } from "react-router";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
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
function beijingWeekday(date) {
	return WEEKDAYS[(/* @__PURE__ */ new Date(`${date}T00:00:00Z`)).getUTCDay()];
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
`${SITE.name}`, `${SITE.name}${SITE.description}`, `${SITE.name}${EDITION_WHEN.daily}`, `${{
	/** 模型写的那句理由叫什么：卡片、详情页、Markdown 导出、给 Agent 的回答和群推送都用它。 */
	reasonLabel: "推荐理由",
	/** 读者在网页和分享图上看不看得到 AI 评分。只管显示：公开 API 和 MCP 的数据照样带 score，后台照常显示。 */
	showScore: true
}.reasonLabel}`, `${EDITION_WHEN.daily}${EDITION_WHEN.weekly}${EDITION_WHEN.monthly}`, `${SITE.name}`;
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
//#endregion
//#region industry/taxonomy.ts
const RELEASE = {
	category: "game-releases",
	tag: "游戏发售",
	unit: "款新作"
};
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
/** "周六" of a calendar date (YYYY-MM-DD). */
function weekdayShort(date) {
	return beijingWeekday(date).replace("星期", "周");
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
const { measure, noun } = REPORTS.entry;
`${measure}${noun}`;
/**
* The archive column: days grouped by month, weeks by the month their Monday falls in ("第2周"),
* months by year. Newest first, as the index comes.
*/
function archiveGroups(kind, index) {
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
			const weeks = [...byMonth.get(m)].sort();
			push(m, `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`, {
				...e,
				short: `第${weeks.indexOf(e.key) + 1}周`
			});
		}
		return groups;
	}
	for (const e of index) if (kind === "daily") push(e.key.slice(0, 7), `${e.key.slice(0, 4)} 年 ${Number(e.key.slice(5, 7))} 月`, {
		...e,
		short: `${Number(e.key.slice(8, 10))} 日`
	});
	else push(e.key.slice(0, 4), `${e.key.slice(0, 4)} 年`, {
		...e,
		short: `${Number(e.key.slice(5, 7))} 月`
	});
	return groups;
}
/** An issue's mark in the archive column: a large number over a small word (a month's number stands alone). */
function archiveMark(kind, key) {
	if (kind === "daily") return {
		big: key.slice(8, 10),
		small: weekdayShort(key)
	};
	if (kind === "weekly") {
		const { start } = isoWeekRange(key);
		return {
			big: key.slice(6),
			small: `${Number(start.slice(5, 7))}.${Number(start.slice(8, 10))} 起`
		};
	}
	return {
		big: key.slice(5, 7),
		small: null
	};
}
`${EDITION_WHEN.daily}`;
/**
* The masthead's figures, in the order a reader wants them, in the site's words (REPORTS). Releases of the
* pack's headline launch kind (RELEASE, "个新模型" for AI) count only where the pack has one; zero is left out.
*/
const UNITS = REPORTS.metricUnits;
[
	UNITS.sourcesCount,
	UNITS.firstPartyEvents,
	...RELEASE ? [["modelsReleased", RELEASE.unit]] : [],
	UNITS.selectedCount,
	UNITS.reportsCovered
];
`${REPORTS.motto}`, `${REPORTS.motto}`, `${REPORTS.motto}`;
//#endregion
//#region apps/web/app/features/report/ReportNav.tsx
/**
* 日报 / 周报 / 月报 as the site's pill switch: spread across the archive column, or compact in the phone bar
* (opening at the top). Every place keeps its own layoutId: all of them stay mounted, hidden by width.
*/
function KindSwitch({ kind, phone = false, layoutId = phone ? "report-kind-phone" : "report-kind" }) {
	return /* @__PURE__ */ jsx(PillTabs, {
		fill: !phone,
		size: phone ? "sm" : "md",
		layoutId,
		label: "切换日报、周报、月报",
		active: kind,
		items: KINDS.map((k) => ({
			key: k,
			label: REPORT_NAMES[k],
			to: KIND_PATH[k],
			resetScroll: phone,
			prefetchOnPress: true
		}))
	});
}
/** Wide desktop archive column: every issue of this kind, grouped, the current one highlighted. */
function ReportArchive({ kind, index, current }) {
	const groups = archiveGroups(kind, index);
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
				children: "往期"
			}),
			/* @__PURE__ */ jsx("nav", {
				"aria-label": `${REPORT_NAMES[kind]}历史`,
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
				children: ["日报合订本 ", /* @__PURE__ */ jsx(IconChevronRight, { size: 14 })]
			})
		]
	});
}
/** Closed daily months keep only keys; titles load when opened, and the full archive is SSR. */
function ArchiveGroup({ g, kind, current, initiallyOpen }) {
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
	const mark = (key) => archiveMark(kind, key);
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
					return /* @__PURE__ */ jsx("li", { children: /* @__PURE__ */ jsxs(IntentLink, {
						to: reportPath(kind, e.key),
						"aria-current": on ? "page" : void 0,
						title: e.title ?? void 0,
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
							children: e.title ?? `${REPORT_NAMES[kind]} ${e.key}`
						})]
					}) }, e.key);
				})
			}),
			kind === "daily" && !open && /* @__PURE__ */ jsx("noscript", { children: /* @__PURE__ */ jsx("a", {
				href: "/daily/archive",
				children: "查看完整日报归档"
			}) })
		]
	});
}
//#endregion
//#region deploy/pages/archive-renderer.tsx
function renderReportArchive(kind, index, current) {
	return renderToStaticMarkup(/* @__PURE__ */ jsx(MemoryRouter, { children: /* @__PURE__ */ jsx(ReportArchive, {
		kind,
		index,
		current
	}) }));
}
//#endregion
export { renderReportArchive };
