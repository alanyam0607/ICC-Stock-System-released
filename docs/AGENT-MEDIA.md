# Agent 單據與課堂圖片

本文件描述新接口合約，不代表已部署或已進行真實上傳。以持有人的 `GET /me` 及 `GET /openapi.json` 即時結果為準。原站與平行站使用相同權限，平行站不會取得額外資料範圍。

## 先確認公開分享

每次上傳前，Agent 必須向持有人展示圖片、用途及對應報銷或課堂，取得明確同意。圖片會交給公開第三方 **ImgBB** 儲存，持有圖片 URL 的人可查看。課堂附相亦會出現在公開課程連結。請確認相中人士的分享同意，先遮蓋單據上不需要的身份證、銀行、聯絡資料及其他敏感內容。

伺服器重編碼並移除 EXIF，不會代為遮蓋圖片文字或人像。撤銷 Agent Key、移除 Portal 紀錄或改變分享設定，不代表 ImgBB 的原圖或他人副本已刪除。不要把公開圖床當成私人文件儲存。

## 上傳一張圖片

| 方法與路徑 | 所需權限及對象 |
| --- | --- |
| `POST /me/expenses/receipt-upload` | 個人 Key 的 `expenses:write`，本人及所屬分校報銷 |
| `POST /course-sessions/{id}/photo-upload?tutorId=USER_ID` | 個人 Key 的 `progress:write`，精確課堂及當前獲派帳戶，仍受原有授權範圍限制 |

請求 body 是原始圖片 bytes。`Content-Type` 只接受 `image/jpeg`、`image/png` 或 `image/webp`，每張最多 **5 MiB（5242880 bytes）**、**2500 萬像素**。只接受靜態圖片，不接受 multipart、JSON base64、PDF、GIF 或動畫。

每次請求帶以下標頭。不要把密鑰放入網址、對話或日誌，不跟隨轉址。

```http
Authorization: Bearer <AGENT_TOKEN_FROM_SECRET_STORE>
Content-Type: image/jpeg
Idempotency-Key: <16_TO_128_ALPHANUMERIC_UNDERSCORE_OR_HYPHEN>
X-Confirm-ImgBB: public
```

只有取得持有人同意後才送出 `X-Confirm-ImgBB: public`。這個標頭記錄 Agent 的確認，不會代替取得同意的步驟。

首次成功回應為 HTTP 201，命中近期暫存則為 HTTP 200。回應包含 `requestId`、`uploaded: true`、`url`、`submitted: false` 及 `replayed`。這只確認圖片上傳，尚未提交報銷、儲存進度、把照片加到課堂或簽到。立即保存回傳 URL，供下一步使用。

上傳結果只在同一伺服器 instance 暫存最多 **10 分鐘**，屬盡力而為的 replay cache，不是持久防重。換 instance、重啟、過期或暫存失效後，同一請求可能再次上傳。**不要自動重試上傳**。逾時或結果不明時保留 requestId、原 key 及檔案，先核對並請持有人決定。不要改用新 key 嘗試避過不明結果。

## 另外提交報銷

取得 URL 後按原有表單內容呼叫 `POST /me/expenses`，把 URL 放入 `receiptUrl`。報銷提交使用另一個新的 `Idempotency-Key`，不要沿用上傳的 key。申請仍是本人所屬分校的待批報銷，實體單據須交正本。

提交失敗時保留並重用已上傳的 URL，先核對是否已建立報銷，不要為同一張單據再次上傳。只有正式提交回應確認完成，才向持有人表示已提交報銷。

## 報銷確認後交回 PDF 實檔

報銷成功或 replay 回應會包含 `pdf`。Agent 立即以同一條個人 Key、`expenses:write` 及原報銷提交 `Idempotency-Key` 領取二進位 PDF，再私下交回實際檔案。圖片上傳 key 不能用於領取 PDF。下載失敗只重試 GET，不重新提交報銷或重傳圖片。

正式表格沿用 Portal 匯出格式。實體單需列印交收表及交回正本。`X-Receipt-Image: unavailable` 時另附回原單據副本並提醒用戶，不能宣稱已嵌入。保留 API baseUrl prefix、檔名及完整處理步驟見 [報銷 PDF 流程](AGENT-EXPENSE-PDF.md)。

## 另外追加課堂照片

先讀取課堂的最新 `progress_note`，再 `PUT /course-sessions/{id}/progress`。附相只限個人 Key，不另需 Idempotency-Key，使用既有條件更新核對最新進度、照片及導師指派。

```json
{
  "tutorId": "ASSIGNED_TUTOR_ACCOUNT_ID",
  "expectedProgressNote": null,
  "progressNote": null,
  "appendPhotos": ["https://i.ibb.co/EXAMPLE/lesson.jpg"],
  "confirmPublicSharing": true
}
```

以上連結只是格式示例。`appendPhotos` 接受 1–8 個有效 ImgBB 原圖 URL，伺服器保留全部既有照片並去除重複追加。`confirmPublicSharing: true` 必須在持有人確認照片可經公開課程連結查看後才提交。原進度為 null 時，純附相可以保持 `progressNote: null`，不能把已有文字改成 null。

如果原進度使用 `multi_session_v1`，必須保留完整原結構、metadata 及已有照片，只改需要的 note 文字。附相時另帶 **由 0 開始**的 `sectionIndex`，指定現有節次。一般文字進度不接受 `sectionIndex`。照片追加到指定節次及全局照片清單，不重建或清空其他節次。單純改文字仍可省略附相欄位。

成功回傳 `confirmed: true`、最終 `progressNote`、全局照片清單的不重複張數 `photoCount` 及 `replayed`。此操作不會自動簽到。409 表示需要重新讀取並核對，不可盲目覆蓋。正式提交失敗時保留已上傳 URL，核對後再使用同一 URL。

安全更新會限制 JSON 請求及合併後內容最多 64 KiB、最終進度最多 20000 字元、條件更新 query 最多 16 KiB。舊紀錄含大型內嵌照片時，可能回傳 413 `PROGRESS_CAS_TOO_LARGE`，請保留原證據並回 Portal 核對。不要刪除照片或截短歷史內容來繞過限制。
