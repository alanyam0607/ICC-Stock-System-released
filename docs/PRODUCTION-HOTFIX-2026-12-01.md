# Production portal: demand reads and confirmed writes

The original portal repeatedly reloaded its shared tables from Realtime subscription/reconnection callbacks and read stocks again in per-item batches. The December 1 incident showed pool wait timeouts despite spare CPU. This patch targets the original `ICC-Stock-System-released` main branch, separately from the remake workspace.

## Final behavior

- Realtime channels, broadcasts, and their periodic reconnect loops are removed from App and page components. The old force-refresh-all-branches broadcast action is removed with them. Another browser’s changes appear when entering the page, returning to a visible page, or explicitly refreshing.
- App reads a declared plan for the current page. Login reads branches/users/announcement; attendance reads branches/users/attendance logs; self-loading course, shifts, claims and payroll screens request their own data after mounting. Unrequested tables are preserved, never converted to empty lists. Sidebar counts are hidden when their source is not currently loaded.
- A newly selected page is not rendered as complete until all of its required App data is available. Late responses from previous page/session scopes are discarded. Successful writes invalidate older in-flight snapshots and request one coalesced refresh of the current plan.
- Shared reads have at most three concurrent jobs, a 20-second batch deadline, one in-flight operation, a 15-second passive / 5-second manual success gate, and a 30-second to five-minute jittered failure cooldown. Navigation cannot erase the failure cooldown. No idle network polling is added.
- Complete-table reads use stable identities and pagination, including stocks’ branch/item compound key. They follow actual returned row counts until a confirmed empty page, detecting repeated pages rather than silently publishing partial stock balances. This patch does not yet introduce row-level business filters or server-side aggregates.

## What saved means

Shared mutation helpers request a server representation. A zero-row update or an error is not success. An ambiguous response may be checked with a narrowly scoped GET; only an application insert with a stable unique ID can be retried once, with precisely that ID, after an empty confirmed read. Other ambiguous writes are not automatically replayed. A failed or conflicting verification keeps the outcome unconfirmed and tells the operator to check the original record.

Application, attendance, shifts, claims, course, resource and asset workflows retain input and do not publish an unconfirmed local mutation. The old offline queue is read/export-only and its original bytes are retained. It is never replayed on startup, on an online event, or on a timer. Already confirmed read caches and login/preferences are separate from queued writes; localStorage is not evidence of a successful submission.

The production schema was inspected read-only. Receipt metadata and shift work/review metadata are encoded losslessly in existing notes columns. Specific course dates remain represented by the generated session rows; no nonexistent course column is submitted. No database migration, RLS change, or business-data test write is part of this patch.

Some original operations still span multiple requests: stock/ledger/assets, courses/sessions, resource tree deletes and ordering. This client patch cannot make them database transactions. Confirmed partial steps are reported as partial, input is retained, and unsafe automatic repetition is stopped. A database transaction / idempotency RPC remains the proper next step for atomic inventory movements and other cross-table workflows.

## Railway protection

See [REQUEST-LIMITS.md](REQUEST-LIMITS.md): `/api` reads 120/min and writes 30/min per trusted source, temporary 429 and Retry-After, no permanent NAT-wide ban. These are conservative starting values for human-operated Railway routes, not measured Supabase capacity. Static pages/assets are excluded. Direct Supabase REST requests are not protected by this middleware. Existing authentication/RLS/API authorization design is outside this hotfix; rate limiting does not replace authorization.

## Validation and release

The deployment uses npm 11.19.1 with Node 22 and the committed `package-lock.json`; the stale `bun.lock` was removed so Railpack cannot select a conflicting lockfile. Run `npm ci`, `npm test`, and `npm run build`. Tests use mocked transports and the actual page callbacks, covering interrupted writes, lost replies, duplicate insert reconciliation, partial batches, retained input, complete stock pagination, page navigation, stale responses, and HTTP 429 recovery. They do not start the production server’s email scheduler or create live attendance/stock/payroll records.

Final local verification: **132/132 tests passed**, production frontend/server build passed, and `git diff --check` passed. Full typecheck has 22 existing diagnostics versus 24 in the isolated baseline, with **zero new normalized diagnostics**. The build retains the original large JavaScript chunk warning.

The original 1882de0 snapshot has existing `tsc --noEmit` failures. Compare normalized diagnostics against the isolated baseline using the same dependency and ancestor type resolution; do not claim a clean full typecheck based only on a successful Vite build. `check:hotfix` runs tests and production build, while `lint` still exposes the existing type errors.

Release only this isolated branch. Verify the Railway deployment commit and HTTP response/assets after merging. Existing open browsers keep their old JavaScript until reloaded: operators should finish or preserve active input and reload all old center/terminal tabs. Do not forcibly reload users with unsaved forms. Observe request volume after those tabs reload before selecting any stricter Supabase gateway threshold.

Rollback: revert the hotfix commit and let the same Railway service redeploy. No schema rollback is required. Rate-limit settings have no effect on the old server if rollback removes the middleware. Keep legacy offline records for reconciliation; never delete them to make the status banner disappear.
