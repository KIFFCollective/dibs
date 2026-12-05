// End-to-end test against the deployed app (manual, never run in CI). Takes about two minutes,
// most of it waiting for a one minute lease to lapse.
//   pnpm run e2e
//
// It only ever registers and reserves a throwaway `e2e-dummy-…` resource, then releases, retires
// and archives it (dibs keeps history, so the resource is hidden, not deleted). Needs the same sign-in
// as `pnpm run smoke`, reaching the admin tools, with approvals answered automatically.
//
// It does not cover scoped connections (Executor creates those only in its dashboard).

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readExecutorConfig } from "./config.mjs";

const config = readExecutorConfig();
const id = `e2e-dummy-${Date.now().toString(36)}`;
const RACE_ROUNDS = 5;
const RACERS = 6;

let failed = 0;
const redact = (text) => String(text).replaceAll(/rsv_[0-9a-f-]{8,}/g, "rsv_[redacted]");
function expect(name, ok, evidence) {
  if (!ok) failed += 1;
  const shown = evidence === undefined ? "" : `  | ${redact(JSON.stringify(evidence))}`;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${shown.slice(0, 400)}`);
}

// Input goes in on stdin: on Windows the CLI is a .cmd shim that needs a shell, and a shell
// would split JSON given as an argument.
function executorCall(path, input) {
  const args = ["call", "--host", config.host, path, "--input-file", "-"];
  const windows = process.platform === "win32";
  const child = windows
    ? spawn(["executor", ...args].join(" "), { shell: true })
    : spawn("executor", args);
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  child.stderr.on("data", (chunk) => (err += chunk));
  child.stdin.end(JSON.stringify(input));
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", () => {
      let body;
      try {
        body = JSON.parse(out);
      } catch {
        reject(new Error(redact(`No JSON from executor call ${path}: ${err || out}`)));
        return;
      }
      const result = body.execution?.value;
      if (body.status !== "completed" || typeof result?.ok !== "boolean") {
        reject(new Error(redact(`Unexpected response (waiting for approval?): ${out}`)));
        return;
      }
      resolve(
        result.ok
          ? { ok: true, value: result.value }
          : {
              ok: false,
              error: result.error.response?.message ?? result.error.message,
              response: result.error.response ?? {},
            },
      );
    });
  });
}

const call = (tool, input) => executorCall(`tools.${config.slug}.${tool}`, input);

async function must(tool, input) {
  const result = await call(tool, input);
  if (!result.ok) throw new Error(redact(`${tool} failed: ${result.error}`));
  return result.value;
}

async function refused(name, tool, input, code) {
  const result = await call(tool, input);
  expect(name, !result.ok && result.error.includes(`[${code}]`), result.error ?? result.value);
  return result;
}

const register = (extra) => must("register_resource", { id, display_name: "E2E dummy", ...extra });
const reserve = (holder, extra) =>
  call("reserve_resource", { resource: id, holder, reason: `E2E ${holder}`, ...extra });
const look = async (history) =>
  (await must("check_resource", { resource: id, ...(history ? { history } : {}) })).resources[0];
const minutesAhead = (time) => (Date.parse(time) - Date.now()) / 60_000;
const near = (time, minutes) => Math.abs(minutesAhead(time) - minutes) < 1;
const noToken = (value) => !JSON.stringify(value).includes("rsv_");

async function main() {
  console.log(`E2E testing with throwaway resource ${id} ...`);

  console.log("# unknown resources and reservations");
  await refused("check unknown", "check_resource", { resource: id }, "unknown_resource");
  await refused(
    "reserve unknown",
    "reserve_resource",
    { resource: id, holder: "e2e", reason: "e2e" },
    "unknown_resource",
  );
  await refused(
    "force release unknown",
    "force_release",
    { resource: id, admin: "e2e-admin", note: "e2e" },
    "unknown_resource",
  );
  const bogus = { reservation_id: `rsv_${randomUUID()}` };
  await refused("release unknown id", "release_resource", bogus, "unknown_reservation");
  await refused("renew unknown id", "renew_reservation", bogus, "unknown_reservation");

  console.log("# register");
  const created = await register({
    kind: "e2e",
    description: "Throwaway",
    endpoint: "http://<resource-host>:<port>/v1",
    metadata: { note: null, nested: { list: [1, null] } },
  });
  expect(
    "register creates with defaults 60/480",
    created.created &&
      created.resource.default_lease_minutes === 60 &&
      created.resource.max_lease_minutes === 480,
    created.resource,
  );
  const updated = await register({ description: "Throwaway, updated", kind: "" });
  expect(
    "register updates, keeps omitted fields, clears on empty string",
    !updated.created &&
      updated.resource.endpoint !== undefined &&
      updated.resource.kind === undefined &&
      "note" in updated.resource.metadata,
    updated.resource,
  );
  await refused(
    "register bad id",
    "register_resource",
    { id: "Bad ID", display_name: "x" },
    "invalid_input",
  );
  await refused(
    "register default above max",
    "register_resource",
    { id, display_name: "x", default_lease_minutes: 100, max_lease_minutes: 50 },
    "invalid_input",
  );
  // Calls through the Executor app cannot show an approval prompt, so a tool that declares one is
  // refused. The target is the still-free dummy, so nothing changes even if it ran.
  const viaExecutor = await executorCall("tools.executor.tools.call", {
    path: { app: config.appId },
    body: { tool: "force_release", input: { resource: id, admin: "e2e-admin", note: "e2e" } },
  });
  expect(
    "admin tool declares approval",
    !viaExecutor.ok && viaExecutor.response.code === "ToolApprovalRequired",
    viaExecutor.error ?? viaExecutor.value,
  );

  console.log("# lease cycle");
  expect("new resource is free", (await look()).state === "free");
  const first = await reserve("e2e-a", { duration_minutes: 10 });
  expect(
    "reserve",
    first.ok && near(first.value.expires_at, 10),
    first.ok ? first.value : first.error,
  );
  const token = { reservation_id: first.value.reservation_id };
  const held = await look();
  expect(
    "check shows holder and reason, no token",
    held.state === "reserved" && held.reservation.holder === "e2e-a" && noToken(held),
    held,
  );
  const busy = await refused(
    "second reserve is resource_busy",
    "reserve_resource",
    { resource: id, holder: "e2e-b", reason: "e2e" },
    "resource_busy",
  );
  expect(
    "busy message has holder, reason, expiry, seconds, no token",
    [`"e2e-a"`, `"E2E e2e-a"`, first.value.expires_at, "seconds remaining"].every((part) =>
      busy.error.includes(part),
    ) && noToken(busy.response),
    Object.keys(busy.response),
  );
  await refused(
    "the holder reserving again is also resource_busy",
    "reserve_resource",
    { resource: id, holder: "e2e-a", reason: "e2e" },
    "resource_busy",
  );
  await refused(
    "release with another token",
    "release_resource",
    { reservation_id: `rsv_${randomUUID()}` },
    "unknown_reservation",
  );
  expect("still reserved after wrong token", (await look()).state === "reserved");
  const renewed = await must("renew_reservation", { ...token, duration_minutes: 20 });
  expect(
    "renew runs from now, not stacked",
    renewed.renew_count === 1 && near(renewed.expires_at, 20),
    renewed,
  );
  await refused(
    "renew above max",
    "renew_reservation",
    { ...token, duration_minutes: 481 },
    "invalid_duration",
  );
  const released = await must("release_resource", { ...token, note: "done" });
  expect("release", released.changed && released.status === "released", released);
  const again = await must("release_resource", token);
  expect("release again is a no-op", !again.changed && again.status === "released", again);
  await refused("renew after release", "renew_reservation", token, "reservation_ended");

  console.log("# invalid input");
  for (const minutes of [0, 1.5, 481]) {
    await refused(
      `reserve for ${minutes} minutes`,
      "reserve_resource",
      { resource: id, holder: "e2e", reason: "e2e", duration_minutes: minutes },
      "invalid_duration",
    );
  }
  await refused(
    "reserve with a blank holder",
    "reserve_resource",
    { resource: id, holder: " ", reason: "e2e" },
    "invalid_input",
  );
  await refused("history above 20", "check_resource", { history: 21 }, "invalid_input");

  console.log("# force release");
  const taken = await reserve("e2e-c");
  const takenToken = { reservation_id: taken.value.reservation_id };
  expect("reserve with default lease", taken.ok && near(taken.value.expires_at, 60));
  await refused(
    "force release needs a note",
    "force_release",
    { resource: id, admin: "e2e-admin", note: " " },
    "invalid_input",
  );
  const forced = await must("force_release", { resource: id, admin: "e2e-admin", note: "e2e" });
  expect("force release", forced.changed && forced.released.holder === "e2e-c", forced);
  await refused("old holder cannot renew", "renew_reservation", takenToken, "reservation_ended");
  const afterForce = await must("release_resource", takenToken);
  expect(
    "old holder release reports force_released",
    !afterForce.changed && afterForce.status === "force_released",
    afterForce,
  );
  const idle = await must("force_release", { resource: id, admin: "e2e-admin", note: "e2e" });
  expect("force release on a free resource", !idle.changed, idle);

  console.log(`# concurrency: ${RACE_ROUNDS} rounds of ${RACERS} reserves at once`);
  for (let round = 1; round <= RACE_ROUNDS; round += 1) {
    const results = await Promise.all(
      Array.from({ length: RACERS }, (_, racer) => reserve(`race-${round}-${racer}`)),
    );
    const winners = results.filter((r) => r.ok);
    const busyLosers = results.filter((r) => !r.ok && r.error.includes("[resource_busy]"));
    expect(
      `round ${round}: one winner, ${RACERS - 1} resource_busy`,
      winners.length === 1 && busyLosers.length === RACERS - 1,
      { won: winners.map((r) => r.value.holder), busy: busyLosers.length },
    );
    for (const winner of winners) {
      await must("release_resource", { reservation_id: winner.value.reservation_id });
    }
  }

  console.log("# retire");
  const running = await reserve("e2e-d", { duration_minutes: 5 });
  const runningToken = { reservation_id: running.value.reservation_id };
  await register({ active: false });
  const retired = await look();
  expect(
    "retired with a running lease shows reserved",
    retired.state === "reserved" && !retired.active,
    retired,
  );
  const kept = await call("renew_reservation", runningToken);
  expect("running lease can renew after retire", kept.ok, kept.error);
  await must("release_resource", runningToken);
  expect("retired and idle shows inactive", (await look()).state === "inactive");
  await refused(
    "reserve retired",
    "reserve_resource",
    { resource: id, holder: "e2e", reason: "e2e" },
    "resource_inactive",
  );
  await register({ active: true });

  console.log("# expiry (shortest lease is 1 minute)");
  const short = await reserve("e2e-expiry", { duration_minutes: 1 });
  const shortToken = { reservation_id: short.value.reservation_id };
  expect("reserved for 1 minute", short.ok && (await look()).state === "reserved", short.value);
  await new Promise((resolve) => setTimeout(resolve, short.value.seconds_remaining * 1000 + 5_000));
  const lapsed = await look(1);
  expect(
    "check shows free once lapsed, history says expired",
    lapsed.state === "free" && lapsed.recent[0].status === "expired",
    lapsed,
  );
  await refused("renew after expiry", "renew_reservation", shortToken, "reservation_ended");
  const late = await must("release_resource", shortToken);
  expect("release after expiry", !late.changed && late.status === "expired", late);
  const next = await reserve("e2e-after-expiry", { duration_minutes: 1 });
  expect("can reserve after expiry", next.ok, next.error);
  await must("release_resource", { reservation_id: next.value.reservation_id });

  console.log("# history");
  const history = (await look(20)).recent;
  const statuses = [...new Set(history.map((r) => r.status))].sort();
  const ends = history.map((r) => r.ended_at);
  expect(
    "history has released, expired and force_released, newest first, no tokens",
    statuses.join() === "expired,force_released,released" &&
      ends.join() === [...ends].sort().reverse().join() &&
      noToken(history),
    { count: history.length, statuses },
  );

  console.log("# list reservations");
  const holding = await reserve("e2e-listed", { duration_minutes: 5 });
  const listed = await must("list_reservations", { resource: id, limit: 100 });
  expect(
    "list_reservations has the running and ended leases, no tokens",
    listed.active.length === 1 &&
      listed.active[0].holder === "e2e-listed" &&
      listed.recent.length > 0 &&
      noToken(listed),
    { active: listed.active, recent: listed.recent.length },
  );
  const everywhere = await must("list_reservations", {});
  expect(
    "list_reservations across resources includes the dummy",
    everywhere.active.some((r) => r.resource === id) && noToken(everywhere),
  );
  await refused("list_reservations bad limit", "list_reservations", { limit: 0 }, "invalid_input");

  console.log("# events");
  // A token pasted into free text must not come back out of the log.
  await call("reserve_resource", {
    resource: id,
    holder: "e2e-paste",
    reason: `paste ${holding.value.reservation_id}`,
  });
  const since = created.resource.created_at;
  const events = await must("list_events", { resource: id, since, limit: 200 });
  const seen = new Set(events.events.map((e) => e.action));
  expect(
    "list_events has every action, newest first, no tokens",
    ["register", "reserve", "reserve_refused", "renew", "release", "expire", "force_release"].every(
      (action) => seen.has(action),
    ) &&
      events.events.every((e, i, all) => e.resource === id && (i === 0 || e.at <= all[i - 1].at)) &&
      noToken(events),
    { count: events.events.length, more: events.more, actions: [...seen] },
  );
  const refusals = await must("list_events", { resource: id, action: "reserve_refused", limit: 1 });
  expect(
    "list_events filters by action and limits",
    refusals.events.length === 1 &&
      refusals.events[0].actor === "e2e-paste" &&
      refusals.events[0].detail.reason === "paste [redacted]" &&
      refusals.more,
    refusals,
  );
  const before = await must("list_events", { resource: id, until: since });
  // Only the refusals from before the resource was registered can be older than it.
  expect(
    "list_events until excludes later events",
    before.events.every((e) => e.at < since && e.action === "reserve_refused"),
    before,
  );
  await refused("list_events bad action", "list_events", { action: "x" }, "invalid_input");
  await refused("list_events bad time", "list_events", { since: "today" }, "invalid_input");

  console.log("# archive");
  const archive = (extra) => call("archive_resource", { resource: id, ...extra });
  const everyId = async (input) => (await must("check_resource", input)).resources.map((r) => r.id);
  await refused(
    "archive an active resource",
    "archive_resource",
    { resource: id },
    "resource_active",
  );
  await register({ active: false });
  await refused("archive while leased", "archive_resource", { resource: id }, "resource_busy");
  await must("release_resource", { reservation_id: holding.value.reservation_id });
  const archived = await archive();
  expect("archive", archived.ok && archived.value.changed, archived.error ?? archived.value);
  expect("archived is left out of check_resource", !(await everyId({})).includes(id));
  expect("include_archived shows it", (await everyId({ include_archived: true })).includes(id));
  const missing = await call("check_resource", { resource: `${id}-no` });
  expect(
    "archived is left out of the registered list",
    !missing.ok && !missing.error.replace(`${id}-no`, "").includes(id),
    missing.error,
  );
  expect("named check shows archived", (await look()).archived === true);
  const unarchived = await archive({ archived: false });
  expect("unarchive", unarchived.ok && (await everyId({})).includes(id), unarchived.error);
}

/** Frees, retires and archives the dummy resource, also after a failure part way through. */
async function cleanUp() {
  const found = await call("check_resource", { resource: id });
  if (!found.ok) return;
  await must("force_release", { resource: id, admin: "e2e-admin", note: "E2E clean up" });
  await register({ active: false });
  await must("archive_resource", { resource: id });
  const left = await look();
  expect(
    "clean up: dummy resource is retired, idle and archived",
    left.state === "inactive" && left.archived === true,
    left,
  );
}

try {
  await main();
} catch (error) {
  expect("run completed", false, error.message);
} finally {
  await cleanUp();
}
console.log(failed === 0 ? "All checks passed." : `${failed} check(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
