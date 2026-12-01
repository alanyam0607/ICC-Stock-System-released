# 個人 AI Agent 接入：身份切換紀錄

更新：2026-12-01。**正式版及 preview 已部署；用戶已確認兩站登入及資料載入正常，權限切換已完成，個人 Agent 接入已啟用。**

## 已完成與待完成

| 項目 | 狀態 |
| --- | --- |
| 備份 | 2026-12-01 04:19:31 UTC 的備份已核對；不在文件記錄帳戶資料或憑證 |
| Prepare migration | 已執行 [prepare-personal-agent-access.sql](database/prepare-personal-agent-access.sql)，加入私人邀請／Agent Key 表及受限註冊功能 |
| 資料保留 | 準備後 users 114 筆、branches 10 筆，原資料不變；tutor_invites 0 筆、agent_access_keys 0 筆；未簽發正式 Key |
| Railway 設定 | 3 個伺服器變數已套用：`SUPABASE_SERVICE_ROLE_KEY`、`ICC_AGENT_SESSION_SECRET`、`PORTAL_ALLOWED_ORIGINS`；只存在原站伺服器環境 |
| 兩個網頁 | 原 Portal 及 Railway preview 均已部署 cookie 登入、帳戶接口及個人 Agent UI；未登入拒絕／來源限制及分校讀取驗證通過，用戶已確認成功登入及資料正常 |
| Activate migration | [activate-personal-agent-access.sql](database/activate-personal-agent-access.sql) **已成功執行**；用戶先確認兩站登入及資料正常，再完成逐列比對與權限切換 |

舊 [proposed-agent-access.sql](database/proposed-agent-access.sql) 已被上述 **prepare → 相容部署與驗收 → activate** 流程取代，不再作本輪執行腳本。其後 activate 已收緊 users／branches 的原有存取權限。

## 現有流程如何保留

- Portal 改用伺服器核實密碼及 12 小時 HttpOnly cookie；前端刪除舊 `user_session`，不再下載／保存密碼或以 localStorage 角色登入。
- 預設密碼帳戶先完成改密碼才載入業務頁面；Terminal 按伺服器規則豁免。修改個人資料、管理員帳戶／分校操作走受保護接口。
- 公開註冊必須使用伺服器已確認的邀請；舊本機／未經驗證的邀請 URL 須重新簽發。完成註冊後返回正常登入，不自動接受新帳戶為已登入身份。
- Preview 保留靜態 host；以同源、限定路徑代理轉交原 Portal，正確轉發 Cookie、實際 Origin 及 Set-Cookie。沒有第二份 Express 提醒排程。
- 「我的 AI Agent」再次驗證帳戶密碼，取得最多 5 分鐘的記憶體管理 session；可建立、查看及撤銷自己的 Key。預設只讀，可依本人既有權限選擇寫入，期限為 7／30／90 日。

Portal 與 Agent 管理 session 都是無伺服器 session 撤銷名單的簽名憑證。Portal 登出清除瀏覽器 cookie／記憶體；管理頁離開或登出清除記憶體。**已被複製的憑證可能繼續有效，直至到期、改密碼或輪換 signing secret**；停用帳戶亦會拒絕使用。兩個 origin 的 cookie 分開保存，登出其中一站不等同登出另一站。Agent Key 本身可撤銷，每次請求重新核實其狀態及擁有人權限。

## 啟用次序

1. 部署原 Portal 相容後端／前端，以及 preview 相容前端／限定代理；公開前端設定不得含伺服器秘密。
2. 驗證兩站登入、重新整理還原 session、登出、預設密碼限制及保護資料讀取；測試寫入只用隔離假資料，不以正式打卡／扣庫存／寄信驗證。
3. 執行 activate：保留身份資料副本並核對逐筆內容，只收緊 users、branches、邀請及 Key 的存取邊界。失敗應回滾該交易，不能以恢復全庫覆蓋期間新增業務紀錄。
4. 核對保護檢查成功、匿名 users 及 branches 寫入被拒絕、兩站仍能正常登入，再開放個人 Agent。正式 token 建立須由用戶本人操作。

管理及 Agent API 每次驗證前必須通過 `agent_identity_is_protected`；缺少檢查、資料庫失聯或身份表仍可由匿名客戶端改動時拒絕使用。沒有匿名 client fallback，也不接受 localStorage 身份。

## 驗證與邊界

已核對的完整檢查紀錄為 production **336 個測試及 build 通過**、remake **521 個測試、TypeScript 及 build 通過**；session expiry 另有 production 25／25、remake 35／35 focused tests。部署前若產物再變更須重跑對應檢查；兩站登入由用戶驗收；沒有簽發真實 Agent Key 或執行正式 Agent 業務寫入，mock 通過不代表這些寫入已在正式資料測試。

本輪保護身份／邀請／Key 與帳戶相關接口；**其他業務表的既有 anon／RLS 狀態未在這次完成全面遷移**。API 只提供已實作查詢及進度、待批報更、待批物料申請三類寫入；不提供批薪、批更、發貨、庫存調整或任意 SQL。固定 ID、確認讀回及 CAS 不等於跨表 transaction；Railway logs 亦不是不可篡改永久帳本。

啟用後回復程式時只選仍相容伺服器登入的版本；保留私人憑證表及身份保護，不重新公開 users，也不回復整個資料庫。

## 本輪已部署版本

- 原 Portal：PR #4，main `5d6f9121dab967af8abb573aa0a5593ed8e4a13b`；Railway `01bf8031-edda-4af4-9e37-6c8d894580d3` SUCCESS。
- Preview：產物 `3e58703f5359031b1c7f38adbc9938264c221f73`；Railway `90b1f132-b7c3-4eeb-9f9e-367b55c56d87` SUCCESS。
- 兩站無 cookie 的 session/users 均 401；公開分校 200／10 筆；正確來源空登入 401，錯來源 403。Preview 首頁及主 JS 與已驗證產物逐 byte 相符。原站由 Railway 環境重建，hash 與本機不同；以部署 commit、新登入程式及 API 行為核對，未宣稱逐 byte 相符。
- 線上測試沒有登入真實帳戶、簽發 Key 或寫業務紀錄。用戶已確認兩站登入及重新整理後資料正常，隨後執行 activate。

## 啟用後驗證

`activate_personal_agent_access` 成功。114 個帳戶、10 間分校與私有 snapshot 逐列完全相同；identity guard = true；匿名 users 讀寫及 branches 寫入均被撤銷，備份 schema 不可由 anon 存取。兩站 Agent management／business API 從未啟用 503 轉為正確的未驗證 401；公開分校讀取仍 200。直接匿名 users REST 查詢回傳 401。Agent Key 仍為 0 筆，由各用戶自行建立。

舊已開啟頁面須重新整理並以原帳戶登入；伺服器核實身份會取代原 localStorage 登入。此次未修改或重建打卡、薪酬、庫存及其他業務資料。
