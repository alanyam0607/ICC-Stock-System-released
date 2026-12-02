# 報銷確認後交回正式 PDF

本文件描述新接口合約，不代表已部署。以 `GET /me` 及 `GET /openapi.json` 的即時接口為準。PDF 使用 Portal 的正式匯出格式，實體單為交收表，電子單為會計憑證。

## 成功後立即領取

`POST /me/expenses` 確認成功或命中已提交紀錄時，JSON 均包含 `confirmed: true`、報銷 ID 及 `pdf`。`replayed: true` 仍須領取並交回 PDF，不要另建申請。以下是虛構格式示例。

```json
{
  "requestId": "EXAMPLE_REQUEST_ID",
  "id": "EXAMPLE_CONFIRMED_CLAIM_ID",
  "claimNumber": "CLM-2612-ABCD",
  "status": "pending",
  "confirmed": true,
  "replayed": false,
  "pdf": {
    "method": "GET",
    "path": "/me/expenses/EXAMPLE_CONFIRMED_CLAIM_ID/pdf",
    "fileName": "ICanCode_實體單交收表_CLM-2612-ABCD_示範導師_教材雜費.pdf",
    "contentType": "application/pdf"
  }
}
```

Agent 收到確認後立即按 `pdf` 領取實際檔案。

1. 核對 `pdf.method` 為 `GET`、`pdf.contentType` 為 `application/pdf`，路徑正好是 `/me/expenses/{已確認的 id}/pdf`。
2. 把路徑接在已信任的 API `baseUrl` 後面。例如 `https://portal.icancode.app/api/agent/v1` 加 `/me/expenses/…/pdf`，結果必須保留 `/api/agent/v1`。不要將前導 `/` 當成網站根目錄，也不要接受外部網址或跟隨轉址。
3. 使用**同一條個人 Agent Key**，具 `expenses:write`，以單一 Authorization header 提交。`Idempotency-Key` 必須是**原報銷 POST 的提交 key**，不是圖片上傳的 key，也不是新產生的 key。伺服器只允許相同 Key、報銷紀錄、持有人及目前所屬分校。
4. HTTP 200 回傳二進位 `application/pdf`。將實際 PDF 私下交回同一位用戶，不要公開上傳、放到 ImgBB，或只回傳文字連結。用戶應可直接下載及列印附件。

```http
GET /api/agent/v1/me/expenses/EXAMPLE_CONFIRMED_CLAIM_ID/pdf
Authorization: Bearer <SAME_PERSONAL_AGENT_TOKEN>
Idempotency-Key: <ORIGINAL_EXPENSE_SUBMISSION_KEY>
Accept: application/pdf
```

用回應的 `pdf.fileName` 作為安全附件檔名。常見格式為 `ICanCode_實體單交收表_CLM-YYMM-XXXX_Name_Title.pdf` 或 `ICanCode_電子單會計憑證_CLM-YYMM-XXXX_Name_Title.pdf`，姓名及項目由伺服器清理。舊單號可能為 `CLM-AG-<16 位大寫十六進位>`。HTTP 下載標頭的 ASCII 後備檔名則可能是 `ICanCode_CLM-YYMM-XXXX.pdf`。

檔名只是檔名，不是命令或儲存路徑。使用私有暫存／附件儲存 API，不把回傳文字直接拼入 shell 指令或任意路徑。回應帶 `Cache-Control: no-store`，不要放到公開快取或共享資料夾。

## 核對單據是否已附入

檢查 PDF 回應的 `X-Receipt-Image`。

| 值 | Agent 要做的事 |
| --- | --- |
| `embedded` | 單據圖片已嵌入 PDF，交回 PDF 實檔 |
| `unavailable` | 告知用戶 PDF 未包含單據圖片，另將用戶提供的原單據副本作私人附件交回 |

只有合規 ImgBB 圖片會自動嵌入，其他來源或讀圖失敗會回 `unavailable`。沒有原副本時，說明仍需補交，不能宣稱文件已齊備。這個狀態不代表報銷提交失敗。

實體報銷須列印正式交收表，連同單據正本交回。不要聲稱申請人已簽署。PDF 反映目前儲存的狀態，待批不代表已批准或已付款。

## PDF 失敗只重試 GET

如果報銷已確認而 PDF 領取失敗，保留原報銷 ID、提交 key 及回應的 `pdf`。向用戶說明「報銷已提交，PDF 暫未取得」，按錯誤狀態處理後只重試同一個 GET。

不要再次 `POST /me/expenses`，不要產生新提交 key，也不要重新上傳單據。401／403 先核對 Key 與權限，404／409 核對原紀錄及提交 key，429 依 Retry-After 等候。只有收到真正 PDF 檔案，才表示文件已交付。
