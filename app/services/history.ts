/**
 * Read-only views over every resource: reservations and the event log (docs/DESIGN.md sections
 * 6.8 and 6.9). Neither ever returns a reservation ID, which is the lease token.
 */

import type { SqlReader, SqlValue } from "apps";
import { DibsError } from "./errors.js";
import { EVENT_ACTIONS, type EventAction } from "./events.js";
import { type Clock, iso, secondsRemaining } from "./input.js";
import { redact } from "./redact.js";
import type { ReservationRow } from "./reservations.js";
import { requireResource } from "./resources.js";

function boundedLimit(value: number | undefined, standard: number, max: number): number {
  const limit = value ?? standard;
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    throw new DibsError("invalid_input", `limit must be a whole number from 1 to ${max}.`);
  }
  return limit;
}

export interface ListReservationsInput {
  readonly resource?: string | undefined;
  readonly limit?: number | undefined;
}

type ListedRow = ReservationRow & { ended_by: string | null; end_note: string | null };

const COLUMNS = `resource_id, holder, reason, status, starts_at, expires_at, ended_at, ended_by,
  end_note, renew_count`;

function summary(row: ListedRow) {
  return {
    resource: row.resource_id,
    holder: redact(row.holder),
    reason: redact(row.reason),
    starts_at: iso(row.starts_at),
    expires_at: iso(row.expires_at),
    renew_count: row.renew_count,
  };
}

/** Every running lease, and the last `limit` ended ones, across resources or for one. */
export function listReservations(sql: SqlReader, now: Clock, input: ListReservationsInput) {
  const limit = boundedLimit(input.limit, 20, 100);
  const resource =
    input.resource === undefined ? undefined : requireResource(sql, input.resource).id;
  const at = now();
  const filter = resource === undefined ? "" : "AND resource_id = ?";
  const bindings = resource === undefined ? [at] : [at, resource];

  const active = sql
    .exec<ListedRow>(
      `SELECT ${COLUMNS} FROM reservations
       WHERE status = 'active' AND expires_at > ? ${filter}
       ORDER BY resource_id`,
      ...bindings,
    )
    .toArray()
    .map((row) => ({ ...summary(row), seconds_remaining: secondsRemaining(row.expires_at, at) }));

  // A lapsed lease that no mutation has settled yet is still stored as active.
  const recent = sql
    .exec<ListedRow>(
      `SELECT ${COLUMNS} FROM reservations
       WHERE (status <> 'active' OR expires_at <= ?) ${filter}
       ORDER BY COALESCE(ended_at, expires_at) DESC, created_at DESC
       LIMIT ?`,
      ...bindings,
      limit,
    )
    .toArray()
    .map((row) => ({
      ...summary(row),
      status: row.status === "active" ? "expired" : row.status,
      ended_at: iso(row.ended_at ?? row.expires_at),
      ...(row.ended_by === null ? {} : { ended_by: redact(row.ended_by) }),
      ...(row.end_note === null ? {} : { end_note: redact(row.end_note) }),
    }));

  return { checked_at: iso(at), active, recent };
}

export interface ListEventsInput {
  readonly resource?: string | undefined;
  readonly action?: string | undefined;
  readonly since?: string | undefined;
  readonly until?: string | undefined;
  readonly limit?: number | undefined;
}

/** A date and time with a zone, so a window never depends on the host's local time. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

function timestamp(value: string, field: string): number {
  const ms = TIMESTAMP.test(value) ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(ms)) {
    throw new DibsError(
      "invalid_input",
      `${field} must be an ISO 8601 time with a zone, for example "2026-12-05T14:00:00Z".`,
    );
  }
  return ms;
}

function isAction(value: string): value is EventAction {
  return (EVENT_ACTIONS as readonly string[]).includes(value);
}

type EventRow = {
  at: number;
  resource_id: string;
  action: EventAction;
  actor: string;
  detail: string;
};

function eventDetail(json: string) {
  const entries = Object.entries(JSON.parse(json) as Record<string, string | number | boolean>);
  return Object.fromEntries(
    entries.map(([key, value]) => [key, typeof value === "string" ? redact(value) : value]),
  );
}

/**
 * The event log, newest first. `resource` is not checked against registered resources, because a
 * refused reserve can name one that does not exist.
 */
export function listEvents(sql: SqlReader, now: Clock, input: ListEventsInput) {
  const limit = boundedLimit(input.limit, 50, 200);
  const conditions: string[] = [];
  const bindings: SqlValue[] = [];
  const where = (condition: string, value: SqlValue) => {
    conditions.push(condition);
    bindings.push(value);
  };

  if (input.resource !== undefined) {
    where("resource_id = ?", input.resource);
  }
  if (input.action !== undefined) {
    if (!isAction(input.action)) {
      throw new DibsError("invalid_input", `action must be one of ${EVENT_ACTIONS.join(", ")}.`);
    }
    where("action = ?", input.action);
  }
  const since = input.since === undefined ? undefined : timestamp(input.since, "since");
  const until = input.until === undefined ? undefined : timestamp(input.until, "until");
  if (since !== undefined && until !== undefined && since >= until) {
    throw new DibsError("invalid_input", "since must be before until.");
  }
  if (since !== undefined) {
    where("at >= ?", since);
  }
  if (until !== undefined) {
    where("at < ?", until);
  }

  // One extra row tells whether the limit cut the answer short.
  const found = sql
    .exec<EventRow>(
      `SELECT at, resource_id, action, actor, detail FROM reservation_events
       ${conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : ""}
       ORDER BY at DESC, id DESC
       LIMIT ?`,
      ...bindings,
      limit + 1,
    )
    .toArray();

  return {
    checked_at: iso(now()),
    events: found.slice(0, limit).map((row) => ({
      at: iso(row.at),
      resource: redact(row.resource_id),
      action: row.action,
      actor: redact(row.actor),
      detail: eventDetail(row.detail),
    })),
    more: found.length > limit,
  };
}
