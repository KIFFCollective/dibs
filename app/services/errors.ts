/**
 * One error type for every failure dibs reports to a caller.
 *
 * Executor shows a thrown error's message to the caller, so each message starts with a stable
 * `[code]` and says what to do next. The framework also carries an error's own scalar properties,
 * so `details` are set as properties as well as being written into the message.
 */

export type DibsErrorCode =
  | "invalid_input"
  | "unknown_resource"
  | "resource_inactive"
  | "resource_active"
  | "resource_busy"
  | "invalid_duration"
  | "unknown_reservation"
  | "reservation_ended";

export class DibsError extends Error {
  readonly code: DibsErrorCode;

  constructor(
    code: DibsErrorCode,
    message: string,
    details: Readonly<Record<string, string | number>> = {},
  ) {
    super(`[${code}] ${message}`);
    this.name = "DibsError";
    this.code = code;
    Object.assign(this, details);
  }
}
