import { renderToStaticMarkup } from "react-dom/server";
import { Link, MemoryRouter } from "react-router";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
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
const IconArrowRight = (p) => /* @__PURE__ */ jsx(Svg, {
	...p,
	children: /* @__PURE__ */ jsx("path", { d: "M5 12h14M13 6l6 6-6 6" })
});
const IconTrendUp = (p) => /* @__PURE__ */ jsxs(Svg, {
	...p,
	children: [/* @__PURE__ */ jsx("path", { d: "M3 17l6-6 4 4 8-8" }), /* @__PURE__ */ jsx("path", { d: "M15 7h6v6" })]
});
const IconTrendDown = (p) => /* @__PURE__ */ jsxs(Svg, {
	...p,
	children: [/* @__PURE__ */ jsx("path", { d: "M3 7l6 6 4-4 8 8" }), /* @__PURE__ */ jsx("path", { d: "M15 17h6v-6" })]
});
const IconMinus = (p) => /* @__PURE__ */ jsx(Svg, {
	...p,
	children: /* @__PURE__ */ jsx("path", { d: "M5 12h14" })
});
//#endregion
//#region packages/contracts/src/site.ts
/** The image proxy's AVIF variant of a rendition: its mode with this suffix, under the rendition's own signature. */
const AVIF_MODE_SUFFIX = "-avif";
/** A proxied srcset's candidates as their AVIF variants, for a <picture> source ahead of the img's own. */
function avifCandidates(srcSet) {
	return srcSet.replace(/([?&]mode=[a-z0-9-]+)(?=&)/g, `$1${AVIF_MODE_SUFFIX}`);
}
//#endregion
//#region apps/web/app/lib/format.ts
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
//#region apps/web/app/features/hot/Faces.tsx
/**
* Who is talking about a hot story.
*/
function Faces({ participants, total, size = 24, interactive = true }) {
	const lang = useLang();
	const shown = participants.filter((p) => p.kind === "editorial").slice(0, 6);
	const rest = total - shown.length;
	const names = participants.map((p) => p.name).join(lang === "en" ? ", " : "、");
	const faces = /* @__PURE__ */ jsxs(Fragment, { children: [shown.map((p, i) => /* @__PURE__ */ jsx("span", {
		className: `rounded-full ring-2 ring-surface ${i ? "-ml-1.5" : ""}`,
		children: /* @__PURE__ */ jsx(SourceAvatar, {
			name: p.name,
			iconUrl: p.iconUrl,
			iconSrcSet: p.iconSrcSet,
			size
		})
	}, p.name)), rest > 0 && /* @__PURE__ */ jsxs("span", {
		className: "-ml-1.5 inline-flex items-center justify-center rounded-full bg-bg-sunk px-1.5 text-[10.5px] font-medium text-ink-3 ring-2 ring-surface dark:bg-bg-muted",
		style: {
			height: size,
			minWidth: size
		},
		children: ["+", rest]
	})] });
	if (!interactive) return /* @__PURE__ */ jsx("span", {
		className: "relative z-10 flex shrink-0 items-center",
		title: names,
		children: faces
	});
	return /* @__PURE__ */ jsx(FacesButton, {
		participants,
		total,
		names,
		children: faces
	});
}
function FacesButton({ participants, total, names, children }) {
	const lang = useLang();
	const [at, setAt] = useState(null);
	const open = at !== null;
	const root = useRef(null);
	const popup = useRef(null);
	const id = useId();
	useEffect(() => {
		if (!open) return;
		const close = () => setAt(null);
		const onDown = (e) => {
			if (!root.current?.contains(e.target) && !popup.current?.contains(e.target)) close();
		};
		const onKey = (e) => e.key === "Escape" && close();
		document.addEventListener("pointerdown", onDown);
		document.addEventListener("keydown", onKey);
		window.addEventListener("scroll", close, { passive: true });
		window.addEventListener("resize", close);
		return () => {
			document.removeEventListener("pointerdown", onDown);
			document.removeEventListener("keydown", onKey);
			window.removeEventListener("scroll", close);
			window.removeEventListener("resize", close);
		};
	}, [open]);
	const listed = [...participants.filter((p) => p.kind === "editorial"), ...participants.filter((p) => p.kind !== "editorial")];
	const more = total - participants.length;
	return /* @__PURE__ */ jsxs("span", {
		ref: root,
		className: "relative z-10 inline-flex shrink-0",
		children: [/* @__PURE__ */ jsx("button", {
			type: "button",
			title: names,
			"aria-expanded": open,
			"aria-controls": id,
			"aria-label": t(lang, `${total} participants, view list`, `${total} 位参与者，查看名单`),
			onClick: (e) => {
				e.preventDefault();
				e.stopPropagation();
				if (open) return setAt(null);
				const r = e.currentTarget.getBoundingClientRect();
				const below = window.innerHeight - r.bottom > 240;
				setAt({
					top: below ? r.bottom + 6 : Math.max(8, r.top - 6 - 240),
					left: Math.min(Math.max(8, r.left), document.documentElement.clientWidth - 248)
				});
			},
			className: "-m-1 flex items-center rounded-full p-1 outline-offset-2",
			children
		}), open && createPortal(/* @__PURE__ */ jsxs("span", {
			ref: popup,
			id,
			role: "dialog",
			"aria-label": t(lang, "Sources covering this story", "参与讨论的来源"),
			style: at,
			className: "fixed z-50 max-h-[240px] w-[240px] overflow-y-auto rounded-control border border-line bg-raised p-3 text-[12.5px] leading-relaxed text-ink-2 shadow-[var(--shadow-pop)]",
			children: [/* @__PURE__ */ jsx("span", {
				className: "block",
				children: listed.map((p) => p.name).join(lang === "en" ? ", " : "、")
			}), more > 0 && /* @__PURE__ */ jsx("span", {
				className: "mt-2 block text-[11.5px] text-ink-4",
				children: t(lang, `${more} more not listed`, `另有 ${more} 位未列出`)
			})]
		}), document.body)]
	});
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
//#region apps/web/app/features/feed/HotTopics.tsx
const RANK_COLOR = [
	"text-[15px] font-black text-rank-1",
	"text-[15px] font-black text-rank-2",
	"text-[15px] font-black text-rank-3"
];
function hrefOf(e) {
	return e.storyPublicId ? `/story/${e.storyPublicId}` : e.itemId ? `/items/${e.itemId}` : "/hot";
}
/** Where the heat is heading, as a small arrow (a New mark for a story new to the ranking). */
function TrendMark({ trend }) {
	const lang = useLang();
	if (trend === "up") return /* @__PURE__ */ jsx(IconTrendUp, {
		size: 14,
		strokeWidth: 2.2,
		className: "text-hot",
		"aria-label": t(lang, "Rising heat", "热度上升")
	});
	if (trend === "down") return /* @__PURE__ */ jsx(IconTrendDown, {
		size: 14,
		strokeWidth: 2.2,
		className: "text-ink-4",
		"aria-label": t(lang, "Cooling heat", "热度回落")
	});
	if (trend === "new") return /* @__PURE__ */ jsx("span", {
		className: "rounded-full bg-accent-soft px-1.5 text-[10.5px] font-semibold leading-4 text-accent",
		children: t(lang, "New", "新")
	});
	if (trend === "unknown") return null;
	return /* @__PURE__ */ jsx(IconMinus, {
		size: 14,
		strokeWidth: 2.2,
		className: "text-ink-4",
		"aria-label": t(lang, "Steady", "热度持平")
	});
}
/**
* The top of the hot ranking on the home page.
*/
function HotTopics({ entries }) {
	const lang = useLang();
	if (entries.length === 0) return null;
	return /* @__PURE__ */ jsxs("section", {
		"aria-labelledby": "hot-topics",
		className: "card relative mb-4 overflow-hidden bg-[radial-gradient(120%_90%_at_100%_0%,var(--hot-soft),transparent_55%)] px-3.5 pb-1 pt-2.5 lg:mb-6 lg:px-5 lg:pb-2 lg:pt-3.5",
		children: [/* @__PURE__ */ jsxs("div", {
			className: "flex items-center justify-between lg:mb-1",
			children: [/* @__PURE__ */ jsxs("h2", {
				id: "hot-topics",
				className: "flex items-center gap-2 text-[14px] font-semibold text-ink",
				children: [/* @__PURE__ */ jsxs("span", {
					className: "relative flex size-2",
					"aria-hidden": "true",
					children: [/* @__PURE__ */ jsx("span", { className: "absolute inline-flex size-full animate-ping rounded-full bg-hot opacity-40" }), /* @__PURE__ */ jsx("span", { className: "relative inline-flex size-2 rounded-full bg-hot" })]
				}), t(lang, "Trending Now", "当前热点")]
			}), /* @__PURE__ */ jsxs(Link, {
				to: "/hot",
				className: "group -my-2 -mr-1.5 inline-flex h-10 items-center gap-1 px-1.5 text-[12.5px] text-ink-3 transition-colors hover:text-accent lg:my-0 lg:mr-0 lg:h-auto lg:px-0",
				children: [
					t(lang, "Full chart", "完整榜单"),
					" ",
					/* @__PURE__ */ jsx(IconArrowRight, {
						size: 13,
						className: "transition-transform duration-200 group-hover:translate-x-0.5"
					})
				]
			})]
		}), /* @__PURE__ */ jsx("ol", { children: entries.slice(0, 5).map((e, i) => {
			const title = pickLocalized(lang, e.titleEn, e.title) ?? e.title;
			return /* @__PURE__ */ jsx("li", {
				className: i >= 3 ? "max-sm:hidden" : void 0,
				children: /* @__PURE__ */ jsxs(Link, {
					viewTransition: true,
					to: hrefOf(e),
					className: "group -mx-2 grid min-h-10 sm:min-h-0 grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-x-3 rounded-tile px-2 py-1.5 transition-colors hover:bg-bg-sunk/70 active:bg-bg-sunk sm:grid-cols-[20px_minmax(0,1fr)_120px_64px_20px] sm:gap-x-4 sm:py-2 dark:hover:bg-bg-muted/40",
					children: [
						/* @__PURE__ */ jsx("span", {
							className: `num text-center leading-none ${RANK_COLOR[i] ?? "text-[14px] font-bold text-rank-rest"}`,
							children: e.rank
						}),
						/* @__PURE__ */ jsxs("span", {
							className: "flex min-w-0 items-center gap-2",
							children: [/* @__PURE__ */ jsx(ContentImage, {
								image: e.image,
								alt: t(lang, `${title} illustration`, `${title}配图`),
								linked: false,
								eager: i < 3,
								maxWidth: 336,
								sizes: "40px",
								className: "w-10 max-h-10"
							}), /* @__PURE__ */ jsx("span", {
								className: "line-clamp-1 min-w-0 text-[14.5px] font-semibold leading-[1.5] text-ink transition-colors group-hover:text-accent lg:text-[14px]",
								children: title
							})]
						}),
						/* @__PURE__ */ jsx("span", {
							className: "hidden justify-end sm:flex",
							children: /* @__PURE__ */ jsx(Faces, {
								participants: e.participants,
								total: e.participantCount,
								size: 20,
								interactive: false
							})
						}),
						/* @__PURE__ */ jsxs("span", {
							className: "flex items-center justify-end gap-2.5 sm:contents",
							children: [/* @__PURE__ */ jsxs("span", {
								className: "whitespace-nowrap text-right text-[12.5px] text-ink-4",
								title: t(lang, "Heat index", "热度指数"),
								children: [
									/* @__PURE__ */ jsx("span", {
										className: "num text-[13.5px] font-semibold text-ink-2",
										children: Math.round(e.heat)
									}),
									" ",
									t(lang, "heat", "热度")
								]
							}), /* @__PURE__ */ jsx("span", {
								className: "flex w-5 justify-center",
								children: /* @__PURE__ */ jsx(TrendMark, { trend: e.trend })
							})]
						})
					]
				})
			}, e.rank);
		}) })]
	});
}
//#endregion
//#region deploy/pages/hot-renderer.tsx
function renderHotStrip(entries, lang = "en") {
	return renderToStaticMarkup(/* @__PURE__ */ jsx(LanguageProvider, {
		initialLang: lang,
		children: /* @__PURE__ */ jsx(MemoryRouter, { children: /* @__PURE__ */ jsx(HotTopics, { entries }) })
	}));
}
//#endregion
export { renderHotStrip };
