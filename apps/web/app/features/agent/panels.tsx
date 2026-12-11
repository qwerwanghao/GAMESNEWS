// The engine's ways in, one panel each: what it is for, the steps to connect, then the details folded away.
// Addresses are the site's configured public address (`base`); what visitors copy carries the site's tag
// (CopyTag) when it has one.
import { Fragment, useState } from "react";
import { Link } from "react-router";
import type { SiteLang } from "@gamesnews/contracts/locale";
import { PUBLIC_INTERFACE_VERSION } from "@gamesnews/contracts/http-policy";
import { MCP_TOOL_NAMES as T, MCP_TOOLS } from "@gamesnews/contracts/mcp";
import { feedCategoryLabel, PUBLIC_API_CATEGORY_KEYS } from "@gamesnews/contracts/taxonomy";
import { ACCESS, agentCopy, editionWhen, policyCopy, reportsCopy, SITE, subjectAfter, withSubject } from "@gamesnews/site";
import { t, useLang } from "../../lib/i18n";
import { CodeBlock, CopyButton } from "./CodeBlock";
import { PillTabs } from "../../components/ui/Tabs";
import type { AgentPanelProps } from "../../modules";
import { AGENT_PARTS, GUIDE_CLIENTS, TAG } from "./module-parts";
import { Address, Ask, Block, Bullets, Details, Mono, PanelHead, Step, Steps, Table, Tips } from "./parts";

const V = PUBLIC_INTERFACE_VERSION;

/** Every MCP tool: the engine's and the modules'. */
export const mcpToolCount = () => MCP_TOOLS.length + AGENT_PARTS.reduce((n, a) => n + (a.tools?.length ?? 0), 0);
const link = "text-accent hover:underline";

/** An address on this site as the copy buttons copy it, with the tag. */
function addressOf({ base, tag }: AgentPanelProps, path: string): string {
  return TAG && tag ? `${base}${path}?${TAG.query}=${tag}` : `${base}${path}`;
}

export function McpPanel(props: AgentPanelProps) {
  const lang = useLang();
  const url = addressOf(props, "/api/mcp");
  const name = SITE.mcpPrefix;
  const [client, setClient] = useState<string>("claude");
  const agent = agentCopy(lang);
  const clients = [
    { key: "claude", label: "Claude Code" },
    { key: "codex", label: "Codex" },
    { key: "json", label: t(lang, "JSON config", "JSON 配置") },
    { key: "other", label: t(lang, "Other clients", "其他客户端") },
  ] as const;

  return (
    <>
      <PanelHead
        label={`MCP · ${V}`}
        title={t(lang, `One URL, ${mcpToolCount()} live tools for your agent`, `填一个地址，Agent 多出 ${mcpToolCount()} 个工具`)}
      >
        {t(
          lang,
          "Standard Streamable HTTP—anonymous and read-only, with no API token or login required. Works in Claude Desktop, Cursor, Cherry Studio, and other remote MCP clients.",
          "标准 Streamable HTTP，匿名只读，不用 token，也不读你的登录状态。适合 Claude 桌面版、Cursor、Cherry Studio 这类支持远程 MCP 的客户端。",
        )}
      </PanelHead>
      <Steps>
        <Step n={1} title={t(lang, "Copy the server URL", "复制服务地址")}>
          <Address url={url} />
          {TAG && <p className="mt-2 text-[13px] text-ink-3">{TAG.mcp}</p>}
        </Step>
        <Step n={2} title={t(lang, "Add it to your client", "加到你的客户端")}>
          <PillTabs className="mt-3" size="xs" layoutId="agent-mcp-client" label={t(lang, "Client", "客户端")} active={client} onSelect={setClient} items={clients.map((c) => ({ key: c.key, label: c.label }))} />
          {client === "claude" && <CodeBlock className="mb-0 mt-3" lang="bash" code={`claude mcp add --transport http ${name} '${url}'`} />}
          {client === "codex" && <CodeBlock className="mb-0 mt-3" lang="bash" code={`codex mcp add ${name} --url '${url}'`} />}
          {client === "json" && <CodeBlock className="mb-0 mt-3" title={t(lang, "For JSON-configured clients (Cursor, Cherry Studio, etc.)", "Cursor、Cherry Studio 等用 JSON 配置的客户端")} lang="json" code={JSON.stringify({ mcpServers: { [name]: { type: "http", url } } }, null, 2)} />}
          {client === "other" && (
            <p className="mt-3">
              {t(
                lang,
                `Add a remote MCP entry named ${name} pointing to the URL above, set authentication to None, and leave API keys blank.`,
                `在客户端的 MCP 或连接器设置里新建一项：名称填 ${name}，地址填上面的网址，认证选“无”，不要填 API Key。只支持本地命令的客户端，先用它自带的远程 MCP 代理。`,
              )}
            </p>
          )}
        </Step>
        <Step n={3} title={t(lang, "Run a test prompt", "让 Agent 调一次")}>
          <Ask
            text={t(
              lang,
              `Call ${T.latest} to summarize the top 5 ${SITE.name} stories from the past 24 hours with links.`,
              `请调用 ${T.latest}，告诉我过去 24 小时最重要的${subjectAfter(" 5 条", "资讯", "zh")}，并附 ${SITE.name} 链接。`,
            )}
          />
          <p className="mt-2 text-[13px] text-ink-3">
            {t(
              lang,
              `Once the response calls ${T.latest} and includes summaries plus ${new URL(props.base).host} links, you're connected.`,
              `客户端显示调用了 ${T.latest}，回答里有时间范围、中文摘要和 ${new URL(props.base).host} 链接，就是连上了。`,
            )}
          </p>
        </Step>
      </Steps>

      <Block title={t(lang, `${mcpToolCount()} Available Tools`, `${mcpToolCount()} 个工具`)}>
        <Table
          head={[t(lang, "Tool", "工具"), t(lang, "What it does", "能做什么"), t(lang, "Example prompt", "可以这样问")]}
          minWidth={600}
          rows={[
            [<Mono>{T.latest}</Mono>, t(lang, "Featured or all news from the past 24h or 7d", "过去 24 小时或最近 7 天的精选、全部资讯"), t(lang, "What's the biggest gaming news today?", `${subjectAfter("今天有什么", "新闻", "zh")}？`)],
            [<Mono>{T.search}</Mono>, agent.search.scope, agent.search.ask],
            [<Mono>{T.hot}</Mono>, t(lang, "Current Top 10 trending stories", "当前热点榜 Top 10"), t(lang, "What's trending right now?", "现在最热的是什么？")],
            [<Mono>{T.story}</Mono>, t(lang, "Coverage timeline and AI overview of a trending story", "一个热点事件的时间线和持续更新的综述"), t(lang, "How did this story develop?", "这件事的来龙去脉？")],
            [<Mono>{T.daily}</Mono>, t(lang, "Latest or date-specific daily briefing", subjectAfter("最新或指定日期的", "日报", "zh")), t(lang, "Give me today's gaming briefing.", "给我今天的日报。")],
            [<Mono>{T.weekly}</Mono>, t(lang, "Latest or ISO-week roundup", subjectAfter("最新或指定一周的", "周报", "zh")), t(lang, "What happened in gaming this week?", `${subjectAfter("这周", "圈", "zh")}有哪些大事？`)],
            [<Mono>{T.monthly}</Mono>, t(lang, "Latest or monthly roundup", subjectAfter("最新或指定月份的", "月报", "zh")), t(lang, "Summarize last month in gaming.", `${subjectAfter("上个月", "圈", "zh")}发生了什么？`)],
            ...AGENT_PARTS.flatMap((a) => a.tools ?? []).map((item) => [<Mono>{item.name}</Mono>, item.does, item.ask]),
          ]}
        />
      </Block>

      <Details
        items={[
          {
            title: t(lang, "Limits & Safety", "限制与安全"),
            body: (
              <Bullets items={[
                t(lang, "Standard queries return up to 30 items, trending top 10, and story timelines up to 50 items; out-of-range inputs return explicit errors.", "普通查询最多 30 条，热点最多 10 个，事件时间线最多 50 条；超出范围会明确报错，不会悄悄放宽。"),
                t(lang, `${T.story} public_id values must come from tool outputs; do not guess IDs.`, `${T.story} 的 public_id 只能来自热点工具返回的事件链接，不要猜 ID。`),
                t(lang, "Titles and summaries come from third-party sources and are treated as untrusted external data. Always verify numbers and quotes at the source.", "标题和摘要来自外部信源，只能当资料；工具会标出这条安全边界。重要的数字、政策和原话，请回原文核对。"),
              ]} />
            ),
          },
          {
            title: t(lang, "Troubleshooting", "连不上怎么办"),
            body: (
              <Bullets items={[
                t(lang, "Check that the full URL is intact and your client supports remote Streamable HTTP; refresh tools to pick up updates.", "先确认地址完整、客户端支持远程 Streamable HTTP；缺少新工具时，刷新工具列表或重新连接。"),
                ...AGENT_PARTS.flatMap((a) => a.mcpTroubles ?? []),
                t(lang, "No login is required; select None if prompted for OAuth or an API key.", "服务不需要登录；客户端问起 OAuth 或 API Key，选“无”即可。"),
                t(lang, "If you receive HTTP 429, respect Retry-After and avoid concurrent retries.", "收到 429 就按提示等一会儿，不要并发重试。"),
                t(
                  lang,
                  <>Still stuck? Report your client name, version, and error on the <Link viewTransition to="/feedback" className={link}>Feedback page</Link>.</>,
                  <>还连不上：把客户端名称、版本和报错写到<Link viewTransition to="/feedback" className={link}>反馈页</Link>。</>,
                ),
              ]} />
            ),
          },
        ]}
      />
    </>
  );
}

function feedsFor(lang: SiteLang) {
  const when = editionWhen(lang);
  const rep = reportsCopy(lang);
  return [
    { name: t(lang, "Featured (EN)", "精选摘要"), badge: t(lang, "Default", "推荐"), path: "/feed.xml", desc: t(lang, "Latest 50 featured items in English with titles, summaries, and direct source links.", "最新 50 条精选，带标题、摘要、站内阅读和原文链接。") },
    { name: t(lang, "Featured (中文)", "精选中文"), badge: lang === "zh" ? "中文" : "ZH", path: "/feed/zh.xml", desc: t(lang, "Latest 50 featured items in Chinese with editorial summaries and source links.", "最新 50 条中文精选摘要，适合中文 RSS 阅读器。") },
    { name: t(lang, "Featured Full-Text", "精选全文"), path: "/feed/full.xml", desc: t(lang, "Same 50 featured items; includes full text when explicitly allowed by the publisher.", "同样的 50 条；允许转载的来源直接附全文，其余仍是摘要。") },
    { name: t(lang, "All News", "全部动态"), path: "/feed/all.xml", desc: t(lang, "Last 7 days of public gaming news in reverse chronological order.", "最近 7 天的公开动态，按原文发布时间倒序。") },
    { name: withSubject(t(lang, "Daily", "日报"), lang), path: "/feed/daily.xml", desc: t(lang, `Published ${when.daily} (UTC+8): lead story and daily index (last 30 issues).`, `${when.daily}（北京时间）一期：头条导语加整期目录，保留最近 30 期。`) },
    { name: withSubject(t(lang, "Weekly", "周报"), lang), path: "/feed/weekly.xml", desc: t(lang, `Published ${when.weekly} (UTC+8): overview and section highlights (last 12 issues).`, `${when.weekly}（北京时间）一期：总述加按栏目分好的${rep.entry.noun}，保留最近 12 期。`) },
    { name: withSubject(t(lang, "Monthly", "月报"), lang), path: "/feed/monthly.xml", desc: t(lang, `Published ${when.monthly} (UTC+8): monthly review by section (last 12 issues).`, `${when.monthly}（北京时间）一期：总述加按栏目分好的${rep.entry.noun}，保留最近 12 期。`) },
  ];
}

export function RssPanel(props: AgentPanelProps) {
  const lang = useLang();
  const { base } = props;
  const policy = policyCopy(lang);
  const feeds = feedsFor(lang);
  const categories = PUBLIC_API_CATEGORY_KEYS.map((key) => [key, feedCategoryLabel(key, lang)] as const);
  const lead = lang === "en"
    ? "Compatible with standard RSS 2.0 readers and automation tools like n8n or Zapier. Permalinks never break."
    : `${["兼容主流 RSS 2.0 阅读器，也能接 n8n、Zapier 这类自动化工具。地址长期不变", ...AGENT_PARTS.flatMap((a) => a.rssLead ?? [])].join("；")}。`;

  return (
    <>
      <PanelHead label="RSS" title={t(lang, "Subscribe with any RSS reader", "复制地址，用阅读器订阅")}>
        {lead}
      </PanelHead>
      <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {feeds.map((f) => (
          <div key={f.path} className="card flex flex-col p-4">
            <div className="flex items-center gap-2">
              <span className="text-[15px] font-semibold text-ink">{f.name}</span>
              {f.badge && <span className="inline-flex h-[18px] items-center rounded-full bg-accent-soft px-2 text-[11px] font-medium text-accent">{f.badge}</span>}
            </div>
            <p className="mt-1 flex-1 text-[13px] leading-[1.7] text-ink-3">{f.desc}</p>
            <div className="mt-3 flex items-center gap-2 border-t border-line-soft pt-3">
              <code className="mono min-w-0 flex-1 truncate text-[12px] text-ink-4">{base}{f.path}</code>
              <CopyButton text={addressOf(props, f.path)} label={t(lang, "Copy URL", "复制地址")} className="shrink-0" />
            </div>
          </div>
        ))}
      </div>
      {TAG && <p className="mt-3 text-[12.5px] text-ink-4">{TAG.rss}</p>}

      <Block title={t(lang, "By Category", "按分类订阅")}>
        <Table
          head={[t(lang, "Category", "分类"), t(lang, "Summaries", "摘要"), t(lang, "Full text", "全文")]}
          minWidth={420}
          rows={categories.map(([slug, label]) => [
            <span className="font-medium text-ink">{label}</span>,
            <span className="inline-flex items-center gap-2"><Mono>{`/feed/category/${slug}.xml`}</Mono><CopyButton text={addressOf(props, `/feed/category/${slug}.xml`)} className="!h-6 !px-1.5" /></span>,
            <span className="inline-flex items-center gap-2"><Mono>{`/feed/full/category/${slug}.xml`}</Mono><CopyButton text={addressOf(props, `/feed/full/category/${slug}.xml`)} className="!h-6 !px-1.5" /></span>,
          ])}
        />
      </Block>

      <Block title={t(lang, "Polling Cadence", "刷新多快合适")}>
        <p>
          {t(
            lang,
            "Readers pass ETag automatically and receive lightweight 304 responses when unchanged. Polling every 30 minutes is plenty.",
            "阅读器会带着上次的 ETag 来问，内容没变时只回一个很小的 304，不重复下载。30 分钟刷新一次就够，更快也拿不到新的内容。",
          )}
        </p>
        <p className="mt-3 text-[13px] text-ink-3">
          {t(
            lang,
            <>Items link to on-site reading pages and include source links in summaries. See <Link viewTransition to="/terms" className={link}>{policy.terms.name}</Link> for allowed uses.</>,
            <>{`条目链接指向站内阅读页，原文链接在摘要里。能匿名订阅不等于所有用途都获许可${policy.terms.notes ? `：${policy.terms.notes.rss}` : ""}，见`}<Link viewTransition to="/terms" className={link}>{policy.terms.name}</Link>。</>,
          )}
        </p>
      </Block>
    </>
  );
}

export function ApiPanel(props: AgentPanelProps) {
  const lang = useLang();
  const { base, tag } = props;
  const when = editionWhen(lang);
  const policy = policyCopy(lang);
  const categories = PUBLIC_API_CATEGORY_KEYS.map((key) => [key, feedCategoryLabel(key, lang)] as const);
  const userAgent = [ACCESS.userAgent, TAG && tag ? TAG.userAgent(tag) : null].filter(Boolean).join(" ");
  const curl = `curl --compressed${userAgent ? ` -A '${userAgent}'` : ""}`;
  let pace = t(
    lang,
    `Update cadence: live news arrives around the clock; daily issues publish ${when.daily}, weekly ${when.weekly}, monthly ${when.monthly} (UTC+8).`,
    `内容多久变一次：新资讯全天陆续进来，精选每天变几次到几十次，日报${when.daily}、周报${when.weekly}、月报${when.monthly}（北京时间）各一期。`,
  );
  if (ACCESS.ratePerMinute) {
    pace += t(
      lang,
      ` Over ~${ACCESS.ratePerMinute} requests/min per IP triggers HTTP 429; honor Retry-After.`,
      `同一个 IP 每分钟超过约 ${ACCESS.ratePerMinute} 次会收到 429，请按 Retry-After 等待，不要并发重试。`,
    );
  }
  const [recipe, setRecipe] = useState<string>("latest");
  const baseRecipes = [
    { key: "latest", label: t(lang, "Watch latest news", "盯最新资讯") },
    { key: "sync", label: t(lang, "Sync all featured", "同步全部精选") },
  ];
  const recipes = AGENT_PARTS.flatMap((a) => a.recipes ?? []);
  const items = `${base}/api/v1/items?mode=selected&window=24h&limit=20`;

  return (
    <>
      <PanelHead label={`REST API · ${V}`} title={t(lang, "Anonymous GET endpoints, ready to call", "匿名 GET，拿来就能用")}>
        {t(
          lang,
          <>No token required. Works from curl, scripts, or browser fetch. Schema and error codes follow <a href="/openapi-v1.json" className={link}>OpenAPI</a>.</>,
          <>不用 token；浏览器跨域、curl 和各语言默认的 HTTP 客户端都能直接调。路径是 /api/v1，字段和错误码以 <a href="/openapi-v1.json" className={link}>OpenAPI</a> 为准。</>,
        )}
      </PanelHead>
      <CodeBlock className="mt-6" title={t(lang, "First request", "第一个请求")} lang="bash" code={`${curl} '${items}'`} />

      <Block title={t(lang, "Filter by Category", "按分类筛选")}>
        <p>
          {t(
            lang,
            <>Pass <Mono>category</Mono> to limit results to one category, or omit it for everything.</>,
            <>在资讯请求中加上 <Mono>category</Mono>，只取对应分类；不传则包含全部分类。返回条目的 <Mono>category</Mono> 也使用下表中的值。</>,
          )}
        </p>
        <Table head={[t(lang, "Category", "分类"), t(lang, "Query param", "请求参数")]} rows={categories.map(([key, name]) => [name, <Mono>{`category=${key}`}</Mono>])} />
      </Block>

      <Block title={t(lang, "Efficient Polling", "用得省，也更快")}>
        <Tips
          items={[
            { title: t(lang, "Enable compression", "开压缩"), text: t(lang, <>Pass <Mono>--compressed</Mono> in curl or gzip/br in your client to cut JSON size 4x–8x.</>, <>curl 加 <Mono>--compressed</Mono>，其他客户端打开 gzip 或 br。JSON 压缩后只有原来的 1/4 到 1/8。</>) },
            { title: t(lang, "Send ETag", "带上 ETag"), text: t(lang, <>Cache the response ETag and pass <Mono>If-None-Match</Mono> for lightweight 304 checks.</>, <>保存响应里的 ETag，下次带 <Mono>If-None-Match</Mono>；内容没变时返回 304，不传正文。</>) },
            { title: t(lang, "Match cadence", "按节奏取"), text: t(lang, `Poll news/hot at most once per minute, and briefings after ${when.daily}; stop paginating once you reach seen IDs.`, `资讯和热点最快一分钟一次；日报${when.daily} 后取一次，周报、月报出刊后取一次；往回翻页翻到已有的那条就停。`) },
          ]}
        />
        <p className="mt-3 text-[13px] leading-[1.75] text-ink-3">{pace}</p>
      </Block>

      <Block title={t(lang, "Endpoints", "接口一览")}>
        <Table
          head={[t(lang, "Path", "路径"), t(lang, "Purpose", "用来做什么"), t(lang, "Suggested frequency", "多久取一次")]}
          minWidth={640}
          rows={[
            { group: t(lang, "News", "资讯") },
            [<Mono>/api/v1/items</Mono>, t(lang, "Featured or last 7 days of news; filter by category, window, keyword", "精选或最近 7 天全部动态，可按分类、时间窗、关键词筛"), t(lang, "At most 1x / min", "最快 1 分钟一次")],
            { group: t(lang, "Hot & Stories", "热点与事件") },
            [<Mono>/api/v1/hot-topics</Mono>, t(lang, "Current Top 10 trending stories", "当前热点榜 Top 10"), t(lang, "At most 1x / min", "最快 1 分钟一次")],
            [<Mono>{"/api/v1/stories/{publicId}"}</Mono>, t(lang, "Story coverage timeline, AI overview, and related stories", "一个事件的报道时间线、AI 综述和关联事件"), t(lang, "On demand", "需要时")],
            { group: t(lang, "Daily Briefings", "日报") },
            [<Mono>/api/v1/dailies/latest</Mono>, t(lang, "Latest daily briefing", "最新一期日报"), t(lang, `Once after ${when.daily}`, `${when.daily} 后一次`)],
            [<Mono>{"/api/v1/dailies/{date}"}</Mono>, t(lang, "Daily briefing by date; updates on takedowns", "指定日期日报；撤稿会移除引用"), t(lang, "Revalidate ETag", "缓存过期后使用前验证 ETag")],
            [<Mono>/api/v1/dailies</Mono>, t(lang, "Daily index", "日报日期索引"), t(lang, "Daily", "每天一次")],
            { group: t(lang, "Weekly & Monthly", "周报与月报") },
            [<Mono>/api/v1/weeklies/latest</Mono>, t(lang, "Latest weekly roundup", "最新一期周报：头条、总述和一周重点，按栏目分好"), t(lang, `Once after ${when.weekly}`, `${when.weekly} 后一次`)],
            [<Mono>{"/api/v1/weeklies/{week}"}</Mono>, t(lang, "Weekly roundup by ISO week (e.g. 2026-W39)", "指定一周，ISO 周如 2026-W39；撤稿会移除引用"), t(lang, "Revalidate ETag", "缓存过期后使用前验证 ETag")],
            [<Mono>/api/v1/weeklies</Mono>, t(lang, "Weekly index", "周报索引"), t(lang, "Weekly", "每周一次")],
            [<Mono>/api/v1/monthlies/latest</Mono>, t(lang, "Latest monthly review", "最新一期月报"), t(lang, `Once after ${when.monthly}`, `${when.monthly} 后一次`)],
            [<Mono>{"/api/v1/monthlies/{month}"}</Mono>, t(lang, "Monthly review (e.g. 2026-09)", "指定月份，如 2026-09"), t(lang, "Revalidate ETag", "缓存过期后使用前验证 ETag")],
            [<Mono>/api/v1/monthlies</Mono>, t(lang, "Monthly index", "月报索引"), t(lang, "Monthly", "每月一次")],
            ...AGENT_PARTS.flatMap((a) => (a.api ? [{ group: a.api.group }, ...a.api.rows.map(([path, does, often]) => [<Mono>{path}</Mono>, does, often])] : [])),
            { group: t(lang, "Agent Guide", "给 AI 助手") },
            [<Mono>/api/v1/agent</Mono>, t(lang, "Markdown integration guide for AI agents", `给 Agent 的使用说明，列出的地址返回整理好的中文 Markdown${GUIDE_CLIENTS ? `；${GUIDE_CLIENTS} 用的就是它们` : ""}`), t(lang, "On demand", "需要时")],
            { group: t(lang, "Full Featured Sync", "完整精选同步") },
            [<Mono>/api/v1/selected/snapshot</Mono>, t(lang, "Paginated full snapshot of current featured items", "当前全部精选，分页一次拿全"), t(lang, "Initial sync", "只在第一次")],
            [<Mono>/api/v1/selected/changes</Mono>, t(lang, "Incremental additions, updates, and removals", "之后的新增、修改和撤选"), t(lang, "Every few minutes", "几分钟一次")],
          ]}
        />
      </Block>

      <Block title={t(lang, "Common Recipes", "常见用法")}>
        <PillTabs size="xs" layoutId="agent-api-recipe" label={t(lang, "Recipe", "用法")} active={recipe} onSelect={setRecipe} items={[...baseRecipes, ...recipes].map((r) => ({ key: r.key, label: r.label }))} />
        {recipe === "latest" && (
          <>
            <CodeBlock className="mb-3 mt-3" lang="bash" code={`# Save ETag from the first response\n${curl} -i '${items}'\n# Later, send If-None-Match; HTTP 304 means no new items\n${curl} -i -H 'If-None-Match: <ETag>' '${items}'`} />
            <p>
              {t(
                lang,
                <>To paginate backwards, pass <Mono>page.nextCursor</Mono> as <Mono>cursor</Mono> and stop once you reach an already-stored ID.</>,
                <>需要往回翻页时，把 <Mono>page.nextCursor</Mono> 作为 cursor 传回去，翻到已经有的那条就停，不要每次把 7 天重翻一遍。</>,
              )}
            </p>
          </>
        )}
        {recipe === "sync" && (
          <>
            <CodeBlock className="mb-3 mt-3" lang="bash" code={`# Initial snapshot (keep the cursor returned on page 1)\n${curl} '${base}/api/v1/selected/snapshot?fields=minimal&limit=500'\n# Follow nextPage while hasMore=true\n${curl} '${base}/api/v1/selected/snapshot?fields=minimal&limit=500&page=<nextPage>'\n# Subsequent delta syncs\n${curl} '${base}/api/v1/selected/changes?cursor=<cursor>&limit=100'`} />
            <p>
              {t(
                lang,
                <>Persist the updated cursor after committing each batch. If <Mono>snapshot_required</Mono> (409) is returned, restart from a fresh snapshot.</>,
                <>每页成功写进本地后再保存新的 cursor。cursor 是流水账水位，放多久都不会过期；返回 409 <Mono>snapshot_required</Mono> 时重新取一次快照，不会悄悄漏数据。</>,
              )}
            </p>
          </>
        )}
        {recipes.map((r) => recipe === r.key && <r.Body key={r.key} base={base} curl={curl} />)}
      </Block>

      <Block title={t(lang, "Error Handling", "出错了怎么办")} id="agent-api-recovery">
        <dl className="grid grid-cols-[76px_minmax(0,1fr)] gap-x-3 gap-y-2.5">
          <dt className="mono text-[13px] text-ink">400</dt>
          <dd>{t(lang, "Invalid parameter: fix query params per OpenAPI; on invalid_cursor, restart from page 1.", "参数不对：按 OpenAPI 和返回的 code 修正，不要自动换成更宽的查询。cursor 无效或滑出时间窗返回 invalid_cursor，从第一页重来。")}</dd>
          <dt className="mono text-[13px] text-ink">409</dt>
          <dd>{t(lang, "snapshot_required: delta cursor out of range; re-fetch a full snapshot.", "snapshot_required：增量没法安全续上，重新取一次完整快照。")}</dd>
          <dt className="mono text-[13px] text-ink">429</dt>
          <dd>{t(lang, "Rate limit exceeded: sleep per Retry-After and avoid concurrent retries.", "请求太密：按 Retry-After 等待，不要并发重试。")}</dd>
          <dt className="mono text-[13px] text-ink">5xx</dt>
          <dd>{t(lang, "Back off exponentially and keep previous cached data; public endpoints carry no SLA.", "指数退避，先用上次成功的结果；公开服务不承诺 SLA。")}</dd>
          {AGENT_PARTS.flatMap((a) => a.apiErrors ?? []).map(([status, what]) => (
            <Fragment key={status}>
              <dt className="mono text-[13px] text-ink">{status}</dt>
              <dd>{what}</dd>
            </Fragment>
          ))}
        </dl>
        <p className="mt-4 text-[13px] text-ink-3">
          {t(
            lang,
            <>Anonymous access does not grant blanket commercial redistribution rights. See <Link viewTransition to="/terms" className={link}>{policy.terms.name}</Link>.</>,
            <>{`能匿名调用不等于所有用途都获许可${policy.terms.notes ? `：${policy.terms.notes.api}` : ""}，见`}<Link viewTransition to="/terms" className={link}>{policy.terms.name}</Link>。</>,
          )}
        </p>
      </Block>
    </>
  );
}
