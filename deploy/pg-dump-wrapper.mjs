#!/usr/local/bin/node
const args = process.argv.slice(2);
const env = { ...process.env };
if (env.BACKUP_DATABASE_URL && /^postgres(?:ql)?:\/\//.test(args.at(-1) ?? "")) {
  const url = new URL(env.BACKUP_DATABASE_URL);
  const credentials = [...url.searchParams].filter(([key]) => key === "user" || key === "password");
  for (const [envName, key, value] of [["PGUSER", "user", url.username], ["PGPASSWORD", "password", url.password]]) {
    delete env[envName];
    if (value) env[envName] = decodeURIComponent(value);
    for (const [option, setting] of credentials) if (option === key) env[envName] = setting;
  }
  url.username = url.password = "";
  url.search = url.search.slice(1).split("&").filter((option) => {
    const key = decodeURIComponent(option.split("=", 1)[0]);
    return key !== "user" && key !== "password";
  }).join("&");
  args[args.length - 1] = url.href;
}
const pgDump = "/usr/bin/pg_dump";
process.execve(pgDump, [pgDump, ...args], env);
