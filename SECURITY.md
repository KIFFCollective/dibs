# Security policy

dibs records who holds a shared compute resource and hands out lease tokens that let a holder
renew or release its reservation, so we take reports seriously.

## Reporting a vulnerability

Please do not open a public issue. Report it privately through GitHub's
[private vulnerability reporting](https://github.com/KIFFCollective/dibs/security/advisories/new)
for this repository. Include the affected version or commit, the steps to reproduce, and the
impact you expect.

We aim to acknowledge reports within a week and will keep you updated while we work on a fix.

## Scope

In scope: anything that lets a caller renew, release or take over a reservation without its
lease token, call the admin tools (`register_resource`, `force_release`) from a connection that
does not include them, read lease tokens through `check_resource` or history, rewrite or delete
reservation history, or hold a resource past its lease limit.

Out of scope: the fact that dibs is advisory and does not block access to a resource, and that
holder names are self-declared labels (both are the design; see `docs/DESIGN.md`), and issues in
Executor itself, which should go to that project.
