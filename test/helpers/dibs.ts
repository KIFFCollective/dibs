/** Shared fixtures: a database with the real migrations and a clock the test moves by hand. */

import type { Sql, SqlRow } from "apps";
import { registerResource } from "../../app/services/resources.js";
import { createTestSql } from "./sql.js";

export const NOW = Date.parse("2026-12-05T14:00:00Z");
export const MIN = 60_000;

export function createClock(start = NOW) {
  let time = start;
  return {
    now: () => time,
    advance: (minutes: number) => {
      time += minutes * MIN;
    },
  };
}

/** A database with one registered resource, `gpu-box`. */
export function setup() {
  const sql = createTestSql();
  const clock = createClock();
  registerResource(sql, clock.now, { id: "gpu-box", display_name: "GPU box" });
  return { sql, clock, now: clock.now };
}

export function rows(sql: Sql, query: string): SqlRow[] {
  return sql.exec(query).toArray();
}

export function actions(sql: Sql): unknown[] {
  return rows(sql, "SELECT action FROM reservation_events ORDER BY id").map((r) => r["action"]);
}

/** The code of a thrown DibsError. */
export function codeOf(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    return (error as { code?: unknown }).code;
  }
  return "no error";
}

/** True when `value` holds `undefined` anywhere. */
export function containsUndefined(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.some(containsUndefined);
  }
  if (value !== null && typeof value === "object") {
    return Object.values(value).some(containsUndefined);
  }
  return false;
}
