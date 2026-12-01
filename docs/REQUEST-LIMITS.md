# Railway API 請求限制

這個 hotfix 在 Express 的 `/api` middleware 加入短暫限流，先檢查額度，再解析 JSON 及執行 route。**它不會攔截瀏覽器直接送往 Supabase 的 REST／Realtime 請求，也不是登入或權限控制。** 舊 portal 的 GET 洪峰仍要靠讀取合併、取消重複 stocks 查詢及停用 Realtime／背景重連輪詢處理。

| 類別 | 暫定額度（每個來源） | 超額處理 |
| --- | --- | --- |
| `/api` GET、HEAD | 共用 120 次／60 秒 | HTTP 429，等候 60 秒 |
| `/api` POST、PUT、PATCH、DELETE | 共用 30 次／60 秒，與讀取額度分開 | HTTP 429，等候 60 秒 |
| OPTIONS、靜態圖片／JS／CSS／網頁 | 不計入這個 limiter | 維持原有處理 |

429 回應包含 JSON `code: API_RATE_LIMITED`、`retryAfterSeconds`、`Retry-After` 及 `Cache-Control: no-store`。等待中的請求只收到剩餘秒數，不延長封鎖時間；期滿恢復額度。這版沒有永久封 IP 或累進五分鐘封鎖，避免一名使用者的重試令整間分校長時間受阻。按來源及方法類別計算的固定窗口並非完整的全站容量上限。

## IP 的信任邊界

預設只用 socket remote address，完全忽略 `req.ip`、`X-Forwarded-For`、`Forwarded` 及 `CF-Connecting-IP`。**在 Railway 上未啟用 edge 信任時，這是 proxy 共用額度，不能聲稱已按真正使用者 IP 限流；啟動時會有提示。**

要使用 Railway public HTTP edge 提供的 `X-Real-IP`，部署者必須先確認以下邊界，再設定 `API_RATE_LIMIT_TRUST_RAILWAY_EDGE=true`：

- HTTP listener 由 Railway public HTTP edge 提供對外服務，沒有繞過 edge 的 TCP proxy。
- 同一 Railway project/environment 裡能直連此 listener 的服務全部受信任；不要把不受信任服務放進同一邊界。
- 程式亦要求 `RAILWAY_SERVICE_ID`、`RAILWAY_ENVIRONMENT_ID` 存在；若有 `RAILWAY_TCP_PROXY_DOMAIN`，不採用 header 信任。

Railway 官方員工確認 public edge 會覆寫客戶端傳入的 `X-Real-IP`，但 private networking／TCP proxy 不經此清理，也沒有可供程式驗證的固定 proxy CIDR 或簽署 header。因此以上 opt-in 是部署者對入站架構的聲明，**不是程式能逐個請求證明來自 edge**。不要以 `100.64.0.0/10` 或 `trust proxy=true` 代替這個邊界。[官方說明](https://station.railway.com/questions/need-authoritative-client-ip-proxy-tru-090eac86)、[網絡規格](https://docs.railway.com/networking/public-networking/specs-and-limits)、[Express proxy 設定](https://expressjs.com/en/guide/behind-proxies/)

只接受一個合法 IP 的 `X-Real-IP`；重複 header、列表、附帶 port 或格式錯誤會退回 socket 共用額度，不能透過改 header 取得新額度。IPv4-mapped IPv6 與 IPv4 合併；其他 IPv6 同一 `/64` 共用額度，防止單靠更換 interface address 重置限制。這會把同一網絡的使用者合併，IPv4 NAT 亦然。經 Netlify／預覽站 gateway 轉發的請求可能共用 gateway 出口，不能視為終端用戶身份。

## 設定及運作限制

| 環境變數 | 預設 | 可接受值 |
| --- | --- | --- |
| `API_RATE_LIMIT_GET_PER_MINUTE` | `120` | 整數 1–100000 |
| `API_RATE_LIMIT_WRITE_PER_MINUTE` | `30` | 整數 1–100000 |
| `API_RATE_LIMIT_MAX_CLIENTS` | `10000` | 整數 1–50000 |
| `API_RATE_LIMIT_TRUST_RAILWAY_EDGE` | `false` | `true`／`false`；另須符合上述環境條件 |

不合法數字會以不包含原始值的設定錯誤停止啟動。額度只存在單一 Node process 記憶體；重啟會重置，多 replica 各自有額度。將來擴展 replica 時應使用外部共享 counter，不能宣稱此版有跨機一致性。來源記錄閒置 15 分鐘後回收，最多保存上述數量；容量滿時新來源暫收 429，不會逐出仍在等待的來源以重新給予額度。清理由請求觸發，不新增 background scheduler。

現有 API 包括讀取／儲存 reminder settings、即時觸發提醒、批次寄出更表與支薪報告。設定讀取通常是開頁時一次；設定儲存及寄信是人工動作，故暫定額度保留共享 NAT 餘量。但**一次寄信 POST 可以處理整批導師**，限制 POST 次數不等於限制寄件數或成本；這版亦沒有為舊 API 補上身份驗證。

兩個設定儲存 handler 已檢查非 2xx，遇到 429 顯示等待秒數並保留表單；網絡中斷會顯示結果未能確認，避免誤報成功。POST 不自動重試：如曾送出但回應遺失，可能已完成，不能據此再寄一批。

## 門檻證據與 GET 範圍

數值屬暫定保護值，**不是已測得的正常容量**。2026-12-01 09:20–10:45 香港時間，一次不輸出 IP 的 Supabase REST aggregate 顯示：

| 窗口 | GET／活躍 IP 分鐘 p50／p95／最大 | GET 總數／5xx |
| --- | --- | --- |
| 09:20–10:25，重啟前 | 14／261／273 | 4919／4919 |
| 10:25–10:35，重啟及 resize 期間 | 88／1362／1362 | 3039／2646 |
| 10:35–10:45，處置後但未確認正常 | 144／1301／1301 | 3237／54 |

最後窗口只有 14 個活躍 IP 分鐘樣本，另錄得 POST 2 次、PATCH 4 次；沒有足夠穩定工作時段、NAT 人數或匯入操作樣本，不能直接把上述分位數變成 Supabase 封鎖門檻。這些也不是 Railway `/api` 的流量。

Supabase 的每頁 `range` 與每分鐘請求限制不同。現有完整讀取 helper 用 1000 rows／頁；本階段不應為了限流便任意降低 Data API max rows，否則舊 helper 可能把不足 1000 rows 當成讀取完成而漏資料。一般互動清單可按需求每頁 50–100；需要完整資料的分頁工作可維持 500–1000／頁，配合明確欄位、範圍與有限併發，不能只截斷後當作完整資料。[Supabase 分頁說明](https://supabase.com/docs/reference/javascript/select)

## 可保護與不可保護的範圍

- Railway WAF／Edge Rules 只處理進入 Railway 的請求。Under Attack Mode 會拒絕未取得瀏覽器 clearance 的 API／non-browser 流量，可能影響 gateway 及外部整合，不適合盲目常駐啟用。[WAF](https://docs.railway.com/networking/waf)、[Edge Rules](https://docs.railway.com/networking/edge-rules)
- Supabase 官方 SQL pre-request 計數示例適用寫入，GET／HEAD 為 read-only，不能寫計數；亦不涵蓋 Realtime。現在不應把額外 SQL 計數寫入加到已受壓的資料庫，並宣稱 GET 已受保護。[Data API 保護](https://supabase.com/docs/guides/api/securing-your-api)
- Supabase DB network restrictions 不套用 PostgREST HTTPS。[Network Restrictions](https://supabase.com/docs/guides/platform/network-restrictions)
- 如日後要對 Supabase REST GET 做可靠服務端 429，需建立帶身份／授權的共同入口及共享限流，並阻止繞過入口直連原 API；只改 SDK URL 或在 Railway 放一個公開 proxy 並不足夠。這不屬本次窄 hotfix。

驗證使用純 limiter 與本機 Express 假 route，不匯入 `server.ts`、不啟動寄信排程、不呼叫正式 Supabase 或寄信服務。未由這份程式修改遠端變數、WAF、DB 或部署設定。
