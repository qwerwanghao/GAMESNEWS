// A pull request cannot change deployed history or hide an unsafe migration by naming it as history.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkMigrations } from "../scripts/check-migrations.ts";

const root = mkdtempSync(path.join(tmpdir(), "migration-git-"));
after(() => rmSync(root, { recursive: true, force: true }));
const write = (file: string, text: string) => {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
};
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
git("init", "-q");
git("config", "user.email", "test@example.invalid");
git("config", "user.name", "Test");
write("database/migrations/0001_history.sql", "UPDATE old_table SET done = true;");
git("add", ".");
git("commit", "-qm", "history");

test("unchanged history is accepted, but edits and deletions fail", () => {
  assert.deepEqual(checkMigrations(root, "HEAD"), []);
  write("database/migrations/0001_history.sql", "SELECT 1;");
  assert.match(checkMigrations(root, "HEAD").join("\n"), /immutable/);
  rmSync(path.join(root, "database/migrations/0001_history.sql"));
  assert.match(checkMigrations(root, "HEAD").join("\n"), /immutable/);
  git("restore", ".");
});

test("new module migrations are checked even when untracked or named below the cutoff", () => {
  const file = "modules/example/migrations/0002_hidden.sql";
  write(file, "CREATE TABLE example (id int);");
  assert.match(checkMigrations(root, "HEAD").join("\n"), /0055/);
  rmSync(path.join(root, file));
  write("modules/example/migrations/0055_unsafe.sql", "UPDATE old_table SET done = false;");
  assert.match(checkMigrations(root, "HEAD").join("\n"), /0055_unsafe/);
  rmSync(path.join(root, "modules/example/migrations/0055_unsafe.sql"));
  write("modules/example/migrations/0055_safe.sql", "CREATE INDEX CONCURRENTLY IF NOT EXISTS example_idx ON example (id);");
  assert.deepEqual(checkMigrations(root, "HEAD"), []);
});

// Files apply in full-name order: a number used twice leaves the order between the two to their names.
test("a new migration may not reuse the number of an existing migration", () => {
  write("modules/example/migrations/0061_existing.sql", "CREATE TABLE example_existing (id int);");
  git("add", ".");
  git("commit", "-qm", "existing module migration");
  const colliding = "database/migrations/0061_new.sql";
  write(colliding, "CREATE TABLE example_new (id int);");
  assert.match(checkMigrations(root, "HEAD").join("\n"), /0061_new\.sql: the number 0061 is already used by modules\/example\/migrations\/0061_existing\.sql/);
  rmSync(path.join(root, colliding));

  const first = "database/migrations/0062_one.sql";
  const second = "modules/example/migrations/0062_two.sql";
  write(first, "CREATE TABLE example_one (id int);");
  write(second, "CREATE TABLE example_two (id int);");
  const problems = checkMigrations(root, "HEAD").join("\n");
  assert.match(problems, /0062_one\.sql: the number 0062 is already used by modules\/example\/migrations\/0062_two\.sql/);
  assert.match(problems, /0062_two\.sql: the number 0062 is already used by database\/migrations\/0062_one\.sql/);
  rmSync(path.join(root, first));
  rmSync(path.join(root, second));
  assert.deepEqual(checkMigrations(root, "HEAD"), []);
});

test("deployed duplicate numbers remain valid history and new migrations cannot reuse them or backdate", () => {
  const ddl = "CREATE TABLE example_history (id int);";
  for (const number of ["0056", "0086"]) {
    write(`database/migrations/${number}_engine.sql`, ddl);
    write(`modules/example/migrations/${number}_module.sql`, ddl);
  }
  git("add", ".");
  git("commit", "-qm", "published duplicate numbers");
  assert.deepEqual(checkMigrations(root, "HEAD"), []);
  for (const number of ["0056", "0086", "0084"]) write(`database/migrations/${number}_new.sql`, ddl);
  const problems = checkMigrations(root, "HEAD").join("\n");
  for (const number of ["0056", "0086"]) assert.match(problems, new RegExp(`${number}_new.*number ${number} is already used`));
  assert.match(problems, /0084_new.*must follow the latest deployed number 0086/);
  for (const number of ["0056", "0086", "0084"]) rmSync(path.join(root, `database/migrations/${number}_new.sql`));
});

test("new columns cannot be dropped without an explanation and approval, and inline foreign keys must be split", () => {
  const file = "database/migrations/0087_safe.sql";
  const drop = "ALTER TABLE articles DROP COLUMN IF EXISTS retired;";
  for (const text of [drop, `-- deletion approved (2026-11-30).\n${drop}`, `${drop} -- Retired; deletion approved (2026-11-30).`]) {
    write(file, text);
    assert.match(checkMigrations(root, "HEAD").join("\n"), /DROP COLUMN requires a leading comment/);
  }
  write(file, `-- Retired field has no readers; deletion approved (2026-11-30).\n${drop}`);
  assert.deepEqual(checkMigrations(root, "HEAD"), []);
  write(file, "CREATE TABLE example (article_id text REFERENCES articles(id));");
  assert.match(checkMigrations(root, "HEAD").join("\n"), /split inline REFERENCES/);
  write(file, "CREATE TABLE example (id int, FOREIGN KEY (id) REFERENCES articles(id));");
  assert.match(checkMigrations(root, "HEAD").join("\n"), /split inline REFERENCES/);
  write(file, "CREATE TABLE example (id int, note text DEFAULT 'references');");
  assert.deepEqual(checkMigrations(root, "HEAD"), []);
  rmSync(path.join(root, file));
});

test("rollback checks committed history and fails closed on an unrecorded concurrent drop", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "migration-rollback-"));
  const migrations = path.join(dir, "database/migrations");
  mkdirSync(migrations, { recursive: true });
  const before = path.join(dir, "before");
  const after = path.join(dir, "after");
  const compare = () => execFileSync(process.execPath, [fileURLToPath(new URL("../scripts/migration-safety.ts", import.meta.url)), dir, before, after], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const history = "gamesnews|42|123.000\n0080_history.sql\n";
    writeFileSync(before, history);
    writeFileSync(after, history);
    assert.match(compare(), /New committed migrations: none/);
    writeFileSync(path.join(migrations, "0081_added.sql"), "ALTER TABLE articles ADD COLUMN extra text;");
    writeFileSync(after, `${history}0081_added.sql\n`);
    assert.match(compare(), /New committed migrations: 0081_added.sql/);

    writeFileSync(path.join(migrations, "0082_drop.sql"), "ALTER TABLE articles DROP COLUMN IF EXISTS old;");
    writeFileSync(after, `${history}0081_added.sql\n0082_drop.sql\n`);
    assert.throws(compare, /possible rollback incompatibility: 0082_drop.sql/);
    writeFileSync(after, history);
    writeFileSync(path.join(migrations, "0083_drop_index.sql"), "DROP INDEX CONCURRENTLY IF EXISTS example_idx;");
    assert.throws(compare, /Unrecorded concurrent DDL may have committed:.*0083_drop_index.sql/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
