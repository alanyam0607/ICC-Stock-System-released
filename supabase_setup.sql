-- ====================================================================
-- SUPABASE / POSTGRESQL DATABASE SETUP SCRIPT
-- Title: Central Demo Assets & Computer Management Schema (教具與電腦管理完整資料庫結構)
-- Purpose: Complete Table Schemas, Indexes, RLS Policies, and Automated Backfill Triggers 
-- Target Platforms: Supabase SQL Editor (https://supabase.com/)
-- ====================================================================

-- --------------------------------------------------------------------
-- 1. CLEANUP PRE-EXISTING OBJECTS (OPTIONAL & SAFE)
--    If you are setting this up for the first time, these commands ensure a clean slate.
-- --------------------------------------------------------------------
-- DROP TABLE IF EXISTS demo_asset_logs CASCADE;
-- DROP TABLE IF EXISTS demo_assets CASCADE;

-- --------------------------------------------------------------------
-- 2. CREATE TABLE: demo_assets (分校教具與電腦資產表)
--    Holds laptops, tablets, educational kits, and materials.
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS demo_assets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),  -- 獨特識別識別碼 (UUIDv4)
    code VARCHAR(100) NOT NULL,                    -- 獨立指定自訂編號 (例如: NB-001, DM-001)
    name VARCHAR(255) NOT NULL,                    -- 教材物件或電腦之名稱/描述
    type VARCHAR(50) NOT NULL,                      -- 類別: 'kit' (教材 Demo) 或 'laptop' (電腦/平板)
    brand VARCHAR(150),                            -- 品牌 (例如: ASUS, Microsoft) - 電腦欄位
    model VARCHAR(255),                            -- 型號 (例如: ZenBook 14, iPad Air) - 電腦欄位
    serial_number VARCHAR(255),                    -- 實體電腦 S/N 序號 / 保固條碼碼
    status VARCHAR(50) NOT NULL DEFAULT 'available', -- 狀態: 'available' (可用/已點收) 或 'unavailable' (故障/不可用)
    notes TEXT,                                    -- 故障故障與異常備註
    branch_id VARCHAR(100) NOT NULL,               -- 所屬分校編號/中心 ID (關聯分校)
    current_location VARCHAR(255) NOT NULL,        -- 現時所在地點/領用行蹤 (例如: '本校-沙田', '借出-張老師')
    updated_at VARCHAR(100) NOT NULL,               -- 最後更新時間戳 (ISO Timestamp, e.g., YYYY-MM-DD HH:MM:SS)
    updated_by VARCHAR(255) NOT NULL,               -- 最後更新操作人員 (使用者全名 / 帳號)
    expected_return_date VARCHAR(100),             -- 預計歸還/收回日期 (DD/MM/YYYY)
    qr_code VARCHAR(255),                           -- 專屬 QR Code 晶片內容 (無指定時會經 Trigger 自動代入 code 值)
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL -- 系統自動新增時間
);

-- --------------------------------------------------------------------
-- 3. CREATE TABLE: demo_asset_logs (資產行蹤與狀態移動日誌)
--    Tracks audits, movements, and transfers between branches or staff.
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS demo_asset_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),  -- 日誌獨立 ID (UUIDv4)
    asset_id UUID NOT NULL,                        -- 關聯之資產 ID (demo_assets.id)
    code VARCHAR(100) NOT NULL,                    -- 關聯資產之外部編號
    from_location VARCHAR(255) NOT NULL,           -- 出發地點 / 異動前所在地
    to_location VARCHAR(255) NOT NULL,             -- 抵達地點 / 異動後所在地
    from_status VARCHAR(50) NOT NULL,              -- 異動前可用狀態
    to_status VARCHAR(50) NOT NULL,                -- 異動後可用狀態
    notes TEXT,                                    -- 異動原因 / 異常日誌說明 / 批次經手代號
    operator VARCHAR(255) NOT NULL,                -- 操作此操作的行政/授課人員
    timestamp VARCHAR(100) NOT NULL,               -- 事件發生時間戳 (ISO Timestamp)
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- --------------------------------------------------------------------
-- 4. DATABASE CONSTRAINTS & HIGH-SPEED SEARCH INDEXES
--    Enforces data integrity and ensures lightning-fast queries, even with 10k+ rows.
-- --------------------------------------------------------------------

-- Ensure that within the same school branch, a customized identifier (code) remains unique.
-- (This prevents front-end duplicates and accidental overlaps)
CREATE UNIQUE INDEX IF NOT EXISTS demo_assets_branch_code_uniq_idx 
ON demo_assets (branch_id, UPPER(code));

-- High speed indexes for location tracing and branch filters
CREATE INDEX IF NOT EXISTS demo_assets_branch_idx ON demo_assets(branch_id);
CREATE INDEX IF NOT EXISTS demo_assets_type_idx ON demo_assets(type);
CREATE INDEX IF NOT EXISTS demo_assets_status_idx ON demo_assets(status);

-- QR Code Speed index for secondary keys and camera-lookup scanners
CREATE INDEX IF NOT EXISTS demo_assets_qr_code_idx ON demo_assets(qr_code);

-- Speed index for log history tracking of a particular asset
CREATE INDEX IF NOT EXISTS demo_asset_logs_asset_idx ON demo_asset_logs(asset_id);
CREATE INDEX IF NOT EXISTS demo_asset_logs_code_idx ON demo_asset_logs(code);

-- --------------------------------------------------------------------
-- 5. AUTOMATED TRIGGER: DEFAULT QR CODE BACKFILL
--    If an administrative user registers an asset and leaves 'qr_code' blank,
--    PostgreSQL will automatically set qr_code = code prior to insertion.
-- --------------------------------------------------------------------
CREATE OR REPLACE FUNCTION backfill_demo_assets_qr_code()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.qr_code IS NULL OR NEW.qr_code = '' THEN
        NEW.qr_code := NEW.code;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_backfill_demo_assets_qr_code ON demo_assets;
CREATE TRIGGER trg_backfill_demo_assets_qr_code
BEFORE INSERT OR UPDATE OF qr_code, code ON demo_assets
FOR EACH ROW
EXECUTE FUNCTION backfill_demo_assets_qr_code();

-- --------------------------------------------------------------------
-- 6. SUPABASE ROW LEVEL SECURITY (RLS) POLICIES
--    Secures your database tables from unauthorized raw client modifications.
--    Option A: Enable full public access (Common for early staging environments)
--    Option B: Restrict to authenticated users (Enterprise production setup)
-- --------------------------------------------------------------------
ALTER TABLE demo_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_asset_logs ENABLE ROW LEVEL SECURITY;

-- Dynamic Policy: Allow all operations (Insert, Select, Update, Delete) for everyone
-- Feel free to replace these with authenticated policies (e.g., "auth.role() = 'authenticated'") if needed!
DROP POLICY IF EXISTS "Enable public access for all operations on demo_assets" ON demo_assets;
CREATE POLICY "Enable public access for all operations on demo_assets" 
ON demo_assets FOR ALL 
USING (true) 
WITH CHECK (true);

DROP POLICY IF EXISTS "Enable public access for all operations on demo_asset_logs" ON demo_asset_logs;
CREATE POLICY "Enable public access for all operations on demo_asset_logs" 
ON demo_asset_logs FOR ALL 
USING (true) 
WITH CHECK (true);

-- --------------------------------------------------------------------
-- 7. VERIFICATION SCRIPT
--    Prints table status to confirm attributes were successfully provisioned.
-- --------------------------------------------------------------------
SELECT 
    table_name, 
    column_name, 
    data_type, 
    is_nullable
FROM 
    information_schema.columns 
WHERE 
    table_name IN ('demo_assets', 'demo_asset_logs')
ORDER BY 
    table_name, ordinal_position;

-- --------------------------------------------------------------------
-- 8. CREATE TABLE: teaching_resources (教學資源庫與目錄表)
--    Organizes multi-level resource folders or Google Drive share links.
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS teaching_resources (
    id VARCHAR(100) PRIMARY KEY,                  -- Frontend generated unique ID
    name VARCHAR(255) NOT NULL,                    -- Folder or file name
    type VARCHAR(50) NOT NULL,                     -- 'folder' or 'file'
    parent_id VARCHAR(100),                        -- Parent folder ID (NULL for root)
    url TEXT,                                      -- Google Drive share URL (for files)
    file_type VARCHAR(50),                         -- e.g., 'pdf', 'doc', 'slide', 'zip', 'video', 'other'
    notes TEXT,                                    -- Description or brief instructions
    created_at VARCHAR(100) NOT NULL,              -- Creation ISO Timestamp
    created_by VARCHAR(255) NOT NULL,              -- Name of the Master who created it
    allowed_branches TEXT,                         -- Comma-separated allowed branch IDs (null/empty = unrestricted)
    allowed_roles TEXT,                            -- Comma-separated allowed role names (null/empty = unrestricted)
    sort_order INT DEFAULT 0                       -- Display order (lower order sorted first)
);

-- Note: If you already ran create table earlier, please execute these alter commands in Supabase SQL editor:
-- ALTER TABLE teaching_resources ADD COLUMN IF NOT EXISTS allowed_branches TEXT;
-- ALTER TABLE teaching_resources ADD COLUMN IF NOT EXISTS allowed_roles TEXT;
-- ALTER TABLE teaching_resources ADD COLUMN IF NOT EXISTS sort_order INT DEFAULT 0;

-- Index for parent folders to ensure speedy folder traversal
CREATE INDEX IF NOT EXISTS teaching_resources_parent_idx ON teaching_resources(parent_id);

-- Enable Row Level Security (RLS)
ALTER TABLE teaching_resources ENABLE ROW LEVEL SECURITY;

-- Dynamic Policy: Allow all operations (Insert, Select, Update, Delete) for everyone
DROP POLICY IF EXISTS "Enable public access for teaching_resources" ON teaching_resources;
CREATE POLICY "Enable public access for teaching_resources" 
ON teaching_resources FOR ALL 
USING (true) 
WITH CHECK (true);


-- --------------------------------------------------------------------
-- 9. CREATE TABLES FOR TUTOR TRAINING SYSTEM (導師培訓與模擬測驗系統)
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tutor_training_modules (
    id VARCHAR(100) PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    video_url TEXT,
    description TEXT,
    created_at VARCHAR(100) NOT NULL,
    created_by VARCHAR(255) NOT NULL
);

CREATE TABLE IF NOT EXISTS tutor_training_questions (
    id VARCHAR(100) PRIMARY KEY,
    module_id VARCHAR(100) NOT NULL,
    type VARCHAR(50) NOT NULL, -- 'mc' | 'fill' | 'matching' | 'short'
    question_text TEXT NOT NULL,
    image_url TEXT,
    options TEXT, -- JSON array structure of choices or left items
    correct_answer TEXT, -- JSON array structure or standard text answers
    sort_order INT DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tutor_training_submissions (
    id VARCHAR(100) PRIMARY KEY,
    user_id VARCHAR(100) NOT NULL,
    module_id VARCHAR(100) NOT NULL,
    status VARCHAR(50) NOT NULL, -- 'completed' | 'graded' | 'pending_review'
    answers TEXT NOT NULL, -- JSON record mapping question_id -> answers
    score INT DEFAULT 0,
    submitted_at VARCHAR(100) NOT NULL,
    notes TEXT -- Trainer review comments
);

-- Enable Row Level Security (RLS) for training tables
ALTER TABLE tutor_training_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE tutor_training_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tutor_training_submissions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Enable public access for tutor_training_modules" ON tutor_training_modules;
CREATE POLICY "Enable public access for tutor_training_modules" 
ON tutor_training_modules FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Enable public access for tutor_training_questions" ON tutor_training_questions;
CREATE POLICY "Enable public access for tutor_training_questions" 
ON tutor_training_questions FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Enable public access for tutor_training_submissions" ON tutor_training_submissions;
CREATE POLICY "Enable public access for tutor_training_submissions" 
ON tutor_training_submissions FOR ALL USING (true) WITH CHECK (true);


-- --------------------------------------------------------------------
-- 10. MIGRATION & SCHEMAS PATCH: UPDATE USER ROLES CHECK CONSTRAINT
--     Reason: Modernized Tutor Training system introduces a new role 'trainee', and Resigned role 'resigned' is added to suspend accounts.
--     Run this script in Supabase SQL editor to allow creating "實習導師" (Trainee) and "已離職" (Resigned) accounts.
-- --------------------------------------------------------------------
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check 
  CHECK (role IN ('master', 'admin', 'tutor', 'terminal', 'trainee', 'resigned'));

-- Add scrc_url column for storing Sexual Conviction Record Check (SCRC) document photo URL
ALTER TABLE users ADD COLUMN IF NOT EXISTS scrc_url TEXT;


-- --------------------------------------------------------------------
-- 11. SCHOOL COURSES & TUTOR ASSIGNMENT TABLES
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS school_courses (
    id VARCHAR(100) PRIMARY KEY,
    course_name VARCHAR(255) NOT NULL,
    start_date VARCHAR(50) NOT NULL, -- YYYY-MM-DD
    end_date VARCHAR(50) NOT NULL, -- YYYY-MM-DD
    recurrence VARCHAR(50) NOT NULL, -- 'weekly' | 'single'
    start_time VARCHAR(50) NOT NULL, -- HH:MM
    end_time VARCHAR(50) NOT NULL, -- HH:MM
    base_duration DECIMAL(10, 2) NOT NULL DEFAULT 1.0,
    
    main_tutor_id VARCHAR(100),
    main_tutor_rate DECIMAL(10, 2) DEFAULT 0,
    main_tutor_hour_subsidy DECIMAL(10, 2) DEFAULT 0,
    main_tutor_rate_subsidy DECIMAL(10, 2) DEFAULT 0,
    main_tutor_extra_subsidy DECIMAL(10, 2) DEFAULT 0,
    main_tutor_subsidy_reason TEXT,
    
    assistant_tutor_id VARCHAR(100),
    assistant_tutor_rate DECIMAL(10, 2) DEFAULT 0,
    assistant_tutor_hour_subsidy DECIMAL(10, 2) DEFAULT 0,
    assistant_tutor_rate_subsidy DECIMAL(10, 2) DEFAULT 0,
    assistant_tutor_extra_subsidy DECIMAL(10, 2) DEFAULT 0,
    assistant_tutor_subsidy_reason TEXT,
    
    created_at VARCHAR(100) NOT NULL,
    created_by VARCHAR(100) NOT NULL,
    weekdays JSONB,
    meal_break_duration DECIMAL(10, 2) DEFAULT 0,
    main_tutor_rate_tiers JSONB,
    assistant_tutors JSONB,
    assistant_tutor_rate_tiers JSONB
);

CREATE TABLE IF NOT EXISTS school_course_sessions (
    id VARCHAR(100) PRIMARY KEY,
    course_id VARCHAR(100) NOT NULL REFERENCES school_courses(id) ON DELETE CASCADE,
    course_name VARCHAR(255) NOT NULL,
    session_date VARCHAR(50) NOT NULL, -- YYYY-MM-DD
    start_time VARCHAR(50) NOT NULL, -- HH:MM
    end_time VARCHAR(50) NOT NULL, -- HH:MM
    base_duration DECIMAL(10, 2) NOT NULL DEFAULT 1.0,
    meal_break_duration DECIMAL(10, 2) DEFAULT 0,
    
    main_tutor_id VARCHAR(100),
    main_tutor_rate DECIMAL(10, 2) DEFAULT 0,
    main_tutor_hour_subsidy DECIMAL(10, 2) DEFAULT 0,
    main_tutor_rate_subsidy DECIMAL(10, 2) DEFAULT 0,
    main_tutor_extra_subsidy DECIMAL(10, 2) DEFAULT 0,
    main_tutor_subsidy_reason TEXT,
    main_tutor_status VARCHAR(50) DEFAULT 'vacant', -- 'assigned' | 'leave_requested' | 'vacant'
    main_tutor_rate_tiers JSONB,
    
    assistant_tutor_id VARCHAR(100),
    assistant_tutor_rate DECIMAL(10, 2) DEFAULT 0,
    assistant_tutor_hour_subsidy DECIMAL(10, 2) DEFAULT 0,
    assistant_tutor_rate_subsidy DECIMAL(10, 2) DEFAULT 0,
    assistant_tutor_extra_subsidy DECIMAL(10, 2) DEFAULT 0,
    assistant_tutor_subsidy_reason TEXT,
    assistant_tutor_status VARCHAR(50) DEFAULT 'vacant', -- 'assigned' | 'leave_requested' | 'vacant'
    assistant_tutors JSONB,
    assistant_tutor_rate_tiers JSONB,
    
    is_public_pool BOOLEAN DEFAULT FALSE,
    notes TEXT,
    is_checked_in BOOLEAN DEFAULT FALSE,
    check_in_time VARCHAR(100),
    check_in_tutor_id VARCHAR(100),
    check_in_tutor_name VARCHAR(255),
    progress_note TEXT,
    progress_photos JSONB
);

-- Migrations for existing tables
ALTER TABLE school_courses ADD COLUMN IF NOT EXISTS weekdays JSONB;
ALTER TABLE school_courses ADD COLUMN IF NOT EXISTS meal_break_duration DECIMAL(10, 2) DEFAULT 0;
ALTER TABLE school_courses ADD COLUMN IF NOT EXISTS main_tutor_rate_tiers JSONB;
ALTER TABLE school_courses ADD COLUMN IF NOT EXISTS assistant_tutors JSONB;
ALTER TABLE school_courses ADD COLUMN IF NOT EXISTS assistant_tutor_rate_tiers JSONB;

ALTER TABLE school_course_sessions ADD COLUMN IF NOT EXISTS meal_break_duration DECIMAL(10, 2) DEFAULT 0;
ALTER TABLE school_course_sessions ADD COLUMN IF NOT EXISTS main_tutor_rate_tiers JSONB;
ALTER TABLE school_course_sessions ADD COLUMN IF NOT EXISTS assistant_tutors JSONB;
ALTER TABLE school_course_sessions ADD COLUMN IF NOT EXISTS assistant_tutor_rate_tiers JSONB;
ALTER TABLE school_course_sessions ADD COLUMN IF NOT EXISTS is_checked_in BOOLEAN DEFAULT FALSE;
ALTER TABLE school_course_sessions ADD COLUMN IF NOT EXISTS check_in_time VARCHAR(100);
ALTER TABLE school_course_sessions ADD COLUMN IF NOT EXISTS check_in_tutor_id VARCHAR(100);
ALTER TABLE school_course_sessions ADD COLUMN IF NOT EXISTS check_in_tutor_name VARCHAR(255);
ALTER TABLE school_course_sessions ADD COLUMN IF NOT EXISTS progress_note TEXT;
ALTER TABLE school_course_sessions ADD COLUMN IF NOT EXISTS progress_photos JSONB;

-- Enable RLS
ALTER TABLE school_courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_course_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Enable public access for school_courses" ON school_courses;
CREATE POLICY "Enable public access for school_courses" 
ON school_courses FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Enable public access for school_course_sessions" ON school_course_sessions;
CREATE POLICY "Enable public access for school_course_sessions" 
ON school_course_sessions FOR ALL USING (true) WITH CHECK (true);


-- --------------------------------------------------------------------
-- 12. TUTOR SHIFTS TABLE (導師報更與中心排班表)
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tutor_shifts (
    id VARCHAR(100) PRIMARY KEY,
    tutor_id VARCHAR(100) NOT NULL,
    tutor_name VARCHAR(255) NOT NULL,
    branch_id VARCHAR(100) NOT NULL,
    shift_date VARCHAR(50) NOT NULL,
    available_start_time VARCHAR(50) NOT NULL,
    available_end_time VARCHAR(50) NOT NULL,
    approved_start_time VARCHAR(50),
    approved_end_time VARCHAR(50),
    requested_work_types TEXT,
    approved_work_type VARCHAR(50),
    status VARCHAR(50) NOT NULL DEFAULT 'pending',
    tutor_note TEXT,
    admin_note TEXT,
    created_at VARCHAR(100) NOT NULL,
    updated_at VARCHAR(100) NOT NULL,
    updated_by VARCHAR(255) NOT NULL
);

CREATE INDEX IF NOT EXISTS tutor_shifts_tutor_idx ON tutor_shifts(tutor_id);
CREATE INDEX IF NOT EXISTS tutor_shifts_date_idx ON tutor_shifts(shift_date);
CREATE INDEX IF NOT EXISTS tutor_shifts_branch_idx ON tutor_shifts(branch_id);

ALTER TABLE tutor_shifts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Enable public access for tutor_shifts" ON tutor_shifts;
CREATE POLICY "Enable public access for tutor_shifts" 
ON tutor_shifts FOR ALL USING (true) WITH CHECK (true);


-- --------------------------------------------------------------------
-- 13. EXPENSE CLAIMS TABLE (電子與實體單據費用報銷系統)
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS expense_claims (
    id VARCHAR(100) PRIMARY KEY,
    claim_number VARCHAR(100),                     -- 簡短且不重複之 Claim 編號 (例如 CLM-2608-X8K9)
    applicant_id VARCHAR(100) NOT NULL,
    applicant_name VARCHAR(255) NOT NULL,
    applicant_role VARCHAR(50) NOT NULL,
    branch_id VARCHAR(100) NOT NULL,
    title VARCHAR(255) NOT NULL,
    category VARCHAR(100) NOT NULL,
    amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    receipt_url TEXT NOT NULL,                     -- 單據圖片 (電子單截圖 或 實體單拍照)
    is_physical BOOLEAN DEFAULT FALSE,             -- 是否為實體單據
    receipt_type VARCHAR(50) DEFAULT 'electronic', -- 'electronic' | 'physical'
    physical_receipt_received BOOLEAN DEFAULT FALSE, -- 校務處 Admin 是否已收到實體正本
    physical_receipt_received_at VARCHAR(100),
    physical_receipt_received_by VARCHAR(255),
    payment_method VARCHAR(50) NOT NULL,
    payme_qr_url TEXT,
    payment_account_info TEXT,
    notes TEXT,
    status VARCHAR(50) NOT NULL DEFAULT 'pending',
    reject_reason TEXT,
    master_payment_proof_url TEXT,
    master_paid_at VARCHAR(100),
    reviewed_by VARCHAR(255),
    reviewed_at VARCHAR(100),
    created_at VARCHAR(100) NOT NULL,
    updated_at VARCHAR(100) NOT NULL
);

-- Migration commands for existing expense_claims table:
ALTER TABLE expense_claims ADD COLUMN IF NOT EXISTS claim_number VARCHAR(100);
ALTER TABLE expense_claims ADD COLUMN IF NOT EXISTS is_physical BOOLEAN DEFAULT FALSE;
ALTER TABLE expense_claims ADD COLUMN IF NOT EXISTS receipt_type VARCHAR(50) DEFAULT 'electronic';
ALTER TABLE expense_claims ADD COLUMN IF NOT EXISTS physical_receipt_received BOOLEAN DEFAULT FALSE;
ALTER TABLE expense_claims ADD COLUMN IF NOT EXISTS physical_receipt_received_at VARCHAR(100);
ALTER TABLE expense_claims ADD COLUMN IF NOT EXISTS physical_receipt_received_by VARCHAR(255);

CREATE INDEX IF NOT EXISTS expense_claims_applicant_idx ON expense_claims(applicant_id);
CREATE INDEX IF NOT EXISTS expense_claims_branch_idx ON expense_claims(branch_id);
CREATE INDEX IF NOT EXISTS expense_claims_status_idx ON expense_claims(status);
CREATE INDEX IF NOT EXISTS expense_claims_claim_number_idx ON expense_claims(claim_number);

ALTER TABLE expense_claims ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Enable public access for expense_claims" ON expense_claims;
CREATE POLICY "Enable public access for expense_claims" 
ON expense_claims FOR ALL USING (true) WITH CHECK (true);

-- --------------------------------------------------------------------
-- 10. MIGRATION FOR APPLICATIONS TABLE: 物流方式、收件人與順豐單號支援
-- --------------------------------------------------------------------
ALTER TABLE applications ADD COLUMN IF NOT EXISTS delivery_method VARCHAR(50);
ALTER TABLE applications ADD COLUMN IF NOT EXISTS recipient_name VARCHAR(100);
ALTER TABLE applications ADD COLUMN IF NOT EXISTS recipient_phone VARCHAR(50);
ALTER TABLE applications ADD COLUMN IF NOT EXISTS tracking_number VARCHAR(100);

CREATE INDEX IF NOT EXISTS applications_delivery_method_idx ON applications(delivery_method);
CREATE INDEX IF NOT EXISTS applications_tracking_number_idx ON applications(tracking_number);

-- --------------------------------------------------------------------
-- 11. TUTOR INVITATIONS TABLE (分校導師註冊邀請專屬紀錄表)
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tutor_invites (
    id VARCHAR(100) PRIMARY KEY,
    branch_id VARCHAR(100) NOT NULL,
    role VARCHAR(50) DEFAULT 'tutor',
    token VARCHAR(255) UNIQUE NOT NULL,
    created_by VARCHAR(100),
    expires_at TIMESTAMPTZ,
    status VARCHAR(50) DEFAULT 'active',
    note TEXT,
    used_by VARCHAR(100),
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS tutor_invites_branch_idx ON tutor_invites(branch_id);
CREATE INDEX IF NOT EXISTS tutor_invites_token_idx ON tutor_invites(token);
CREATE INDEX IF NOT EXISTS tutor_invites_status_idx ON tutor_invites(status);

ALTER TABLE tutor_invites ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Enable public access for tutor_invites" ON tutor_invites;
CREATE POLICY "Enable public access for tutor_invites" 
ON tutor_invites FOR ALL USING (true) WITH CHECK (true);

-- --------------------------------------------------------------------
-- 12. SUPABASE REALTIME CONFIGURATION (啟用全系統免 F5 實時廣播)
-- --------------------------------------------------------------------
-- 將所有業務表格納入 supabase_realtime 廣播通道
-- 注意：此指令不改動任何資料庫結構或欄位，亦不影響現有資料
DO $$
DECLARE
    tbl text;
    tables text[] := ARRAY[
      'stocks',
      'applications',
      'users',
      'branches',
      'distribution_records',
      'stock_movements',
      'attendance_logs',
      'competitions',
      'competition_registrations',
      'inventory_items',
      'school_courses',
      'school_course_sessions',
      'tutor_shifts',
      'expense_claims',
      'teaching_resources',
      'demo_assets',
      'demo_asset_logs',
      'tquk_exam_dates',
      'stocktake_records',
      'tutor_training_modules',
      'tutor_training_questions',
      'tutor_training_submissions',
      'announcements',
      'tutor_invites'
    ];
BEGIN
    FOREACH tbl IN ARRAY tables LOOP
        IF EXISTS (SELECT FROM pg_tables WHERE schemaname = 'public' AND tablename = tbl) THEN
            EXECUTE format('ALTER TABLE public.%I REPLICA IDENTITY FULL;', tbl);
            BEGIN
                EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', tbl);
            EXCEPTION WHEN duplicate_object THEN
                NULL;
            END;
        END IF;
    END LOOP;
END $$;








