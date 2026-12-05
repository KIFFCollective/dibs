/** Resources: registration and lookup (docs/DESIGN.md sections 5.1 and 6.1). */

import type { Sql, SqlReader } from "apps";
import { DibsError } from "./errors.js";
import { writeEvent } from "./events.js";
import { type Clock, iso, limitText, requireText } from "./input.js";

export const DEFAULT_LEASE_MINUTES = 60;
export const MAX_LEASE_MINUTES = 480;
/** Sanity bound on `max_lease_minutes` (one year), so a typo cannot make an endless lease. */
const LEASE_CEILING_MINUTES = 525_600;
const ID_PATTERN = /^[a-z0-9-]{1,40}$/;

export type ResourceRow = {
  id: string;
  display_name: string;
  kind: string | null;
  description: string | null;
  endpoint: string | null;
  default_lease_minutes: number;
  max_lease_minutes: number;
  active: number;
  metadata: string;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
};

export type Metadata<Value = unknown> = Readonly<Record<string, Value>>;

export interface RegisterInput<Value = unknown> {
  readonly id: string;
  readonly display_name: string;
  readonly kind?: string | undefined;
  readonly description?: string | undefined;
  readonly endpoint?: string | undefined;
  readonly default_lease_minutes?: number | undefined;
  readonly max_lease_minutes?: number | undefined;
  readonly active?: boolean | undefined;
  readonly metadata?: Metadata<Value> | undefined;
}

/** Archived resources are left out unless asked for. */
export function listResources(sql: SqlReader, includeArchived: boolean): ResourceRow[] {
  const where = includeArchived ? "" : "WHERE archived_at IS NULL";
  return sql.exec<ResourceRow>(`SELECT * FROM resources ${where} ORDER BY id`).toArray();
}

function findResource(sql: SqlReader, id: string): ResourceRow | undefined {
  return sql.exec<ResourceRow>("SELECT * FROM resources WHERE id = ?", id).toArray()[0];
}

export function requireResource(sql: SqlReader, id: string): ResourceRow {
  const row = findResource(sql, id);
  if (row) {
    return row;
  }
  const known = sql
    .exec<{ id: string }>("SELECT id FROM resources WHERE archived_at IS NULL ORDER BY id LIMIT 20")
    .toArray()
    .map((r) => r.id);
  throw new DibsError(
    "unknown_resource",
    `No resource "${id.slice(0, 60)}". ` +
      (known.length > 0
        ? `Registered: ${known.join(", ")}.`
        : "No resources are listed; ask an admin to call register_resource."),
  );
}

function leaseMinutes(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 1 || value > LEASE_CEILING_MINUTES) {
    throw new DibsError(
      "invalid_input",
      `${field} must be a whole number of minutes from 1 to ${LEASE_CEILING_MINUTES}.`,
    );
  }
  return value;
}

/** Omitted keeps the stored value; an empty string clears it. */
function optionalText(
  value: string | undefined,
  stored: string | null | undefined,
  field: string,
  max: number,
): string | null {
  if (value === undefined) {
    return stored ?? null;
  }
  return limitText(value.trim(), field, max) || null;
}

/**
 * Create a resource, or update the one with this `id`. On update, fields that are left out keep
 * their stored values. A lease that is already running is not touched.
 */
export function registerResource<Value>(sql: Sql, now: Clock, input: RegisterInput<Value>) {
  if (!ID_PATTERN.test(input.id)) {
    throw new DibsError(
      "invalid_input",
      'id must be 1 to 40 characters of a-z, 0-9 and "-", for example "gpu-box".',
    );
  }
  const displayName = requireText(input.display_name, "display_name", 100);

  return sql.transaction((tx) => {
    const at = now();
    const stored = tx
      .exec<ResourceRow>("SELECT * FROM resources WHERE id = ?", input.id)
      .toArray()[0];

    const max = leaseMinutes(
      input.max_lease_minutes ?? stored?.max_lease_minutes ?? MAX_LEASE_MINUTES,
      "max_lease_minutes",
    );
    const standard = leaseMinutes(
      input.default_lease_minutes ?? stored?.default_lease_minutes ?? DEFAULT_LEASE_MINUTES,
      "default_lease_minutes",
    );
    if (standard > max) {
      throw new DibsError(
        "invalid_input",
        `default_lease_minutes (${standard}) is above max_lease_minutes (${max}). Set both so the default fits.`,
      );
    }
    const metadata =
      input.metadata === undefined
        ? (stored?.metadata ?? "{}")
        : limitText(JSON.stringify(input.metadata), "metadata (as JSON)", 4000);
    const active = input.active ?? (stored ? stored.active === 1 : true);

    const row: ResourceRow = {
      id: input.id,
      display_name: displayName,
      kind: optionalText(input.kind, stored?.kind, "kind", 100),
      description: optionalText(input.description, stored?.description, "description", 1000),
      endpoint: optionalText(input.endpoint, stored?.endpoint, "endpoint", 500),
      default_lease_minutes: standard,
      max_lease_minutes: max,
      active: active ? 1 : 0,
      metadata,
      created_at: stored?.created_at ?? at,
      updated_at: at,
      // An active resource is never archived: bringing one back lists it again.
      archived_at: active ? null : (stored?.archived_at ?? null),
    };
    tx.exec(
      `INSERT INTO resources (id, display_name, kind, description, endpoint,
         default_lease_minutes, max_lease_minutes, active, metadata, created_at, updated_at,
         archived_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         display_name = excluded.display_name, kind = excluded.kind,
         description = excluded.description, endpoint = excluded.endpoint,
         default_lease_minutes = excluded.default_lease_minutes,
         max_lease_minutes = excluded.max_lease_minutes, active = excluded.active,
         metadata = excluded.metadata, updated_at = excluded.updated_at,
         archived_at = excluded.archived_at`,
      row.id,
      row.display_name,
      row.kind,
      row.description,
      row.endpoint,
      row.default_lease_minutes,
      row.max_lease_minutes,
      row.active,
      row.metadata,
      row.created_at,
      row.updated_at,
      row.archived_at,
    );
    // register_resource takes no name, so the actor is the role that may call it.
    writeEvent(tx, {
      at,
      resourceId: row.id,
      action: "register",
      actor: "admin",
      detail: { created: !stored, active },
    });
    return { resource: toResource<Value>(row), created: !stored };
  });
}

function toResource<Value>(row: ResourceRow) {
  return {
    id: row.id,
    display_name: row.display_name,
    ...(row.kind === null ? {} : { kind: row.kind }),
    ...(row.description === null ? {} : { description: row.description }),
    ...(row.endpoint === null ? {} : { endpoint: row.endpoint }),
    default_lease_minutes: row.default_lease_minutes,
    max_lease_minutes: row.max_lease_minutes,
    active: row.active === 1,
    ...(row.archived_at === null ? {} : { archived: true }),
    metadata: JSON.parse(row.metadata) as Metadata<Value>,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}
