/**
 * Keep lease tokens out of history. The list tools never select a reservation ID, but free text
 * (a reason, a note, a name) is caller input and could have one pasted into it.
 */

const TOKEN = /rsv_[0-9a-f-]+/gi;

export function redact(text: string): string {
  return text.replace(TOKEN, "[redacted]");
}
