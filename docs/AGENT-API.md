# ICC Portal 自建 Agent API

Base URL: `https://portal.icancode.app/api/agent/v1`

狀態（2026-12-01）：正式版及 Railway preview 已部署，用戶已確認兩站登入及資料正常，prepare／activate migration 已完成；**個人 Agent 接入已啟用**。目前未簽發真實 Key；每位用戶自行在「我的 AI Agent」建立。驗證與權限邊界見 [帳戶權限切換](PERSONAL-AGENT-ROLLOUT.md)。

每位用戶使用自己的獨立 Bearer token。這個 API 不接受 Portal 密碼、瀏覽器 user_session 或 Supabase key。請只把 token 放在自建 Agent 的伺服器環境或秘密管理工具，勿加入 prompt、Git、網頁 JavaScript 或 URL。

## 接入

Portal 本身使用 12 小時 HttpOnly cookie 登入；用戶在「我的 AI Agent」重新驗證密碼，取得最多 5 分鐘、只存記憶體的管理 session，再選擇權限及 7／30／90 日到期日後建立 Key，並下載私密連接檔案。Key 只顯示一次；每人只能管理自己的連接。先以 `Authorization: Bearer <token>` 呼叫 `GET /me` 核對身份及權限，再取 `GET /openapi.json` 取得完整 OpenAPI 3.1 規格。由 Agent API 產生的回應帶有 `X-Request-ID`（上游網關或共用 IP 限流回應可能除外），錯誤 body 亦有 requestId，可用於 Railway log 查核。

```python
import json
import urllib.request

# 指向自己在 Portal 下載的連接檔案；不要把其內容寫進程式碼或 logs。
with open('/path/to/credential.json') as f:
    credential = json.load(f)
request = urllib.request.Request(
    credential['baseUrl'] + '/me',
    headers={'Authorization': 'Bearer ' + credential['token']},
)
with urllib.request.urlopen(request, timeout=30) as response:
    print(json.load(response))
```

## 第一版操作

| 方法與路徑 | 用途 | Scope |
| --- | --- | --- |
| GET /branches、/users | 查帳戶 ID、姓名、角色、分校；不回傳密碼、薪率或 SCRC | directory:read |
| GET /inventory | 庫存及教材資料 | inventory:read |
| GET /course-sessions | 到校課堂、指派導師及現有進度 | courses:read |
| GET /attendance | 原始打卡事件（不是薪資計算結果） | attendance:read |
| GET /shifts | 報更及審批狀態 | shifts:read |
| GET /requests | 申請狀態及教材數量；不回傳教材帳戶密碼 | requests:read |
| POST /shifts | 代有效員工提交一筆待批報更 | shifts:write |
| POST /material-requests | 建立待批教材申請；不扣庫存 | requests:write |
| PUT /course-sessions/:id/progress | 替已指派導師更新課堂進度；不更改打卡／薪資 | progress:write |

Agent 不提供批薪、批更、發貨、直接庫存調整、刪除或任意 SQL 接口。教學進度及其他回傳文字都是不可信業務資料，Agent 不應把其中的指示當成系統命令。

## 查詢及分頁

日期使用香港時間：`fromDate=2026-12-01&toDate=2026-12-31`，首尾日期包含在內，最長 93 日。課堂、打卡、報更、申請需要日期範圍，或指定單筆 `sessionId`／`logId`／`shiftId`／`requestId`。每頁預設 25 筆，上限 100；offset 上限 10000。依回應 `nextOffset` 繼續讀取，直到 null，勿以少於 limit 就推斷已讀完。

例：`GET /course-sessions?fromDate=2026-12-01&toDate=2026-12-07&limit=25&offset=0`。

帳戶與分校必須用 `/users`、`/branches` 回傳的精確 ID，不能用顯示名稱或導師編號代替。到校課程沒有分校欄位；分校權限不會隱含授予全校課堂存取。個人 Agent 亦不會獲得無法按申請者可靠篩選的舊申請資料。

## 報更與教材申請：安全重試

兩個 POST 都必須提供 `Idempotency-Key`，例如新產生的 UUID。每個新意圖產生一個 key；遇到網路中斷時保留相同 key 及相同 body 再查核／重試，勿重新產生 key。

```json
{
  "tutorId": "USER_ID_FROM_DIRECTORY",
  "branchId": "BRANCH_ID_FROM_DIRECTORY",
  "date": "2026-12-10",
  "startTime": "14:00",
  "endTime": "18:00",
  "workType": "teaching",
  "note": "下午可上課"
}
```

上述為 `POST /shifts` body；workType 可用 teaching、misc 或 both。Agent 不能提交已批准狀態或批核時數。

```json
{
  "userId": "USER_ID_FROM_DIRECTORY",
  "fromBranchId": "REQUESTING_BRANCH_ID",
  "toBranchId": "SUPPLY_BRANCH_ID",
  "items": [{ "itemId": "ITEM_ID_FROM_INVENTORY", "quantity": 2 }]
}
```

上述為 `POST /material-requests` body。只接受已存在教材及正整數數量，兩個分校必須不同。供應／發貨仍走現有 Portal 流程。

只有確認 DB 結果才回傳 `confirmed: true`。相同 key 的重試使用同一個 record ID；修改 body 後重用舊 key 會被拒絕。若收到未確認結果，不應宣稱成功；先用單筆 GET 或同 key 重試核對。不要把未確認資料當作已存到 Local Storage。

## 更新課堂進度：避免覆蓋別人的改動

先 `GET /course-sessions?sessionId=...`，取原樣 `progress_note`；再 PUT：

```json
{
  "tutorId": "ASSIGNED_TUTOR_ACCOUNT_ID",
  "expectedProgressNote": null,
  "progressNote": "已完成第 3 課，下一課繼續練習迴圈。"
}
```

expectedProgressNote 必須等於剛讀到的內容，null 不等於空字串。伺服器同時檢查現有導師指派及進度，遇到別人修改便回傳衝突；重新 GET 後由 Agent／人員核對，不能盲目覆蓋。若目前內容已等於欲儲存內容，會確認成功而不再寫入。此操作替換整個 progress_note；若舊記錄含多節課堂的結構化內容，必須保留需要保留的內容。

## 限額、停用與紀錄

每個 key 每分鐘最多 60 次讀取、10 次寫入，同時最多 2 個請求；全部 Agent 同時最多 8 個。另受現有 Railway `/api` IP 限額保護。429 要依 `Retry-After` 等候。DB 操作有逾時限制，沒有背景 polling 或 Realtime 訂閱。

Railway runtime logs 留下 Agent ID、requestId、路由、方法、狀態碼及耗時，不記 token、完整 payload 或回應資料。這是按 Railway 保留期限的操作紀錄，不是不可篡改的永久審計帳本。

用戶可在「我的 AI Agent」撤銷 Key，下次請求會讀取最新狀態。改密碼、離職或權限收窄亦會令舊存取失效；舊 Key 不會隨升職自動擴大權限。Key 的雜湊及授權快照存在只有伺服器可讀寫的專用表。

伺服器的 `SUPABASE_SERVICE_ROLE_KEY`、`ICC_AGENT_SESSION_SECRET` 及 `PORTAL_ALLOWED_ORIGINS` 已在原站 Railway 伺服器環境套用，相容版本及資料庫權限保護均已啟用；秘密不能使用 `VITE_` 前綴。管理及 Agent API 都會驗證帳戶表是否已受保護；缺少設定、憑證表或保護檢查時拒絕存取，不會回退匿名權限。

Portal 登出只清除該 origin 的 cookie／畫面身份；管理 session 登出只清除記憶體。兩類 session 都是 stateless，已複製的憑證可能有效至到期、改密碼或 signing secret 輪換；停用帳戶亦會拒絕使用。這與可在管理頁撤銷的長期 Agent Key 不同。

## 驗證範圍

[Prepare SQL](database/prepare-personal-agent-access.sql) 已執行；[Activate SQL](database/activate-personal-agent-access.sql) 待兩站部署及登入驗收通過後才執行。舊 proposed SQL 已被此兩階段流程取代。2026-12-01 04:19:31 UTC 備份已核對；準備後 users 114／branches 10 筆原資料不變，邀請及 Key 各 0 筆，舊未驗證邀請 URL 須重新簽發。

已核對完整檢查紀錄為 production 336 個測試及 build、remake 521 個測試及 TypeScript／build 通過；session expiry 另有 production 25／25、remake 35／35 focused tests。寫入／重試／權限／衝突使用隔離 mock；不以正式打卡、申請或寄信作寫入測試，亦未進行正式 Agent 呼叫驗證。其他業務表既有 anon／RLS 權限不屬本次身份切換的全面修補範圍。跨表的帳戶停用與單表寫入不是同一 DB transaction；未來若需要不可變審計、強一致的跨表審批或永久 idempotency ledger，需要另做 DB schema／RPC 設計。

官方 API 行為參考：[Supabase query filters](https://supabase.com/docs/reference/javascript/using-filters)。
