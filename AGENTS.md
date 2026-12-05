# Working agreement for coding agents

Project: dibs, an Executor app for reserving and releasing compute resources such
as an inference server. It is generic: do not assume a particular host, machine or agent tool.
Read `docs/DESIGN.md` first. Section 2.1 lists the decisions made; section 10 lists what is for
later, so do not build it. Do not use personal names; write "the operator" or "an admin".

## Status

v1 is implemented and has been tested end to end on an Executor host. The repo is public (GitHub `KIFFCollective/dibs`,
AGPL-3.0). Decisions so far are in `docs/DESIGN.md` section 2.1.

## Rules

- The repo is public. Never put a resource's network address (or any other private host address,
  credential or `executor.json`) in code, docs, tests or examples. Use
  `http://<resource-host>:<port>/v1` as the placeholder.
- dibs is advisory. Never claim in code or docs that it blocks access to a resource, or that
  holder names are verified.
- Read the Executor docs (https://executor.sh/docs, full text at `/docs/llms-full.txt`) and the
  pinned framework types in `node_modules/apps/types/` before using a framework feature. Pin
  `apps` to the version `executor apps framework --host <executor-host>` reports.
- Business logic lives in `app/services/`; `app/tools.ts` only wraps it. Services take `sql`
  and a `now()` clock so tests need no Executor.
- Every tool output passes through `jsonSafe`: Executor fails a call with an opaque 502 when a
  result holds `undefined` (see agent-passport `docs/ISSUES.md`).
- App imports use `.js` extensions. Never edit an applied migration; add a new numbered file.
- Run `pnpm check` before any deploy. Do not deploy or change the Executor instance unless the
  task says so.
- Keep the tool table in `docs/DESIGN.md` (later `docs/SPEC.md`) in step with the code, in the
  same commit.
- Docker is normally off on this machine; ask before needing it. Do not self-detach processes
  with output going to a file.

## Reference

agent-passport (GitHub `KIFFCollective/github-access-broker`) is
the sibling Executor app this design copies from.
Read it, do not edit it. `docs/DESIGN.md` section 3 lists what to copy and what to avoid.
