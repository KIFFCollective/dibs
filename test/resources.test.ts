import { describe, expect, it } from "vite-plus/test";
import { registerResource } from "../app/services/resources.js";
import { checkResource, reserveResource } from "../app/services/reservations.js";
import { actions, codeOf, setup } from "./helpers/dibs.js";
import { createTestSql } from "./helpers/sql.js";

describe("register_resource", () => {
  it("creates a resource with the default lease limits", () => {
    const sql = createTestSql();
    const result = registerResource(sql, () => 0, { id: "gpu-box", display_name: "GPU box" });

    expect(result.created).toBe(true);
    expect(result.resource).toMatchObject({
      default_lease_minutes: 60,
      max_lease_minutes: 480,
      active: true,
      metadata: {},
    });
    expect(result.resource).not.toHaveProperty("endpoint");
    expect(actions(sql)).toEqual(["register"]);
  });

  it("updates by id and keeps the fields that are left out", () => {
    const { sql, now, clock } = setup();
    registerResource(sql, now, {
      id: "gpu-box",
      display_name: "GPU box",
      kind: "inference-server",
      endpoint: "http://<resource-host>:<port>/v1",
      metadata: { gpu_memory_gb: 24 },
      active: false,
    });
    clock.advance(1);
    const result = registerResource(sql, now, { id: "gpu-box", display_name: "Renamed" });

    expect(result.created).toBe(false);
    expect(result.resource).toMatchObject({
      display_name: "Renamed",
      kind: "inference-server",
      endpoint: "http://<resource-host>:<port>/v1",
      metadata: { gpu_memory_gb: 24 },
      active: false,
      created_at: "2026-12-05T14:00:00Z",
      updated_at: "2026-12-05T14:01:00Z",
    });
    expect(checkResource(sql, now, {}).resources).toHaveLength(1);
  });

  it("clears a text field given an empty string", () => {
    const { sql, now } = setup();
    registerResource(sql, now, { id: "gpu-box", display_name: "GPU box", description: "Old" });
    const result = registerResource(sql, now, {
      id: "gpu-box",
      display_name: "GPU box",
      description: "",
    });
    expect(result.resource).not.toHaveProperty("description");
  });

  it.each([
    ["a bad slug", { id: "GPU Box" }],
    ["a slug over 40 characters", { id: "a".repeat(41) }],
    ["an empty display name", { display_name: "  " }],
    ["a default above the maximum", { default_lease_minutes: 90, max_lease_minutes: 60 }],
    ["a maximum below the built-in default", { max_lease_minutes: 30 }],
    ["zero minutes", { default_lease_minutes: 0 }],
    ["negative minutes", { max_lease_minutes: -1 }],
    ["part of a minute", { default_lease_minutes: 1.5 }],
    ["an absurd maximum", { max_lease_minutes: 1e12 }],
    ["oversized metadata", { metadata: { note: "x".repeat(5000) } }],
  ])("refuses %s", (_name, change) => {
    const sql = createTestSql();
    const input = { id: "gpu-box", display_name: "GPU box", ...change };
    expect(codeOf(() => registerResource(sql, () => 0, input))).toBe("invalid_input");
    expect(checkResource(sql, () => 0, {}).resources).toEqual([]);
  });

  it("retires a resource without ending its lease, then refuses new reserves", () => {
    const { sql, now } = setup();
    const input = { resource: "gpu-box", holder: "admin", reason: "Benchmark" };
    reserveResource(sql, now, input);
    registerResource(sql, now, { id: "gpu-box", display_name: "GPU box", active: false });

    expect(checkResource(sql, now, {}).resources[0]).toMatchObject({
      state: "reserved",
      active: false,
    });
    expect(codeOf(() => reserveResource(sql, now, input))).toBe("resource_inactive");
  });
});
