-- Additive, service-only Master stock operations. Apply after the existing
-- personal-agent and Master course migrations. Existing keys/data are untouched.
-- The HTTP gateway must authenticate the password-bound personal bearer first;
-- its HMAC secret is deliberately not available inside the database. This RPC
-- independently locks and rechecks the live account, key and persisted grants.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE public.agent_stock_receipts (
  key_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{16,128}$'),
  owner_id text NOT NULL,
  intent jsonb NOT NULL CHECK (jsonb_typeof(intent) = 'object'),
  version text NOT NULL CHECK (version ~ '^[a-f0-9]{64}$'),
  movement_id text NOT NULL UNIQUE,
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  decided_at timestamptz NOT NULL,
  PRIMARY KEY (key_id, idempotency_key)
);
-- Append-only, retained even if an account/key/catalogue entry is retired.
ALTER TABLE public.agent_stock_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_stock_receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.agent_stock_receipts TO service_role;

CREATE FUNCTION public.agent_master_stock(p_key uuid, p_owner text, p_mode text, p_args jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = '' SET timezone = 'UTC' SET lock_timeout = '3s' SET statement_timeout = '12s'
AS $$
DECLARE
  selected_action text := p_args->>'action';
  branch_target text := p_args->>'branchId';
  item_target text := p_args->>'itemId';
  supplied_version text := p_args->>'version';
  request_key text := p_args->>'idempotencyKey';
  reason_text text := btrim(p_args->>'reason');
  field_name text;
  requested_quantity numeric;
  before_quantity bigint;
  after_quantity bigint;
  movement_change bigint;
  owner_branch text;
  owner_login text;
  key_expiry timestamptz;
  grants jsonb;
  scopes text[];
  required_scope text;
  branch_row jsonb;
  item_row jsonb;
  stock_row jsonb;
  written_stock jsonb;
  branch_revision text;
  item_revision text;
  stock_revision text;
  stock_exists boolean;
  request_intent jsonb;
  current_version text;
  result jsonb;
  expected_stock jsonb;
  expected_movement jsonb;
  written_movement jsonb;
  movement_target text;
  movement_kind text;
  decided_at timestamptz;
  stamp text;
  changed integer;
  prior_receipt public.agent_stock_receipts%ROWTYPE;
BEGIN
  IF p_key IS NULL OR p_owner IS NULL OR p_mode IS NULL OR p_mode NOT IN ('plan','apply','reconcile')
    OR jsonb_typeof(p_args) IS DISTINCT FROM 'object' OR octet_length(p_args::text)>8192 THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  IF p_mode='plan' THEN
    IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_args) k WHERE k NOT IN ('action','branchId','itemId','quantity','reason')) THEN
      RETURN jsonb_build_object('error','invalid');
    END IF;
  ELSE
    IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_args) k WHERE k NOT IN ('action','branchId','itemId','quantity','reason','version','confirm','idempotencyKey'))
      OR jsonb_typeof(p_args->'version') IS DISTINCT FROM 'string' OR supplied_version !~ '^[a-f0-9]{64}$'
      OR p_args->'confirm' IS DISTINCT FROM 'true'::jsonb
      OR jsonb_typeof(p_args->'idempotencyKey') IS DISTINCT FROM 'string' OR request_key !~ '^[A-Za-z0-9_-]{16,128}$' THEN
      RETURN jsonb_build_object('error','invalid');
    END IF;
  END IF;
  FOREACH field_name IN ARRAY ARRAY['branchId','itemId'] LOOP
    IF jsonb_typeof(p_args->field_name) IS DISTINCT FROM 'string' OR length(p_args->>field_name) NOT BETWEEN 1 AND 100
      OR p_args->>field_name ~ '[[:space:][:cntrl:]*]'
      OR lower(p_args->>field_name) IN ('none','null','undefined','vacant','unassigned','unknown','待定','未指派','-','/') THEN
      RETURN jsonb_build_object('error','invalid');
    END IF;
  END LOOP;
  IF selected_action IS NULL OR selected_action NOT IN ('restock','adjust')
    OR jsonb_typeof(p_args->'reason') IS DISTINCT FROM 'string' OR length(reason_text) NOT BETWEEN 1 AND 500
    OR reason_text ~ '[[:cntrl:]]' OR jsonb_typeof(p_args->'quantity') IS DISTINCT FROM 'number' THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  requested_quantity := (p_args->>'quantity')::numeric;
  IF requested_quantity <> trunc(requested_quantity) OR requested_quantity>2147483647
    OR requested_quantity<(CASE WHEN selected_action='restock' THEN 1 ELSE 0 END) THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  request_intent := jsonb_build_object('action',selected_action,'branchId',branch_target,'itemId',item_target,
    'quantity',requested_quantity::integer,'reason',reason_text);

  SELECT u."branchId",u.username,k.grant_snapshot,k.scopes,k.expires_at
    INTO owner_branch,owner_login,grants,scopes,key_expiry
    FROM public.agent_access_keys k JOIN public.users u ON u.id=k.owner_id JOIN public.branches b ON b.id=u."branchId"
    WHERE k.id=p_key AND k.owner_id=p_owner AND k.revoked_at IS NULL AND k.expires_at>clock_timestamp() AND u.role='master'
      AND (k.grant_snapshot->'branchIds') ? u."branchId" AND (k.grant_snapshot->'userIds') ? p_owner
    FOR SHARE OF u,k,b;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','forbidden'); END IF;
  FOREACH required_scope IN ARRAY ARRAY['inventory:read',CASE WHEN selected_action='restock' THEN 'stock-restock:write' ELSE 'stock-adjust:write' END] LOOP
    IF (required_scope=ANY(scopes) AND grants->'scopeGrants'->required_scope->'branchIds'='["*"]'::jsonb
      AND grants->'scopeGrants'->required_scope->'userIds'='["*"]'::jsonb) IS NOT TRUE THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
  END LOOP;
  IF nullif(btrim(owner_login),'') IS NULL THEN RETURN jsonb_build_object('error','data'); END IF;

  -- Serialize the request identity before the stock identity. Reconciliation
  -- reads only the receipt and cannot execute any stock or ledger write.
  IF p_mode<>'plan' THEN
    IF NOT pg_try_advisory_xact_lock(hashtextextended(jsonb_build_array('agent-stock-receipt',p_key,request_key)::text,0)) THEN
      RETURN jsonb_build_object('error','busy');
    END IF;
    SELECT * INTO prior_receipt FROM public.agent_stock_receipts WHERE key_id=p_key AND idempotency_key=request_key;
    IF FOUND THEN
      IF prior_receipt.owner_id IS DISTINCT FROM p_owner OR prior_receipt.intent IS DISTINCT FROM request_intent
        OR prior_receipt.version IS DISTINCT FROM supplied_version THEN RETURN jsonb_build_object('error','conflict'); END IF;
      RETURN prior_receipt.receipt || jsonb_build_object('replayed',true);
    END IF;
    IF p_mode='reconcile' THEN RETURN jsonb_build_object('error','missing'); END IF;
    IF NOT pg_try_advisory_xact_lock(hashtextextended(jsonb_build_array('agent-stock',branch_target,item_target)::text,0)) THEN
      RETURN jsonb_build_object('error','busy');
    END IF;
  END IF;

  -- Exact catalogue IDs only; no prefix stripping, case folding, or aliases.
  -- Shared catalogue locks prevent a concurrent rename/category change/delete.
  SELECT to_jsonb(b),b.xmin::text INTO branch_row,branch_revision FROM public.branches b WHERE b.id=branch_target FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;
  SELECT jsonb_build_object('id',i.id,'name',i.name,'category',i.category,'sku',split_part(i.sku,':::',1)),i.xmin::text
    INTO item_row,item_revision FROM public.inventory_items i WHERE i.id=item_target FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;
  IF nullif(btrim(branch_row->>'name'),'') IS NULL OR branch_row->>'type' NOT IN ('main','branch','warehouse')
    OR nullif(btrim(item_row->>'name'),'') IS NULL OR item_row->>'sku' IS NULL OR nullif(btrim(item_row->>'category'),'') IS NULL THEN
    RETURN jsonb_build_object('error','data');
  END IF;
  IF item_row->>'category' IN ('Account','Certificate','Exam','Non-Stock','Part') THEN
    RETURN jsonb_build_object('error','category');
  END IF;
  IF p_mode='apply' THEN
    SELECT to_jsonb(s),s.xmin::text INTO stock_row,stock_revision FROM public.stocks s
      WHERE s.branch_id=branch_target AND s.item_id=item_target FOR UPDATE NOWAIT;
  ELSE
    SELECT to_jsonb(s),s.xmin::text INTO stock_row,stock_revision FROM public.stocks s
      WHERE s.branch_id=branch_target AND s.item_id=item_target FOR SHARE;
  END IF;
  stock_exists := FOUND;
  IF stock_exists AND (jsonb_typeof(stock_row->'quantity') IS DISTINCT FROM 'number') THEN
    RETURN jsonb_build_object('error','data');
  END IF;
  before_quantity := CASE WHEN stock_exists THEN (stock_row->>'quantity')::bigint ELSE 0 END;
  after_quantity := CASE WHEN selected_action='restock' THEN before_quantity+requested_quantity::bigint ELSE requested_quantity::bigint END;
  movement_change := after_quantity-before_quantity;
  IF before_quantity NOT BETWEEN -2147483648 AND 2147483647 OR after_quantity NOT BETWEEN 0 AND 2147483647
    OR movement_change NOT BETWEEN -2147483648 AND 2147483647 THEN RETURN jsonb_build_object('error','overflow'); END IF;
  IF movement_change=0 THEN RETURN jsonb_build_object('error','no_changes'); END IF;
  current_version := encode(sha256(convert_to(jsonb_build_array('agent-master-stock-v1',p_key,p_owner,request_intent,
    branch_revision,branch_row,item_revision,item_row,stock_exists,stock_revision,stock_row)::text,'UTF8')),'hex');
  result := request_intent || jsonb_build_object('branchName',branch_row->>'name','itemName',item_row->>'name','sku',item_row->>'sku',
    'beforeQuantity',before_quantity,'afterQuantity',after_quantity,'change',movement_change,'stockExists',stock_exists,'version',current_version);
  IF p_mode='plan' THEN
    RETURN result || jsonb_build_object('plannedAt',to_char(clock_timestamp(),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  END IF;
  IF supplied_version IS DISTINCT FROM current_version THEN RETURN jsonb_build_object('error','conflict'); END IF;
  IF key_expiry<=clock_timestamp() THEN RETURN jsonb_build_object('error','forbidden'); END IF;

  IF stock_exists THEN
    expected_stock := stock_row || jsonb_build_object('quantity',after_quantity::integer);
    UPDATE public.stocks SET quantity=after_quantity::integer WHERE branch_id=branch_target AND item_id=item_target
      RETURNING to_jsonb(stocks) INTO written_stock;
  ELSE
    -- The pair advisory lock protects other calls to this RPC. Legacy writers
    -- do not use it: a racing INSERT hits the PK and rolls this entire call back.
    expected_stock := jsonb_build_object('branch_id',branch_target,'item_id',item_target,'quantity',after_quantity::integer,
      'min_threshold',10,'is_threshold_enabled',true);
    INSERT INTO public.stocks(branch_id,item_id,quantity,min_threshold,is_threshold_enabled)
      VALUES(branch_target,item_target,after_quantity::integer,10,true) RETURNING to_jsonb(stocks) INTO written_stock;
  END IF;
  GET DIAGNOSTICS changed=ROW_COUNT;
  IF changed<>1 OR written_stock IS DISTINCT FROM expected_stock THEN RAISE EXCEPTION 'Stock write not confirmed'; END IF;

  decided_at := clock_timestamp();
  stamp := to_char(decided_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  movement_target := 'MOV-AGENT-' || gen_random_uuid()::text;
  movement_kind := CASE WHEN selected_action='restock' THEN 'Restock' ELSE 'Stocktake' END;
  expected_movement := jsonb_build_object('id',movement_target,'date',stamp,'type',movement_kind,'change',movement_change::integer,
    'operator',owner_login,'note','[Agent API ' || selected_action || '] ' || reason_text,'result_qty',after_quantity::integer,
    'branch_id',branch_target,'item_id',item_target);
  INSERT INTO public.stock_movements(id,date,type,change,operator,note,result_qty,branch_id,item_id)
    VALUES(movement_target,stamp,movement_kind,movement_change::integer,owner_login,
      '[Agent API ' || selected_action || '] ' || reason_text,after_quantity::integer,branch_target,item_target)
    RETURNING to_jsonb(stock_movements) INTO written_movement;
  IF written_movement IS DISTINCT FROM expected_movement THEN RAISE EXCEPTION 'Stock movement write not confirmed'; END IF;
  result := result || jsonb_build_object('confirmed',true,'replayed',false,'idempotencyKey',request_key,
    'movementId',movement_target,'decidedAt',stamp);
  INSERT INTO public.agent_stock_receipts(key_id,idempotency_key,owner_id,intent,version,movement_id,receipt,decided_at)
    VALUES(p_key,request_key,p_owner,request_intent,supplied_version,movement_target,result,decided_at);
  IF NOT FOUND THEN RAISE EXCEPTION 'Stock receipt write not confirmed'; END IF;
  RETURN result;
EXCEPTION
  -- PL/pgSQL rolls back all writes in this block before entering the handler.
  -- A ledger/receipt failure can never leave a changed stock row behind.
  WHEN unique_violation THEN RETURN jsonb_build_object('error','conflict');
  WHEN lock_not_available OR deadlock_detected THEN RETURN jsonb_build_object('error','busy');
END $$;

REVOKE ALL ON FUNCTION public.agent_master_stock(uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agent_master_stock(uuid,text,text,jsonb) TO service_role;

ALTER TABLE public.agent_access_keys ADD CONSTRAINT agent_access_keys_scopes_stock
  CHECK(cardinality(scopes) BETWEEN 1 AND 31 AND scopes <@ ARRAY[
    'directory:read','inventory:read','stock-ledger:read','stock-restock:write','stock-adjust:write',
    'courses:read','attendance:read','shifts:read','requests:read','progress:write','shifts:write','requests:write',
    'accounts:read','accounts:write','certificates:read','certificates:write','exams:read','exams:write','parts:write',
    'expenses:read','expenses:write','course-checkin:write','applications-review:read','applications-review:write',
    'expenses-review:read','expenses-review:write','shifts-review:read','shifts-review:write',
    'courses-manage:read','courses-manage:write','course-leave:write']::text[]) NOT VALID;
ALTER TABLE public.agent_access_keys VALIDATE CONSTRAINT agent_access_keys_scopes_stock;
ALTER TABLE public.agent_access_keys DROP CONSTRAINT agent_access_keys_scopes_check;
ALTER TABLE public.agent_access_keys RENAME CONSTRAINT agent_access_keys_scopes_stock TO agent_access_keys_scopes_check;
COMMIT;
