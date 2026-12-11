// Zero-cost rule-based migration of legacy 7-category / flat-tag rows in `analyses` and
// `editorial_overrides` to the unified 6-category / 4-tier taxonomy, followed by rebuilding
// `publications` and `pool_search` via `publishArticleTx`.
//
// Usage:
//   node --env-file=.env scripts/backfill-taxonomy.ts --dry-run
//   node --env-file=.env scripts/backfill-taxonomy.ts --apply
import { parseArgs } from "node:util";
import { originalPostCopy } from "@gamesnews/backend/content/posts";
import { closeDb, sql } from "@gamesnews/backend/db";
import { normalizeTags, resolveTaxonomy } from "@gamesnews/backend/editorial/vocabulary";
import { publishArticleTx } from "@gamesnews/backend/publication/publish";
import { CATEGORIES, ENTITIES, type TaxonomyCategoryKey } from "@gamesnews/industry/taxonomy";

const LEGACY_CATEGORY_MAP: Readonly<Record<string, TaxonomyCategoryKey>> = {
  "game-releases": "releases",
  "game-updates": "updates",
  "game-offers": "deals",
  "platform-offers": "hardware",
  industry: "industry",
  opinion: "reviews",
  tip: "reviews",
  releases: "releases",
  updates: "updates",
  deals: "deals",
  hardware: "hardware",
  reviews: "reviews",
};

const PLATFORM_MAP: Readonly<Record<string, string>> = {
  PC: "PC",
  主机: "主机",
  Switch: "主机",
  掌机: "掌机",
  手游: "手游",
  VR: "VR",
};

const TOPIC_PASSTHROUGH = new Set([
  "独立游戏",
  "RPG",
  "动作游戏",
  "策略游戏",
  "多人联机",
  "跨平台",
  "无障碍",
  "附带优惠",
  "硬件外设",
]);

const DRIVER_OR_OS_RE = /驱动|Driver|WHQL|固件|Firmware|SteamOS|SteamVR|Reflex|DLSS|FSR|NDSR|RTX Remix|升频|路径追踪/i;
const PLATFORM_FEATURE_RE = /Steam Beta|客户端|云游戏|Dynamic Backgrounds|Windows 应用|Windows PC 游戏规划|成就|社区市场|精彩回顾|年度回顾|应用登陆/i;
const INTERVIEW_RE = /专访|访谈|深谈|interview/i;
const ANALYSIS_RE = /解析|拆解|特稿|观察|前瞻|夜话|分析|deep dive|retrospective|talks/i;
const HARDWARE_TOPIC_RE = /(?:显示器|显卡|处理器|主板|散热器?|机箱|电源|游戏本|台式整机|整机|机械键盘|游戏鼠标|游戏耳机|电竞椅|采集卡|扩展坞|RTX\s?\d{4}|RX\s?\d{4}|Core\s+Ultra\s+\d|Ryzen\s+\d|KTC\s+[A-Z0-9]|ASUS\s+ROG|MSI\s+MPG|LG\s+UltraGear|Alienware\s+AW|iBUYPOWER|DualSense|Xbox\s+Elite)/i;

function inferHardwareSubtype(title: string): string {
  if (DRIVER_OR_OS_RE.test(title)) return "系统与驱动";
  if (PLATFORM_FEATURE_RE.test(title)) return "平台功能";
  return "硬件新品";
}

function inferReviewSubtype(title: string): string {
  if (INTERVIEW_RE.test(title)) return "专访";
  if (ANALYSIS_RE.test(title)) return "深度分析";
  return "评测实测";
}

export interface LegacyClassificationInput {
  category: string | null;
  tags: readonly string[];
  subjects: readonly string[];
  scope?: string | null;
  title?: string;
}

export interface MigratedClassification {
  category: TaxonomyCategoryKey | null;
  tags: string[];
  subjects: string[];
}

/** Pure rule-based mapper from legacy 7-category / flat tags to the unified 6-category / 4-tier taxonomy. */
export function migrateLegacyClassification(input: LegacyClassificationInput): MigratedClassification {
  const title = input.title ?? "";
  let mappedCategory: TaxonomyCategoryKey | null = input.category ? (LEGACY_CATEGORY_MAP[input.category] ?? null) : null;
  const scope = input.scope === "single" || input.scope === "composite" ? input.scope : "unknown";

  let subtype: string | null = null;
  const GENERIC_SUBTYPES = new Set(["新作公布", "版本更新", "折扣促销", "行业动态", "平台功能", "评测实测"]);
  const pickSubtype = (next: string) => {
    if (!subtype || (GENERIC_SUBTYPES.has(subtype) && !GENERIC_SUBTYPES.has(next))) {
      subtype = next;
    }
  };
  const platforms: string[] = [];
  const topics: string[] = [];
  let hadLegacyHardware = false;

  const cleanedTags = input.tags.map((raw) => raw.trim().replace(/^#/, "")).filter(Boolean);
  const hasTag = (name: string) => cleanedTags.includes(name);

  for (const t of cleanedTags) {
    if (t === "游戏硬件" || t === "硬件外设") {
      hadLegacyHardware = true;
      continue;
    }
    if (t === "其他" || t === "游戏推荐" || t.startsWith("entity:")) continue;

    if (PLATFORM_MAP[t]) {
      const p = PLATFORM_MAP[t]!;
      if (!platforms.includes(p)) platforms.push(p);
      continue;
    }

    if (TOPIC_PASSTHROUGH.has(t)) {
      if (!topics.includes(t)) topics.push(t);
      continue;
    }

    if (t === "优惠" || t === "折扣促销") {
      if (mappedCategory === "deals") pickSubtype("折扣促销");
      else if (!topics.includes("附带优惠")) topics.push("附带优惠");
      continue;
    }

    if (t === "限时免费") {
      if (mappedCategory === "deals" || mappedCategory === null) pickSubtype("限时免费");
      else if (!topics.includes("附带优惠")) topics.push("附带优惠");
      continue;
    }

    if (t === "游戏订阅" || t === "订阅阵容") {
      if (mappedCategory === "deals" || mappedCategory === null) pickSubtype("订阅阵容");
      continue;
    }

    if (t === "抢先体验") {
      if (
        (mappedCategory === "releases" || mappedCategory === null)
        && ((!hasTag("新作公布") && !hasTag("测试/试玩")) || hasTag("游戏发售"))
      ) {
        pickSubtype("抢先体验");
      }
      continue;
    }

    if (t === "新作公布" || t === "游戏发售" || t === "测试/试玩") {
      if (mappedCategory === "releases" || mappedCategory === null) {
        pickSubtype(t === "游戏发售" && hasTag("抢先体验") ? "抢先体验" : t);
      }
      continue;
    }

    if (t === "游戏更新" || t === "版本更新") {
      if (mappedCategory === "updates" || mappedCategory === null) pickSubtype("版本更新");
      continue;
    }

    if (t === "DLC" || t === "DLC/资料片") {
      pickSubtype("DLC/资料片");
      continue;
    }

    if (t === "服务变更") {
      pickSubtype("服务变更");
      continue;
    }

    if (t === "攻略" || t === "实用攻略") {
      pickSubtype("实用攻略");
      continue;
    }

    if (t === "评测" || t === "评测实测") {
      if (mappedCategory === "reviews" || mappedCategory === "hardware" || mappedCategory === null) {
        if (mappedCategory === "hardware") {
          mappedCategory = "reviews";
          subtype = null;
        }
        pickSubtype(t === "评测实测" ? "评测实测" : inferReviewSubtype(title));
      }
      continue;
    }

    if (t === "专访" || t === "深度分析") {
      pickSubtype(t);
      continue;
    }

    if (t === "电竞" || t === "电竞赛事") {
      if (mappedCategory === "industry" || mappedCategory === null) pickSubtype("电竞赛事");
      continue;
    }

    if (t === "政策/监管" || t === "政策监管") {
      if (mappedCategory === "industry" || mappedCategory === null) pickSubtype("政策监管");
      continue;
    }

    if (t === "开发工具" || t === "开发技术") {
      if (mappedCategory === "industry" || mappedCategory === null) pickSubtype("开发技术");
      continue;
    }

    if (t === "展会与奖项") {
      if (mappedCategory === "industry" || mappedCategory === null) pickSubtype("展会与奖项");
      continue;
    }

    if (t === "行业动态") {
      if (mappedCategory === "industry" || mappedCategory === null) pickSubtype("行业动态");
      continue;
    }

    if (t === "平台动态" || t === "平台功能" || t === "硬件新品" || t === "系统与驱动") {
      if (mappedCategory === "hardware" || mappedCategory === null) {
        pickSubtype(t === "平台动态" ? inferHardwareSubtype(title) : t);
      }
      continue;
    }
  }

  if (mappedCategory === "hardware" && !subtype) {
    subtype = inferHardwareSubtype(title);
  }
  if (mappedCategory === "reviews" && !subtype) {
    subtype = input.category === "tip" ? "实用攻略" : inferReviewSubtype(title);
  }
  if (
    mappedCategory !== null
    && mappedCategory !== "hardware"
    && (hadLegacyHardware || ((mappedCategory === "reviews" || mappedCategory === "deals") && HARDWARE_TOPIC_RE.test(title)))
    && !topics.includes("硬件外设")
  ) {
    topics.push("硬件外设");
  }

  const resolved = resolveTaxonomy({
    category: mappedCategory,
    subtype,
    platforms,
    topics,
    subjects: input.subjects,
    scope,
  });

  return {
    category: resolved.category,
    tags: resolved.tags,
    subjects: resolved.subjects,
  };
}

interface AnalysisMigrationRow {
  id: number;
  article_id: string;
  category: string | null;
  tags: string[];
  subjects: string[];
  scope: string | null;
  title: string;
}

interface OverrideMigrationRow {
  article_id: string;
  fields: Record<string, unknown>;
}

interface ReportMigrationRow {
  id: number;
  kind: string;
  key: string;
  content: Record<string, unknown>;
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/** Exact 5 renamed standard section headings from legacy reports -> current CATEGORIES section labels. */
const LEGACY_REPORT_SECTIONS: Readonly<Record<string, { label: string; labelEn: string }>> = {
  "新作与发售": { label: "新作发售", labelEn: "New Releases" },
  "更新与 DLC": { label: "版本更新", labelEn: "Updates & DLC" },
  "游戏硬件": { label: "硬件与平台", labelEn: "Hardware & Platforms" },
  "行业动态": { label: "行业与赛事", labelEn: "Industry & Esports" },
  "攻略与评测": { label: "评测与深度", labelEn: "Reviews & Guides" },
};
const SECTION_ORDER: readonly string[] = [...new Set(CATEGORIES.map((c) => c.section))];
const STANDARD_SECTION_SET = new Set<string>(SECTION_ORDER);
const STANDARD_SECTION_EN: Readonly<Record<string, string>> = Object.fromEntries(
  CATEGORIES.map((c) => [c.section, (c as { section: string; sectionEn?: string }).sectionEn ?? c.section]),
);

/** Migrates only `category` and `tags` inside an editorial override, preserving all other fields and `entity:*` markers. */
export function migrateOverrideFields(
  fields: Record<string, unknown>,
  fallbackCategory: string | null = null,
): { next: Record<string, unknown>; changed: boolean } {
  const next: Record<string, unknown> = { ...fields };
  let changed = false;

  if (typeof fields.category === "string") {
    const mapped = LEGACY_CATEGORY_MAP[fields.category] ?? fields.category;
    if (mapped !== fields.category) {
      next.category = mapped;
      changed = true;
    }
  }

  if (Array.isArray(fields.tags)) {
    const entityMarkers: string[] = [];
    const visibleRaw: string[] = [];
    for (const raw of fields.tags) {
      const value = String(raw).trim();
      const entityMatch = /^entity:(.+)$/.exec(value);
      if (entityMatch) {
        const entityId = entityMatch[1]!.toLowerCase();
        if (entityId in ENTITIES) {
          const canonical = `entity:${entityId}`;
          if (!entityMarkers.includes(canonical)) entityMarkers.push(canonical);
        }
      } else if (value && value !== "其他" && value !== "游戏推荐") {
        visibleRaw.push(value === "Switch" ? "主机" : value);
      }
    }

    if ((visibleRaw.includes("新作公布") || visibleRaw.includes("测试/试玩")) && !visibleRaw.includes("游戏发售")) {
      const filtered = visibleRaw.filter((t) => t !== "抢先体验");
      visibleRaw.splice(0, visibleRaw.length, ...filtered);
    } else if (visibleRaw.includes("游戏发售") && visibleRaw.includes("抢先体验")) {
      const filtered = visibleRaw.filter((t) => t !== "游戏发售");
      visibleRaw.splice(0, visibleRaw.length, ...filtered);
    }

    let mappedCategory =
      typeof next.category === "string"
        ? next.category
        : fallbackCategory && LEGACY_CATEGORY_MAP[fallbackCategory]
          ? LEGACY_CATEGORY_MAP[fallbackCategory]
          : fallbackCategory;
    const hasReviewTag = visibleRaw.some((v) => v === "评测" || v === "评测实测");
    if (mappedCategory === "hardware" && hasReviewTag) {
      mappedCategory = "reviews";
      if (next.category !== "reviews") {
        next.category = "reviews";
        changed = true;
      }
    }
    const resolvedRaw = visibleRaw.map((v) => (v === "游戏硬件" ? (mappedCategory !== "hardware" ? "硬件外设" : "") : v)).filter(Boolean);
    const normalized = normalizeTags(resolvedRaw, mappedCategory);
    const combined = [...normalized, ...entityMarkers.filter((m) => !normalized.includes(m))];
    if (!sameList(fields.tags.map(String), combined)) {
      next.tags = combined;
      changed = true;
    }
  }

  return { next, changed };
}

function mergeReportGroups(
  groups: Array<Record<string, unknown>>,
  labelKey: "label" | "heading",
  labelEnKey: "labelEn" | "headingEn",
  entriesKey: "items" | "storyRefs",
  clearSummaryOnMerge: boolean,
): { next: Array<Record<string, unknown>>; changed: boolean } {
  let changed = false;
  let merged = false;
  for (const group of groups) {
    if (typeof group?.[labelKey] !== "string") continue;
    const mapped = LEGACY_REPORT_SECTIONS[group[labelKey] as string];
    if (!mapped) continue;
    group[labelKey] = mapped.label;
    if (typeof group[labelEnKey] === "string") group[labelEnKey] = mapped.labelEn;
    changed = true;
  }

  const byLabel = new Map<string, Record<string, unknown>>();
  const deduped: Array<Record<string, unknown>> = [];
  for (const group of groups) {
    const label = typeof group?.[labelKey] === "string" ? (group[labelKey] as string) : null;
    if (!label || !STANDARD_SECTION_SET.has(label)) {
      deduped.push(group);
      continue;
    }
    const primary = byLabel.get(label);
    if (!primary) {
      byLabel.set(label, group);
      deduped.push(group);
      continue;
    }
    const primaryEntries = Array.isArray(primary[entriesKey]) ? [...(primary[entriesKey] as unknown[])] : [];
    const seenIds = new Set(
      primaryEntries.flatMap((entry) => (
        entry && typeof entry === "object" && typeof (entry as { itemId?: unknown }).itemId === "string"
          ? [(entry as { itemId: string }).itemId]
          : []
      )),
    );
    const dupEntries = Array.isArray(group[entriesKey]) ? (group[entriesKey] as unknown[]) : [];
    for (const entry of dupEntries) {
      const id = entry && typeof entry === "object" && typeof (entry as { itemId?: unknown }).itemId === "string"
        ? (entry as { itemId: string }).itemId
        : null;
      if (id && seenIds.has(id)) continue;
      if (id) seenIds.add(id);
      primaryEntries.push(entry);
    }
    primary[entriesKey] = primaryEntries;
    if (typeof primary[labelEnKey] !== "string" && typeof group[labelEnKey] === "string") {
      primary[labelEnKey] = STANDARD_SECTION_EN[label] ?? group[labelEnKey];
    }
    if (clearSummaryOnMerge) {
      primary.summary = null;
      if ("summaryEn" in primary || "summaryEn" in group) primary.summaryEn = null;
    }
    merged = true;
    changed = true;
  }

  if (
    merged
    && deduped.every((g) => typeof g?.[labelKey] === "string" && STANDARD_SECTION_SET.has(g[labelKey] as string))
  ) {
    deduped.sort((a, b) => SECTION_ORDER.indexOf(a[labelKey] as string) - SECTION_ORDER.indexOf(b[labelKey] as string));
  }

  return { next: deduped, changed };
}

/** Migrates renamed standard section/theme headings in saved report snapshots while preserving custom prose headings. */
export function migrateReportContent(
  kind: string,
  content: Record<string, unknown>,
): { next: Record<string, unknown>; changed: boolean } {
  const next = structuredClone(content);
  let changed = false;

  if (kind === "daily" && Array.isArray(next.sections)) {
    const result = mergeReportGroups(next.sections as Array<Record<string, unknown>>, "label", "labelEn", "items", false);
    if (result.changed) {
      next.sections = result.next;
      changed = true;
    }
  } else if ((kind === "weekly" || kind === "monthly") && Array.isArray(next.themes)) {
    const result = mergeReportGroups(next.themes as Array<Record<string, unknown>>, "heading", "headingEn", "storyRefs", true);
    if (result.changed) {
      next.themes = result.next;
      changed = true;
    }
  }

  return { next, changed };
}

async function main() {
  const { values } = parseArgs({
    options: {
      apply: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
    },
  });
  const apply = values.apply && !values["dry-run"];

  try {
    const analysisRows = await sql<AnalysisMigrationRow[]>`
      SELECT DISTINCT ON (an.article_id)
        an.id,
        an.article_id,
        an.category,
        an.tags,
        an.subjects,
        an.output->>'scope' AS scope,
        coalesce(nullif(an.title_zh, ''), a.title) AS title
      FROM analyses an
      JOIN articles a ON a.id = an.article_id
      ORDER BY an.article_id, an.input_revision DESC, an.id DESC`;

    const overrideRows = await sql<OverrideMigrationRow[]>`
      SELECT article_id, fields FROM editorial_overrides
      WHERE fields ? 'category' OR fields ? 'tags'`;

    const reportRows = await sql<ReportMigrationRow[]>`
      SELECT id, kind, key, content FROM reports ORDER BY id`;

    const missingReasonRows = await sql<{
      article_id: string;
      url: string;
      x_post: { text?: unknown } | null;
      x_article: { text?: string } | null;
    }[]>`
      SELECT p.article_id, a.url, a.x_post, a.x_article
      FROM publications p
      JOIN articles a ON a.id = p.article_id
      LEFT JOIN editorial_overrides eo ON eo.article_id = p.article_id
      LEFT JOIN analyses an ON an.id = p.analysis_id
      WHERE NOT p.selected
        AND p.reason IS NULL
        AND coalesce(nullif(btrim(eo.fields->>'reason'), ''), nullif(btrim(an.reason_zh), '')) IS NOT NULL`;
    const reasonRepublishIds = new Set(
      missingReasonRows
        .filter((row) => !originalPostCopy(row.x_post, row.url, row.x_article))
        .map((row) => row.article_id),
    );

    const analysisUpdates: Array<{ id: number; articleId: string; title: string; before: { category: string | null; tags: string[] }; after: MigratedClassification }> = [];
    const categoryCounts = new Map<string, number>();
    const migratedCatByArticle = new Map<string, string | null>();

    for (const row of analysisRows) {
      const migrated = migrateLegacyClassification({
        category: row.category,
        tags: row.tags ?? [],
        subjects: row.subjects ?? [],
        scope: row.scope,
        title: row.title,
      });
      migratedCatByArticle.set(row.article_id, migrated.category);
      const catKey = migrated.category ?? "null";
      categoryCounts.set(catKey, (categoryCounts.get(catKey) ?? 0) + 1);
      if (
        row.category !== migrated.category
        || !sameList(row.tags ?? [], migrated.tags)
        || !sameList(row.subjects ?? [], migrated.subjects)
      ) {
        analysisUpdates.push({
          id: row.id,
          articleId: row.article_id,
          title: row.title,
          before: { category: row.category, tags: row.tags ?? [] },
          after: migrated,
        });
      }
    }

    const overrideUpdates: Array<{ articleId: string }> = [];
    for (const row of overrideRows) {
      const { changed } = migrateOverrideFields(row.fields, migratedCatByArticle.get(row.article_id) ?? null);
      if (changed) overrideUpdates.push({ articleId: row.article_id });
    }

    const reportUpdates: Array<{ id: number }> = [];
    for (const row of reportRows) {
      const { changed } = migrateReportContent(row.kind, row.content);
      if (changed) reportUpdates.push({ id: row.id });
    }

    const affectedArticles = [...new Set([
      ...analysisUpdates.map((u) => u.articleId),
      ...overrideUpdates.map((u) => u.articleId),
      ...reasonRepublishIds,
    ])];

    console.log(JSON.stringify({
      mode: apply ? "apply" : "dry-run",
      totalLatestAnalyses: analysisRows.length,
      analysesToUpdate: analysisUpdates.length,
      overridesToUpdate: overrideUpdates.length,
      reportsToUpdate: reportUpdates.length,
      reasonRepublishCount: reasonRepublishIds.size,
      articlesToRepublish: affectedArticles.length,
      categoryDistribution: Object.fromEntries([...categoryCounts].sort()),
      sampleDiffs: analysisUpdates.slice(0, 10).map((u) => ({
        articleId: u.articleId,
        title: u.title,
        before: u.before,
        after: { category: u.after.category, tags: u.after.tags, subjects: u.after.subjects },
      })),
    }, null, 2));

    if (!apply || (affectedArticles.length === 0 && reportUpdates.length === 0)) return;

    let republished = 0;
    for (const articleId of affectedArticles) {
      await sql.begin(async (tx) => {
        // Take the same article lock first as admin overrideFields and publishArticleTx to prevent deadlocks.
        const [article] = await tx<{ id: string; title: string }[]>`
          SELECT id, title FROM articles WHERE id = ${articleId} FOR UPDATE`;
        if (!article) return;

        const [latest] = await tx<AnalysisMigrationRow[]>`
          SELECT an.id, an.article_id, an.category, an.tags, an.subjects, an.output->>'scope' AS scope,
            coalesce(nullif(an.title_zh, ''), ${article.title}) AS title
          FROM analyses an
          WHERE an.article_id = ${articleId}
          ORDER BY an.input_revision DESC, an.id DESC
          LIMIT 1`;

        let changed = false;
        let currentCategory: string | null = latest?.category ?? null;
        if (latest) {
          const migrated = migrateLegacyClassification({
            category: latest.category,
            tags: latest.tags ?? [],
            subjects: latest.subjects ?? [],
            scope: latest.scope,
            title: latest.title,
          });
          currentCategory = migrated.category;
          if (
            latest.category !== migrated.category
            || !sameList(latest.tags ?? [], migrated.tags)
            || !sameList(latest.subjects ?? [], migrated.subjects)
          ) {
            await tx`
              UPDATE analyses
              SET category = ${migrated.category}, tags = ${migrated.tags}, subjects = ${migrated.subjects}
              WHERE id = ${latest.id}`;
            changed = true;
          }
        }

        const [override] = await tx<{ fields: Record<string, unknown> }[]>`
          SELECT fields FROM editorial_overrides WHERE article_id = ${articleId}`;
        if (override) {
          const migratedOverride = migrateOverrideFields(override.fields, currentCategory);
          if (migratedOverride.changed) {
            await tx`
              UPDATE editorial_overrides
              SET fields = ${tx.json(migratedOverride.next as never)},
                  version = editorial_overrides.version + 1,
                  updated_at = now()
              WHERE article_id = ${articleId}`;
            changed = true;
          }
        }

        if (changed || reasonRepublishIds.has(articleId)) {
          await publishArticleTx(tx, articleId);
          republished++;
        }
      });
    }

    let reportsUpdated = 0;
    for (const { id: reportId } of reportUpdates) {
      await sql.begin(async (tx) => {
        const [report] = await tx<{ id: number; kind: string; content: Record<string, unknown>; revision: number; generated_at: Date }[]>`
          SELECT id, kind, content, revision, generated_at FROM reports WHERE id = ${reportId} FOR UPDATE`;
        if (!report) return;
        const { next, changed } = migrateReportContent(report.kind, report.content);
        if (!changed) return;
        await tx`
          INSERT INTO report_revisions (report_id, revision, content, generated_at, reason)
          VALUES (${report.id}, ${report.revision}, ${tx.json(report.content as never)}, ${report.generated_at}, 'taxonomy backfill')
          ON CONFLICT DO NOTHING`;
        await tx`
          UPDATE reports
          SET content = ${tx.json(next as never)}, revision = revision + 1, updated_at = now()
          WHERE id = ${report.id}`;
        reportsUpdated++;
      });
    }

    console.log(`Applied taxonomy migration: republished ${republished} articles, updated ${reportsUpdated} reports.`);
  } finally {
    await closeDb();
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
