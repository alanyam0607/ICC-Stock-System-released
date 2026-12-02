-- Extend the accepted scope vocabulary atomically. Existing grants and keys stay as issued.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
ALTER TABLE public.agent_access_keys ADD CONSTRAINT agent_access_keys_scopes_v2
  CHECK (cardinality(scopes) BETWEEN 1 AND 19 AND scopes <@ ARRAY[
    'directory:read', 'inventory:read', 'courses:read', 'attendance:read',
    'shifts:read', 'requests:read', 'progress:write', 'shifts:write',
    'requests:write', 'accounts:read', 'accounts:write', 'certificates:read',
    'certificates:write', 'exams:read', 'exams:write', 'parts:write',
    'expenses:read', 'expenses:write', 'course-checkin:write'
  ]::text[]) NOT VALID;
ALTER TABLE public.agent_access_keys VALIDATE CONSTRAINT agent_access_keys_scopes_v2;
ALTER TABLE public.agent_access_keys DROP CONSTRAINT agent_access_keys_scopes_check;
ALTER TABLE public.agent_access_keys RENAME CONSTRAINT agent_access_keys_scopes_v2 TO agent_access_keys_scopes_check;
COMMIT;
