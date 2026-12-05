import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BLOCK, allocateTree, allocatedFileBytes, directoriesOf,
} from "../scripts/pages-budget.ts";

test("file allocation rounds up to 4 KiB blocks and rejects bad sizes", () => {
  assert.equal(allocatedFileBytes(0), 0);
  assert.equal(allocatedFileBytes(1), BLOCK);
  assert.equal(allocatedFileBytes(BLOCK), BLOCK);
  assert.equal(allocatedFileBytes(BLOCK + 1), 2 * BLOCK);
  assert.equal(allocatedFileBytes(5 * BLOCK), 5 * BLOCK);
  assert.throws(() => allocatedFileBytes(-1), /Invalid file size/);
  assert.throws(() => allocatedFileBytes(1.5), /Invalid file size/);
  assert.throws(() => allocatedFileBytes(Number.NaN), /Invalid file size/);
});

test("directoriesOf lists every ancestor but the root", () => {
  assert.deepEqual(directoriesOf("index.html"), []);
  assert.deepEqual(directoriesOf("all/index.html"), ["all"]);
  assert.deepEqual(directoriesOf("items/a/index.html"), ["items", "items/a"]);
});

test("tree allocation counts one block per directory and the root", () => {
  const empty = allocateTree([]);
  assert.deepEqual(empty, { files: 0, directories: 1, bytes: 0, allocated: BLOCK });

  const one = allocateTree([{ path: "index.html", bytes: 100 }]);
  assert.equal(one.files, 1);
  assert.equal(one.directories, 1);
  assert.equal(one.allocated, 2 * BLOCK, "the file block plus the root block");

  const nested = allocateTree([
    { path: "all/index.html", bytes: 100 },
    { path: "all/page/2/index.html", bytes: 100 },
    { path: "all/page/3/index.html", bytes: 100 },
  ]);
  // Root, all, all/page, all/page/2, all/page/3 -> five directory blocks; three file blocks.
  assert.equal(nested.directories, 5);
  assert.equal(nested.allocated, 8 * BLOCK);
  assert.equal(nested.bytes, 300);
});
