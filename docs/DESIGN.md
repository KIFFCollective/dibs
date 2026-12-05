# dibs: design

Status: version 1.1 is implemented, with the decisions from review (section 2.1). 1.1 adds
archiving of retired resources, `list_reservations` and `list_events`. v1 was tested end to end on
a self-hosted Executor (section 4.1); the 1.1 additions are covered by unit tests and have not yet
been run on a host.

## 1. What it is

dibs is an [Executor](https://executor.sh) app that keeps a shared record of who is using a
compute resource and until when.

It suits any resource that works badly when shared, for example an inference server where a
benchmark is spoiled by other requests, or where two sessions slow each other down. Orchestrators
and operators reserve the resource before they send work to it, renew while the work runs, and
release it when the work is done. The examples here use a resource called `gpu-box`.

**dibs is advisory.** It does not sit in front of a resource and does not block requests to it. It
is a shared signal that cooperative users respect, in the same way a "meeting in progress" sign
works. Section 11 explains why. dibs is a reservation system. It is not a health, status or
monitoring service, and it does not enforce anything.

## 2. Goals and non-goals

Goals for v1:

- Register a resource.
- Reserve it for a stated time, with a reason and a holder name.
- Release it early, renew it before it runs out, and let an admin force a release.
- Check whether it is reserved, by whom, why, and until when, in one cheap call.
- Reservations always end on their own: a holder that crashes cannot hold a resource forever.
- Keep a history of who held what, for debugging.
- Give orchestrators and operators a short, exact flow for reserving a resource before they start
  sessions that use it.

Added in 1.1: read the event log and the reservations of all resources, and let an admin hide a
retired resource.

Non-goals for v1: blocking traffic to the resource, interacting with the resource (heartbeats,
health checks), booking future time slots, holder limits, slots, a queue, a web UI, notifications,
per-person verified identity, and choosing which model to run. Section 10 says what may come later.

### 2.1 Decisions (2026-12-05)

| # | Decision | Effect on the design |
| --- | --- | --- |
| D1 | The name stays **dibs** | Executor app name and slug `dibs`; tools are `tools.dibs.<tool>`. Settled before the first deploy |
| D2 | v1 identity is a self-declared holder name plus the lease token, not Executor accounts | Section 8.1. Executor accounts stay a later option (section 8.2) |
| D3 | Resources are reserved **exclusively**, also for normal inference | Every use is a reservation (section 9) |
| D4 | The project is public: GitHub `KIFFCollective/dibs`, AGPL-3.0, `SECURITY.md` | `LICENSE.md` and `SECURITY.md` are in the repo. No resource's network address appears in docs, examples or tests; examples use `http://<resource-host>:<port>/v1` |
| D5 | The app is generic, for anyone | Docs and code do not assume a particular host, machine or agent tool |
| D6 | Orchestrators and operators reserve. The sessions they start do not check again | Section 9 |
| D7 | Lease limits are accepted: default 60 minutes, maximum 480 | Section 5.1 |
| D8 | Choosing a model is out of scope. A resource only serves inference | The orchestrator or operator chooses. dibs holds no model rules |
| D9 | No UI in v1 | Section 10 |
| D10 | A network path from the Executor host to a resource can be opened, but dibs does not interact with resources in v1 | Heartbeats, health and enforcement are v2 (section 10) |
| D11 | Only an admin registers resources and forces releases, for now | Section 8.3. No admin group |
| D12 | Future bookings, holder limits and slots are not in v1 | Section 10 |
| D13 | 1.1: the event log and the reservation list are open to anyone | Sections 6.8, 6.9 and 8.3 |
| D14 | 1.1: retired resources are archived, not deleted, and only by an admin | Section 6.7 |

## 3. Lessons from agent-passport

agent-passport ([KIFFCollective/github-access-broker](https://github.com/KIFFCollective/github-access-broker)) is a
sibling Executor app (framework `apps@0.0.1-beta.148`). Check what the target host reports with
`executor apps framework --host <executor-host>`. dibs
copies its structure and avoids its known mistakes.

### Copy these

| Decision | Where in agent-passport | How dibs uses it |
| --- | --- | --- |
| All business logic in `app/services/`; `app/tools.ts` only wraps it with schemas and approvals | `AGENTS.md` "Where things live"; `app/tools.ts` header | Same split. Services take `sql` and a `now()` clock, so tests need no Executor |
| One error class whose message starts with a stable code, written for an agent to act on | `app/services/errors.ts` (`[code] message`) | Same pattern; codes in section 6.10 |
| Tests run the real migrations on `node:sqlite` as a stand-in for `ctx.sql`, with a fixed clock | `test/helpers/sql.ts`, `NOW` in `test/helpers/github.ts` | Same helper; time is injected, never read directly |
| One `pnpm check` command (format, lint, type check, tests) before every deploy | commits `614b05e`, `fa13079`; `AGENTS.md` | Same |
| App imports use `.js` extensions because Executor builds with NodeNext | `docs/DECISIONS.md` 2026-12-02 | Same |
| Never edit an applied migration; add a new numbered file | `AGENTS.md` Safety; Executor storage docs | Same |
| A docs set: SPEC (contract), DECISIONS (one line per choice), TODO tagged **[Agent]**/**[Admin]**, ISSUES (upstream bugs) | `docs/` | DESIGN.md now; split into SPEC and DECISIONS when code starts |
| Admin tools use `approval: always()`, and agents get a scoped connection that leaves admin tools out | `docs/SPEC.md` section 18; `docs/GITHUB_APP_SETUP.md` section 8 | `register_resource` and `force_release` work the same way (section 8) |
| Expiry handled by an explicit renew tool that takes the ID from the first call, not by "call the first tool again" | `docs/DECISIONS.md` 2026-12-03 (`refresh_git_session`) | `renew_reservation` takes the `reservation_id` |
| Append-only history; failures are recorded too | `mint_audit`, `docs/SPEC.md` section 12 | `reservation_events`, including rejected reserves (section 5.3) |
| Upserts are idempotent by name | `upsert_agent_identity` | `register_resource` is an upsert by `id` |
| A shipped SKILL.md with a "when you are blocked" table | `app/skills/github-access-broker/SKILL.md` | `app/skills/dibs/SKILL.md` with a "when the resource is busy" table |
| Honest limits stated in README and tool descriptions (Tier A vs Tier B) | `README.md` "Attribution and limitations"; `docs/SPEC.md` section 10 | Section 1 and 11: dibs is advisory; holder names are self-declared |
| `executor.example.json` committed, `executor.json` ignored | `.gitignore`, `README.md` Deploy | Same |
| Smoke script that drives the real deployed app through `executor execute --file -` on stdin | `scripts/smoke-push.mjs`; `docs/DECISIONS.md` 2026-12-03 (Windows `.cmd` shim split `--code`) | Same |

### Avoid these

| Mistake | Evidence | What dibs does instead |
| --- | --- | --- |
| Renamed the app after deploying. Executor derives the slug (`tools["<slug>"]`) from the app name, so the rename touched code, docs and the live app | commit `e5c9097`; `docs/DECISIONS.md` 2026-12-03 "Renamed to GitHub Access Broker" | The name is settled as dibs before the first deploy (section 2.1) |
| A tool result holding `undefined` failed with an opaque HTTP 502, and a committed write was reported as an unknown outcome | commit `d2db2d6`; `docs/ISSUES.md`; Executor issue #2625; `app/services/json.ts` | Copy `jsonSafe` from day one and the test that checks every tool output for `undefined`. This matters more for dibs: a reserve that commits but reports failure leaves an orphaned lease |
| Framework pin drifted (`beta.122` then `beta.148`) and needed an upgrade pass | commit `bf62a4f`; `docs/DECISIONS.md` 2026-12-02 | Pin to what the host reports at build time; deploy script compares the pin with `executor apps framework` and stops on a mismatch |
| Built an admin page that was never checked in a browser, because its host had no app domain | `docs/TODO.md`; `docs/roadmap/v1.md` M2 unticked item | No UI in v1 (D9) |
| `approval: always()` looked like protection, but connections in Automatic mode skip it | `docs/SPEC.md` section 18; `docs/TODO.md` first item | Treat approval as a prompt, not a lock. The real control is which tools a connection can see |
| A spec table drifted from the code (`list_mint_audit` "Not in the spec's tool table") | `docs/DECISIONS.md` 2026-12-02 | Keep one tool table (section 6) and update it in the same commit as the code |
| Designed a feature (forks) before checking what the platform allows; it went on hold | `docs/DECISIONS.md` 2026-12-03 "Fork support is on hold" | Platform facts dibs depends on are checked and cited in section 4; unverified ones are checked during implementation |

## 4. Executor facts this design relies on

Checked against the Executor docs (`https://executor.sh/docs/llms-full.txt`, written for
`2.0.0-beta.79`) and the pinned framework types in agent-passport's
`node_modules/apps/types/` (`apps@0.0.1-beta.148`).

- **Storage.** Any `.sql` file in `migrations/` gives the app one SQLite database, shared by
  every caller. Queries get a read-only handle where writes fail; mutations get a writable one.
  `ctx.sql.transaction(fn)` is synchronous and refuses `await`, so no transaction can wait on
  the network. (Docs: "App storage and SQLite".)
- **No caller identity in handlers.** Handler contexts expose `sql`, `fetch`, `cache`, `signal`,
  `elicit`, `files` and account slots (`ctx.app.accounts`, `ctx.user.accounts`). There is no
  caller, member or role field (`types/apps/src/contracts/context.d.ts`, `app.d.ts`).
  agent-passport hit the same gap (`docs/DECISIONS.md` 2026-12-02 "No caller identity API").
  Executor's own Activity log does record the real caller of each call.
- **User accounts are the only per-caller handle.** An app can declare `user: { accounts: { x } }`;
  each caller links their own account and the handler sees `ctx.user.accounts.x.id`, an ID set by
  Executor, not by tool input (`provider.d.ts`, `AccountOfMethods`). Scoped connections choose
  which linked account a connection "runs as". (Docs: "Scoped connections".)
- **Approvals.** `always()`, `never()` or a custom function. Connections in Automatic mode accept
  approval requests without a prompt. A call from the app's own web page fails if the tool asks for
  approval. (Docs: "Input prompts and tool approvals".)
- **Scoped connections** restrict an agent to chosen apps and tools ("All", "Read-only" or
  "Specific tools"). Policy edits apply on the next call. (Docs: "Scoped connections".)
- **Schedules.** `appInterval` / `appCron` run a mutation at least every 60 seconds, never
  overlapping; app schedules cannot target tools that declare an approval. (Docs: "Schedules".)
- **Events.** Mutations can `ctx.events.emit(...)` declared events that MCP clients subscribe to;
  events from a rolled-back transaction are dropped. Queries cannot emit. (Docs: "Events".)

### 4.1 Seen on a host

Seen on a self-hosted Executor with CLI `2.0.0-beta.79` and `apps@0.0.1-beta.148`
(`pnpm run e2e`):

- A thrown `DibsError` reaches the caller as `ToolCallFailed` (HTTP 502) with the message intact.
  Its scalar properties are appended to the message as `Details: …`, not given as separate fields.
- For any failed mutation, including a refusal, Executor adds that it could not confirm the outcome
  and that the call should not be repeated. The skill tells agents how to read this.
- An explicit `null` for an optional input is refused (`InputInvalid`), although `executor search`
  shows `| null` in the input type. Leave the field out.
- Concurrent reserves are serialised: in 5 rounds of 6, exactly one won each time.
- A sign-in in Automatic mode accepts the admin tools' approval without a prompt.
- v1 had no tool that read `reservation_events`; 1.1 adds `list_events` (section 6.9).

## 5. Data model

All times are stored as integer milliseconds since the Unix epoch, UTC, taken from the Executor
host clock. Tool outputs give ISO 8601 UTC strings plus `seconds_remaining`, so agents never
compare against their own clocks.

### 5.1 `resources`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | Slug, for example `gpu-box`. Lower case, `[a-z0-9-]`, 1 to 40 characters |
| `display_name` | TEXT | "GPU box" |
| `kind` | TEXT | Free text, for example `inference-server`. Informational |
| `description` | TEXT | One or two sentences an agent can read |
| `endpoint` | TEXT NULL | `http://<resource-host>:<port>/v1`. Informational; dibs never calls it in v1. Real addresses live only in the deployed app's data, never in this repo |
| `default_lease_minutes` | INTEGER | Used when `reserve_resource` omits a duration. 60 unless set |
| `max_lease_minutes` | INTEGER | Upper bound for one reserve or one renew. 480 unless set |
| `active` | INTEGER 0/1 | 0 retires a resource: it can be checked but not reserved |
| `metadata` | TEXT JSON | Free-form, for example `{"gpu_memory_gb": 24}` |
| `created_at`, `updated_at` | INTEGER | |
| `archived_at` | INTEGER NULL | Set while a retired resource is archived (section 6.7). Added by `0002_archive.sql` |

### 5.2 `reservations`

One row per reservation, kept for ever. This is the history.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | `rsv_` plus a random UUID. Also the lease token: whoever holds it can renew and release |
| `resource_id` | TEXT | FK to `resources.id` |
| `holder` | TEXT | Self-declared name, for example `admin` or `orchestrator:<run-id>` (section 8.1) |
| `reason` | TEXT | "Benchmark run 3" |
| `account_id` | TEXT NULL | Executor account ID when identity accounts are on (section 8.2); NULL in v1 |
| `status` | TEXT | `active`, `released`, `expired`, `force_released` |
| `starts_at` | INTEGER | Time of the reserve call. Future start times are not in v1 (section 10) |
| `expires_at` | INTEGER | When the lease ends unless renewed |
| `ended_at` | INTEGER NULL | Set when status leaves `active` |
| `ended_by` | TEXT NULL | Holder name, or the admin's stated name on force release |
| `end_note` | TEXT NULL | Optional note on release, required on force release |
| `renew_count` | INTEGER | |
| `created_at`, `updated_at` | INTEGER | |

Index and guard:

```sql
-- At most one active row per resource, enforced by SQLite itself.
CREATE UNIQUE INDEX one_active_reservation ON reservations (resource_id) WHERE status = 'active';
CREATE INDEX reservations_by_resource ON reservations (resource_id, created_at);
```

**A row with `status = 'active'` and `expires_at <= now` is expired.** Everything that reads state
treats it as free. Mutations that touch the resource first settle such rows to `expired`
(`ended_at = expires_at`) in the same transaction. Nothing has to run on a timer for expiry to
work (section 7.2).

### 5.3 `reservation_events`

Append-only log of every attempt, including refusals. It answers "how often was a resource found
busy?"

| Column | Notes |
| --- | --- |
| `id`, `at` | |
| `resource_id`, `reservation_id` (NULL for refusals and register) | |
| `action` | `register`, `reserve`, `reserve_refused`, `renew`, `release`, `expire`, `force_release` |
| `actor` | Holder name or admin name as given |
| `detail` | JSON: reason, duration, error code, previous expiry |

Archiving and unarchiving are `register` events with `archived` in `detail`: they are admin
changes to a resource, like retiring, and the column's list of actions is fixed.

### 5.4 Holders

There is no holders table in v1. A holder is the `holder` string on a reservation, plus the
`account_id` once identity accounts exist. A table becomes useful with holder limits, which are
not in v1 (section 10).

## 6. Tools

Nine tools: six from v1, and three added in 1.1. Renew and force release are separate tools for
the reasons given with each.

| Tool | Kind | Approval | Who | Purpose |
| --- | --- | --- | --- | --- |
| `register_resource` | mutation | `always()` | admin | Create or update a resource |
| `reserve_resource` | mutation | `never()` | anyone | Take an exclusive lease |
| `release_resource` | mutation | `never()` | lease holder | End your own lease |
| `check_resource` | query | `never()` | anyone | Is it free, who has it, until when |
| `renew_reservation` | mutation | `never()` | lease holder | Extend your own lease |
| `force_release` | mutation | `always()` | admin | End anyone's lease |
| `archive_resource` | mutation | `always()` | admin | Hide or list again a retired resource |
| `list_reservations` | query | `never()` | anyone | Running and recent leases across resources |
| `list_events` | query | `never()` | anyone | Read the event log |

Every output goes through `jsonSafe`. Optional fields are absent, never `undefined`.

### 6.1 `register_resource`

Input:

```ts
{
  id: string,                     // "gpu-box"
  display_name: string,           // "GPU box"
  kind?: string,                  // "inference-server"
  description?: string,
  endpoint?: string,              // "http://<resource-host>:<port>/v1"
  default_lease_minutes?: number, // default 60
  max_lease_minutes?: number,     // default 480
  active?: boolean,               // default true; false retires it
  metadata?: object
}
```

Output: `{ resource: Resource, created: boolean }`.

On update, fields that are left out keep their stored values (so updating a description does not
bring a retired resource back), and an empty string clears `kind`, `description` or `endpoint`. The
defaults above apply to new resources. Text limits: `display_name` and `kind` 100 characters,
`description` 1000, `endpoint` 500, `metadata` 4000 as JSON. Lease limits are whole minutes up to
525600 (one year). The `register` event records the actor as `admin`, as there is no name input.

Errors: `invalid_input` (bad slug, default greater than max, non-positive minutes).

Retiring a resource that has an active lease leaves the lease alone; it just stops new reserves.
The holder can still renew it, and `force_release` can end it. Setting `active: true` also
unarchives an archived resource (section 6.7). `Resource` includes `archived: true` while it is
archived.

### 6.2 `reserve_resource`

Input:

```ts
{
  resource: string,           // "gpu-box"
  holder: string,             // "admin", "orchestrator:<run-id>"
  reason: string,             // "Benchmark", required so others can judge it
  duration_minutes?: number   // default: resource.default_lease_minutes; at most max_lease_minutes
}
```

Output:

```ts
{
  reservation_id: "rsv_…",    // keep it: needed to renew or release
  resource: "gpu-box",
  holder, reason,
  starts_at: "2026-12-05T14:00:00Z",
  expires_at: "2026-12-05T18:00:00Z",
  seconds_remaining: 14400,
  usage_note: "Renew before expires_at with renew_reservation, release with release_resource when done."
}
```

`holder` is at most 100 characters and `reason` 500; neither may be empty (`invalid_input`).
Every refused reserve writes a `reserve_refused` event with its error code.

Errors:

- `unknown_resource`: no such ID. Message lists registered IDs that are not archived (up to 20).
- `resource_inactive`: retired.
- `resource_busy`: someone holds it. The message carries `holder`, `reason`, `expires_at` and
  `seconds_remaining`, so the caller can decide to wait or go elsewhere without a second call. The
  same values are set as properties on the thrown error, which `apps@0.0.1-beta.148` carries as
  scalar failure fields (at most 256 characters each). Callers receive them only as text that
  Executor appends to the message (section 4.1), so the message is the contract. A `reserve_refused` event is written.
- `invalid_duration`: zero, negative, or above `max_lease_minutes` (message gives the max).

Reserving a resource you already hold is also `resource_busy`; the holder name in the message
makes this obvious. Extending is what `renew_reservation` is for.

### 6.3 `release_resource`

Input: `{ reservation_id: string, note?: string }`.

Output: `{ reservation_id, resource, status, ended_at, changed: boolean }`.

- Active lease: becomes `released`, `changed: true`.
- Already released, expired or force-released: returns the final state with `changed: false`.
  Release is idempotent, so an agent retrying after a network error never sees a confusing
  failure. The status tells it if the lease had already expired or been taken back by an admin.

Errors: `unknown_reservation`.

**Release by someone else.** The `reservation_id` is the lease token. `check_resource` never
returns it, so another agent cannot release a lease it did not create. An agent that wants a busy
resource must wait, fall back, or ask an admin, who uses `force_release`. With identity accounts
on (section 8.2), a release whose `account_id` differs from the reservation's is refused with
`not_holder`, even with the right ID.

### 6.4 `check_resource`

Input: `{ resource?: string, history?: number, include_archived?: boolean }`. Omit `resource` to
check every resource that is not archived; `include_archived: true` adds the archived ones. A named
resource is returned even when archived, with `archived: true`. `history` (0 to 20, default 0) adds
the last N ended reservations.

Output (always a list, so one schema serves both forms):

```ts
{
  checked_at: "2026-12-05T15:12:00Z",
  resources: [{
    id: "gpu-box",
    display_name: "GPU box",
    endpoint: "http://<resource-host>:<port>/v1",
    active: true,
    archived?: true,              // only when archived
    state: "free" | "reserved" | "inactive",
    reservation?: {                // only when state is "reserved"
      holder: "admin",
      reason: "Benchmark",
      starts_at, expires_at,
      seconds_remaining: 10080,
      renew_count: 0
    },
    recent?: [ { holder, reason, status, starts_at, ended_at } ]
  }]
}
```

Errors: `unknown_resource` when a named resource does not exist; `invalid_input` for `history`
outside 0 to 20.

A retired resource with a live lease reports `state: "reserved"` and `active: false`.

This is a query: it cannot write, so it treats active-but-past-expiry rows as free without
settling them.

### 6.5 `renew_reservation`

Input: `{ reservation_id: string, duration_minutes?: number }`.

Sets `expires_at = now + duration` (default: the resource's default lease), capped at
`max_lease_minutes` from now. Renewing does not stack time on top of the remaining lease. This
keeps the rule "a lease never reaches further than max minutes ahead" simple.

Output: same shape as `reserve_resource`, plus `renew_count`.

Errors: `unknown_reservation`; `reservation_ended` (released, expired or force-released: reserve
again instead, which fails with `resource_busy` if someone else got in first); `invalid_duration`.

Why a separate tool: agent-passport found that "call the first tool again" confused agents, and an
explicit renew that takes the ID cannot accidentally create a second lease.

### 6.6 `force_release`

Input: `{ resource: string, admin: string, note: string }`. `note` is required so history says why.

Output: `{ resource, released: { reservation_id, holder, reason } | absent, changed }`.

Errors: `unknown_resource`; `invalid_input` for an empty `admin` or `note`. Releasing a free
resource returns `changed: false`.

Separate from `release_resource` so that agents' scoped connections can leave it out entirely
(section 8.3), and so it can carry `approval: always()` without slowing ordinary releases.

### 6.7 `archive_resource`

Input: `{ resource: string, archived?: boolean }`. `archived` defaults to `true`.

Output: `{ resource, archived, changed }`.

An archived resource is left out of `check_resource({})` and of the registered list in
`unknown_resource` errors. Nothing is deleted: its reservations and events stay, and the ID stays
taken. Only a retired resource with no running lease can be archived, so an archived resource is
never one that can be reserved or is in use. `archived: false` lists it again, still retired.

Errors: `unknown_resource`; `resource_active` (retire it first); `resource_busy` (a lease is still
running).

Archiving is a separate tool, not a `register_resource` field, because it is a different action
with its own checks and needs no `display_name`. Deleting was rejected: it would lose history.

### 6.8 `list_reservations`

Input: `{ resource?: string, limit?: number }`. `limit` (1 to 100, default 20) bounds the ended
reservations.

Output:

```ts
{
  checked_at,
  active: [ { resource, holder, reason, starts_at, expires_at, renew_count, seconds_remaining } ],
  recent: [ { resource, holder, reason, starts_at, expires_at, renew_count,
              status, ended_at, ended_by?, end_note? } ]   // newest end first
}
```

`active` holds every running lease (at most one per resource). A lapsed lease that no mutation has
settled yet is listed in `recent` as `expired`. Archived resources' history is included.

Errors: `unknown_resource`; `invalid_input` for `limit`.

### 6.9 `list_events`

Input: `{ resource?, action?, since?, until?, limit? }`. `action` is one of those in section 5.3.
`since` (inclusive) and `until` (exclusive) are ISO 8601 times with a zone. `limit` is 1 to 200,
default 50. `resource` is not checked against registered resources, because a refused reserve can
name one that does not exist.

Output:

```ts
{
  checked_at,
  events: [ { at, resource, action, actor, detail } ],   // newest first
  more: boolean                                          // older matches were left out
}
```

To read further back, pass the oldest `at` as `until`; times are shown to the second, so events in
that same second are not repeated. An `expire` event is dated when the lease was settled, and
`detail.expired_at` says when it ran out.

Errors: `invalid_input` for an unknown `action`, a bad time, `since` not before `until`, or
`limit`.

**No lease tokens.** Neither list tool selects `reservation_id`. Because reasons, notes and names
are free text, both also replace anything shaped like a token (`rsv_…`) with `[redacted]`.

### 6.10 Error codes

`invalid_input`, `unknown_resource`, `resource_inactive`, `resource_active`, `resource_busy`,
`invalid_duration`,
`unknown_reservation`, `reservation_ended`, `not_holder` (identity accounts only). Messages start
with `[code]` and say what to do next. `resource_busy` also returns the holder details.

## 7. Concurrency and expiry

### 7.1 Two agents reserving at once

`reserve_resource` does all its work in one `ctx.sql.transaction`:

1. Settle stale rows: `UPDATE reservations SET status='expired', ended_at=expires_at WHERE
   resource_id=? AND status='active' AND expires_at<=?`.
2. Read the active row for the resource. If one exists, throw `resource_busy`.
3. Insert the new row with `status='active'`.

The transaction callback is synchronous and cannot await, so on Executor's per-app SQLite two
reserves run one after the other: the second sees the first's row and gets `resource_busy`. The
partial unique index `one_active_reservation` is a second guard: if the host ever ran the two
transactions concurrently, the second insert would fail on the index, and the service maps that
constraint error to `resource_busy`. Either way exactly one agent wins and the other gets a clear,
actionable answer.

The `reserve_refused` event is written after the transaction rolls back, as its own statement, so
the refusal is logged even though the reserve was not.

### 7.2 Leases that are never released

Every reservation is a lease with an `expires_at`. Nothing is held open-ended.

- **Expiry is computed, not swept.** A lease is over the moment `expires_at <= now`.
  `check_resource` reports such a resource as free straight away. The next mutation on that
  resource writes the `expired` status and an `expire` event.
- **Defaults are short.** The default is 60 minutes, so a crashed holder that took the default blocks
  a resource for at most an hour. Long jobs such as a benchmark ask for more (up to the max) or
  renew.
- **Renew** extends a live lease. The holder of a long job renews when less than a quarter of
  the lease is left (the skill states this rule).
- **No grace period.** An expired lease cannot be renewed; the holder reserves again. This keeps
  the rule easy to explain and avoids a lease that is both expired and not.

An optional app schedule (`appInterval({ minutes: 5 })`) could settle expired rows and emit
`reservation.expired` events. It is only needed for notifications (section 10), so it is not in v1.

### 7.3 Force release

An admin calls `force_release`. The active row becomes `force_released` with `ended_by` and
`end_note`. The old holder's next renew gets `reservation_ended`, and its release returns
`changed: false, status: "force_released"`, which the skill tells it to report rather than retry.

## 8. Identity and permissions

### 8.1 v1: self-declared holder name plus lease token (decided, D2)

- `holder` is free text the caller supplies. Convention: a short name for a person (`admin`), or
  `<tool>:<instance>` for orchestrators and agents (`orchestrator:<run-id>`).
- The holder name is a label for humans, like agent-passport's Tier A soft attribution. It is not
  verified, and the docs and tool descriptions say so.
- Ownership comes from the `reservation_id`, which only the reserving call receives. This works
  even when several orchestrators or agents share one Executor connection.
- Executor's Activity log records which connection made each call, for after-the-fact checks.

### 8.2 Later: Executor identity accounts

Declare a user-scoped provider, for example `user: { accounts: { holder } }` with one plain
`name` field. Each person (and optionally each agent connection, through "Runs as") links one.
Then `ctx.user.accounts.holder.id` gives an Executor-assigned ID that tool input cannot fake, and
dibs can:

- store `account_id` on each reservation and fill `holder` from the account's name;
- refuse release and renew from a different account (`not_holder`);
- let a holder that lost its `reservation_id` release its own lease by resource name.

Cost: every caller must link an account before any tool works, and agents sharing one connection
still share one identity. It is not in v1 (D2); it stays an option if
per-holder accountability becomes important.

### 8.3 Who may register and force release

Only an admin, for now (D11). Executor gives handlers no caller role (section 4), so dibs cannot
check "is this an admin?" in code. Control comes from two layers, as in agent-passport:

1. **Scoped connections (the real control).** Orchestrators get a connection named, say, "dibs
   users" with only `check_resource`, `reserve_resource`, `renew_reservation`,
   `release_resource`, `list_reservations` and `list_events`. The admin's own connection also
   includes `register_resource`, `archive_resource` and `force_release`.
2. **`approval: always()`** on the three admin tools. On a browser-approval connection this is a human
   prompt. It is not a lock: a connection in Automatic mode accepts it silently, which
   agent-passport learned the hard way.

The `admin` input on `force_release` is recorded in history but, like `holder`, it is a label.

**The list tools are open (D13).** The admin model restricts actions that change what others may
do: registering, archiving and force releasing. Reading is open, and `check_resource` already shows
anyone holders, reasons and history. The log adds refused attempts and admins' force release notes,
which help a user see why a resource was busy or a lease ended. Neither list returns a lease token.
An admin who wants them private can leave them out of the scoped connection.

## 9. How orchestrators and operators use it

The reservation system is for orchestrators and operators. Before they start a worker session
that will use a resource, they reserve it. A session that is already set to use the resource does
not check or reserve it again.

1. **Reserve** with `reserve_resource`, giving a holder name and a reason. Start sessions only if
   it succeeds. Keep the `reservation_id`.
2. **Renew** with `renew_reservation` if the work outlasts the lease.
3. **Release** with `release_resource` when the sessions finish, including when they fail.

If the reserve fails with `resource_busy`, the message gives the holder, reason and time left. The
orchestrator or operator decides whether to wait or to run the work somewhere else. If dibs cannot
be reached, treat the resource as reserved. If a renew returns `reservation_ended`, stop sending
work to the resource. dibs cannot stop sessions that are already running.

The same flow, with the tool calls and error codes, ships as `app/skills/dibs/SKILL.md`.

## 10. Later (V2/V3)

None of this is in v1.

| Item | When | Notes |
| --- | --- | --- |
| Future bookings | V2 or V3 | `starts_at` in the future and an overlap check over time ranges instead of the single-active-row index |
| Holder limits | V2 or V3 | Per-holder lease limits; needs a holders table (section 5.4) |
| Slots | Probably V2 | Several leases on one resource, for a larger machine that can run more parallel sessions or several models |
| Available models on a resource | Maybe V2 | Update a resource with the models it offers. Choosing one stays with the orchestrator or operator (D8) |
| Interacting with the resource | V2 | Heartbeats, health checks and enforcement. A network path can be opened (D10). dibs is not a monitoring project, so keep this narrow |
| Web UI | Not in v1 | Out of scope for v1 (D9) |
| Notifications on release | Not decided | `reservation.released` / `reservation.expired` events and a sweep schedule |
| Queue | Not decided | An ordered waiting list. Check the `reserve_refused` counts first |
| Identity accounts | Not decided | Section 8.2 |

## 11. Why advisory

Enforcement means every request to a resource passes through something that knows the current
holder and the caller's identity. Executor apps are reached over MCP, not as an HTTP proxy, and
handlers cannot see who is calling (section 4). So enforcement would be a separate service in front
of the resource. The problem v1 solves is coordination between cooperative users, which a shared
signal does at a fraction of the cost. If advisory use fails, the event log will show it.

## 12. Testing

Unit tests (Vitest through `pnpm check`), with the agent-passport helper: `node:sqlite` running
the real migrations, and an injected clock so tests move time without sleeping.

- Register: create, update (idempotent), invalid slug, default above max, retire.
- Reserve: free resource; busy resource returns holder, reason, expiry and writes
  `reserve_refused`; unknown and retired resources; duration default, max, zero and too long.
- Expiry: a lease past `expires_at` shows free in `check_resource`; the next reserve settles it
  to `expired`, writes an `expire` event and succeeds.
- Renew: extends from now, capped at max; refused after expiry, release and force release.
- Release: changes an active lease; idempotent on every ended state; unknown ID.
- Force release: ends someone else's lease; the old holder's renew fails and release reports
  `force_released`; free resource gives `changed: false`.
- Concurrency: two reserves in a row, the second gets `resource_busy`; a direct second insert of
  an active row fails on `one_active_reservation`, and the service maps that to `resource_busy`.
- Archive: hidden from both lists; history kept; refused while active or leased; undone by
  `archived: false` or by `active: true`.
- Lists: filters, time window, limits, bad input; no lease token, even one pasted into free text.
- Output safety: every tool output, success and error paths, contains no `undefined`.

Then a smoke script (`scripts/smoke.mjs`) against the deployed app: register a throwaway
resource, reserve, check, a second reserve refused, renew, release, check free, retire, archive. Run it
against the target host after each deploy. The node:sqlite stand-in cannot prove how the real host
serialises transactions, so the smoke test also fires two reserves at once with
`Promise.all` inside one `executor execute` program and expects exactly one to win.

`scripts/e2e.mjs` (`pnpm run e2e`) is the longer run: every tool and error path, expiry of a one
minute lease, and repeated concurrent reserves, against a throwaway `e2e-dummy-…` resource.

## 13. Minimal first version

1. Repo skeleton copied from agent-passport: pnpm, TypeScript strict, Vite+ check, `pnpm check`,
   `executor.example.json`, `.gitignore`, deploy script with the framework-pin check.
2. `app/migrations/0001_init.sql`: `resources`, `reservations` (with the partial unique index),
   `reservation_events`.
3. `app/services/`: resources, reservations, events, errors, `jsonSafe`.
4. `app/tools.ts`: `register_resource`, `reserve_resource`, `release_resource`,
   `check_resource`, `renew_reservation`, `force_release`. `list_reservations` only if time allows;
   `check_resource({ history })` covers the basic need.
5. `app/skills/dibs/SKILL.md` with the section 9 flow.
6. Unit tests from section 12 and the smoke script.
7. Admin steps: create the app named `dibs`, deploy, register the first resource, create the "dibs
   users" scoped connection.

Not in v1: see section 10.
