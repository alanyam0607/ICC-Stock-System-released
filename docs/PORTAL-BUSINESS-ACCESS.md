# Portal business access

Both sites use the same database. The browser uses the signed Portal session through the same-origin gateway. Only the backend can mint a short-lived database ticket. Row policies check the current account revision and branch. The gateway also limits fields and removes private data from returned rows. Never log passwords, cookies, tickets or Agent keys.

## Verification and release

Run npm run check:hotfix and the isolated PostgreSQL fixtures under tests/postgres (check-portal, check-portal-operations and check-portal-staff) with node --import tsx. Run npm run check and npm run build:railway-preview in the preview source tree. Prepare both deployable builds before the database cutover.

Apply docs/database/portal-{boundary,shared,staff,operations,verify}.sql in that order as one transaction, once only. The transaction saves prior table ACLs and policies in portal_guard.previous_access. Compare business row counts and revisions before and after deployment. Review any differences in the context of concurrent activity.

Check both sites, anonymous denial, signed-in role and home-branch reads, and the independent Agent API. Refresh older tabs. Outdated direct database clients must migrate to the authenticated API. Public branch names and existing public course links remain available. Per owner choice the links include lesson progress, photos and on-demand SCRC originals for instructors assigned to the selected lesson. The school must obtain consent before upload. Document references are short-lived and checked again at request time. A copied external document URL or downloaded file may remain available after a reassignment. Treat links as public and avoid posting personal information. Payroll and account details are excluded.

## Recovery

A failed migration rolls back as a unit. After commit, keep row policies in place if a site fails to start. Redeploy a gateway-compatible build or fix forward. Restoring old grants would reopen access. Only an operator with explicit approval should consider that step. The access snapshot is metadata only and does not restore business records.

Multi-step legacy browser stock operations are still separate writes. Cross-branch operations require Master. Agent stock transactions and the Agent confirmation workflow remain separate from the browser gateway.
