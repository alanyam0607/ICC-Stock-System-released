-- New opt-in scope only. Keep all existing credentials and business data unchanged.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
ALTER TABLE public.agent_access_keys ADD CONSTRAINT agent_access_keys_scopes_ledger
  CHECK(cardinality(scopes) BETWEEN 1 AND 29 AND scopes <@ ARRAY[
    'directory:read','inventory:read','courses:read','attendance:read','shifts:read','requests:read','progress:write','shifts:write','requests:write',
    'accounts:read','accounts:write','certificates:read','certificates:write','exams:read','exams:write','parts:write','expenses:read','expenses:write','course-checkin:write',
    'applications-review:read','applications-review:write','expenses-review:read','expenses-review:write','shifts-review:read','shifts-review:write',
    'courses-manage:read','courses-manage:write','course-leave:write','stock-ledger:read']::text[]) NOT VALID;
ALTER TABLE public.agent_access_keys VALIDATE CONSTRAINT agent_access_keys_scopes_ledger;
ALTER TABLE public.agent_access_keys DROP CONSTRAINT agent_access_keys_scopes_check;
ALTER TABLE public.agent_access_keys RENAME CONSTRAINT agent_access_keys_scopes_ledger TO agent_access_keys_scopes_check;
COMMIT;
