---
name: dibs
description: "Reserve a shared compute resource, such as an inference server, before sending work to it, and release it afterwards. Use before an orchestrator or operator starts sessions that will use a shared resource, and to find out who is using one."
---

# dibs

dibs is a shared record of who is using a resource and until when. It is advisory: it does not
block access to anything, and holder names are not verified. It works because everyone checks it.

## Who reserves

The orchestrator or operator reserves before starting the sessions that will use the resource.
A session that was already set up to use the resource does not check or reserve it again.

## The flow

Tools are under `tools.<slug>`; the slug is normally `dibs`. Admins choose resource ids; list
them with `check_resource({})`.

```js
const lease = await tools.dibs.reserve_resource({
  resource: "gpu-box",
  holder: "orchestrator:run-42", // <tool>:<instance>, or a short name for a person
  reason: "Evaluation run", // others read this to decide whether to wait
  duration_minutes: 120, // optional; the resource sets the default and maximum
});
// keep lease.reservation_id: it is the only way to renew or release

await tools.dibs.renew_reservation({ reservation_id: lease.reservation_id });

await tools.dibs.release_resource({ reservation_id: lease.reservation_id });
```

1. **Reserve.** Start sessions only if it succeeds.
2. **Renew** when less than a quarter of the lease is left and the work is not finished. The new
   lease runs from now; time left is not added on top.
3. **Release** as soon as the sessions finish, including when they fail.

If dibs cannot be reached, treat the resource as reserved. Do not share your `reservation_id`
with anyone who should not be able to end your lease.

## When the resource is busy or something fails

| You see                                               | What it means                                                    | What to do                                                                                        |
| ----------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `[resource_busy]`                                     | Someone holds it; the message gives holder, reason and time left | Wait until `expires_at` and reserve again, or use another resource. Do not use it anyway          |
| `[resource_busy]` naming you                          | You already hold it                                              | Use `renew_reservation` with the id you kept. If you lost the id, wait for expiry or ask an admin |
| `[resource_inactive]`                                 | The resource is retired                                          | Use another resource or ask an admin                                                              |
| `[unknown_resource]`                                  | No such id; the message lists the registered ones                | Fix the id, or ask an admin to register it                                                        |
| `[invalid_duration]`                                  | Too long or not a whole number of minutes                        | Ask for no more than the maximum in the message, and renew as you go                              |
| `[reservation_ended]` on renew                        | Your lease expired or was released                               | Stop sending work. Reserve again if you still need it                                             |
| `changed: false, status: "expired"` on release        | The lease ran out before you released it                         | Report that the work may have overlapped with others                                              |
| `changed: false, status: "force_released"` on release | An admin ended your lease                                        | Report it. Do not retry or reserve again without asking                                           |
| `[unknown_reservation]`                               | The id is wrong                                                  | Use the exact `reservation_id` that reserve returned                                              |

dibs cannot stop sessions that are already running; that is up to you.

A message carrying one of these `[codes]` means dibs refused the call: no lease was taken,
renewed or ended. Executor may add that it "could not confirm" the outcome and that the call should
not be repeated; it adds this to any failed change. For a dibs code, follow the table above. If a
reserve fails **without** a dibs code (a timeout, for example), you may hold a lease whose id you
never received: check the resource, and if it is reserved under your holder name, wait for expiry
or ask an admin.

## Checking

`check_resource({ resource: "gpu-box" })` shows `free`, `reserved` or `inactive`, and for a
reserved resource the holder, reason and time left. Add `history: 5` for recent leases. A `free`
answer does not hold anything: only `reserve_resource` does.

`list_reservations({})` shows every running lease and the recent ones across resources.
`list_events({ resource: "gpu-box", action: "reserve_refused" })` reads the log, newest first;
it also takes `since`, `until` (ISO 8601 with a zone) and `limit`. Use these to find out why a
resource was busy or a lease ended. Neither shows a `reservation_id`.

`register_resource`, `archive_resource` and `force_release` are for admins. If your connection
does not include them, ask an admin.

## Admins: removing a resource from lists

Retire it with `register_resource` and `active: false`, then `archive_resource({ resource })`.
History is kept. `[resource_active]` means retire it first; `[resource_busy]` means a lease is
still running. `check_resource({ include_archived: true })` shows archived ones.
