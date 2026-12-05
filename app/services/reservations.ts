/**
 * Leases: reserve, release, renew, force release and check (docs/DESIGN.md sections 6 and 7).
 *
 * A row with status `active` and `expires_at <= now` is expired. Reads treat it as free;
 * mutations that touch the resource first settle it to `expired`.
 */

import type { Sql, SqlReader, SqlTransaction } from "apps";
import { DibsError } from "./errors.js";
import { writeEvent } from "./events.js";
import { type Clock, iso, limitText, MINUTE, requireText, secondsRemaining } from "./input.js";
import { listResources, requireResource, type ResourceRow } from "./resources.js";

type ReservationStatus = "active" | "released" | "expired" | "force_released";

export type ReservationRow = {
  id: string;
  resource_id: string;
  holder: string;
  reason: string;
  status: ReservationStatus;
  starts_at: number;
  expires_at: number;
  ended_at: number | null;
  renew_count: number;
};

const USAGE_NOTE =
  "Renew before expires_at with renew_reservation, release with release_resource when done.";

export function activeRow(sql: SqlReader, resourceId: string): ReservationRow | undefined {
  return sql
    .exec<ReservationRow>(
      "SELECT * FROM reservations WHERE resource_id = ? AND status = 'active'",
      resourceId,
    )
    .toArray()[0];
}

function requireReservation(sql: SqlReader, id: string): ReservationRow {
  const row = sql.exec<ReservationRow>("SELECT * FROM reservations WHERE id = ?", id).toArray()[0];
  if (!row) {
    throw new DibsError(
      "unknown_reservation",
      "No reservation has that reservation_id. Use the exact value reserve_resource returned.",
    );
  }
  return row;
}

/** Mark a resource's lease `expired` if its time has run out. */
export function settle(tx: SqlTransaction, resourceId: string, at: number): void {
  const row = activeRow(tx, resourceId);
  if (!row || row.expires_at > at) {
    return;
  }
  tx.exec(
    `UPDATE reservations SET status = 'expired', ended_at = expires_at, updated_at = ?
     WHERE id = ? AND status = 'active'`,
    at,
    row.id,
  );
  writeEvent(tx, {
    at,
    resourceId,
    reservationId: row.id,
    action: "expire",
    actor: row.holder,
    detail: { expired_at: iso(row.expires_at) },
  });
}

/** Never includes the reservation ID: that is the lease token. */
function busyError(row: ReservationRow, at: number): DibsError {
  const expires = iso(row.expires_at);
  const remaining = secondsRemaining(row.expires_at, at);
  return new DibsError(
    "resource_busy",
    `"${row.resource_id}" is reserved by "${row.holder}" for "${row.reason}" until ${expires} ` +
      `(${remaining} seconds remaining). Wait, use another resource, or ask the holder or an admin.`,
    {
      resource: row.resource_id,
      holder: row.holder,
      // The framework carries at most 256 characters per field.
      reason: row.reason.slice(0, 256),
      expires_at: expires,
      seconds_remaining: remaining,
    },
  );
}

function leaseDuration(resource: ResourceRow, requested: number | undefined): number {
  const minutes = requested ?? resource.default_lease_minutes;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > resource.max_lease_minutes) {
    throw new DibsError(
      "invalid_duration",
      `duration_minutes must be a whole number from 1 to ${resource.max_lease_minutes} for "${resource.id}".`,
    );
  }
  return minutes;
}

function lease(row: ReservationRow, at: number) {
  return {
    reservation_id: row.id,
    resource: row.resource_id,
    holder: row.holder,
    reason: row.reason,
    starts_at: iso(row.starts_at),
    expires_at: iso(row.expires_at),
    seconds_remaining: secondsRemaining(row.expires_at, at),
    usage_note: USAGE_NOTE,
  };
}

export interface ReserveInput {
  readonly resource: string;
  readonly holder: string;
  readonly reason: string;
  readonly duration_minutes?: number | undefined;
}

function takeLease(sql: Sql, now: Clock, input: ReserveInput) {
  const holder = requireText(input.holder, "holder", 100);
  const reason = requireText(input.reason, "reason", 500);
  return sql.transaction((tx) => {
    const at = now();
    const resource = requireResource(tx, input.resource);
    if (resource.active !== 1) {
      throw new DibsError(
        "resource_inactive",
        `"${resource.id}" is retired and cannot be reserved. Use another resource or ask an admin.`,
      );
    }
    settle(tx, resource.id, at);
    const current = activeRow(tx, resource.id);
    if (current) {
      throw busyError(current, at);
    }
    const minutes = leaseDuration(resource, input.duration_minutes);
    const row: ReservationRow = {
      id: `rsv_${crypto.randomUUID()}`,
      resource_id: resource.id,
      holder,
      reason,
      status: "active",
      starts_at: at,
      expires_at: at + minutes * MINUTE,
      ended_at: null,
      renew_count: 0,
    };
    tx.exec(
      `INSERT INTO reservations
         (id, resource_id, holder, reason, status, starts_at, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
      row.id,
      row.resource_id,
      row.holder,
      row.reason,
      row.starts_at,
      row.expires_at,
      at,
      at,
    );
    writeEvent(tx, {
      at,
      resourceId: resource.id,
      reservationId: row.id,
      action: "reserve",
      actor: holder,
      detail: { reason, duration_minutes: minutes },
    });
    return lease(row, at);
  });
}

/** `one_active_reservation` refused the insert: another reserve got there first. */
function lostRace(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.includes("UNIQUE constraint failed: reservations.resource_id")
  );
}

export function reserveResource(sql: Sql, now: Clock, input: ReserveInput) {
  try {
    return takeLease(sql, now, input);
  } catch (error) {
    const at = now();
    const winner = lostRace(error) ? activeRow(sql, input.resource) : undefined;
    const failure = winner ? busyError(winner, at) : error;
    if (failure instanceof DibsError) {
      // Written after the rollback, as its own statement, so the refusal is kept.
      writeEvent(sql, {
        at,
        resourceId: input.resource.slice(0, 60),
        action: "reserve_refused",
        actor: input.holder.slice(0, 100),
        detail: {
          error: failure.code,
          reason: input.reason.slice(0, 500),
          duration_minutes: input.duration_minutes,
        },
      });
    }
    throw failure;
  }
}

export interface ReleaseInput {
  readonly reservation_id: string;
  readonly note?: string | undefined;
}

/** Idempotent: releasing an ended lease reports its final state with `changed: false`. */
export function releaseResource(sql: Sql, now: Clock, input: ReleaseInput) {
  const note = limitText(input.note?.trim() ?? "", "note", 500) || null;
  return sql.transaction((tx) => {
    const at = now();
    settle(tx, requireReservation(tx, input.reservation_id).resource_id, at);
    const row = requireReservation(tx, input.reservation_id);
    const changed = row.status === "active";
    if (changed) {
      tx.exec(
        `UPDATE reservations
         SET status = 'released', ended_at = ?, ended_by = holder, end_note = ?, updated_at = ?
         WHERE id = ? AND status = 'active'`,
        at,
        note,
        at,
        row.id,
      );
      writeEvent(tx, {
        at,
        resourceId: row.resource_id,
        reservationId: row.id,
        action: "release",
        actor: row.holder,
        detail: { note: note ?? undefined },
      });
    }
    return {
      reservation_id: row.id,
      resource: row.resource_id,
      status: changed ? "released" : row.status,
      // A row that is no longer active always has ended_at.
      ended_at: iso(changed ? at : (row.ended_at ?? row.expires_at)),
      changed,
    };
  });
}

export interface RenewInput {
  readonly reservation_id: string;
  readonly duration_minutes?: number | undefined;
}

/** Set the lease to end `duration` from now. Time already left is not added on top. */
export function renewReservation(sql: Sql, now: Clock, input: RenewInput) {
  const outcome = sql.transaction((tx) => {
    const at = now();
    settle(tx, requireReservation(tx, input.reservation_id).resource_id, at);
    const row = requireReservation(tx, input.reservation_id);
    // Returned, not thrown, so that settling an expired lease is committed.
    if (row.status !== "active") {
      return { ended: row.status };
    }
    const minutes = leaseDuration(requireResource(tx, row.resource_id), input.duration_minutes);
    const renewed = {
      ...row,
      expires_at: at + minutes * MINUTE,
      renew_count: row.renew_count + 1,
    };
    tx.exec(
      `UPDATE reservations SET expires_at = ?, renew_count = ?, updated_at = ?
       WHERE id = ? AND status = 'active'`,
      renewed.expires_at,
      renewed.renew_count,
      at,
      row.id,
    );
    writeEvent(tx, {
      at,
      resourceId: row.resource_id,
      reservationId: row.id,
      action: "renew",
      actor: row.holder,
      detail: { duration_minutes: minutes, previous_expires_at: iso(row.expires_at) },
    });
    return { lease: { ...lease(renewed, at), renew_count: renewed.renew_count } };
  });
  if (outcome.lease) {
    return outcome.lease;
  }
  throw new DibsError(
    "reservation_ended",
    `This reservation has ended (${outcome.ended}). Stop sending work to the resource. ` +
      "To use it again, call reserve_resource.",
    { status: outcome.ended },
  );
}

export interface ForceReleaseInput {
  readonly resource: string;
  readonly admin: string;
  readonly note: string;
}

export function forceRelease(sql: Sql, now: Clock, input: ForceReleaseInput) {
  const admin = requireText(input.admin, "admin", 100);
  const note = requireText(input.note, "note", 500);
  return sql.transaction((tx) => {
    const at = now();
    const resource = requireResource(tx, input.resource);
    settle(tx, resource.id, at);
    const row = activeRow(tx, resource.id);
    if (!row) {
      return { resource: resource.id, changed: false };
    }
    tx.exec(
      `UPDATE reservations
       SET status = 'force_released', ended_at = ?, ended_by = ?, end_note = ?, updated_at = ?
       WHERE id = ? AND status = 'active'`,
      at,
      admin,
      note,
      at,
      row.id,
    );
    writeEvent(tx, {
      at,
      resourceId: resource.id,
      reservationId: row.id,
      action: "force_release",
      actor: admin,
      detail: { note, holder: row.holder },
    });
    return {
      resource: resource.id,
      released: { reservation_id: row.id, holder: row.holder, reason: row.reason },
      changed: true,
    };
  });
}

export interface CheckInput {
  readonly resource?: string | undefined;
  readonly history?: number | undefined;
  readonly include_archived?: boolean | undefined;
}

/** The last ended leases, newest first. Never includes reservation IDs. */
function recentLeases(sql: SqlReader, resourceId: string, at: number, limit: number) {
  return sql
    .exec<ReservationRow>(
      `SELECT * FROM reservations
       WHERE resource_id = ? AND (status <> 'active' OR expires_at <= ?)
       ORDER BY COALESCE(ended_at, expires_at) DESC, created_at DESC
       LIMIT ?`,
      resourceId,
      at,
      limit,
    )
    .toArray()
    .map((row) => ({
      holder: row.holder,
      reason: row.reason,
      status: row.status === "active" ? "expired" : row.status,
      starts_at: iso(row.starts_at),
      ended_at: iso(row.ended_at ?? row.expires_at),
    }));
}

/** Read only: an expired lease shows as free without being settled. */
export function checkResource(sql: SqlReader, now: Clock, input: CheckInput) {
  const history = input.history ?? 0;
  if (!Number.isInteger(history) || history < 0 || history > 20) {
    throw new DibsError("invalid_input", "history must be a whole number from 0 to 20.");
  }
  const at = now();
  const rows =
    input.resource === undefined
      ? listResources(sql, input.include_archived ?? false)
      : [requireResource(sql, input.resource)];
  return {
    checked_at: iso(at),
    resources: rows.map((resource) => {
      const row = activeRow(sql, resource.id);
      const held = row && row.expires_at > at ? row : undefined;
      // A retired resource with a running lease is still "reserved".
      const idle = resource.active === 1 ? "free" : "inactive";
      return {
        id: resource.id,
        display_name: resource.display_name,
        ...(resource.endpoint === null ? {} : { endpoint: resource.endpoint }),
        active: resource.active === 1,
        ...(resource.archived_at === null ? {} : { archived: true }),
        state: held ? "reserved" : idle,
        ...(held
          ? {
              reservation: {
                holder: held.holder,
                reason: held.reason,
                starts_at: iso(held.starts_at),
                expires_at: iso(held.expires_at),
                seconds_remaining: secondsRemaining(held.expires_at, at),
                renew_count: held.renew_count,
              },
            }
          : {}),
        ...(history > 0 ? { recent: recentLeases(sql, resource.id, at, history) } : {}),
      };
    }),
  };
}
