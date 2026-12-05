/** The append-only event log (docs/DESIGN.md section 5.3). */

import type { Sql } from "apps";

type Writer = Pick<Sql, "exec">;

/** The same list as the CHECK on `reservation_events.action`. */
export const EVENT_ACTIONS = [
  "register",
  "reserve",
  "reserve_refused",
  "renew",
  "release",
  "expire",
  "force_release",
] as const;

export type EventAction = (typeof EVENT_ACTIONS)[number];

export interface Event {
  readonly at: number;
  readonly resourceId: string;
  readonly reservationId?: string;
  readonly action: EventAction;
  readonly actor: string;
  readonly detail?: Readonly<Record<string, string | number | boolean | undefined>>;
}

export function writeEvent(sql: Writer, event: Event): void {
  sql.exec(
    `INSERT INTO reservation_events (at, resource_id, reservation_id, action, actor, detail)
     VALUES (?, ?, ?, ?, ?, ?)`,
    event.at,
    event.resourceId,
    event.reservationId ?? null,
    event.action,
    event.actor,
    JSON.stringify(event.detail ?? {}),
  );
}
