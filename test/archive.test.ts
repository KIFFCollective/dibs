import { describe, expect, it } from "vite-plus/test";
import { archiveResource } from "../app/services/archive.js";
import { listEvents, listReservations } from "../app/services/history.js";
import { checkResource, releaseResource, reserveResource } from "../app/services/reservations.js";
import { registerResource } from "../app/services/resources.js";
import { codeOf, setup } from "./helpers/dibs.js";

const box = { id: "gpu-box", display_name: "GPU box" };
const ask = { resource: "gpu-box", holder: "admin", reason: "Benchmark" };
const target = { resource: "gpu-box" };

function retired() {
  const context = setup();
  registerResource(context.sql, context.now, { ...box, active: false });
  return context;
}

const listed = ({ sql, now }: ReturnType<typeof setup>) =>
  checkResource(sql, now, {}).resources.map((r) => r.id);

describe("archive_resource", () => {
  it("hides a retired resource from lists and keeps its history", () => {
    const context = setup();
    const { sql, now } = context;
    registerResource(sql, now, { id: "cpu-box", display_name: "CPU box" });
    const lease = reserveResource(sql, now, ask);
    releaseResource(sql, now, { reservation_id: lease.reservation_id });
    registerResource(sql, now, { ...box, active: false });

    expect(archiveResource(sql, now, target)).toEqual({
      resource: "gpu-box",
      archived: true,
      changed: true,
    });
    expect(listed(context)).toEqual(["cpu-box"]);
    expect(() => checkResource(sql, now, { resource: "nope" })).toThrow(/Registered: cpu-box\.$/);
    expect(checkResource(sql, now, { include_archived: true }).resources).toMatchObject([
      { id: "cpu-box" },
      { id: "gpu-box", archived: true, state: "inactive" },
    ]);
    expect(checkResource(sql, now, target).resources[0]?.archived).toBe(true);
    expect(codeOf(() => reserveResource(sql, now, ask))).toBe("resource_inactive");
    expect(listReservations(sql, now, target).recent).toHaveLength(1);
    expect(listEvents(sql, now, { ...target, action: "register" }).events[0]).toMatchObject({
      detail: { archived: true },
    });
  });

  it("is idempotent and can be undone", () => {
    const { sql, now } = retired();
    archiveResource(sql, now, target);
    expect(archiveResource(sql, now, target).changed).toBe(false);

    expect(archiveResource(sql, now, { ...target, archived: false }).changed).toBe(true);
    expect(checkResource(sql, now, {}).resources).toMatchObject([{ id: "gpu-box", active: false }]);
  });

  it("stays through an update, and ends when the resource is brought back", () => {
    const context = retired();
    const { sql, now } = context;
    archiveResource(sql, now, target);

    expect(registerResource(sql, now, box).resource).toMatchObject({ archived: true });
    expect(listed(context)).toEqual([]);
    registerResource(sql, now, { ...box, active: true });
    expect(listed(context)).toEqual(["gpu-box"]);
    expect(checkResource(sql, now, target).resources[0]).not.toHaveProperty("archived");
  });

  it("refuses a resource that is not retired", () => {
    const { sql, now } = setup();
    expect(codeOf(() => archiveResource(sql, now, target))).toBe("resource_active");
  });

  it("refuses while a lease is running, and allows it once the lease has lapsed", () => {
    const { sql, now, clock } = setup();
    reserveResource(sql, now, ask);
    registerResource(sql, now, { ...box, active: false });

    expect(() => archiveResource(sql, now, target)).toThrow(/^\[resource_busy\]/);
    expect(() => archiveResource(sql, now, target)).not.toThrow("rsv_");
    clock.advance(60);
    expect(archiveResource(sql, now, target).changed).toBe(true);
    expect(listEvents(sql, now, { action: "expire" }).events).toHaveLength(1);
  });

  it("refuses an unknown resource", () => {
    const { sql, now } = setup();
    expect(codeOf(() => archiveResource(sql, now, { resource: "nope" }))).toBe("unknown_resource");
  });
});
