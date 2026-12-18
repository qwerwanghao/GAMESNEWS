// seed.ts never overwrites an existing source. Only move the unchanged Riot seed,
// through the same version, duplication and audit checks as an admin edit.
import { readFileSync } from "node:fs";
import { updateSource } from "@gamesnews/backend/admin/sources";
import { closeDb, sql } from "@gamesnews/backend/db";

const id = "web-riot-games";
const legacy = {
  url: "https://www.riotgames.com/en/news",
  itemSelector: '.summary:has(a[href^="/en/news/"]):has(time)',
  linkSelector: 'a[href^="/en/news/"]',
  titleSelector: ".summary__heading",
  publishedAtSelector: "time",
  allowUrlPrefixes: ["https://www.riotgames.com/en/news/"],
  _aihot: { initialBackfillLimit: 5 },
  publishedAtUtcOffset: "+00:00",
};
const { sources } = JSON.parse(readFileSync(new URL("../industry/sources.json", import.meta.url), "utf8"));
const seed = sources.find((s: { id: string }) => s.id === id)?.config;
const args = process.argv.slice(2);
if (!seed || seed.parseMode !== "sitemap" || seed.url !== "https://www.riotgames.com/sitemap.xml"
  || args.some(arg => arg !== "--apply" && arg !== "--rollback")) throw new Error("Check the Riot seed and flags");
const rollback = args.includes("--rollback");
const apply = args.includes("--apply");
const [from, to] = rollback ? [seed, legacy] : [legacy, seed];
try {
  const [row] = await sql.begin("read only", tx => tx`
    SELECT updated_at, config = ${tx.json(from)} AS matches, config = ${tx.json(to)} AS done
    FROM sources WHERE id = ${id} AND kind = 'web_list'`);
  if (!row || (!row.matches && !row.done)) throw new Error("Riot source missing or customized, no change");
  if (apply && row.matches) {
    const result = await updateSource(id, {
      version: row.updated_at.toISOString(), patch: { config: to }, reason: rollback ? "Restore Riot news page" : "Use Riot sitemap",
    }, "riot-sitemap");
    if (!result) throw new Error("Riot source disappeared");
  }
  console.log({ apply, rollback, affected: Number(row.matches) });
} finally {
  await closeDb();
}
