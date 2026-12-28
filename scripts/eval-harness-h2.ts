// Sample the deployed grouping and digest results without replaying paid requests.
// Redirect stdout to a private file, review the nullable labels, then run --score FILE.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { z } from "zod";
import { closeDb, sql } from "@gamesnews/backend/db";
import { validateHarnessDigestArgs } from "@gamesnews/backend/events/harness-digest";
import { lexicalSimilarity, reportText } from "@gamesnews/backend/events/relate";
import { digestInputsHash, digestReports, type DigestReport } from "@gamesnews/backend/publication/story-evidence";
import { caseFromStory } from "./eval-story-digests-core.ts";
import { binaryMetrics, positiveInt, round } from "./eval-tools.ts";

const { values } = parseArgs({ options: { n: { type: "string", default: "20" }, score: { type: "string" } } });

const review = z.object({
  pairs: z.array(z.object({ grouped: z.boolean(), sameStory: z.boolean().nullable() })),
  digests: z.array(z.object({ supported: z.boolean().nullable(), errors: z.array(z.string()) })),
});

function score(input: unknown) {
  const { pairs, digests } = review.parse(input);
  const labels = pairs.flatMap((p) => p.sameStory === null ? [] : [{ gold: p.sameStory, predicted: p.grouped }]);
  const checked = digests.filter((d) => d.supported !== null);
  return {
    pairs: pairs.length,
    labeledPairs: labels.length,
    grouping: labels.length ? binaryMetrics(labels) : null,
    digests: digests.length,
    validatorPass: digests.filter((d) => !d.errors.length).length,
    reviewed: checked.length,
    supported: checked.filter((d) => d.supported).length,
  };
}

function pairsFor(groups: DigestReport[][], limit: number) {
  const pair = (a: DigestReport, b: DigestReport) => ({
    a: a.id, b: b.id, sameStory: null, grouped: a.story_id === b.story_id,
    similarity: round(Math.max(
      lexicalSimilarity(reportText(a.title, a.summary), reportText(b.title, b.summary)),
      a.title_en && b.title_en ? lexicalSimilarity(reportText(a.title_en, a.summary_en), reportText(b.title_en, b.summary_en)) : 0,
    )),
  });
  // One pair per multi-report event and the most similar leads of separate events.
  const within = groups.filter((g) => g.length >= 2).slice(0, limit).map((g) => pair(g[0]!, g.at(-1)!));
  const across = groups.flatMap((g, i) => groups.slice(i + 1).map((other) => pair(g[0]!, other[0]!)));
  // A single generic headline should not consume the entire cross-event sample.
  const used = new Set<string>();
  const pairs = [...within];
  for (const p of across.sort((a, b) => b.similarity - a.similarity)) {
    if (used.has(p.a) || used.has(p.b)) continue;
    pairs.push(p);
    used.add(p.a);
    used.add(p.b);
    if (pairs.length === within.length + limit) break;
  }
  return pairs;
}

async function snapshot(n: number) {
  if (n > 50) throw new Error("--n must be at most 50");
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const stories = await tx<{
      id: number; public_id: string; title: string; title_en: string | null; digest: string | null;
      digest_en: string | null; latest: string | null; latest_en: string | null; inputs_hash: string | null;
      purpose: string | null; version: number;
    }[]>`
      SELECT s.id, s.public_id, s.title, s.title_en, s.digest, s.digest_en, s.latest, s.latest_en,
             s.version, d.inputs_hash, r.purpose
      FROM stories s
      LEFT JOIN story_digests d ON d.story_id = s.id AND d.version = s.version
      LEFT JOIN receipts r ON r.id = d.receipt_id
      WHERE s.merged_into IS NULL
      ORDER BY s.latest_at DESC, s.id DESC LIMIT ${n * 10}`;
    const evidence = await digestReports(tx, stories.map((s) => s.id));
    const groups = stories.map((s) => evidence.filter((r) => r.story_id === s.id)
      .sort((a, b) => +a.at - +b.at || a.id.localeCompare(b.id)));
    const pairs = pairsFor(groups.filter((g) => g.length), n);
    const ids = new Set(pairs.flatMap((p) => [p.a, p.b]));
    const digests = stories.flatMap((s, i) => {
      const reports = groups[i]!;
      if (reports.length < 2 || s.purpose !== "harness_digest" || digestInputsHash(reports) !== s.inputs_hash) return [];
      const output = { title: s.title, titleEn: s.title_en, digest: s.digest, digestEn: s.digest_en, latest: s.latest, latestEn: s.latest_en };
      const check = validateHarnessDigestArgs(output, s.title, reports);
      const evidence = caseFromStory({ publicId: s.public_id, title: s.title, hasDigest: true }, reports);
      return [{ evidence, version: s.version, output, errors: check.ok ? [] : check.errors, supported: null }];
    }).slice(0, n);
    const articles = evidence.filter((r) => ids.has(r.id)).map((r) => ({
      id: r.id, at: r.at, source: r.source_name, title: r.title, original: r.original_title, summary: r.summary,
    }));
    return { sampledAt: new Date(), articles, pairs, digests };
  });
}

try {
  const result = values.score ? score(JSON.parse(readFileSync(values.score, "utf8"))) : await snapshot(positiveInt(values.n!, "n"));
  console.log(JSON.stringify(result, null, 2));
} finally {
  await closeDb();
}
