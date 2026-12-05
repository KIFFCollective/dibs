/**
 * Make a tool result JSON-safe before it leaves the app.
 *
 * Executor fails a tool call with an opaque HTTP 502 when the result contains `undefined` at any
 * depth, and reports a mutation's committed write as an unknown outcome
 * (https://github.com/UsefulSoftwareCo/executor/issues/2625). For dibs that would leave a lease
 * nobody knows they hold. Optional fields must be absent, not undefined, so every tool result
 * passes through here.
 */
export function jsonSafe<T>(value: T): T {
  return strip(value) as T;
}

function strip(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(strip);
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) {
        out[key] = strip(item);
      }
    }
    return out;
  }
  return value;
}
