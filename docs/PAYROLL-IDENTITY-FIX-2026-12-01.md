# Payroll identity correction — 2026-12-01

## Cause and scope

The monthly audit's original tutor matcher linked accounts by intersecting any identity fields. A stored assignment containing an exact account ID could therefore pay other accounts sharing a placeholder such as `/` in their staff number or display name. The same logic also allowed shared display names/staff numbers to propagate a lesson across account IDs.

Read-only inspection confirmed the reported November lesson has one assigned main tutor, the same account recorded for check-in, no assistant, 1.5 teaching hours at HK$200, and a 0.5-hour allowance. The intended total is HK$400 for one recipient. All 50 November main assignments have corresponding canonical account IDs. No production business records were modified.

## Correction

- Resolve a stored assignment to one canonical account before matching a payroll recipient.
- Exact canonical IDs take precedence and remain case-sensitive. Case-insensitive ID compatibility is allowed only when unique.
- Legacy username, staff number and full-name aliases share one uniqueness check; conflicting aliases and missing-value placeholders cannot identify a recipient.
- The signed-in tutor profile merges only by canonical ID.
- Preserve historical payroll candidates reconstructed from confirmed attendance/expense records when their roster profile is absent.
- Screen summaries, personal details, PDF and Excel continue to consume the same corrected calculation. Rates, subsidies, month filters, branch-report policy and check-in attribution policy are unchanged.

## Validation

The regression suite executes the actual page calculation and school-payment functions using synthetic data, without importing live Supabase clients. Cases cover the six-account incident, roster ordering, month isolation, legitimate assistants, current-user profile matching, historical fallback profiles, unique legacy aliases, ambiguous aliases, case-distinct IDs and independent branch reports.

Production TypeScript checking retains the 22 existing diagnostics, with no new diagnostics in this change. `npm run check:hotfix` passed all 146 tests (14 payroll identity regressions) and the production build. The remake also received the same minimal identity correction.

## Deployment and recovery

Merge the reviewed correction to production main; Railway runs `npm test && npm run build`. A rollback to the preceding production commit restores the earlier code without changing database data. Previously downloaded November reports retain the old calculated figures and must be regenerated after refreshing the deployed portal.
