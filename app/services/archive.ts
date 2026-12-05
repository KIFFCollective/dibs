/** Hide a retired resource from lists, keeping its history (docs/DESIGN.md section 6.7). */

import type { Sql } from "apps";
import { DibsError } from "./errors.js";
import { writeEvent } from "./events.js";
import { type Clock, iso } from "./input.js";
import { activeRow, settle } from "./reservations.js";
import { requireResource } from "./resources.js";

export interface ArchiveInput {
  readonly resource: string;
  readonly archived?: boolean | undefined;
}

/**
 * Only a retired resource with no running lease can be archived, so an archived resource is never
 * one that somebody can reserve or is still using. `archived: false` lists it again, still retired.
 */
export function archiveResource(sql: Sql, now: Clock, input: ArchiveInput) {
  const archived = input.archived ?? true;
  return sql.transaction((tx) => {
    const at = now();
    const resource = requireResource(tx, input.resource);
    const changed = (resource.archived_at !== null) !== archived;
    if (!changed) {
      return { resource: resource.id, archived, changed };
    }
    if (archived) {
      if (resource.active === 1) {
        throw new DibsError(
          "resource_active",
          `"${resource.id}" is not retired. Retire it first with register_resource and active: false.`,
        );
      }
      settle(tx, resource.id, at);
      const lease = activeRow(tx, resource.id);
      if (lease) {
        throw new DibsError(
          "resource_busy",
          `"${resource.id}" still has a running lease until ${iso(lease.expires_at)}. ` +
            "Wait for it to end, or call force_release, then archive.",
        );
      }
    }
    tx.exec(
      "UPDATE resources SET archived_at = ?, updated_at = ? WHERE id = ?",
      archived ? at : null,
      at,
      resource.id,
    );
    // The log's action list is fixed, so archiving is a `register` change, like retiring.
    writeEvent(tx, {
      at,
      resourceId: resource.id,
      action: "register",
      actor: "admin",
      detail: { archived },
    });
    return { resource: resource.id, archived, changed };
  });
}
