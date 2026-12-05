/**
 * Drives every tool as declared: the real input and output schemas, approval and handler. Only
 * `query`, `mutation`, `router` and `defineApp` are replaced, so declarations stay readable.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import app from "../app/index.js";
import { createTestSql } from "./helpers/sql.js";
import { containsUndefined, NOW } from "./helpers/dibs.js";

vi.mock("apps", async (importOriginal) => {
  const declare = (kind: string) => (options: object, run: unknown) => ({ ...options, kind, run });
  return {
    ...(await importOriginal<typeof import("apps")>()),
    query: declare("query"),
    mutation: declare("mutation"),
    router: (tools: object) => tools,
    defineApp: (_requirements: object, definition: object) => definition,
  };
});

interface Declared {
  readonly kind: "query" | "mutation";
  readonly input: { parse(value: unknown): unknown };
  readonly output: { parse(value: unknown): unknown };
  readonly approval: (context: object) => unknown;
  readonly run: (context: object, input: unknown) => Promise<unknown>;
}

const tools = (app as unknown as { tools: Record<string, Declared> }).tools;
let sql = createTestSql();

/** Call a tool the way Executor would, and check that the result is safe to return. */
async function call(name: string, input: unknown): Promise<Record<string, unknown>> {
  const tool = tools[name]!;
  const result = await tool.run({ sql }, tool.input.parse(input));
  expect(containsUndefined(result)).toBe(false);
  expect(tool.output.parse(result)).toEqual(result);
  return result as Record<string, unknown>;
}

const gpuBox = { id: "gpu-box", display_name: "GPU box" };
const ask = { resource: "gpu-box", holder: "admin", reason: "Benchmark" };

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  sql = createTestSql();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("tools", () => {
  it("matches the tool table in docs/DESIGN.md", async () => {
    const declared = await Promise.all(
      Object.entries(tools).map(async ([name, tool]) => ({
        name,
        kind: tool.kind,
        approval: await tool.approval({ toolName: name, toolInput: {} }),
      })),
    );
    expect(declared).toEqual([
      { name: "register_resource", kind: "mutation", approval: "user-approval" },
      { name: "reserve_resource", kind: "mutation", approval: "approved" },
      { name: "release_resource", kind: "mutation", approval: "approved" },
      { name: "check_resource", kind: "query", approval: "approved" },
      { name: "renew_reservation", kind: "mutation", approval: "approved" },
      { name: "force_release", kind: "mutation", approval: "user-approval" },
      { name: "archive_resource", kind: "mutation", approval: "user-approval" },
      { name: "list_reservations", kind: "query", approval: "approved" },
      { name: "list_events", kind: "query", approval: "approved" },
    ]);
  });

  it("runs register, check, reserve, renew, release and force release", async () => {
    await call("register_resource", {
      ...gpuBox,
      metadata: { gpu_memory_gb: 24, tags: ["a", null] },
    });
    expect(await call("check_resource", {})).toMatchObject({ resources: [{ state: "free" }] });

    const { reservation_id } = await call("reserve_resource", ask);
    await call("check_resource", { resource: "gpu-box", history: 3 });
    expect(await call("renew_reservation", { reservation_id })).toMatchObject({ renew_count: 1 });
    expect(await call("release_resource", { reservation_id })).toMatchObject({ changed: true });
    expect(await call("release_resource", { reservation_id })).toMatchObject({ changed: false });

    const admin = { resource: "gpu-box", admin: "admin", note: "Clearing" };
    expect(await call("force_release", admin)).toMatchObject({ changed: false });
    await call("reserve_resource", ask);
    expect(await call("force_release", admin)).toMatchObject({ changed: true });
    await call("check_resource", { history: 20 });
    await call("list_reservations", {});
    await call("list_events", { resource: "gpu-box", action: "reserve", limit: 1 });
    await call("list_events", {});

    await call("register_resource", { ...gpuBox, active: false });
    expect(await call("archive_resource", { resource: "gpu-box" })).toMatchObject({
      changed: true,
    });
    expect(await call("check_resource", {})).toMatchObject({ resources: [] });
    expect(await call("check_resource", { include_archived: true })).toMatchObject({
      resources: [{ archived: true }],
    });
  });

  it("lets exactly one of two reserves fired together win", async () => {
    await call("register_resource", gpuBox);
    const results = await Promise.allSettled([
      call("reserve_resource", ask),
      call("reserve_resource", { ...ask, holder: "orchestrator:run-2" }),
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect(results[1]).toMatchObject({ reason: { code: "resource_busy" } });
  });

  it("lets a lease expire by the host clock", async () => {
    await call("register_resource", gpuBox);
    const { reservation_id } = await call("reserve_resource", { ...ask, duration_minutes: 1 });
    vi.advanceTimersByTime(60_000);
    expect(await call("check_resource", {})).toMatchObject({ resources: [{ state: "free" }] });
    await expect(call("renew_reservation", { reservation_id })).rejects.toThrow(
      "[reservation_ended]",
    );
    expect(await call("release_resource", { reservation_id })).toMatchObject({
      status: "expired",
    });
  });

  it.each([
    ["register_resource", { ...gpuBox, id: "Bad id" }, "invalid_input"],
    ["reserve_resource", { ...ask, resource: "nope" }, "unknown_resource"],
    ["release_resource", { reservation_id: "rsv_nope" }, "unknown_reservation"],
    ["check_resource", { resource: "nope" }, "unknown_resource"],
    ["renew_reservation", { reservation_id: "rsv_nope" }, "unknown_reservation"],
    ["force_release", { resource: "nope", admin: "admin", note: "x" }, "unknown_resource"],
    ["archive_resource", { resource: "nope" }, "unknown_resource"],
    ["list_reservations", { resource: "nope" }, "unknown_resource"],
    ["list_events", { since: "yesterday" }, "invalid_input"],
  ])("%s reports its errors with a code", async (name, input, code) => {
    await expect(call(name, input)).rejects.toThrow(`[${code}]`);
  });

  it.each([
    "register_resource",
    "reserve_resource",
    "renew_reservation",
    "force_release",
    "archive_resource",
  ])("%s refuses a call with no input", (name) => {
    expect(() => tools[name]!.input.parse({})).toThrow();
  });
});
