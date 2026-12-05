/** Input checks and time formatting shared by the services. */

import { DibsError } from "./errors.js";

export type Clock = () => number;

export const MINUTE = 60_000;

/** A trimmed, non-empty string of at most `max` characters. */
export function requireText(value: string, field: string, max: number): string {
  const text = value.trim();
  if (!text) {
    throw new DibsError("invalid_input", `${field} must not be empty.`);
  }
  return limitText(text, field, max);
}

export function limitText(value: string, field: string, max: number): string {
  if (value.length > max) {
    throw new DibsError("invalid_input", `${field} must be at most ${max} characters.`);
  }
  return value;
}

/** ISO 8601 UTC to the second, for example `2026-12-05T14:00:00Z`. */
export function iso(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function secondsRemaining(expiresAt: number, now: number): number {
  return Math.max(0, Math.floor((expiresAt - now) / 1000));
}
