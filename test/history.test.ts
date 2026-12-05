import { describe, expect, it } from "vite-plus/test";
import { listEvents, listReservations } from "../app/services/history.js";
import {
  forceRelease,
  releaseResource,
  renewReservation,
  reserveResource,
} from "../app/services/reservations.js";
import { registerResource } from "../app/services/resources.js";
import { codeOf, setup } from "./helpers/dibs.js";

const ask = { resource: "gpu-box", holder: "admin", reason: "Benchmark" };
const other = { resource: "gpu-box", holder: "orchestrator:run-2", reason: "Evaluation" };

/** gpu-box: released at 14:10. cpu-box: held from 14:20, then a refusal. */
function history() {
  const context = setup();
  const { sql, now, clock } = context;
  registerResource(sql, now, { id: "cpu-box", display_name: "CPU box" });
  const first = reserveResource(sql, now, ask);
  clock.advance(10);
  releaseResource(sql, now, { reservation_id: first.reservation_id, note: "done" });
  clock.advance(10);
  const second = reserveResource(sql, now, { ...other, resource: "cpu-box" });
  codeOf(() => reserveResource(sql, now, { ...ask, resource: "cpu-box" }));
  return { ...context, second };
}

describe("list_reservations", () => {
  it("lists running and ended leases across resources without tokens", () => {
    const { sql, now } = history();
    const listed = listReservations(sql, now, {});

    expect(listed.active).toEqual([
      {
        resource: "cpu-box",
        holder: "orchestrator:run-2",
        reason: "Evaluation",
        starts_at: "2026-12-05T14:20:00Z",
        expires_at: "2026-12-05T15:20:00Z",
        renew_count: 0,
        seconds_remaining: 3600,
      },
    ]);
    expect(listed.recent).toMatchObject([
      { resource: "gpu-box", status: "released", end_note: "done", ended_by: "admin" },
    ]);
    expect(JSON.stringify(listed)).not.toContain("rsv_");
  });

  it("shows a lapsed lease as ended before anything settles it", () => {
    const { sql, now, clock } = history();
    clock.advance(60);
    const listed = listReservations(sql, now, {});

    expect(listed.active).toEqual([]);
    expect(listed.recent[0]).toMatchObject({
      resource: "cpu-box",
      status: "expired",
      ended_at: "2026-12-05T15:20:00Z",
    });
  });

  it("filters by resource and bounds the ended ones", () => {
    const { sql, now, second } = history();
    expect(listReservations(sql, now, { resource: "gpu-box" }).active).toEqual([]);
    expect(listReservations(sql, now, { resource: "cpu-box" }).recent).toEqual([]);

    releaseResource(sql, now, { reservation_id: second.reservation_id });
    expect(listReservations(sql, now, { limit: 1 }).recent).toMatchObject([
      { resource: "cpu-box" },
    ]);
  });

  it.each([0, 101, 1.5])("refuses a limit of %s", (limit) => {
    const { sql, now } = setup();
    expect(codeOf(() => listReservations(sql, now, { limit }))).toBe("invalid_input");
  });

  it("refuses an unknown resource", () => {
    const { sql, now } = setup();
    expect(codeOf(() => listReservations(sql, now, { resource: "nope" }))).toBe("unknown_resource");
  });
});

describe("list_events", () => {
  it("lists newest first and filters by resource and action", () => {
    const { sql, now } = history();
    const all = listEvents(sql, now, {});
    expect(all.events.map((e) => e.action)).toEqual([
      "reserve_refused",
      "reserve",
      "release",
      "reserve",
      "register",
      "register",
    ]);
    expect(all.more).toBe(false);
    expect(listEvents(sql, now, { resource: "gpu-box", action: "release" }).events).toEqual([
      {
        at: "2026-12-05T14:10:00Z",
        resource: "gpu-box",
        action: "release",
        actor: "admin",
        detail: { note: "done" },
      },
    ]);
  });

  it("takes since as inclusive and until as exclusive, in any zone", () => {
    const { sql, now } = history();
    const window = { since: "2026-12-05T14:10:00Z", until: "2026-12-05T15:20:00+01:00" };
    expect(listEvents(sql, now, window).events.map((e) => e.action)).toEqual(["release"]);
  });

  it("limits the answer and says when there is more", () => {
    const { sql, now } = history();
    const page = listEvents(sql, now, { limit: 2 });
    expect(page.events).toHaveLength(2);
    expect(page.more).toBe(true);
    expect(listEvents(sql, now, { limit: 6 }).more).toBe(false);
  });

  it("finds refusals for a resource that does not exist", () => {
    const { sql, now } = setup();
    codeOf(() => reserveResource(sql, now, { ...ask, resource: "nope" }));
    expect(listEvents(sql, now, { resource: "nope" }).events).toMatchObject([
      { action: "reserve_refused", detail: { error: "unknown_resource" } },
    ]);
  });

  it("never returns a lease token, even one pasted into text", () => {
    const { sql, now } = setup();
    const id = reserveResource(sql, now, ask).reservation_id;
    renewReservation(sql, now, { reservation_id: id });
    codeOf(() => reserveResource(sql, now, { ...other, resource: id, reason: `want ${id}` }));
    codeOf(() => reserveResource(sql, now, { ...other, holder: id.toUpperCase() }));
    forceRelease(sql, now, { resource: "gpu-box", admin: id, note: `ending ${id}` });
    reserveResource(sql, now, { ...ask, holder: id, reason: id });

    for (const result of [listEvents(sql, now, {}), listReservations(sql, now, {})]) {
      expect(JSON.stringify(result).toLowerCase()).not.toContain("rsv_");
    }
  });

  it.each([
    { action: "delete" },
    { since: "2026-12-05" },
    { until: "2026-12-05T14:00:00" },
    { since: "2026-13-05T14:00:00Z" },
    { since: "2026-12-05T15:00:00Z", until: "2026-12-05T14:00:00Z" },
    { limit: 0 },
    { limit: 201 },
  ])("refuses %o", (input) => {
    const { sql, now } = setup();
    expect(codeOf(() => listEvents(sql, now, input))).toBe("invalid_input");
  });
});
