/**
 * The MCP tool surface (docs/DESIGN.md section 6). Each tool declares its schema and approval and
 * hands off to services/; no business logic lives here.
 *
 * `register_resource`, `archive_resource` and `force_release` are for admins. Executor gives
 * handlers no caller role, so that is enforced by which tools a scoped connection includes.
 * `approval: always()` is a prompt, not a lock.
 */

import {
  boolean,
  json,
  mutation,
  number,
  object,
  query,
  record,
  string,
  type MutationContext,
  type QueryContext,
} from "apps";
import { always, never } from "apps/operations/approval";
import {
  archiveOutput,
  checkOutput,
  forceReleaseOutput,
  listEventsOutput,
  listReservationsOutput,
  registerOutput,
  releaseOutput,
  renewOutput,
  reserveOutput,
} from "./schemas.js";
import { icons } from "./icons.js";
import { archiveResource } from "./services/archive.js";
import { listEvents, listReservations } from "./services/history.js";
import { jsonSafe } from "./services/json.js";
import {
  checkResource,
  forceRelease,
  releaseResource,
  renewReservation,
  reserveResource,
} from "./services/reservations.js";
import { registerResource } from "./services/resources.js";

export const requirements = { icons };

type Query = QueryContext<typeof requirements>;
type Mutation = MutationContext<typeof requirements>;

const now = () => Date.now();

export const register_resource = mutation(
  {
    title: "Register a resource",
    description:
      'Admin only. Create a resource, or update the one with the same id. On update, fields you leave out keep their values and an empty string clears a text field. New resources default to 60 minute leases with a maximum of 480. Set active to false to retire a resource: it can still be checked, a running lease carries on, and new reserves are refused. id is 1 to 40 characters of a-z, 0-9 and "-". endpoint is informational; dibs never calls it.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    approval: always(),
    input: object({
      id: string(),
      display_name: string(),
      kind: string().optional(),
      description: string().optional(),
      endpoint: string().optional(),
      default_lease_minutes: number().optional(),
      max_lease_minutes: number().optional(),
      active: boolean().optional(),
      metadata: record(json()).optional(),
    }),
    output: registerOutput,
  },
  async (ctx: Mutation, input) => jsonSafe(registerResource(ctx.sql, now, input)),
);

export const reserve_resource = mutation(
  {
    title: "Reserve a resource",
    description:
      "Take an exclusive lease on a resource before sending work to it. holder is a name you choose (it is not verified) and reason lets others judge how long to wait. Keep reservation_id: it is the only way to renew or release. The lease ends by itself at expires_at. If this fails with [resource_busy], the message says who holds it, why and until when. dibs is advisory: it records who is using a resource and does not block access to it.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    approval: never(),
    input: object({
      resource: string(),
      holder: string(),
      reason: string(),
      duration_minutes: number().optional(),
    }),
    output: reserveOutput,
  },
  async (ctx: Mutation, input) => jsonSafe(reserveResource(ctx.sql, now, input)),
);

export const release_resource = mutation(
  {
    title: "Release your reservation",
    description:
      'End your own lease, using the reservation_id from reserve_resource. Safe to retry: a lease that has already ended returns changed: false with its final status ("released", "expired" or "force_released"). Release when your work finishes, including when it fails.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    approval: never(),
    input: object({ reservation_id: string(), note: string().optional() }),
    output: releaseOutput,
  },
  async (ctx: Mutation, input) => jsonSafe(releaseResource(ctx.sql, now, input)),
);

export const check_resource = query(
  {
    title: "Check a resource",
    description:
      "Is a resource free, and if not, who holds it, why and until when. Omit resource to check every resource. history (0 to 20) adds that many ended reservations. Archived resources are left out of the full list unless include_archived is true. Holder names are self-declared and not verified. A free result does not reserve anything: call reserve_resource.",
    annotations: { readOnlyHint: true },
    approval: never(),
    input: object({
      resource: string().optional(),
      history: number().optional(),
      include_archived: boolean().optional(),
    }),
    output: checkOutput,
  },
  async (ctx: Query, input) => jsonSafe(checkResource(ctx.sql, now, input)),
);

export const renew_reservation = mutation(
  {
    title: "Renew your reservation",
    description:
      "Extend your own live lease: it then ends duration_minutes from now (default: the resource's default lease). Time already left is not added on top. Renew when less than a quarter of the lease is left. [reservation_ended] means you no longer hold the resource: stop sending work to it.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    approval: never(),
    input: object({ reservation_id: string(), duration_minutes: number().optional() }),
    output: renewOutput,
  },
  async (ctx: Mutation, input) => jsonSafe(renewReservation(ctx.sql, now, input)),
);

export const force_release = mutation(
  {
    title: "Force release a resource",
    description:
      "Admin only. End whoever's lease is on a resource. admin is your name (recorded, not verified) and note says why. A free resource returns changed: false. This does not stop work already running on the resource.",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    approval: always(),
    input: object({ resource: string(), admin: string(), note: string() }),
    output: forceReleaseOutput,
  },
  async (ctx: Mutation, input) => jsonSafe(forceRelease(ctx.sql, now, input)),
);

export const archive_resource = mutation(
  {
    title: "Archive a retired resource",
    description:
      "Admin only. Hide a retired resource from check_resource({}) and from the registered list in [unknown_resource] errors. History is kept; nothing is deleted. The resource must be retired first (register_resource with active: false) and have no running lease. archived: false lists it again, still retired.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    approval: always(),
    input: object({ resource: string(), archived: boolean().optional() }),
    output: archiveOutput,
  },
  async (ctx: Mutation, input) => jsonSafe(archiveResource(ctx.sql, now, input)),
);

export const list_reservations = query(
  {
    title: "List reservations",
    description:
      "Running leases and recently ended ones across all resources, or for one resource. limit (1 to 100, default 20) bounds the ended ones. Holder names are self-declared and not verified. Never returns a reservation_id.",
    annotations: { readOnlyHint: true },
    approval: never(),
    input: object({ resource: string().optional(), limit: number().optional() }),
    output: listReservationsOutput,
  },
  async (ctx: Query, input) => jsonSafe(listReservations(ctx.sql, now, input)),
);

export const list_events = query(
  {
    title: "List reservation events",
    description:
      "The event log, newest first, including refused reserves. Filter by resource, by action (register, reserve, reserve_refused, renew, release, expire, force_release) and by time: since (inclusive) and until (exclusive) are ISO 8601 with a zone. limit is 1 to 200, default 50; more: true means older matches were left out. Actor names are not verified. Never returns a reservation_id.",
    annotations: { readOnlyHint: true },
    approval: never(),
    input: object({
      resource: string().optional(),
      action: string().optional(),
      since: string().optional(),
      until: string().optional(),
      limit: number().optional(),
    }),
    output: listEventsOutput,
  },
  async (ctx: Query, input) => jsonSafe(listEvents(ctx.sql, now, input)),
);
