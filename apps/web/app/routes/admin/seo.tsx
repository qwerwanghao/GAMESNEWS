import { SITE } from "@gamesnews/site";
import type { Route } from "./+types/seo";
import type { AdminSeoJobRun, AdminSeoOverview, AdminSeoTriggerResult } from "@gamesnews/contracts/admin";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { bj, num, pct } from "../../features/admin/format";
import { toast } from "../../features/admin/toast";
import { AdminPage, Badge, Button, Card, DataTable, KV, Stat, Time } from "../../features/admin/ui";

export async function loader({ request }: Route.LoaderArgs) {
  return adminGet<AdminSeoOverview>(request, "/api/admin/seo");
}

export const meta: Route.MetaFunction = () => [{ title: `SEO 与统计 · ${SITE.name} 后台` }];

const SOURCE_LABELS = {
  site: "站点配置",
  env: "环境变量",
} as const;

function VerificationBadge({ configured, source }: { configured: boolean; source: "env" | "site" | null }) {
  if (!configured || !source) return <Badge>未配置</Badge>;
  return <Badge tone="ok">已配置（{SOURCE_LABELS[source]}）</Badge>;
}

function LastRun({ run }: { run: AdminSeoJobRun | null }) {
  if (!run) return <span className="text-ink-4">暂无运行记录</span>;
  const tone = run.status === "ok" ? "ok" : run.status === "failed" ? "bad" : "muted";
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={tone}>{run.status}</Badge>
        <Time at={run.startedAt} />
      </div>
      {run.detail && <div className="break-all font-mono text-[11.5px] text-ink-4">{run.detail}</div>}
    </div>
  );
}

function describeTrigger(name: string, result: AdminSeoTriggerResult): { text: string; tone: "ok" | "error" } {
  switch (result.status) {
    case "sent":
      return { text: `${name} 已提交 ${num(result.urls)} 条 URL${result.more ? "（仍有待提交项）" : ""}`, tone: "ok" };
    case "baseline":
      return { text: `${name} 已建立初始基线，本次未提交历史 URL`, tone: "ok" };
    case "empty":
      return { text: `${name} 无新增或变更 URL`, tone: "ok" };
    case "quota":
      return { text: `${name} 今日配额已用尽，剩余 URL 将在明日继续`, tone: "ok" };
    case "disabled":
      return { text: `${name} 未启用或缺少凭证，本次未发出请求`, tone: "error" };
    case "failed":
      return { text: `${name} 提交失败${result.httpStatus ? `（HTTP ${result.httpStatus}）` : ""}`, tone: "error" };
  }
}

export default function SeoAdmin({ loaderData: seo }: Route.ComponentProps) {
  const { run, pending } = useAdminAction();
  const verifiedCount = Number(seo.verification.baidu) + Number(seo.verification.bing) + Number(seo.verification.google);
  const canIndexNow = seo.indexNow.enabled && seo.indexNow.keyConfigured;
  const canBaiduPush = seo.baiduPush.enabled && seo.baiduPush.tokenConfigured;

  return (
    <AdminPage title="SEO 与统计" subtitle="搜索引擎验证、免 Cookie 统计、主动推送与 Sitemap 分区概览。此处不展示任何令牌或验证码明文。">
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="站长验证"
          value={`${verifiedCount} / 3`}
          tone={verifiedCount === 3 ? "ok" : verifiedCount > 0 ? "warn" : undefined}
          hint="百度 / Bing / Google"
        />
        <Stat
          label="Cloudflare 统计"
          value={seo.analytics.cloudflareWebAnalytics ? "已启用" : "未配置"}
          tone={seo.analytics.cloudflareWebAnalytics ? "ok" : undefined}
          hint="仅公开页注入，后台不统计"
        />
        <Stat
          label="Sitemap URL"
          value={num(seo.sitemap.totalUrls)}
          hint={`${num(seo.sitemap.sections.length)} 个分区`}
        />
        <Stat
          label="百度今日剩余配额"
          value={seo.baiduPush.remain !== null ? num(seo.baiduPush.remain) : "待探测"}
          tone={seo.baiduPush.remain === 0 ? "warn" : seo.baiduPush.remain !== null ? "ok" : undefined}
          hint={seo.baiduPush.day ? `日期 ${seo.baiduPush.day}` : "尚未记录配额日期"}
        />
      </div>

      <Card className="mb-5" title="站点验证与统计" right={<span className="font-mono text-[12px]">{seo.siteUrl}</span>}>
        <div className="grid gap-4 md:grid-cols-2">
          <KV
            items={[
              ["百度站长验证", <VerificationBadge configured={seo.verification.baidu} source={seo.verification.sources.baidu} />],
              ["Bing 站长验证", <VerificationBadge configured={seo.verification.bing} source={seo.verification.sources.bing} />],
              ["Google 站长验证", <VerificationBadge configured={seo.verification.google} source={seo.verification.sources.google} />],
            ]}
          />
          <KV
            items={[
              [
                "Cloudflare Web Analytics",
                seo.analytics.cloudflareWebAnalytics ? <Badge tone="ok">已配置</Badge> : <Badge>未配置</Badge>,
              ],
              ["后台页面隔离", <span className="text-ink-3">/admin/* 永不注入统计脚本</span>],
            ]}
          />
        </div>
      </Card>

      <div className="grid gap-5 xl:grid-cols-2">
        <Card
          title="IndexNow"
          right={
            <Button
              size="sm"
              tone="primary"
              disabled={!canIndexNow}
              busy={pending === "indexnow"}
              onClick={async () => {
                const res = await run<AdminSeoTriggerResult>("POST", "/api/admin/seo/indexnow", undefined, { label: "indexnow" });
                if (!res) return;
                const notice = describeTrigger("IndexNow", res);
                toast(notice.text, notice.tone);
              }}
            >
              立即提交 IndexNow
            </Button>
          }
        >
          <KV
            items={[
              ["定时开关", seo.indexNow.enabled ? <Badge tone="ok">已开启</Badge> : <Badge>未开启</Badge>],
              ["Key 状态", seo.indexNow.keyConfigured ? <Badge tone="ok">已配置</Badge> : <Badge tone="warn">未配置</Badge>],
              ["已跟踪 URL", <span className="num">{num(seo.indexNow.trackedUrls)}</span>],
              ["上次接受时间", <span className="num">{seo.indexNow.acceptedAt ? bj(seo.indexNow.acceptedAt, true) : "—"}</span>],
              ["最近运行", <LastRun run={seo.indexNow.lastRun} />],
            ]}
          />
          {!canIndexNow && (
            <p className="mt-3 text-[12px] text-ink-4">需同时开启 INDEXNOW_SUBMIT_ENABLED 并配置 32 位十六进制 INDEXNOW_KEY 后才能手动提交。</p>
          )}
        </Card>

        <Card
          title="百度主动推送"
          right={
            <Button
              size="sm"
              tone="primary"
              disabled={!canBaiduPush}
              busy={pending === "baidu-push"}
              onClick={async () => {
                const res = await run<AdminSeoTriggerResult>("POST", "/api/admin/seo/baidu-push", undefined, { label: "baidu-push" });
                if (!res) return;
                const notice = describeTrigger("百度推送", res);
                toast(notice.text, notice.tone);
              }}
            >
              立即提交百度推送
            </Button>
          }
        >
          <KV
            items={[
              ["定时开关", seo.baiduPush.enabled ? <Badge tone="ok">已开启</Badge> : <Badge>未开启</Badge>],
              ["Token 状态", seo.baiduPush.tokenConfigured ? <Badge tone="ok">已配置</Badge> : <Badge tone="warn">未配置</Badge>],
              [
                "路径模式",
                <span className="font-mono text-[12px]">
                  {seo.baiduPush.localePrefix || "无前缀"} · {seo.baiduPush.trailingSlash ? "尾斜杠 /" : "无尾斜杠"}
                </span>,
              ],
              ["已登记 URL", <span className="num">{num(seo.baiduPush.knownUrls)}</span>],
              [
                "今日剩余配额",
                <span className="num">
                  {seo.baiduPush.remain !== null ? num(seo.baiduPush.remain) : "待探测"}
                  {seo.baiduPush.day ? <span className="ml-1.5 text-[12px] text-ink-4">({seo.baiduPush.day})</span> : null}
                </span>,
              ],
              ["最近运行", <LastRun run={seo.baiduPush.lastRun} />],
            ]}
          />
          {!canBaiduPush && (
            <p className="mt-3 text-[12px] text-ink-4">需同时开启 BAIDU_PUSH_ENABLED 并配置 BAIDU_PUSH_TOKEN 后才能手动提交。</p>
          )}
        </Card>
      </div>

      <Card
        className="mt-5"
        title="Sitemap 分区"
        right={
          <a href="/sitemap.xml" target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
            查看 /sitemap.xml
          </a>
        }
        pad={false}
      >
        <DataTable
          rows={seo.sitemap.sections}
          rowKey={(section) => section.name}
          empty="暂无可索引 URL"
          columns={[
            { key: "name", label: "分区", render: (section) => <span className="font-mono text-[12.5px] text-ink">{section.name}</span> },
            { key: "count", label: "URL 数", align: "right", render: (section) => num(section.count) },
            { key: "share", label: "占比", align: "right", render: (section) => pct(seo.sitemap.totalUrls ? section.count / seo.sitemap.totalUrls : null) },
          ]}
        />
      </Card>
    </AdminPage>
  );
}
