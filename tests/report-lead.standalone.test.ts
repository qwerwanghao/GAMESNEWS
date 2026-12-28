// A daily's front-page picture comes from the item its lead is about: the editors' lead matched to an
// item by title, never simply the first highlight.
import "./setup.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReportCitation } from "@gamesnews/contracts/site";
import { simplifyReportContent } from "@gamesnews/backend/lib/zh-simplified";
import { issueLead, leadItemOf } from "@gamesnews/backend/publication/reports";
import { prepareReportContentForSave } from "@gamesnews/backend/reports/compose";
import type { StoredContent } from "@gamesnews/backend/reports/edition";

const cite = (itemId: string, title: string, available = true) => ({ itemId, title, available }) as ReportCitation;
const arena = cite("a", "Claude Opus 5.5 (High) 以 1509 分登顶 Arena Text Arena 榜首");
const openai = cite("b", "OpenAI 暂停最强模型的训练与工具使用，披露智能体利用 DNS 漏洞联网及泄露 GitHub token 等安全事件");

test("an editors' lead is matched to the item it is written about", () => {
  assert.equal(leadItemOf("OpenAI 暂停最强模型训练与工具使用，披露智能体安全事件", [arena, openai], [arena, openai])?.itemId, "b");
});

test("a lead that matches no item clearly has no item", () => {
  assert.equal(leadItemOf("多家公司发布新模型，行业竞争加剧", [arena], [arena, openai]), undefined);
});

test("without an editors' lead the first highlight leads", () => {
  assert.equal(leadItemOf(undefined, [arena], [openai, arena])?.itemId, "a");
});

test("a withdrawn highlight never leads the front page", () => {
  const withdrawn = cite("w", "已下架", false);
  assert.equal(leadItemOf(undefined, [withdrawn, arena], [withdrawn, arena, openai])?.itemId, "a");
});

test("legacy Traditional Chinese daily resolves written lead on raw content before simplification", () => {
  const raw: StoredContent = {
    lead: { title: "《傳說對決》發行商後台公告", leadParagraph: "已撤回 A 的舊導語" },
    sections: [{
      label: "產業動態",
      items: [
        { itemId: "b", title: "《傳說對決》發行商后臺公告", summary: "替補 B 的摘要" },
        { itemId: "a", title: "《傳說對決》發行商後台公告", summary: "原頭條 A 的摘要" },
      ],
    }],
  };
  const gone = new Set(["a"]);

  // Guardrail proof: simplifying first causes a bigram tie between a and b, picking b and attaching withdrawn A's leadParagraph.
  const wrongLead = issueLead(simplifyReportContent(raw), "daily", gone);
  assert.equal(wrongLead?.itemId, "b");
  assert.equal(wrongLead?.leadParagraph, "已撤回 A 的舊導語".replace("舊導語", "旧导语"));

  // Reading raw content first identifies withdrawn A, then promotes B with B's own summary.
  const rawLead = issueLead(raw, "daily", gone);
  assert.equal(rawLead?.itemId, "b");
  assert.equal(rawLead?.leadParagraph, "替補 B 的摘要");
});

test("prepareReportContentForSave preserves raw citation text when leadItemId is missing and keeps references when frozen", () => {
  const legacy = {
    lead: { title: "《傳說對決》發行商後台公告", leadParagraph: "舊導語" },
    sections: [{ label: "產業動態", items: [{ itemId: "a", title: "《傳說對決》發行商後台公告", summary: "舊摘要" }] }],
  };
  assert.deepEqual(prepareReportContentForSave(legacy), legacy);

  const frozen = {
    leadItemId: "a",
    lead: { title: "《傳說對決》總決賽", leadParagraph: "官方公布總決賽賽程。" },
    sections: [{ label: "產業動態", items: [{ itemId: "a", title: "《傳說對決》總決賽", summary: "官方公布總決賽賽程。" }] }],
  };
  const saved = prepareReportContentForSave(frozen) as typeof frozen;
  assert.equal(saved.leadItemId, "a");
  assert.equal(saved.sections[0]!.items[0]!.itemId, "a");
  assert.equal(saved.lead.title, "《传说对决》总决赛");
  assert.equal(saved.sections[0]!.items[0]!.summary, "官方公布总决赛赛程。");
});
