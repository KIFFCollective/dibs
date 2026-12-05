/** Tool output shapes. Optional fields are absent, never `undefined`. */

import { array, boolean, json, number, object, record, string } from "apps";

const resourceSchema = object({
  id: string(),
  display_name: string(),
  kind: string().optional(),
  description: string().optional(),
  endpoint: string().optional(),
  default_lease_minutes: number(),
  max_lease_minutes: number(),
  active: boolean(),
  archived: boolean().optional(),
  metadata: record(json()),
  created_at: string(),
  updated_at: string(),
});

export const registerOutput = object({ resource: resourceSchema, created: boolean() });

const leaseFields = {
  reservation_id: string(),
  resource: string(),
  holder: string(),
  reason: string(),
  starts_at: string(),
  expires_at: string(),
  seconds_remaining: number(),
  usage_note: string(),
};

export const reserveOutput = object(leaseFields);

export const renewOutput = object({ ...leaseFields, renew_count: number() });

export const releaseOutput = object({
  reservation_id: string(),
  resource: string(),
  status: string(),
  ended_at: string(),
  changed: boolean(),
});

export const forceReleaseOutput = object({
  resource: string(),
  released: object({ reservation_id: string(), holder: string(), reason: string() }).optional(),
  changed: boolean(),
});

const reservationSchema = object({
  holder: string(),
  reason: string(),
  starts_at: string(),
  expires_at: string(),
  seconds_remaining: number(),
  renew_count: number(),
});

const recentSchema = object({
  holder: string(),
  reason: string(),
  status: string(),
  starts_at: string(),
  ended_at: string(),
});

export const checkOutput = object({
  checked_at: string(),
  resources: array(
    object({
      id: string(),
      display_name: string(),
      endpoint: string().optional(),
      active: boolean(),
      archived: boolean().optional(),
      state: string(),
      reservation: reservationSchema.optional(),
      recent: array(recentSchema).optional(),
    }),
  ),
});

export const archiveOutput = object({
  resource: string(),
  archived: boolean(),
  changed: boolean(),
});

const listedFields = {
  resource: string(),
  holder: string(),
  reason: string(),
  starts_at: string(),
  expires_at: string(),
  renew_count: number(),
};

export const listReservationsOutput = object({
  checked_at: string(),
  active: array(object({ ...listedFields, seconds_remaining: number() })),
  recent: array(
    object({
      ...listedFields,
      status: string(),
      ended_at: string(),
      ended_by: string().optional(),
      end_note: string().optional(),
    }),
  ),
});

export const listEventsOutput = object({
  checked_at: string(),
  events: array(
    object({
      at: string(),
      resource: string(),
      action: string(),
      actor: string(),
      detail: record(json()),
    }),
  ),
  more: boolean(),
});
