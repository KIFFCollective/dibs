// Smoke test against the deployed app (manual, never run in CI). Run it after each deploy:
//   pnpm run smoke
//
// It registers a throwaway resource, runs the whole lease cycle including two reserves fired at
// once, then retires and archives the resource (dibs keeps history, so it is hidden, not deleted).
// Sign in first with `executor login --host <executor-host>`, using a sign-in that reaches the
// admin tools register_resource and archive_resource. If calls pause for approval, answer with `executor resume`.

import { execFileSync } from "node:child_process";
import { readExecutorConfig } from "./config.mjs";

const config = readExecutorConfig();
const id = `smoke-${Date.now().toString(36)}`;

// Runs inside Executor, where app tools are async functions.
const program = `
const dibs = tools[${JSON.stringify(config.slug)}];
const resource = ${JSON.stringify(id)};
const checks = [];
const expect = (name, ok) => checks.push({ name, ok: Boolean(ok) });
const reserve = (holder) => dibs.reserve_resource({ resource, holder, reason: "Smoke test", duration_minutes: 5 });
const state = async () => (await dibs.check_resource({ resource })).resources[0].state;
const register = (active) => dibs.register_resource({ id: resource, display_name: "Smoke test", active });
await register(true);
let lease;
try {
  expect("new resource is free", (await state()) === "free");
  const race = await Promise.allSettled([reserve("smoke-a"), reserve("smoke-b")]);
  const won = race.filter((r) => r.status === "fulfilled");
  const lost = race.filter((r) => r.status === "rejected");
  lease = won[0] && won[0].value;
  expect("exactly one of two reserves wins", won.length === 1 && lost.length === 1);
  expect("the other gets resource_busy", String(lost[0] && (lost[0].reason.message || JSON.stringify(lost[0].reason))).includes("resource_busy"));
  expect("check shows it reserved", (await state()) === "reserved");
  const renewed = await dibs.renew_reservation({ reservation_id: lease.reservation_id, duration_minutes: 5 });
  expect("renew works", renewed.renew_count === 1);
  const released = await dibs.release_resource({ reservation_id: lease.reservation_id });
  expect("release works", released.changed && released.status === "released");
  expect("it is free again", (await state()) === "free");
} finally {
  if (lease) await dibs.release_resource({ reservation_id: lease.reservation_id });
  await register(false);
  await dibs.archive_resource({ resource });
}
expect("retired", (await state()) === "inactive");
const all = await dibs.check_resource({});
expect("archived is not listed", !all.resources.some((r) => r.id === resource));
return { dibsSmoke: checks };
`;

// The program goes in on stdin: on Windows the CLI is a .cmd shim that needs a shell, and a
// shell would split a --code argument.
console.log(`Smoke testing with throwaway resource ${id} ...`);
const raw = execFileSync("executor", ["execute", "--host", config.host, "--file", "-"], {
  input: program,
  encoding: "utf8",
  shell: process.platform === "win32",
});

const checks = find(JSON.parse(raw));
if (!checks) {
  console.error("No result in the Executor response (it may be waiting for approval):");
  console.error(raw.replaceAll(/rsv_[0-9a-f-]+/g, "rsv_[redacted]"));
  process.exit(1);
}
for (const check of checks) {
  console.log(`${check.ok ? "ok  " : "FAIL"} ${check.name}`);
}
process.exit(checks.every((check) => check.ok) ? 0 : 1);

function find(value) {
  if (value === null || typeof value !== "object") return undefined;
  if (Array.isArray(value.dibsSmoke)) return value.dibsSmoke;
  for (const item of Object.values(value)) {
    const found = find(item);
    if (found) return found;
  }
  return undefined;
}
