import type { Sql, SqlTransaction, SqlValue } from "apps";
import { describe, expect, it } from "vite-plus/test";
import {
  checkResource,
  forceRelease,
  releaseResource,
  renewReservation,
  reserveResource,
} from "../app/services/reservations.js";
import { registerResource } from "../app/services/resources.js";
import { actions, codeOf, rows, setup } from "./helpers/dibs.js";
import { createTestSql } from "./helpers/sql.js";

const ask = { resource: "gpu-box", holder: "admin", reason: "Benchmark" };
const other = { resource: "gpu-box", holder: "orchestrator:run-2", reason: "Evaluation" };

describe("reserve_resource", () => {
  it("takes a free resource for the default duration", () => {
    const { sql, now } = setup();
    const lease = reserveResource(sql, now, ask);

    expect(lease).toMatchObject({
      resource: "gpu-box",
      holder: "admin",
      reason: "Benchmark",
      starts_at: "2026-12-05T14:00:00Z",
      expires_at: "2026-12-05T15:00:00Z",
      seconds_remaining: 3600,
    });
    expect(lease.reservation_id).toMatch(/^rsv_[0-9a-f-]{36}$/);
    expect(actions(sql)).toEqual(["register", "reserve"]);
  });

  it("accepts a duration up to the maximum", () => {
    const { sql, now } = setup();
    const lease = reserveResource(sql, now, { ...ask, duration_minutes: 480 });
    expect(lease.seconds_remaining).toBe(480 * 60);
  });

  it.each([0, -5, 481, 1.5])("refuses a duration of %s minutes", (duration_minutes) => {
    const { sql, now } = setup();
    expect(() => reserveResource(sql, now, { ...ask, duration_minutes })).toThrow(
      /^\[invalid_duration\].*480/,
    );
    expect(actions(sql)).toEqual(["register", "reserve_refused"]);
  });

  it("refuses a busy resource, says who has it and logs the refusal", () => {
    const { sql, now, clock } = setup();
    const held = reserveResource(sql, now, ask);
    clock.advance(10);

    let thrown: unknown;
    try {
      reserveResource(sql, now, other);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      code: "resource_busy",
      holder: "admin",
      reason: "Benchmark",
      expires_at: "2026-12-05T15:00:00Z",
      seconds_remaining: 3000,
    });
    const message = (thrown as Error).message;
    expect(message).toMatch(/^\[resource_busy\].*"admin".*"Benchmark".*2026-12-05T15:00:00Z/);
    expect(message).toContain("3000 seconds remaining");
    // The lease token never reaches anyone but the holder.
    expect(JSON.stringify([thrown, message])).not.toContain(held.reservation_id);
    expect(actions(sql)).toEqual(["register", "reserve", "reserve_refused"]);
  });

  it("is also busy for the same holder", () => {
    const { sql, now } = setup();
    reserveResource(sql, now, ask);
    expect(codeOf(() => reserveResource(sql, now, ask))).toBe("resource_busy");
  });

  it("lists the registered ids for an unknown resource", () => {
    const { sql, now } = setup();
    expect(() => reserveResource(sql, now, { ...ask, resource: "nope" })).toThrow(
      /^\[unknown_resource\].*gpu-box/,
    );
    expect(actions(sql)).toEqual(["register", "reserve_refused"]);
  });

  it("says when nothing is registered", () => {
    expect(() => reserveResource(createTestSql(), () => 0, ask)).toThrow(
      /Nothing is registered yet/,
    );
  });

  it.each([
    ["holder", { holder: " " }],
    ["reason", { reason: "" }],
    ["long reason", { reason: "x".repeat(501) }],
  ])("refuses a bad %s", (_name, change) => {
    const { sql, now } = setup();
    expect(codeOf(() => reserveResource(sql, now, { ...ask, ...change }))).toBe("invalid_input");
  });
});

describe("two reservations racing", () => {
  it("lets the first win and tells the second who has it", () => {
    const { sql, now } = setup();
    reserveResource(sql, now, ask);
    expect(codeOf(() => reserveResource(sql, now, other))).toBe("resource_busy");
  });

  it("is guarded by the database if both see the resource as free", () => {
    const { sql, now } = setup();
    reserveResource(sql, now, ask);
    // As if the transactions overlapped: inside this one, the winner's row is not yet visible.
    const blind = {
      exec: (query: string, ...bindings: SqlValue[]) => sql.exec(query, ...bindings),
      transaction: (work: (tx: SqlTransaction) => unknown) =>
        sql.transaction((tx) => {
          const hidden: SqlTransaction = {
            exec: (query, ...bindings) =>
              tx.exec(
                query.startsWith("SELECT") && query.includes("status = 'active'")
                  ? `${query} AND 0`
                  : query,
                ...bindings,
              ),
          };
          return work(hidden) as never;
        }),
    } as Sql;

    expect(() => reserveResource(blind, now, other)).toThrow(/^\[resource_busy\].*"admin"/);
    expect(rows(sql, "SELECT holder FROM reservations")).toEqual([{ holder: "admin" }]);
    expect(actions(sql)).toEqual(["register", "reserve", "reserve_refused"]);
  });

  it("cannot hold two active rows for one resource", () => {
    const { sql, now } = setup();
    reserveResource(sql, now, ask);
    expect(() =>
      sql.exec(
        `INSERT INTO reservations
           (id, resource_id, holder, reason, status, starts_at, expires_at, created_at, updated_at)
         VALUES ('rsv_x', 'gpu-box', 'x', 'x', 'active', 0, 1, 0, 0)`,
      ),
    ).toThrow(/UNIQUE constraint failed: reservations\.resource_id/);
  });

  it("does not share leases between resources", () => {
    const { sql, now } = setup();
    registerResource(sql, now, { id: "test-rig", display_name: "Test rig" });
    reserveResource(sql, now, ask);
    expect(reserveResource(sql, now, { ...other, resource: "test-rig" }).resource).toBe("test-rig");
  });
});

describe("expiry", () => {
  it("shows an expired lease as free without writing", () => {
    const { sql, now, clock } = setup();
    reserveResource(sql, now, ask);
    clock.advance(60);

    const checked = checkResource(sql, now, { resource: "gpu-box", history: 5 }).resources[0];
    expect(checked).toMatchObject({
      state: "free",
      recent: [{ holder: "admin", status: "expired", ended_at: "2026-12-05T15:00:00Z" }],
    });
    expect(checked).not.toHaveProperty("reservation");
    expect(rows(sql, "SELECT status FROM reservations")).toEqual([{ status: "active" }]);
  });

  it("lets the next reserve settle the old lease and succeed", () => {
    const { sql, now, clock } = setup();
    reserveResource(sql, now, ask);
    clock.advance(90);

    expect(reserveResource(sql, now, other).holder).toBe("orchestrator:run-2");
    expect(rows(sql, "SELECT status, ended_at FROM reservations ORDER BY starts_at")[0]).toEqual({
      status: "expired",
      ended_at: Date.parse("2026-12-05T15:00:00Z"),
    });
    expect(actions(sql)).toEqual(["register", "reserve", "expire", "reserve"]);
  });

  it("is still held one millisecond before expires_at", () => {
    const { sql, now, clock } = setup();
    reserveResource(sql, now, ask);
    clock.advance(60);
    expect(codeOf(() => reserveResource(sql, () => now() - 1, other))).toBe("resource_busy");
  });
});

describe("renew_reservation", () => {
  it("extends from now without stacking", () => {
    const { sql, now, clock } = setup();
    const { reservation_id } = reserveResource(sql, now, ask);
    clock.advance(50);

    expect(renewReservation(sql, now, { reservation_id, duration_minutes: 30 })).toMatchObject({
      reservation_id,
      starts_at: "2026-12-05T14:00:00Z",
      expires_at: "2026-12-05T15:20:00Z",
      seconds_remaining: 1800,
      renew_count: 1,
    });
    expect(renewReservation(sql, now, { reservation_id })).toMatchObject({
      expires_at: "2026-12-05T15:50:00Z",
      renew_count: 2,
    });
  });

  it("refuses more than the maximum, or nothing, and leaves the lease alone", () => {
    const { sql, now } = setup();
    const { reservation_id } = reserveResource(sql, now, ask);
    for (const duration_minutes of [0, 481]) {
      expect(codeOf(() => renewReservation(sql, now, { reservation_id, duration_minutes }))).toBe(
        "invalid_duration",
      );
    }
    expect(checkResource(sql, now, {}).resources[0]?.reservation?.renew_count).toBe(0);
  });

  it("refuses after expiry and records the expiry", () => {
    const { sql, now, clock } = setup();
    const { reservation_id } = reserveResource(sql, now, ask);
    clock.advance(60);

    expect(() => renewReservation(sql, now, { reservation_id })).toThrow(
      /^\[reservation_ended\].*expired/,
    );
    expect(rows(sql, "SELECT status FROM reservations")).toEqual([{ status: "expired" }]);
    expect(actions(sql)).toEqual(["register", "reserve", "expire"]);
  });

  it("refuses after release and after force release", () => {
    const { sql, now } = setup();
    const first = reserveResource(sql, now, ask);
    releaseResource(sql, now, first);
    expect(() => renewReservation(sql, now, first)).toThrow(/released/);

    const second = reserveResource(sql, now, ask);
    forceRelease(sql, now, { resource: "gpu-box", admin: "admin", note: "Needed" });
    expect(() => renewReservation(sql, now, second)).toThrow(/force_released/);
  });

  it("refuses an unknown id", () => {
    const { sql, now } = setup();
    expect(codeOf(() => renewReservation(sql, now, { reservation_id: "rsv_nope" }))).toBe(
      "unknown_reservation",
    );
  });
});

describe("release_resource", () => {
  it("ends an active lease and frees the resource", () => {
    const { sql, now, clock } = setup();
    const { reservation_id } = reserveResource(sql, now, ask);
    clock.advance(5);

    expect(releaseResource(sql, now, { reservation_id, note: "Done" })).toEqual({
      reservation_id,
      resource: "gpu-box",
      status: "released",
      ended_at: "2026-12-05T14:05:00Z",
      changed: true,
    });
    expect(rows(sql, "SELECT ended_by, end_note FROM reservations")).toEqual([
      { ended_by: "admin", end_note: "Done" },
    ]);
    expect(reserveResource(sql, now, other).resource).toBe("gpu-box");
  });

  it("is idempotent", () => {
    const { sql, now, clock } = setup();
    const { reservation_id } = reserveResource(sql, now, ask);
    releaseResource(sql, now, { reservation_id });
    clock.advance(5);

    expect(releaseResource(sql, now, { reservation_id })).toMatchObject({
      status: "released",
      ended_at: "2026-12-05T14:00:00Z",
      changed: false,
    });
    expect(actions(sql)).toEqual(["register", "reserve", "release"]);
  });

  it("reports an expired lease and leaves a newer one alone", () => {
    const { sql, now, clock } = setup();
    const old = reserveResource(sql, now, ask);
    clock.advance(61);
    expect(releaseResource(sql, now, old)).toMatchObject({
      status: "expired",
      ended_at: "2026-12-05T15:00:00Z",
      changed: false,
    });

    reserveResource(sql, now, other);
    expect(releaseResource(sql, now, old).changed).toBe(false);
    expect(checkResource(sql, now, {}).resources[0]?.state).toBe("reserved");
  });

  it("refuses an unknown id", () => {
    const { sql, now } = setup();
    expect(codeOf(() => releaseResource(sql, now, { reservation_id: "rsv_nope" }))).toBe(
      "unknown_reservation",
    );
  });
});

describe("force_release", () => {
  const by = { resource: "gpu-box", admin: "an-admin", note: "Urgent work" };

  it("ends someone else's lease, which the old holder can then see", () => {
    const { sql, now } = setup();
    const lease = reserveResource(sql, now, ask);

    expect(forceRelease(sql, now, by)).toEqual({
      resource: "gpu-box",
      released: { reservation_id: lease.reservation_id, holder: "admin", reason: "Benchmark" },
      changed: true,
    });
    expect(codeOf(() => renewReservation(sql, now, lease))).toBe("reservation_ended");
    expect(releaseResource(sql, now, lease)).toMatchObject({
      status: "force_released",
      changed: false,
    });
    expect(rows(sql, "SELECT ended_by, end_note FROM reservations")).toEqual([
      { ended_by: "an-admin", end_note: "Urgent work" },
    ]);
  });

  it("changes nothing on a free or expired resource", () => {
    const { sql, now, clock } = setup();
    expect(forceRelease(sql, now, by)).toEqual({ resource: "gpu-box", changed: false });

    reserveResource(sql, now, ask);
    clock.advance(60);
    expect(forceRelease(sql, now, by)).toEqual({ resource: "gpu-box", changed: false });
    expect(rows(sql, "SELECT status FROM reservations")).toEqual([{ status: "expired" }]);
  });

  it("needs a known resource, an admin name and a note", () => {
    const { sql, now } = setup();
    expect(codeOf(() => forceRelease(sql, now, { ...by, resource: "nope" }))).toBe(
      "unknown_resource",
    );
    expect(codeOf(() => forceRelease(sql, now, { ...by, admin: "" }))).toBe("invalid_input");
    expect(codeOf(() => forceRelease(sql, now, { ...by, note: " " }))).toBe("invalid_input");
  });
});

describe("check_resource", () => {
  it("shows the holder but never the lease token", () => {
    const { sql, now, clock } = setup();
    const lease = reserveResource(sql, now, ask);
    clock.advance(12);

    const result = checkResource(sql, now, { history: 20 });
    expect(result).toEqual({
      checked_at: "2026-12-05T14:12:00Z",
      resources: [
        {
          id: "gpu-box",
          display_name: "GPU box",
          active: true,
          state: "reserved",
          reservation: {
            holder: "admin",
            reason: "Benchmark",
            starts_at: "2026-12-05T14:00:00Z",
            expires_at: "2026-12-05T15:00:00Z",
            seconds_remaining: 2880,
            renew_count: 0,
          },
          recent: [],
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain(lease.reservation_id);
  });

  it("returns the newest ended leases first, up to the number asked for", () => {
    const { sql, now, clock } = setup();
    for (const holder of ["one", "two", "three"]) {
      releaseResource(sql, now, reserveResource(sql, now, { ...ask, holder }));
      clock.advance(1);
    }
    const [resource] = checkResource(sql, now, { history: 2 }).resources;
    expect(resource?.recent?.map((r) => r.holder)).toEqual(["three", "two"]);
    expect(checkResource(sql, now, {}).resources[0]).not.toHaveProperty("recent");
  });

  it("reports a retired free resource as inactive", () => {
    const { sql, now } = setup();
    registerResource(sql, now, { id: "gpu-box", display_name: "GPU box", active: false });
    expect(checkResource(sql, now, {}).resources[0]?.state).toBe("inactive");
  });

  it("refuses an unknown resource and a history outside 0 to 20", () => {
    const { sql, now } = setup();
    expect(codeOf(() => checkResource(sql, now, { resource: "nope" }))).toBe("unknown_resource");
    for (const history of [-1, 21, 0.5]) {
      expect(codeOf(() => checkResource(sql, now, { history }))).toBe("invalid_input");
    }
  });
});
