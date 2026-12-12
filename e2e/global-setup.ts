import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { acquireDbLock } from "../scripts/db-lock";

const execFileAsync = promisify(execFile);

export default async function globalSetup() {
  await acquireDbLock();
  const script = path.resolve(process.cwd(), "e2e/fixtures/test-db.sh");
  await execFileAsync("bash", [script, "reset"], {
    cwd: process.cwd(),
    env: process.env,
  });
  await execFileAsync("node", ["scripts/label-test-images.mjs"], {
    cwd: process.cwd(),
    env: process.env,
  });
}
