// Creates .env from .env.example with fresh random secrets and an admin password, and prints the password
// once. Refuses to overwrite an existing .env.   node scripts/init-env.ts [--llm-key <key>]
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const USAGE = "用法：node scripts/init-env.ts [--llm-key <模型 API Key>]";

const args = process.argv.slice(2);
if (args.length === 1 && (args[0] === "-h" || args[0] === "--help")) {
  console.log(USAGE);
  process.exit(0);
}
const keyAt = args.indexOf("--llm-key");
const llmKey = keyAt < 0 ? "" : (args[keyAt + 1] ?? "");
const other = args.filter((arg, i) => keyAt < 0 || (i !== keyAt && i !== keyAt + 1));
const problem =
  other.length > 0
    ? `不认识的参数：${other.join(" ")}`
    : keyAt >= 0 && (!llmKey || llmKey.startsWith("-"))
      ? "--llm-key 后面要跟模型 API Key"
      : /\s/.test(llmKey)
        ? "--llm-key 里不能有空白字符，否则 .env 会从那里断开"
        : null;
if (problem) {
  console.error(`${problem}。${USAGE}`);
  process.exit(2);
}

let template: string;
try {
  template = readFileSync(".env.example", "utf8");
} catch {
  console.error("读不到 .env.example：请在仓库根目录运行，或者把它复制成 .env 自己填写。");
  process.exit(1);
}
const password = randomBytes(12).toString("base64url");
const text = template
  .replace(/^ADMIN_PASSWORD=$/m, `ADMIN_PASSWORD=${password}`)
  .replace(/^SESSION_SECRET=$/m, `SESSION_SECRET=${randomBytes(32).toString("hex")}`)
  .replace(/^IMG_PROXY_SIGN_SECRET=$/m, `IMG_PROXY_SIGN_SECRET=${randomBytes(32).toString("hex")}`)
  .replace(/^POSTGRES_PASSWORD=$/m, `POSTGRES_PASSWORD=${randomBytes(18).toString("hex")}`)
  .replace(/^LLM_API_KEY=$/m, `LLM_API_KEY=${llmKey}`);
try {
  // Exclusive create instead of a separate existence check: two runs that start together cannot both
  // write, and a .env that appeared since this run started is left alone.
  writeFileSync(".env", text, { mode: 0o600, flag: "wx" });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  console.error(".env 已经存在，没有覆盖。要重新生成，先把它改名或删掉。");
  process.exit(1);
}
console.log("已生成 .env。");
console.log(`管理员密码：${password}（也写在 .env 的 ADMIN_PASSWORD 里）`);
if (!llmKey) console.log("还差一步：在 .env 里填上 LLM_API_KEY（以及 LLM_BASE_URL、LLM_MODEL，默认是 DeepSeek）。");
if (!/^COLLECT_ENABLED=true$/m.test(text) || !/^MODEL_CALLS_ENABLED=true$/m.test(text)) {
  console.log("采集和模型调用现在是关的：要用的时候把 .env 里的 COLLECT_ENABLED 和 MODEL_CALLS_ENABLED 改成 true。");
}
