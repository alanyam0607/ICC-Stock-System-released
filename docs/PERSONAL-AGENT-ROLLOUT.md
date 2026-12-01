# 個人 AI Agent 接入：實作與待啟用事項

狀態：程式已備妥，未部署、未建立正式 token、未更改 Supabase／Railway。

## 使用者流程

登入 Portal →「我的 AI Agent」→ 重新驗證目前帳戶密碼 → 選擇 Agent 名稱、權限、到期日 → 只顯示一次個人 Key → 交給自己的 Agent。使用者可隨時撤銷自己的 Key。每個 Agent 依擁有人的已核實權限辦事，沒有共用全校管理 Key。

- 預設只讀；可在自己現有能力內選擇進度、報更、待批申請等寫入權。
- Key 以雜湊儲存，明文只在建立成功時回傳一次；前端只保存在元件記憶體。
- 到期、撤銷、離職、改密碼會拒絕後續存取；改職級／分校會重新核對，舊 Key 不會因升職自動擴權。
- 每個模組分別授權：導師只查自己的跨分校出勤／報更；庫存屬自己分校；HQ Admin 的課堂亦只屬自己的指派；只有 Master 有全局課堂管理範圍。
- API 只提供已實作的查詢及三類寫入，沒有扣庫存、批薪、批更、發貨或任意 SQL。

## 正式啟用的阻擋原因（2026-12-01 只讀 metadata 實查）

`public.users`：RLS 關閉，anon 具有 SELECT、UPDATE、INSERT 權限。這是現有 Portal 的身份來源；只新增私人 Agent Key 表不能使它成為可信權限依據。

現有登入是在瀏覽器讀取 users.password 後驗證；App/UserManagement/TutorRegister 亦直接讀寫 users。直接撤銷 users 權限會影響登入、改密碼、帳戶管理、註冊及個人資料更新。因此不可把鎖權限與登入遷移分開倉促上線。

## 必要的下一步

1. 準備並驗證伺服器登入／session、個人資料更新、密碼變更、管理員帳戶／分校管理及受限邀請註冊；保留現有業務流程。
2. 同一個切換方案中撤銷匿名／不受控 users 存取及 branches 寫入，讓瀏覽器只獲安全帳戶資料；核對相關邀請表的信任邊界。審查可更新 views、SECURITY DEFINER RPC 及已有伺服器端點，避免繞過新權限；處理舊客戶端已取得的帳戶憑證與 session。
3. 執行 [待核准 SQL](database/proposed-agent-access.sql)：建立 RLS 保護的 agent_access_keys 及 service-role-only 身份保護檢查。SQL 有 preflight，現時帳戶權限未修正時會拒絕執行。
4. Railway 加入伺服器專用 SUPABASE_SERVICE_ROLE_KEY 及 ICC_AGENT_SESSION_SECRET（32 隨機 bytes 的 canonical base64url），不要使用 VITE_ 前綴。
5. 部署並用隔離帳戶驗證跨用戶拒絕、撤銷／改密碼失效，再開放給一般使用者。

## 已加入的防呆

即使提前配置伺服器環境，管理及 Agent API 每次驗證前都要通過 agent_identity_is_protected RPC；缺少 RPC、資料庫失聯、users／憑證表仍公開存取或 branches 可由客戶端寫入，都返回錯誤並阻止使用。這項檢查涵蓋直接及繼承的表／欄位權限，不代替上述其他存取路徑審查。沒有匿名 client fallback，也不會從 localStorage 接受角色或 Agent 權限。

## 驗證與限制

測試使用 mock，沒有向正式資料建立課堂進度、報更、申請或 Key。型別檢查的既有 22 項診斷仍獨立保留。短效管理 session 的登出是清除前端記憶體；已複製的 session 最長 5 分鐘到期，改密碼／輪換 signing secret 會立即令它失效。寫入確認、固定 ID 去重與進度 CAS 不等於完整的跨表交易；管理紀錄保留在 Railway logs，非不可篡改永久帳本。

停用／回復時移除新功能配置或回復程式版本即可，保留私人憑證表與帳戶保護，不為回復功能而重新公開 users。
