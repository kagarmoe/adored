import { spawn } from "node:child_process";
import { constants } from "node:os";
import { acquireDbLock, HELD_ENV } from "./db-lock";

async function main(): Promise<void> {
  const [cmd, ...args] = process.argv.slice(2);
  await acquireDbLock();
  const child = spawn(cmd, args, { stdio: "inherit", env: { ...process.env, [HELD_ENV]: String(process.pid) } });
  process.on("SIGINT", () => {});
  process.on("SIGTERM", () => child.kill("SIGTERM"));
  child.on("close", (code, signal) => process.exit(code ?? (signal ? 128 + constants.signals[signal] : 0)));
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
