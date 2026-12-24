// Tool schemas of the analysis-stage harness. The field set, required lists, enums and length limits
// follow the approved item-134 draft (02-tool-schemas.json); enums are built from the industry pack so
// they cannot drift from the taxonomy the rest of the pipeline uses. The fixed system prompt and this
// tool list form the cached request prefix; changing either produces a new promptVersion.
import { createHash } from "node:crypto";
import { CATEGORIES, ENTITIES, ITEM_TYPES, PLATFORM_TAGS, TOPIC_TAGS } from "@gamesnews/industry/taxonomy";
import { stableJson } from "../../lib/ids.ts";
import { promptText, promptVersion } from "../prompts.ts";

export interface HarnessToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

const CATEGORY_KEYS = CATEGORIES.map((c) => c.key);
const SUBTYPES = CATEGORIES.flatMap((c) => c.subtypes);
const SUBJECT_IDS = Object.keys(ENTITIES);

export const HARNESS_TOOLS: HarnessToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "next_articles",
      description: "从处理队列取下一篇（或接下来 limit 篇，默认 1、最多 3）待分析文章。返回 articleId、revision、标题、发布时间（含时区）、来源、正文全文（超长时截断并标明）、正文状态、摘要、原帖/引用帖、以及 harness 预先匹配的实体等提示。返回的文章会占用当前活动槽位；提交成功前的文章不会丢失。",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "integer", minimum: 1, maximum: 3, default: 1, description: "一次取几篇；默认 1 篇，便于聚焦和裁剪上下文" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "submit_analysis",
      description: "提交当前活动文章的完整分析（评分、分类/标签/主体/事实、中英文标题摘要与推荐理由）。harness 会做 schema、词表归一化、长度/语言、数字等价、实体身份、引文逐字出处、日期等校验；成功则落库、记录回执并返回 accepted，失败返回 errors 让 Agent 修正后重交。",
      parameters: {
        type: "object",
        properties: {
          articleId: { type: "string", description: "当前活动文章的 articleId" },
          revision: { type: "integer", minimum: 1, description: "当前活动文章的 revision，必须与 next_articles 返回一致" },
          attentionScore: { type: "integer", minimum: 0, maximum: 100, description: "精选评分 0-100" },
          itemType: { type: "string", enum: [...ITEM_TYPES] },
          category: { type: "string", enum: CATEGORY_KEYS },
          subtype: { type: "string", enum: SUBTYPES },
          platforms: { type: "array", items: { type: "string", enum: [...PLATFORM_TAGS] }, maxItems: 2, uniqueItems: true },
          topics: { type: "array", items: { type: "string", enum: [...TOPIC_TAGS] }, maxItems: 2, uniqueItems: true },
          tags: { type: "array", items: { type: "string", maxLength: 20 }, maxItems: 5, uniqueItems: true, description: "细分动作/主体显示标签/平台/题材标签；harness 会按词表归一化" },
          subjects: { type: "array", items: { type: "string", enum: SUBJECT_IDS }, maxItems: 2, uniqueItems: true },
          scope: { type: "string", enum: ["single", "composite", "unknown"] },
          fact: {
            type: ["object", "null"],
            description: "scope=single 时抽取当前发生的新闻事实；composite 或材料不足时必须为 null",
            properties: {
              title: { type: "string", maxLength: 30 },
              titleEn: { type: ["string", "null"], maxLength: 140 },
              subject: { type: ["string", "null"], maxLength: 80 },
              action: { type: ["string", "null"], maxLength: 80 },
              object: { type: ["string", "null"], maxLength: 160 },
              occurredAt: { type: ["string", "null"], pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" },
              evidence: { type: ["string", "null"], maxLength: 600, description: "逐字摘录材料原文" },
              conditions: {
                type: "array",
                maxItems: 4,
                items: {
                  type: "object",
                  properties: { quote: { type: "string", maxLength: 400, description: "逐字摘录材料原文" } },
                  required: ["quote"],
                  additionalProperties: false,
                },
              },
            },
            required: ["title", "titleEn", "subject", "action", "object", "occurredAt", "evidence", "conditions"],
            additionalProperties: false,
          },
          authorRole: { type: "string", enum: ["principal", "observer", "relayer"] },
          titleZh: { type: "string", minLength: 1, maxLength: 200 },
          titleEn: { type: "string", minLength: 1, maxLength: 260 },
          summaryZh: { type: "string", minLength: 1, maxLength: 190 },
          summaryEn: { type: "string", minLength: 1, maxLength: 4000 },
          reasonZh: { type: "string", maxLength: 400 },
          reasonEn: { type: "string", maxLength: 500 },
        },
        required: [
          "articleId", "revision", "attentionScore", "itemType", "category", "subtype", "platforms", "topics", "tags",
          "subjects", "scope", "fact", "authorRole", "titleZh", "titleEn", "summaryZh", "summaryEn", "reasonZh", "reasonEn",
        ],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "skip_article",
      description: "跳过当前活动文章（仅在确实无法按正常低分/unknown 处理时使用，例如材料完全不可读或重复事故）；harness 记录原因，不写读者文案。",
      parameters: {
        type: "object",
        properties: {
          articleId: { type: "string" },
          revision: { type: "integer", minimum: 1 },
          reason: { type: "string", enum: ["insufficient_material", "not_news", "duplicate_hint", "unsafe", "other"] },
          note: { type: "string", maxLength: 200 },
        },
        required: ["articleId", "revision", "reason"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finish",
      description: "结束本次运行：队列为空、预算到限或用户要求停止时调用。harness 返回本次处理统计与用量。",
      parameters: {
        type: "object",
        properties: {
          reason: { type: "string", enum: ["queue_empty", "budget_limit", "user_stop", "other"] },
          note: { type: "string", maxLength: 300 },
        },
        required: ["reason"],
        additionalProperties: false,
      },
    },
  },
];

export const HARNESS_SYSTEM = promptText("harness-editor");

function toolsDigest(): string {
  return createHash("sha256").update(stableJson(HARNESS_TOOLS)).digest("hex").slice(0, 10);
}

/** Version of the fixed prefix: system prompt file hash + tool schema hash. */
export const HARNESS_PROMPT_VERSION = `${promptVersion("harness-editor")}+harness-tools@${toolsDigest()}`;

/** The same tools as OpenAI-compatible `tools` and the instruction for the JSON-protocol fallback. */
export function jsonProtocolSystem(system = HARNESS_SYSTEM, tools = HARNESS_TOOLS): string {
  return [
    system,
    "",
    "## 工具调用协议（JSON）",
    "本运行不使用原生工具接口。每一轮只输出一个 JSON 对象，格式为 {\"tool\":\"<工具名>\",\"arguments\":{...}}，不要输出 Markdown 或解释。可用工具定义如下：",
    JSON.stringify(tools),
  ].join("\n");
}
