# dibs

An [Executor](https://executor.sh) app that keeps a shared record of who is using a compute
resource, such as an inference server, and until when.

Use it for anything that works badly when shared: a benchmark spoiled by other requests, or two
sessions that slow each other down. Reserve before you send work, release when you are done.

**dibs is advisory.** It does not sit in front of a resource and does not block access to it. It
works when everyone who uses a resource checks it first. Holder names are self-declared and not
verified. It is not a health or monitoring service.

## How it works

- A reservation is an exclusive **lease**: one active lease per resource.
- Every lease ends by itself (60 minutes by default, 480 at most unless a resource says
  otherwise), so a crashed holder cannot keep a resource.
- `reserve_resource` returns a `reservation_id`. It is the lease token: whoever has it can renew
  or release. `check_resource`, `list_reservations` and `list_events` never show it.
- Every lease is kept as history, and refused reserves are logged.

## Tools

| Tool                | Who          | Input                                                | Does                                       |
| ------------------- | ------------ | ---------------------------------------------------- | ------------------------------------------ |
| `register_resource` | admin        | `id`, `display_name`, optional settings              | Create, update or retire a resource        |
| `reserve_resource`  | anyone       | `resource`, `holder`, `reason`, `duration_minutes?`  | Take a lease                               |
| `check_resource`    | anyone       | `resource?`, `history?`, `include_archived?`         | Free or reserved, by whom, why, until when |
| `renew_reservation` | lease holder | `reservation_id`, `duration_minutes?`                | End the lease that long from now           |
| `release_resource`  | lease holder | `reservation_id`, `note?`                            | End your lease; safe to retry              |
| `force_release`     | admin        | `resource`, `admin`, `note`                          | End anyone's lease                         |
| `archive_resource`  | admin        | `resource`, `archived?`                              | Hide a retired resource, keeping history   |
| `list_reservations` | anyone       | `resource?`, `limit?`                                | Running and recent leases across resources |
| `list_events`       | anyone       | `resource?`, `action?`, `since?`, `until?`, `limit?` | Read the event log, including refusals     |

Errors start with a code in brackets, such as `[resource_busy]`, and say what to do next. The full
contract is in [docs/DESIGN.md](docs/DESIGN.md).

```js
await tools.dibs.register_resource({
  id: "gpu-box",
  display_name: "GPU box",
  kind: "inference-server",
  endpoint: "http://<resource-host>:<port>/v1", // informational; dibs never calls it
});

const lease = await tools.dibs.reserve_resource({
  resource: "gpu-box",
  holder: "orchestrator:run-42",
  reason: "Evaluation run",
  duration_minutes: 120,
});
// ... do the work, renew_reservation if it runs long ...
await tools.dibs.release_resource({ reservation_id: lease.reservation_id });
```

The app ships a skill, [app/skills/dibs/SKILL.md](app/skills/dibs/SKILL.md), that tells agents
the same flow and what to do when a resource is busy.

## Install

You need an Executor host, the `executor` CLI (`executor@beta` on npm), Node 24.22 or later and
pnpm.

1. `pnpm install`
2. Sign in: `executor apps login --host <executor-host>`
3. Check the framework version: `executor apps framework --host <executor-host>`. It must match
   the `apps` version in `package.json` and `app/package.json`.
4. Create an app **named `dibs`**:
   `executor apps create --host <executor-host> --name dibs --files ./app`. It prints the app ID.
   Executor derives the tool path (`tools.dibs`) from the name, so keep it.
5. Copy `executor.example.json` to `executor.json` and set your host and the new app ID.
   `executor.json` is ignored by git.
6. `pnpm run deploy` runs the checks and deploys. The first deploy applies the database
   migrations. Upgrading from 0.1 is the same command; it adds one column.
7. Sign in for tool calls (`executor login --host <executor-host>`) and run `pnpm run smoke`.
   This calls admin tools and leaves one archived `smoke-…` resource behind.
   `pnpm run e2e` is a fuller test with the same sign-in. It takes about two minutes and leaves
   one archived `e2e-dummy-…` resource behind.
8. Register your resources.
9. Set up access, below.

### Who can do what

Executor does not tell an app who is calling, so dibs cannot check for an admin in code. Control
it with connections:

- Give orchestrators and agents a **scoped connection** with only `check_resource`,
  `reserve_resource`, `renew_reservation`, `release_resource`, `list_reservations` and
  `list_events`.
- Keep `register_resource`, `archive_resource` and `force_release` on the admin's own connection.

The two list tools show holder names, reasons and admin notes. Leave them out of a connection that
should not see those.

The admin tools also ask for approval. Treat that as a prompt, not a lock: a connection in
Automatic mode accepts it without asking.

## Development

```sh
pnpm install
pnpm check   # format, lint, type check, tests
pnpm fix     # apply formatting and lint fixes
```

Tests run the real migrations on `node:sqlite` with a controlled clock and need no Executor host.
Business logic is in `app/services/`; `app/tools.ts` declares the tools. CI runs `pnpm check` on
pull requests and on pushes to `main`.

## Limits

- Advisory only. Releasing or force releasing a lease does not stop work already running.
- No future bookings, queue, web page or notifications; see
  [docs/DESIGN.md](docs/DESIGN.md) section 10.

## Security and license

Report vulnerabilities as described in [SECURITY.md](SECURITY.md). Licensed under
[AGPL-3.0](LICENSE.md).
