// lib/portalMcpGateway.ts
var PORTAL_MCP_PATH = "/api/agent/v1/mcp";
var PORTAL_MCP_BODY_LIMIT = 7 * 1024 * 1024;
var PORTAL_MCP_RESPONSE_LIMIT = 12 * 1024 * 1024;
var PORTAL_MCP_TIMEOUT_MS = 65e3;
var PORTAL_MCP_REQUEST_HEADERS = [
  "authorization",
  "origin",
  "accept",
  "content-type",
  "content-encoding",
  "mcp-protocol-version",
  "mcp-method",
  "mcp-name",
  "idempotency-key",
  "x-confirm-imgbb"
];
var MCP_UPSTREAM = "https://portal.icancode.app";
var MCP_ORIGINS = /* @__PURE__ */ new Set([
  MCP_UPSTREAM,
  "https://icc-stock-system-production.up.railway.app",
  "https://portal-icancode-preview.up.railway.app"
]);
var MCP_VERSIONS = /* @__PURE__ */ new Set(["2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"]);
var mcpJsonType = (value) => /^application\/json(?:\s*;|$)/i.test(value ?? "");
function portalMcpProblem(url, input) {
  if (url.pathname !== PORTAL_MCP_PATH || url.search || url.hash) return { status: 400, code: "MCP_QUERY_INVALID" };
  const origin = input.get("origin");
  if (origin !== null && !MCP_ORIGINS.has(origin)) return { status: 403, code: "MCP_ORIGIN_DENIED" };
  const auth = input.get("authorization") ?? "";
  if (auth.length > 2048 || !/^Bearer [A-Za-z0-9._~-]+$/i.test(auth)) return { status: 401, code: "AGENT_UNAUTHORIZED" };
  if (input.has("idempotency-key") || input.has("x-confirm-imgbb")) return { status: 400, code: "INVALID_MCP_HEADERS" };
  if (!mcpJsonType(input.get("content-type")) || input.has("content-encoding")) return { status: 415, code: "MCP_JSON_REQUIRED" };
  const version = input.get("mcp-protocol-version");
  if (version !== null && !MCP_VERSIONS.has(version)) return { status: 400, code: "MCP_VERSION_UNSUPPORTED" };
  for (const name of PORTAL_MCP_REQUEST_HEADERS) {
    const value = input.get(name);
    if (value !== null && (value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value)))
      return { status: 400, code: "MCP_HEADERS_INVALID" };
  }
  return null;
}
function outputHeaders() {
  return new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store, max-age=0",
    "CDN-Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
}
function portalMcpError(status, code) {
  const headers2 = outputHeaders();
  if (status === 405) headers2.set("Allow", "POST");
  if (status === 401) headers2.set("WWW-Authenticate", "Bearer");
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: {
    code: status >= 500 ? -32603 : -32600,
    message: status >= 500 ? "MCP result unavailable. Reconcile any write before retrying." : "MCP request not accepted.",
    data: { code }
  } }), { status, headers: headers2 });
}
async function mcpAwait(work, signal) {
  if (signal.aborted) {
    void work.catch(() => {
    });
    throw Error("aborted");
  }
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(Error("aborted"));
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([work, cancelled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
async function mcpReadText(input, limit, signal) {
  const declared = input.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
    void input.body?.cancel().catch(() => {
    });
    throw Error("size");
  }
  const reader = input.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, text = "";
  try {
    for (; ; ) {
      const next = await mcpAwait(reader.read(), signal);
      if (next.done) break;
      size += next.value.byteLength;
      if (size > limit) throw Error("size");
      text += decoder.decode(next.value, { stream: true });
    }
    return text + decoder.decode();
  } catch (error2) {
    void reader.cancel().catch(() => {
    });
    throw error2;
  } finally {
    reader.releaseLock();
  }
}
import { previewTools, mcpReceipt } from "./preview-tools.mjs";

async function handlePortalMcpRequest(request, options = {}, internalRead = false) {
  if (request.method !== "POST") return portalMcpError(405, "MCP_POST_REQUIRED");
  const problem = portalMcpProblem(new URL(request.url), request.headers);
  if (problem) return portalMcpError(problem.status, problem.code);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(options.timeoutMs ?? PORTAL_MCP_TIMEOUT_MS, PORTAL_MCP_TIMEOUT_MS));
  const abort = () => controller.abort();
  request.signal.addEventListener("abort", abort, { once: true });
  if (request.signal.aborted) controller.abort();
  let sent = false;
  try {
    const body = await mcpReadText(request, PORTAL_MCP_BODY_LIMIT, controller.signal);
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      return portalMcpError(400, "MCP_JSON_INVALID");
    }
    if (controller.signal.aborted) throw Error("aborted");
    if (!internalRead) {
      const result = await previewTools(message, Buffer.byteLength(body), request, controller.signal,
        read => handlePortalMcpRequest(read, options, true));
      if (result) return result;
    }
    const outgoing = new Headers({ Accept: "application/json, text/event-stream", "Content-Type": "application/json" });
    for (const name of PORTAL_MCP_REQUEST_HEADERS) {
      if (["content-encoding", "idempotency-key", "x-confirm-imgbb"].includes(name)) continue;
      const value = request.headers.get(name);
      if (value !== null) outgoing.set(name, value);
    }
    sent = true;
    const pending = (options.fetcher ?? fetch).call(globalThis, MCP_UPSTREAM + PORTAL_MCP_PATH, {
      method: "POST",
      headers: outgoing,
      body,
      signal: controller.signal,
      redirect: "manual",
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer"
    });
    void pending.then((value) => {
      if (controller.signal.aborted) void value.body?.cancel().catch(() => {
      });
    }, () => {
    });
    const upstream = await mcpAwait(pending, controller.signal);
    if (upstream.status >= 300 && upstream.status < 400) {
      void upstream.body?.cancel().catch(() => {
      });
      return portalMcpError(502, "MCP_REDIRECT_REJECTED");
    }
    if (upstream.status !== 202 && !mcpJsonType(upstream.headers.get("content-type"))) {
      void upstream.body?.cancel().catch(() => {
      });
      return portalMcpError(502, "MCP_RESPONSE_INVALID");
    }
    const text = await mcpReadText(upstream, PORTAL_MCP_RESPONSE_LIMIT, controller.signal);
    const output = outputHeaders();
    for (const name of ["retry-after", "www-authenticate", "x-request-id", "mcp-protocol-version", "mcp-method", "mcp-name"]) {
      const value = upstream.headers.get(name);
      if (value !== null && value.length <= 2048 && !/[\u0000-\u001f\u007f]/.test(value)) output.set(name, value);
    }
    if (upstream.status === 202) {
      if (text !== "") return portalMcpError(502, "MCP_RESPONSE_INVALID");
      output.delete("Content-Type");
      return new Response(null, { status: 202, headers: output });
    }
    let receipt;
    try {
      receipt = mcpReceipt(message, JSON.parse(text));
    } catch {
      return portalMcpError(502, "MCP_RESPONSE_INVALID");
    }
    return new Response(receipt ?? text, { status: upstream.status, headers: output });
  } catch (error2) {
    return portalMcpError(
      controller.signal.aborted ? 504 : !sent && error2 instanceof Error && error2.message === "size" ? 413 : sent ? 502 : 400,
      controller.signal.aborted ? "MCP_GATEWAY_TIMEOUT" : !sent ? "MCP_BODY_INVALID" : "MCP_GATEWAY_UNAVAILABLE"
    );
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", abort);
  }
}

async function sendHostMcpError(response, status, code) {
  if (response.destroyed || response.writableEnded) return;
  const result = portalMcpError(status, code);
  response.writeHead(status, { ...Object.fromEntries(result.headers), Connection: "close" });
  response.end(await result.text());
}
function createHostMcpGate() {
  let active = 0;
  const counts = new Map();
  return (authorization) => {
    const key = authorization.replace(/^Bearer /i, "");
    const count = counts.get(key) || 0;
    if (active >= 8 || count >= 2) return null;
    active++; counts.set(key, count + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true; active--;
      const remaining = (counts.get(key) || 1) - 1;
      if (remaining) counts.set(key, remaining); else counts.delete(key);
    };
  };
}

// scripts/railway-preview-server.mjs
import http from "node:http";
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// lib/legacyApiGateway.ts
var LEGACY_ORIGIN = "https://portal.icancode.app";
var SETTINGS_PATH = "/api/auto-reminder-settings";
var ROUTES = /* @__PURE__ */ new Map([
  [SETTINGS_PATH, ["GET", "POST"]],
  ["/api/trigger-auto-reminder-now", ["POST"]],
  ["/api/send-schedule-emails", ["POST"]],
  ["/api/send-school-payroll-emails", ["POST"]]
]);
var MAX_JSON_BYTES = 5 * 1024 * 1024;
var POST_UNKNOWN = "\u539F\u6709\u670D\u52D9\u672A\u80FD\u78BA\u8A8D\u9019\u6B21\u64CD\u4F5C\u7684\u7D50\u679C\uFF1B\u8A2D\u5B9A\u6216\u90F5\u4EF6\u53EF\u80FD\u5DF2\u8655\u7406\u3002\u8ACB\u5148\u5230\u539F\u7CFB\u7D71\u6838\u5C0D\uFF0C\u52FF\u76F4\u63A5\u91CD\u8907\u63D0\u4EA4\u3002";
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function json(body, status = 200, headers2 = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store, max-age=0",
      "Netlify-CDN-Cache-Control": "no-store",
      "CDN-Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers2
    }
  });
}
function failure(status, code, error2, outcomeUnknown = false, headers2) {
  return json({ error: error2, code, outcomeUnknown }, status, headers2);
}
async function readJson(message) {
  if (!/^application\/json(?:\s*;|$)/i.test(message.headers.get("content-type") || "")) throw new Error("JSON required");
  const declaredLength = Number(message.headers.get("content-length") || 0);
  if (declaredLength > MAX_JSON_BYTES) throw new Error("Body too large");
  const reader = message.body?.getReader();
  if (!reader) throw new Error("Missing JSON");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_JSON_BYTES) throw new Error("Body too large");
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text);
  } catch (error2) {
    void reader.cancel().catch(() => {
    });
    throw error2;
  } finally {
    reader.releaseLock();
  }
}
function publicSchedule(value) {
  if (!isRecord(value) || typeof value.enabled !== "boolean") throw new Error("Invalid schedule");
  const day = String(value.day ?? "");
  const time = value.time;
  if (!/^\d{1,2}$/.test(day) || typeof time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error("Invalid schedule");
  if (value.lastSentDate !== void 0 && (typeof value.lastSentDate !== "string" || !/^(?:\d{4}-\d{2}-\d{2})?$/.test(value.lastSentDate))) throw new Error("Invalid date");
  return {
    enabled: value.enabled,
    day,
    time,
    ...value.lastSentDate === void 0 ? {} : { lastSentDate: value.lastSentDate }
  };
}
function sanitizeLegacyReminderSettings(value) {
  if (!isRecord(value)) throw new Error("Invalid settings");
  return {
    hasResendApiKey: value.hasResendApiKey === true || typeof value.resendApiKey === "string" && value.resendApiKey.trim().length > 0,
    autoShiftReminder: publicSchedule(value.autoShiftReminder),
    autoSchoolPayrollReminder: publicSchedule(value.autoSchoolPayrollReminder)
  };
}
function sanitizeSendResult(value) {
  if (!isRecord(value) || value.success !== true || value.error) throw new Error("Unconfirmed send");
  if (!Number.isSafeInteger(value.sentCount) || Number(value.sentCount) < 0 || !Number.isSafeInteger(value.failedCount) || Number(value.failedCount) < 0) throw new Error("Invalid counts");
  let details;
  if (value.details !== void 0) {
    if (!Array.isArray(value.details)) throw new Error("Invalid results");
    details = value.details.map((detail) => {
      if (!isRecord(detail) || typeof detail.success !== "boolean" || typeof detail.tutorName !== "string" || typeof detail.email !== "string") throw new Error("Invalid recipient");
      return {
        tutorName: detail.tutorName,
        email: detail.email,
        success: detail.success,
        // Resend/upstream free-form diagnostics may include credentials; never relay them.
        ...!detail.success ? { error: "\u539F\u6709\u670D\u52D9\u56DE\u5831\u6B64\u6536\u4EF6\u4EBA\u767C\u9001\u5931\u6557\uFF0C\u8ACB\u65BC\u539F\u7CFB\u7D71\u6838\u5C0D\u3002" } : {}
      };
    });
    if (details.filter((detail) => detail.success).length !== value.sentCount || details.filter((detail) => !detail.success).length !== value.failedCount) throw new Error("Inconsistent results");
  } else if (value.sentCount !== 0 || value.failedCount !== 0) {
    throw new Error("Missing recipient results");
  }
  return {
    success: true,
    sentCount: value.sentCount,
    failedCount: value.failedCount,
    ...details === void 0 ? {} : { details },
    ...value.message === void 0 ? {} : { message: "\u539F\u6709\u670D\u52D9\u6C92\u6709\u53EF\u767C\u9001\u7684\u8CC7\u6599\u3002" }
  };
}
async function handleLegacyApiRequest(request, options = {}) {
  const url = new URL(request.url);
  const methods = ROUTES.get(url.pathname);
  if (!methods || url.search || url.hash || request.url.includes("?")) return failure(404, "LEGACY_API_ROUTE_NOT_FOUND", "\u4E0D\u652F\u63F4\u9019\u500B API \u8DEF\u5F91\u6216\u67E5\u8A62\u53C3\u6578\u3002");
  if (!methods.includes(request.method)) return failure(405, "LEGACY_API_METHOD_NOT_ALLOWED", "\u9019\u500B API \u4E0D\u63A5\u53D7\u6B64\u64CD\u4F5C\u65B9\u6CD5\u3002", false, { Allow: methods.join(", ") });
  const isPost = request.method === "POST";
  let body;
  if (isPost) {
    try {
      const payload = await readJson(request);
      if (!isRecord(payload)) throw new Error("Object required");
      body = JSON.stringify(payload);
    } catch {
      return failure(400, "LEGACY_API_INVALID_REQUEST", "\u8ACB\u63D0\u4EA4\u6709\u6548\u7684 JSON \u7269\u4EF6\uFF0C\u5167\u5BB9\u4E0D\u53EF\u8D85\u904E 5 MiB\u3002");
    }
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 5e4);
  const abort = () => controller.abort();
  request.signal.addEventListener("abort", abort, { once: true });
  if (request.signal.aborted) controller.abort();
  try {
    const headers2 = { Accept: "application/json", ...isPost ? { "Content-Type": "application/json" } : {} };
    for (const name of ["cookie", "origin"]) {
      const value = request.headers.get(name);
      if (value) {
        if (value.length > 8192 || /[\r\n\0]/.test(value)) return failure(400, "LEGACY_API_INVALID_HEADERS", "\u8ACB\u91CD\u65B0\u767B\u5165\u4E26\u63D0\u4EA4\u64CD\u4F5C\u3002");
        headers2[name] = value;
      }
    }
    const upstream = await (options.fetcher ?? fetch)(LEGACY_ORIGIN + url.pathname, {
      method: request.method,
      headers: headers2,
      ...body === void 0 ? {} : { body },
      redirect: "manual",
      cache: "no-store",
      signal: controller.signal
    });
    if (!upstream.ok) {
      void upstream.body?.cancel().catch(() => {
      });
      return failure(upstream.status >= 400 && upstream.status <= 599 ? upstream.status : 502, "LEGACY_API_UPSTREAM_ERROR", isPost ? POST_UNKNOWN : "\u539F\u6709\u670D\u52D9\u66AB\u6642\u672A\u80FD\u63D0\u4F9B\u63D0\u9192\u8A2D\u5B9A\uFF0C\u8ACB\u7A0D\u5F8C\u91CD\u65B0\u8B80\u53D6\u3002", isPost);
    }
    const result = await readJson(upstream);
    if (url.pathname === SETTINGS_PATH) {
      if (isPost) {
        if (!isRecord(result) || result.success !== true || result.error) throw new Error("Unconfirmed settings");
        return json({ success: true, config: sanitizeLegacyReminderSettings(result.config) });
      }
      return json(sanitizeLegacyReminderSettings(result));
    }
    return json(sanitizeSendResult(result));
  } catch {
    return failure(controller.signal.aborted ? 504 : 502, controller.signal.aborted ? "LEGACY_API_TIMEOUT" : "LEGACY_API_UNCONFIRMED_RESPONSE", isPost ? POST_UNKNOWN : "\u539F\u6709\u670D\u52D9\u672A\u80FD\u63D0\u4F9B\u6709\u6548\u63D0\u9192\u8A2D\u5B9A\uFF0C\u8ACB\u7A0D\u5F8C\u91CD\u65B0\u8B80\u53D6\u3002", isPost);
  } finally {
    clearTimeout(timeout);
    request.signal.removeEventListener("abort", abort);
  }
}

// lib/portalBusinessColumns.ts
var portalBusinessColumns = /* @__PURE__ */ new Map([
  ["announcements", "id,content,updated_at".split(",")],
  ["applications", "id,fromBranchId,toBranchId,status,type,items,createdAt,shippedAt,referenceId,reference_id,delivery_date,delivery_time,delivery_contact,delivery_phone,delivery_method,recipient_name,recipient_phone,tracking_number".split(",")],
  ["attendance_logs", "id,user_id,username,branch_id,type,purpose,timestamp,lunch_minutes,verified_by,verified_at,original_timestamp".split(",")],
  ["competition_registrations", "id,competition_id,branch_id,student_name,field_data,status,reference_id,created_at".split(",")],
  ["competitions", "id,title,deadline,fee,quota,custom_fields,created_at".split(",")],
  ["demo_asset_logs", "id,asset_id,code,from_location,to_location,from_status,to_status,notes,operator,timestamp,created_at".split(",")],
  ["demo_assets", "id,code,name,type,brand,model,serial_number,status,notes,branch_id,current_location,updated_at,updated_by,expected_return_date,qr_code,created_at".split(",")],
  ["distribution_records", "id,studentName,orderId,item_id,branch_id,qty,status,created_at,distributed_at,operator,application_id,expected_date,account_user,account_pass,remarks".split(",")],
  ["expense_claims", "id,applicant_id,applicant_name,applicant_role,branch_id,title,category,amount,receipt_url,payment_method,payme_qr_url,payment_account_info,notes,status,reject_reason,master_payment_proof_url,master_paid_at,reviewed_by,reviewed_at,created_at,updated_at".split(",")],
  ["inventory_items", "id,name,sku,category,sort_order,series,picture_url,unit_price,linked_tquk_course".split(",")],
  ["school_course_sessions", "id,course_id,course_name,session_date,start_time,end_time,base_duration,main_tutor_id,main_tutor_rate,main_tutor_hour_subsidy,main_tutor_rate_subsidy,main_tutor_extra_subsidy,main_tutor_subsidy_reason,main_tutor_status,assistant_tutor_id,assistant_tutor_rate,assistant_tutor_hour_subsidy,assistant_tutor_rate_subsidy,assistant_tutor_extra_subsidy,assistant_tutor_subsidy_reason,assistant_tutor_status,is_public_pool,notes,meal_break_duration,main_tutor_rate_tiers,assistant_tutor_rate_tiers,assistant_tutors,is_checked_in,check_in_time,check_in_tutor_id,check_in_tutor_name,progress_note,progress_photos".split(",")],
  ["school_courses", "id,course_name,start_date,end_date,recurrence,start_time,end_time,base_duration,main_tutor_id,main_tutor_rate,main_tutor_hour_subsidy,main_tutor_rate_subsidy,main_tutor_extra_subsidy,main_tutor_subsidy_reason,assistant_tutor_id,assistant_tutor_rate,assistant_tutor_hour_subsidy,assistant_tutor_rate_subsidy,assistant_tutor_extra_subsidy,assistant_tutor_subsidy_reason,created_at,created_by,meal_break_duration,main_tutor_rate_tiers,assistant_tutor_rate_tiers,weekdays,assistant_tutors".split(",")],
  ["stock_movements", "id,date,type,change,operator,note,result_qty,branch_id,item_id".split(",")],
  ["stocks", "branch_id,item_id,quantity,min_threshold,is_threshold_enabled".split(",")],
  ["stocktake_records", "id,sessionId,branchId,itemId,date,recordedQty,actualQty,monthlyVariance,cumulativeVariance,recoveryAmount".split(",")],
  ["teaching_resources", "id,name,type,parent_id,url,file_type,notes,created_at,created_by,allowed_branches,allowed_roles,sort_order".split(",")],
  ["tquk_exam_dates", "id,date_str,created_at,start_time,end_time,restricted_slots".split(",")],
  ["tutor_shifts", "id,tutor_id,tutor_name,branch_id,shift_date,available_start_time,available_end_time,approved_start_time,approved_end_time,status,tutor_note,admin_note,created_at,updated_at,updated_by".split(",")],
  ["tutor_training_modules", "id,title,video_url,description,created_at,created_by".split(",")],
  ["tutor_training_questions", "id,module_id,type,question_text,image_url,options,correct_answer,sort_order".split(",")],
  ["tutor_training_submissions", "id,user_id,module_id,status,answers,score,submitted_at,notes".split(",")]
]);

// lib/publicCourseProjection.ts
function scrcDocumentUrl(value) {
  if (typeof value !== "string" || value.length > 2048 || !value.startsWith("https://") || /[\u0000-\u0020\u007f\\]/.test(value))
    return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

// lib/agentImageUrl.ts
function validImgBBUrl(value) {
  return typeof value === "string" && value.length <= 2048 && /^https:\/\/i\.ibb\.co(?:\.com)?\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9._%~-]+\.(?:jpe?g|png|webp)$/i.test(value) && !/%(?:00|0[ad]|2f|5c)/i.test(value);
}

// lib/portalApiGateway.ts
var UPSTREAM = "https://portal.icancode.app";
var PORTAL = "/api/portal/v1";
var ACCESS = "/api/agent-access/v1";
var AGENT = "/api/agent/v1";
var MAX_RESPONSE = 5 * 1024 * 1024;
var PORTAL_UPLOAD_LIMIT = 5 * 1024 * 1024;
var PORTAL_UPLOAD_CONCURRENCY = 6;
var PORTAL_UPLOAD_TIMEOUT_MS = 6e4;
var queryNone = [];
var fixed = /* @__PURE__ */ new Map();
fixed.set(PORTAL_MCP_PATH, { methods: ["POST"], query: [], agent: true, bodyLimit: PORTAL_MCP_BODY_LIMIT, mcp: true });
function add(prefix, suffix, methods, query = queryNone) {
  fixed.set(prefix + suffix, { methods, query, agent: prefix !== PORTAL, bodyLimit: prefix === PORTAL ? 32 * 1024 : 64 * 1024 });
}
for (const path2 of ["/auth/login", "/auth/password", "/auth/logout", "/register"]) add(PORTAL, path2, ["POST"]);
add(PORTAL, "/auth/session", ["GET", "HEAD"]);
add(PORTAL, "/invite", ["GET", "HEAD"], ["token"]);
add(PORTAL, "/public-course-users", ["GET", "HEAD"], ["courseId"]);
add(PORTAL, "/public-course", ["GET", "HEAD"], ["courseId"]);
add(PORTAL, "/public-course-scrc", ["GET"], ["courseId", "sessionId", "ref"]);
fixed.get(PORTAL + "/public-course").largeResponse = true;
var tableQuery = ["select", "columns", "order", "limit", "offset"];
add(PORTAL, "/data/users", ["GET", "HEAD", "POST", "PATCH", "DELETE"], [...tableQuery, "id", "username", "branchId", "role", "tutor_id"]);
add(PORTAL, "/data/branches", ["GET", "HEAD", "POST", "PATCH", "DELETE"], [...tableQuery, "id", "type"]);
add(PORTAL, "/data/tutor_invites", ["GET", "HEAD", "POST"], [...tableQuery, "id", "status", "branch_id"]);
for (const [table, columns] of portalBusinessColumns) fixed.set(`${PORTAL}/data/${table}`, {
  methods: ["GET", "HEAD", "POST", "PATCH", "DELETE"],
  query: [...tableQuery, "on_conflict", ...columns],
  agent: false,
  bodyLimit: 24 * 1024 * 1024,
  businessData: true
});
add(ACCESS, "/session", ["POST"]);
add(ACCESS, "/keys", ["GET", "HEAD", "POST"]);
add(AGENT, "/me", ["GET", "HEAD"]);
add(AGENT, "/openapi.json", ["GET", "HEAD"]);
add(AGENT, "/branches", ["GET", "HEAD"], ["limit", "offset", "branchId"]);
add(AGENT, "/users", ["GET", "HEAD"], ["limit", "offset", "userId", "branchId"]);
add(AGENT, "/inventory", ["GET", "HEAD"], ["limit", "offset", "branchId", "itemId"]);
add(AGENT, "/course-sessions", ["GET", "HEAD"], ["limit", "offset", "sessionId", "courseId", "userId", "fromDate", "toDate"]);
add(AGENT, "/attendance", ["GET", "HEAD"], ["limit", "offset", "logId", "userId", "branchId", "fromDate", "toDate"]);
add(AGENT, "/shifts", ["GET", "HEAD", "POST"], ["limit", "offset", "shiftId", "userId", "branchId", "fromDate", "toDate", "status"]);
add(AGENT, "/requests", ["GET", "HEAD"], ["limit", "offset", "requestId", "branchId", "fromDate", "toDate", "status", "type"]);
add(AGENT, "/material-requests", ["POST"]);
add(AGENT, "/me/stock-ledger", ["GET", "HEAD"], ["limit", "offset", "branchId", "movementId", "itemId", "type", "fromDate", "toDate"]);
add(AGENT, "/me/course-sessions", ["GET", "HEAD"], ["limit", "offset", "sessionId", "courseId", "fromDate", "toDate"]);
add(AGENT, "/me/shifts", ["GET", "HEAD", "POST"], ["limit", "offset", "shiftId", "fromDate", "toDate", "status"]);
add(AGENT, "/me/expenses", ["GET", "HEAD", "POST"], ["limit", "offset", "claimId", "branchId", "fromDate", "toDate", "status"]);
fixed.set(AGENT + "/me/expenses/receipt-upload", { methods: ["POST"], query: [], agent: true, bodyLimit: PORTAL_UPLOAD_LIMIT, rawUpload: true });
for (const path2 of ["/account-catalog", "/certificate-catalog", "/part-catalog", "/exams/catalog"]) {
  add(AGENT, path2, ["GET", "HEAD"], ["branchId", "itemId", "limit", "offset"]);
}
for (const path2 of ["/account-requests", "/certificate-applications", "/exams/applications"]) {
  add(AGENT, path2, ["GET", "HEAD", "POST"], ["branchId", "requestId", "fromDate", "toDate", "status", "type", "limit", "offset"]);
}
for (const kind of ["applications", "expenses", "shifts"]) {
  const filters = ["branchId", "recordId", "status", "limit", "offset"];
  if (kind === "applications") filters.push("type");
  add(AGENT, "/master/" + kind, ["GET", "HEAD"], filters);
  add(AGENT, "/master/" + kind + "/decision", ["PUT"]);
}
add(AGENT, "/master/courses", ["GET", "HEAD"], ["courseId", "search", "fromDate", "toDate", "limit", "offset"]);
add(AGENT, "/master/course-tutors", ["GET", "HEAD"], ["search", "limit", "offset"]);
add(AGENT, "/master/stock/plan", ["POST"]);
add(AGENT, "/master/stock/apply", ["POST"]);
add(AGENT, "/master/courses/plan", ["POST"]);
add(AGENT, "/master/courses/apply", ["PUT"]);
add(AGENT, "/master/courses/leave", ["PUT"]);
add(AGENT, "/part-requests", ["POST"]);
add(AGENT, "/exams/tquk-courses", ["GET", "HEAD"], ["branchId"]);
add(AGENT, "/exams/dates", ["GET", "HEAD"], ["branchId", "fromDate", "toDate", "limit", "offset"]);
function retiredAgentPath(pathname) {
  return (pathname === "/api/agent/v1" || pathname.startsWith("/api/agent/v1/")) && pathname !== PORTAL_MCP_PATH;
}
function portalGatewayRoute(pathname) {
  if (pathname.includes("%") || pathname.includes("\\") || /[\u0000-\u0020\u007f]/.test(pathname)) return null;
  if (fixed.has(pathname)) return fixed.get(pathname);
  if (/^\/api\/portal\/v1\/course-sessions\/[A-Za-z0-9_-]{1,128}\/photo-upload$/.test(pathname)) {
    return { methods: ["POST"], query: [], agent: false, portalPhoto: true, bodyLimit: PORTAL_UPLOAD_LIMIT, rawUpload: true };
  }
  if (/^\/api\/agent-access\/v1\/keys\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/scopes$/.test(pathname))
    return { methods: ["PUT"], query: [], agent: true, bodyLimit: 8 * 1024 };
  if (/^\/api\/agent-access\/v1\/keys\/[A-Za-z0-9_-]{1,128}$/.test(pathname)) return { methods: ["DELETE"], query: [], agent: true, bodyLimit: 64 * 1024 };
  if (/^\/api\/agent\/v1\/course-sessions\/[A-Za-z0-9_-]{1,128}\/progress$/.test(pathname)) return { methods: ["PUT"], query: [], agent: true, bodyLimit: 64 * 1024 };
  if (/^\/api\/agent\/v1\/course-sessions\/[A-Za-z0-9_-]{1,128}\/photo-upload$/.test(pathname)) return { methods: ["POST"], query: ["tutorId"], agent: true, bodyLimit: PORTAL_UPLOAD_LIMIT, rawUpload: true };
  if (/^\/api\/agent\/v1\/me\/expenses\/AGENT-EXPENSE-[a-f0-9]{64}\/pdf$/.test(pathname)) return { methods: ["GET"], query: [], agent: true, bodyLimit: 0, expensePdf: true };
  if (/^\/api\/agent\/v1\/me\/course-sessions\/[A-Za-z0-9_-]{1,128}\/check-in$/.test(pathname)) return { methods: ["PUT"], query: [], agent: true, bodyLimit: 64 * 1024 };
  if (/^\/api\/agent\/v1\/exams\/applications\/[A-Za-z0-9_-]{1,128}\/exam-date$/.test(pathname)) return { methods: ["PUT"], query: [], agent: true, bodyLimit: 64 * 1024 };
  return null;
}
var PORTAL_GATEWAY_REQUEST_HEADERS = ["cookie", "origin", "accept", "prefer", "range", "range-unit", "content-type", "authorization", "idempotency-key", "x-confirm-imgbb", "content-encoding"];
var readMethods = /* @__PURE__ */ new Set(["GET", "HEAD"]);
var jsonType = (value) => /^(?:application\/json|application\/vnd\.pgrst\.object\+json)(?:\s*;|$)/i.test(value || "");
var discard = (response) => {
  void response.body?.cancel().catch(() => {
  });
};
function headers() {
  return new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store, max-age=0", "CDN-Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
}
function error(status, code, write = false, extra) {
  const message = status === 401 ? "\u8ACB\u91CD\u65B0\u767B\u5165\u5F8C\u518D\u8A66\u3002" : status === 403 ? "\u672A\u7372\u6388\u6B0A\u57F7\u884C\u9019\u9805\u64CD\u4F5C\u3002" : status === 404 ? "\u627E\u4E0D\u5230\u9019\u500B API\u3002" : status === 405 ? "\u6B64 API \u4E0D\u63A5\u53D7\u9019\u500B\u64CD\u4F5C\u65B9\u6CD5\u3002" : status === 413 ? "\u8ACB\u6C42\u5167\u5BB9\u8D85\u904E\u5141\u8A31\u5927\u5C0F\u3002" : status === 429 && code === "UPLOAD_BUSY" ? "\u4ECA\u6B21\u8ACB\u6C42\u672A\u9001\u5F80\u5716\u7247\u670D\u52D9\u3002\u5982\u4E4B\u524D\u6240\u6709\u5617\u8A66\u90FD\u6709\u660E\u78BA\u7D50\u679C\uFF0C\u8ACB\u6309 Retry-After \u7B49\u5019\u5F8C\uFF0C\u6CBF\u7528\u76F8\u540C\u8B58\u5225\u78BC\u91CD\u8A66\u9019\u5F35\u5716\u7247\u4E00\u6B21\u3002" : status === 429 ? "\u8ACB\u7A0D\u5F8C\u518D\u8A66\u3002" : write && status >= 500 ? "\u64CD\u4F5C\u7D50\u679C\u672A\u80FD\u78BA\u8A8D\uFF1B\u8ACB\u5148\u91CD\u65B0\u8B80\u53D6\u6838\u5C0D\uFF0C\u52FF\u76F4\u63A5\u91CD\u8907\u63D0\u4EA4\u3002" : "\u8ACB\u6C42\u672A\u80FD\u5B8C\u6210\uFF0C\u8ACB\u91CD\u65B0\u8B80\u53D6\u5F8C\u6838\u5C0D\u3002";
  const output = headers();
  extra?.forEach((value, name) => output.set(name, value));
  return new Response(JSON.stringify({ code, message, error: { code, message }, outcomeUnknown: write && status >= 500 }), { status, headers: output });
}
async function boundedText(message, limit) {
  const declared = message.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > limit)) throw new Error("size");
  const reader = message.body?.getReader();
  if (!reader) return "";
  let size = 0, text = "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for (; ; ) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) throw new Error("size");
      text += decoder.decode(part.value, { stream: true });
    }
    return text + decoder.decode();
  } catch (problem) {
    void reader.cancel().catch(() => {
    });
    throw problem;
  } finally {
    reader.releaseLock();
  }
}
function responseHeaders(upstream) {
  const output = headers();
  for (const name of ["retry-after", "www-authenticate", "content-range", "range-unit", "x-request-id"]) {
    const value = upstream.headers.get(name);
    if (value && value.length <= 1024) output.set(name, value);
  }
  for (const cookie of upstream.headers.getSetCookie()) output.append("Set-Cookie", cookie);
  return output;
}
function photoCookie(input) {
  const values = (input.get("cookie") ?? "").split(";").map(s => s.trim()).filter(s => s.startsWith("__Host-icc_portal="));
  return values.length === 1 && values[0].length <= 8192 ? values[0] : null;
}
function portalUploadProblem(url, input) {
  const portalPhoto = url.pathname.startsWith(PORTAL + "/");
  if (portalPhoto && input.get("origin") !== "https://portal-icancode-preview.up.railway.app")
    return { status: 403, code: "PORTAL_ORIGIN_DENIED" };
  if (portalPhoto && !photoCookie(input)) return { status: 401, code: "PORTAL_LOGIN_REQUIRED" };
  const receipt = url.pathname === AGENT + "/me/expenses/receipt-upload";
  const query = [...url.searchParams.keys()];
  if (url.search.length > 512 || ((receipt || portalPhoto) ? query.length !== 0 : query.length !== 1 || query[0] !== "tutorId" || !/^[A-Za-z0-9_-]{1,100}$/.test(url.searchParams.get("tutorId") ?? "")))
    return { status: 400, code: "PORTAL_GATEWAY_QUERY" };
  const authorization = input.get("authorization") ?? "";
  if (!portalPhoto && (authorization.length > 2048 || !/^Bearer [A-Za-z0-9._~-]+$/i.test(authorization)))
    return { status: 401, code: "AGENT_UNAUTHORIZED" };
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(input.get("idempotency-key") ?? ""))
    return { status: 400, code: "IDEMPOTENCY_KEY_REQUIRED" };
  if (input.get("x-confirm-imgbb") !== "public") return { status: 400, code: "IMGBB_CONSENT_REQUIRED" };
  if (!["image/jpeg", "image/png", "image/webp"].includes(input.get("content-type") ?? "") || input.has("content-encoding"))
    return { status: 415, code: "INVALID_IMAGE_TYPE" };
  return null;
}
async function abortable(work, signal) {
  if (signal.aborted) {
    void work.catch(() => {
    });
    throw new Error("aborted");
  }
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(new Error("aborted"));
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([work, cancelled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
async function boundedBytes(message, limit, signal) {
  const declared = message.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
    void message.body?.cancel().catch(() => {
    });
    throw new Error("size");
  }
  const reader = message.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks = [];
  let size = 0;
  try {
    for (; ; ) {
      const part = await abortable(reader.read(), signal);
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) throw new Error("size");
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const part of chunks) {
      bytes.set(part, offset);
      offset += part.byteLength;
    }
    return bytes;
  } catch (problem) {
    void reader.cancel().catch(() => {
    });
    throw problem;
  } finally {
    reader.releaseLock();
  }
}
function createPortalUploadGate() {
  let active = 0;
  const perBearer = /* @__PURE__ */ new Map();
  return (authorization) => {
    const bearer = authorization.slice(7);
    const count = perBearer.get(bearer) ?? 0;
    if (count >= 2) return error(429, "AGENT_RATE_LIMITED", false, new Headers({ "Retry-After": "60" }));
    if (active >= PORTAL_UPLOAD_CONCURRENCY) return error(429, "UPLOAD_BUSY", false, new Headers({ "Retry-After": "10" }));
    active++;
    perBearer.set(bearer, count + 1);
    return () => {
      active--;
      const remaining = perBearer.get(bearer) - 1;
      if (remaining) perBearer.set(bearer, remaining);
      else perBearer.delete(bearer);
    };
  };
}
var reserveGatewayUpload = createPortalUploadGate();
async function handleRawUpload(request, url, options) {
  const problem = portalUploadProblem(url, request.headers);
  if (problem) return error(problem.status, problem.code);
  const portalPhoto = url.pathname.startsWith(PORTAL + "/");
  const release = reserveGatewayUpload(portalPhoto ? photoCookie(request.headers) : request.headers.get("authorization"));
  if (release instanceof Response) return release;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(options.timeoutMs ?? PORTAL_UPLOAD_TIMEOUT_MS, PORTAL_UPLOAD_TIMEOUT_MS));
  const abort = () => controller.abort();
  request.signal.addEventListener("abort", abort, { once: true });
  if (request.signal.aborted) controller.abort();
  let sent = false;
  try {
    const body = await boundedBytes(request, PORTAL_UPLOAD_LIMIT, controller.signal);
    if (!body.byteLength) return error(400, "INVALID_IMAGE_BODY");
    if (controller.signal.aborted) throw new Error("aborted");
    const outgoing = new Headers({ Accept: "application/json" });
    for (const name of ["idempotency-key", "x-confirm-imgbb", "content-type"]) outgoing.set(name, request.headers.get(name));
    if (portalPhoto) {
      outgoing.set("origin", request.headers.get("origin"));
      outgoing.set("cookie", photoCookie(request.headers));
    } else outgoing.set("authorization", request.headers.get("authorization"));
    sent = true;
    const pending = (options.fetcher ?? fetch)(UPSTREAM + url.pathname + url.search, {
      method: "POST",
      headers: outgoing,
      body,
      signal: controller.signal,
      redirect: "manual",
      cache: "no-store"
    });
    void pending.then((response) => {
      if (controller.signal.aborted) discard(response);
    }, () => {
    });
    const upstream = await abortable(pending, controller.signal);
    if (upstream.status >= 300 && upstream.status < 400) {
      discard(upstream);
      return error(502, "PORTAL_GATEWAY_REDIRECT", true);
    }
    if (!jsonType(upstream.headers.get("content-type"))) {
      discard(upstream);
      return error(502, "PORTAL_GATEWAY_INVALID_RESPONSE", true);
    }
    const bytes = await boundedBytes(upstream, 32 * 1024, controller.signal);
    const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error(502, "PORTAL_GATEWAY_INVALID_RESPONSE", true);
    if (!upstream.ok) {
      const candidate = parsed.code ?? parsed.error?.code;
      const code = typeof candidate === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(candidate) ? candidate : "PORTAL_UPSTREAM_ERROR";
      const output2 = error(upstream.status >= 400 && upstream.status <= 599 ? upstream.status : 502, code, true);
      if (portalPhoto && /^[0-9a-f-]{36}$/i.test(parsed.requestId ?? "")) output2.headers.set("X-Request-ID", parsed.requestId);
      if (upstream.status === 429) {
        const retry = upstream.headers.get("retry-after");
        if (retry && /^\d{1,5}$/.test(retry)) output2.headers.set("Retry-After", retry);
        else if (code === "UPLOAD_BUSY") output2.headers.set("Retry-After", "10");
      }
      return output2;
    }
    const imageUrl = validImgBBUrl(parsed.url) ? parsed.url : null;
    if (![200, 201].includes(upstream.status) || typeof parsed.requestId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(parsed.requestId) || parsed.uploaded !== true || parsed.submitted !== false || typeof parsed.replayed !== "boolean" || !imageUrl)
      return error(502, "PORTAL_GATEWAY_INVALID_RESPONSE", true);
    const output = headers();
    output.set("Referrer-Policy", "no-referrer");
    return new Response(JSON.stringify({ requestId: parsed.requestId, uploaded: true, url: imageUrl, replayed: parsed.replayed, submitted: false }), { status: upstream.status, headers: output });
  } catch (problem2) {
    if (!sent && problem2 instanceof Error && problem2.message === "size") return error(413, "INVALID_IMAGE_BODY");
    return error(controller.signal.aborted ? 504 : 502, controller.signal.aborted ? "PORTAL_GATEWAY_TIMEOUT" : "PORTAL_GATEWAY_UNAVAILABLE", sent);
  } finally {
    release();
    clearTimeout(timer);
    request.signal.removeEventListener("abort", abort);
  }
}
async function handleExpensePdf(request, url, options) {
  if (url.search) return error(400, "PORTAL_GATEWAY_QUERY");
  const length = request.headers.get("content-length");
  if (request.headers.has("transfer-encoding") || length !== null && !/^0+$/.test(length)) return error(400, "PORTAL_GATEWAY_BODY");
  const authorization = request.headers.get("authorization") ?? "";
  if (authorization.length > 2048 || !/^Bearer [A-Za-z0-9._~-]+$/i.test(authorization)) return error(401, "AGENT_UNAUTHORIZED");
  const operationKey = request.headers.get("idempotency-key") ?? "";
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(operationKey)) return error(400, "IDEMPOTENCY_KEY_REQUIRED");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(options.timeoutMs ?? 28e3, 28e3));
  const abort = () => controller.abort();
  request.signal.addEventListener("abort", abort, { once: true });
  if (request.signal.aborted) controller.abort();
  try {
    if (controller.signal.aborted) throw new Error("aborted");
    const pending = (options.fetcher ?? fetch)(UPSTREAM + url.pathname, {
      method: "GET",
      headers: { Accept: "application/pdf", Authorization: authorization, "Idempotency-Key": operationKey },
      signal: controller.signal,
      redirect: "manual",
      cache: "no-store"
    });
    void pending.then((response) => {
      if (controller.signal.aborted) discard(response);
    }, () => {
    });
    const upstream = await abortable(pending, controller.signal);
    if (upstream.status >= 300 && upstream.status < 400) {
      discard(upstream);
      return error(502, "PORTAL_GATEWAY_REDIRECT");
    }
    if (!upstream.ok) {
      if (!jsonType(upstream.headers.get("content-type"))) {
        discard(upstream);
        return error(502, "PORTAL_GATEWAY_INVALID_RESPONSE");
      }
      const bytes2 = await boundedBytes(upstream, 32 * 1024, controller.signal);
      const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes2));
      const candidate = parsed?.code ?? parsed?.error?.code;
      const code = typeof candidate === "string" && /^(?:[A-Z][A-Z0-9_]{0,79}|[0-9A-Z]{5})$/.test(candidate) ? candidate : "PORTAL_UPSTREAM_ERROR";
      const output2 = error(upstream.status >= 400 && upstream.status <= 599 ? upstream.status : 502, code);
      const retry = upstream.headers.get("retry-after");
      if (retry && /^\d{1,5}$/.test(retry)) output2.headers.set("Retry-After", retry);
      return output2;
    }
    const disposition = upstream.headers.get("content-disposition") ?? "";
    const filename = /^attachment;\s*filename="(ICanCode_CLM-(?:\d{2}(?:0[1-9]|1[0-2])-[A-Z0-9]{4}|AG-[A-F0-9]{16})\.pdf)"$/.exec(disposition)?.[1];
    const image = upstream.headers.get("x-receipt-image");
    if (upstream.status !== 200 || upstream.headers.get("content-type")?.toLowerCase() !== "application/pdf" || !filename || !["embedded", "unavailable"].includes(image ?? "")) {
      discard(upstream);
      return error(502, "PORTAL_GATEWAY_INVALID_RESPONSE");
    }
    const bytes = await boundedBytes(upstream, 8 * 1024 * 1024, controller.signal);
    const decoder = new TextDecoder();
    if (!/^%PDF-(?:1\.[0-7]|2\.0)(?:\r\n|\r|\n)/.test(decoder.decode(bytes.subarray(0, 10))) || !/%%EOF[\t\n\f\r ]*$/.test(decoder.decode(bytes.subarray(Math.max(0, bytes.length - 1024)))))
      return error(502, "PORTAL_GATEWAY_INVALID_RESPONSE");
    const output = headers();
    output.set("Content-Type", "application/pdf");
    output.set("Content-Disposition", `attachment; filename="${filename}"`);
    output.set("Content-Length", String(bytes.byteLength));
    output.set("X-Receipt-Image", image);
    output.set("Referrer-Policy", "no-referrer");
    return new Response(bytes, { status: 200, headers: output });
  } catch {
    return error(controller.signal.aborted ? 504 : 502, controller.signal.aborted ? "PORTAL_GATEWAY_TIMEOUT" : "PORTAL_GATEWAY_UNAVAILABLE");
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", abort);
  }
}
async function handlePortalApiRequest(request, options = {}) {
  const url = new URL(request.url), route = portalGatewayRoute(url.pathname), write = !readMethods.has(request.method);
  if (retiredAgentPath(url.pathname)) return error(410, "AGENT_REST_RETIRED");
  const publicScrc = url.pathname === PORTAL + "/public-course-scrc";
  if (!route || url.hash || url.username || url.password) return error(404, "PORTAL_GATEWAY_NOT_FOUND");
  if (!route.methods.includes(request.method)) return error(405, "PORTAL_GATEWAY_METHOD", false, new Headers({ Allow: route.methods.join(", ") }));
  if (route.mcp) return handlePortalMcpRequest(request, options);
  if (route.rawUpload) return handleRawUpload(request, url, options);
  if (route.expensePdf) return handleExpensePdf(request, url, options);
  if (!write && (request.headers.has("transfer-encoding") || Number(request.headers.get("content-length") || 0) > 0)) return error(400, "PORTAL_GATEWAY_BODY");
  for (const key of url.searchParams.keys()) {
    const repeatedFilter = route.businessData && !["select", "columns", "order", "limit", "offset", "on_conflict"].includes(key);
    if (!route.query.includes(key) || !repeatedFilter && url.searchParams.getAll(key).length !== 1) return error(400, "PORTAL_GATEWAY_QUERY");
  }
  if (url.search.length > (route.businessData ? 32768 : 8192) || write && !url.pathname.includes("/data/") && url.search) return error(400, "PORTAL_GATEWAY_QUERY");
  if (publicScrc && (!["courseId", "sessionId"].every((key) => /^[A-Za-z0-9_-]{1,128}$/.test(url.searchParams.get(key) ?? "")) || !/^[a-f0-9]{64}$/.test(url.searchParams.get("ref") ?? ""))) return error(400, "PORTAL_GATEWAY_QUERY");
  const outgoing = new Headers({ Accept: "application/json" });
  for (const name of PORTAL_GATEWAY_REQUEST_HEADERS) {
    if (name === "x-confirm-imgbb" || name === "content-encoding") continue;
    if ((name === "authorization" || name === "idempotency-key") && !route.agent) continue;
    const value = request.headers.get(name);
    if (value) {
      if (value.length > (name === "cookie" ? 8192 : 2048) || /[\r\n\0]/.test(value)) return error(400, "PORTAL_GATEWAY_HEADERS");
      outgoing.set(name, value);
    }
  }
  let body;
  if (write) {
    try {
      body = await boundedText(request, route.bodyLimit);
      if (body) {
        if (!jsonType(request.headers.get("content-type"))) return error(400, "PORTAL_GATEWAY_JSON");
        const parsed = JSON.parse(body);
        if (!parsed || typeof parsed !== "object") return error(400, "PORTAL_GATEWAY_JSON");
      }
    } catch (problem) {
      return error(problem instanceof Error && problem.message === "size" ? 413 : 400, "PORTAL_GATEWAY_BODY");
    }
  }
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 5e4);
  const abort = () => controller.abort();
  request.signal.addEventListener("abort", abort, { once: true });
  if (request.signal.aborted) controller.abort();
  try {
    if (controller.signal.aborted) return error(504, "PORTAL_GATEWAY_TIMEOUT", write);
    const upstream = await (options.fetcher ?? fetch)(UPSTREAM + url.pathname + url.search, {
      method: request.method,
      headers: outgoing,
      ...body ? { body } : {},
      signal: controller.signal,
      redirect: "manual",
      cache: "no-store"
    });
    if (upstream.status >= 300 && upstream.status < 400) {
      discard(upstream);
      return error(502, "PORTAL_GATEWAY_REDIRECT", write);
    }
    const output = responseHeaders(upstream);
    if (upstream.status === 204) {
      discard(upstream);
      return publicScrc ? error(502, "PORTAL_GATEWAY_INVALID_RESPONSE") : new Response(null, { status: upstream.status, headers: output });
    }
    if (!jsonType(upstream.headers.get("content-type"))) {
      discard(upstream);
      return error(502, "PORTAL_GATEWAY_INVALID_RESPONSE", write);
    }
    if (request.method === "HEAD") {
      discard(upstream);
      return new Response(null, { status: upstream.status, headers: output });
    }
    const text = await boundedText(upstream, publicScrc ? 8192 : route.businessData || route.largeResponse ? 64 * 1024 * 1024 : MAX_RESPONSE), parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") return error(502, "PORTAL_GATEWAY_INVALID_RESPONSE", write);
    if (!upstream.ok) {
      const candidate = parsed.code ?? parsed.error?.code;
      const code = typeof candidate === "string" && /^(?:[A-Z][A-Z0-9_]{0,79}|[0-9A-Z]{5})$/.test(candidate) ? candidate : "PORTAL_UPSTREAM_ERROR";
      if (upstream.status === 406 && code === "PGRST116" && /^The result contains \d{1,6} rows$/.test(parsed.details ?? "")) {
        return new Response(JSON.stringify({ code, message: "Expected exactly one row", details: parsed.details }), { status: 406, headers: output });
      }
      const result = error(upstream.status >= 400 && upstream.status <= 599 ? upstream.status : 502, code, write);
      for (const name of ["retry-after", "www-authenticate", "x-request-id"]) if (output.has(name)) result.headers.set(name, output.get(name));
      for (const cookie of output.getSetCookie()) result.headers.append("Set-Cookie", cookie);
      return result;
    }
    if (publicScrc) {
      const documentUrl = scrcDocumentUrl(parsed.url);
      if (upstream.status !== 200 || Array.isArray(parsed) || Object.keys(parsed).length !== 1 || !documentUrl) return error(502, "PORTAL_GATEWAY_INVALID_RESPONSE");
      output.set("Referrer-Policy", "no-referrer");
      return new Response(JSON.stringify({ url: documentUrl }), { status: 200, headers: output });
    }
    return new Response(text, { status: upstream.status, headers: output });
  } catch {
    return error(controller.signal.aborted ? 504 : 502, controller.signal.aborted ? "PORTAL_GATEWAY_TIMEOUT" : "PORTAL_GATEWAY_UNAVAILABLE", write);
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", abort);
  }
}

// lib/railwayPublicConfig.ts
import { Buffer as Buffer2 } from "node:buffer";
var RAILWAY_CONFIG_ERROR = "Railway public configuration is invalid. Check the public Supabase URL/key pair and ImgBB configuration.";
function readRailwayPublicConfig(env) {
  try {
    const url = env.VITE_SUPABASE_URL?.trim() || "";
    const key = env.VITE_SUPABASE_ANON_KEY?.trim() || "";
    const imageKey = env.VITE_IMGBB_API_KEY?.trim() || "";
    if (Boolean(url) !== Boolean(key)) throw new Error();
    if (url) {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== "/") throw new Error();
    }
    if (key && !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) {
      const parts = key.split(".");
      if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part)) || JSON.parse(Buffer2.from(parts[1], "base64url").toString()).role !== "anon") throw new Error();
    }
    if (imageKey.length > 512 || /[\u0000-\u001f\u007f]/.test(imageKey)) throw new Error();
    return Object.freeze({ version: 1, VITE_SUPABASE_URL: url, VITE_SUPABASE_ANON_KEY: key, VITE_IMGBB_API_KEY: imageKey });
  } catch {
    throw new Error(RAILWAY_CONFIG_ERROR);
  }
}
function railwayPublicConfigScript(config) {
  const data = JSON.stringify(config).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  return `Object.defineProperty(globalThis,"__ICC_PUBLIC_CONFIG__",{value:Object.freeze(${data}),writable:false,configurable:false});
`;
}

// scripts/railway-preview-server.mjs
var MAX_BODY_BYTES = 24 * 1024 * 1024;
var LEGACY_BODY_BYTES = 5 * 1024 * 1024;
var MIME = /* @__PURE__ */ new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".ico", "image/x-icon"],
  [".avif", "image/avif"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".ttf", "font/ttf"],
  [".otf", "font/otf"],
  [".txt", "text/plain; charset=utf-8"],
  [".pdf", "application/pdf"],
  [".webmanifest", "application/manifest+json"]
]);
function json2(response, status, code, message, close = false, outcomeUnknown = false) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...close ? { Connection: "close" } : {}
  });
  response.end(JSON.stringify({ code, error: message, ...outcomeUnknown ? { outcomeUnknown: true } : {} }));
}
function readBody(request, limit, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      request.pause();
      reject(Object.assign(new Error("Request cancelled"), { status: 408 }));
      return;
    }
    const declared = request.headers["content-length"];
    if (declared !== void 0 && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
      request.pause();
      reject(Object.assign(new Error("Body too large"), { status: 413 }));
      return;
    }
    let size = 0;
    const chunks = [];
    const cleanup = () => {
      clearTimeout(timer);
      request.off("data", data);
      request.off("end", end);
      request.off("error", error2);
      request.off("aborted", aborted);
      signal?.removeEventListener("abort", cancelled);
    };
    const fail = (status) => {
      cleanup();
      request.pause();
      reject(Object.assign(new Error("Request body unavailable"), { status }));
    };
    const data = (chunk) => {
      size += chunk.length;
      if (size > limit) fail(413);
      else chunks.push(chunk);
    };
    const end = () => {
      cleanup();
      resolve(Buffer.concat(chunks));
    };
    const error2 = () => fail(400);
    const aborted = () => fail(400);
    const cancelled = () => fail(408);
    const timer = setTimeout(() => fail(408), timeoutMs);
    request.on("data", data);
    request.once("end", end);
    request.once("error", error2);
    request.once("aborted", aborted);
    signal?.addEventListener("abort", cancelled, { once: true });
  });
}
async function uploadResult(pending, signal) {
  void pending.then((result) => {
    if (signal.aborted) void result.body?.cancel().catch(() => {
    });
  }, () => {
  });
  if (signal.aborted) throw Object.assign(new Error("Upload cancelled"), { status: 504 });
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(Object.assign(new Error("Upload cancelled"), { status: 504 }));
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([pending, cancelled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
function safePath(rawUrl) {
  if (!rawUrl?.startsWith("/") || rawUrl.startsWith("//")) return null;
  try {
    const pathname = decodeURIComponent(rawUrl.split("?")[0]);
    const segments = pathname.split("/");
    if (pathname.includes("\\") || /[\u0000-\u001f\u007f]/.test(pathname) || segments.some((segment) => segment.startsWith(".")) || /\.(?:map|ts|tsx|mjs|cjs|sql|pem|key|env)$/i.test(pathname) || segments.some((segment) => /^(?:package(?:-lock)?\.json|auto_reminder_config\.json|Dockerfile.*)$/i.test(segment))) return null;
    return pathname;
  } catch {
    return null;
  }
}
function acceptsHtml(header = "") {
  return header.split(",").some((part) => {
    const [media, ...parameters] = part.trim().toLowerCase().split(";");
    const quality = parameters.find((value) => value.trim().startsWith("q="));
    return media.trim() === "text/html" && (!quality || Number(quality.trim().slice(2)) > 0);
  });
}
function createRailwayPreviewServer({
  staticDir = fileURLToPath(new URL("./public/", import.meta.url)),
  apiHandler = handleLegacyApiRequest,
  portalApiHandler = handlePortalApiRequest,
  bodyLimit = MAX_BODY_BYTES,
  bodyTimeoutMs = 1e4,
  uploadTimeoutMs = PORTAL_UPLOAD_TIMEOUT_MS,
  env = process.env
} = {}) {
  const runtimeScript = railwayPublicConfigScript(readRailwayPublicConfig(env));
  const root = realpath(staticDir).then(async (directory) => (await stat(path.join(directory, "index.html"))).isFile() ? directory : null).catch(() => null);
  const reserveHostUpload = createPortalUploadGate();
  const reserveHostMcp = createHostMcpGate();
  const server = http.createServer({ maxHeaderSize: 16 * 1024 }, async (request, response) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Robots-Tag", "noindex, nofollow");
    response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    const rawUrl = request.url || "/";
    const pathname = safePath(rawUrl);
    if (!pathname) {
      json2(response, 404, "NOT_FOUND", "\u627E\u4E0D\u5230\u9019\u500B\u8CC7\u6E90\u3002", true);
      return;
    }
    if (pathname === "/runtime-config.js") {
      if (rawUrl !== "/runtime-config.js") {
        json2(response, 404, "NOT_FOUND", "\u627E\u4E0D\u5230\u9019\u500B\u8CC7\u6E90\u3002");
        return;
      }
      if (!["GET", "HEAD"].includes(request.method || "")) {
        response.setHeader("Allow", "GET, HEAD");
        json2(response, 405, "METHOD_NOT_ALLOWED", "\u6B64\u8CC7\u6E90\u53EA\u63A5\u53D7\u8B80\u53D6\u3002", true);
        return;
      }
      response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(runtimeScript) });
      response.end(request.method === "HEAD" ? void 0 : runtimeScript);
      return;
    }
    if (pathname === "/healthz" && ["GET", "HEAD"].includes(request.method || "")) {
      if (!await root) {
        json2(response, 503, "PREVIEW_UNAVAILABLE", "\u9810\u89BD\u7DB2\u9801\u5C1A\u672A\u5C31\u7DD2\u3002");
        return;
      }
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      response.end(request.method === "HEAD" ? void 0 : '{"ok":true}');
      return;
    }
    if (retiredAgentPath(pathname)) {
      json2(response, 410, "AGENT_REST_RETIRED", "This Agent REST endpoint has retired. Use /api/agent/v1/mcp.", true);
      return;
    }
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      const portalPath = ["/api/portal/", "/api/agent-access/", "/api/agent/"].some((prefix) => pathname.startsWith(prefix));
      const portalRoute = portalPath ? portalGatewayRoute(pathname) : null;
      if (portalPath && !portalRoute) {
        json2(response, 404, "API_NOT_FOUND", "\u627E\u4E0D\u5230\u9019\u500B API\u3002", true);
        return;
      }
      if (portalRoute && !portalRoute.methods.includes(request.method || "")) {
        if (portalRoute.mcp) { await sendHostMcpError(response, 405, "MCP_POST_REQUIRED"); return; }
        response.setHeader("Allow", portalRoute.methods.join(", "));
        json2(response, 405, "METHOD_NOT_ALLOWED", "\u6B64 API \u4E0D\u63A5\u53D7\u9019\u500B\u65B9\u6CD5\u3002", true);
        return;
      }
      const bodyMaximum = Math.min(bodyLimit, portalRoute?.bodyLimit ?? LEGACY_BODY_BYTES);
      const controller = new AbortController();
      const abort = () => controller.abort();
      request.once("aborted", abort);
      response.once("close", abort);
      let releaseUpload, releaseMcp, uploadSent = false, uploadTimer, mcpTimer;
      try {
        if (["GET", "HEAD"].includes(request.method || "") && (request.headers["transfer-encoding"] || Number(request.headers["content-length"] || 0) > 0)) {
          throw Object.assign(new Error("Read requests cannot contain a body"), { status: 400 });
        }
        const acceptedHeaders = portalRoute?.mcp ? PORTAL_MCP_REQUEST_HEADERS : PORTAL_GATEWAY_REQUEST_HEADERS;
        for (const name of acceptedHeaders) {
          const count = request.rawHeaders.filter((_, index) => index % 2 === 0).filter((value) => value.toLowerCase() === name).length;
          if (count > 1) throw Object.assign(new Error("Duplicate request header"), { status: 400, code: "MCP_HEADERS_INVALID" });
        }
        const headers2 = new Headers();
        for (const name of acceptedHeaders) {
          if (name === "authorization" && !portalRoute?.agent) continue;
          if (name === "idempotency-key" && !portalRoute?.agent && !portalRoute?.portalPhoto) continue;
          const value = request.headers[name];
          if (typeof value === "string") headers2.set(name, value);
        }
        if (portalRoute?.mcp) {
          const problem = portalMcpProblem(new URL(`http://railway-preview.local${rawUrl}`), headers2);
          if (problem) {
            await sendHostMcpError(response, problem.status, problem.code);
            return;
          }
          releaseMcp = reserveHostMcp(headers2.get("authorization"));
          if (!releaseMcp) {
            response.setHeader("Retry-After", "10");
            await sendHostMcpError(response, 429, "MCP_BUSY");
            return;
          }
          mcpTimer = setTimeout(abort, PORTAL_MCP_TIMEOUT_MS);
        }
        if (portalRoute?.rawUpload) {
          const problem = portalUploadProblem(new URL(`http://railway-preview.local${rawUrl}`), headers2);
          if (problem) {
            json2(response, problem.status, problem.code, "\u8ACB\u6838\u5C0D\u5716\u7247\u4E0A\u8F09\u683C\u5F0F\u3001\u6388\u6B0A\u53CA\u516C\u958B\u5BC4\u5B58\u78BA\u8A8D\u3002", true);
            return;
          }
          const lease = reserveHostUpload(portalRoute.portalPhoto ? photoCookie(headers2) : headers2.get("authorization"));
          if (lease instanceof Response) {
            response.writeHead(lease.status, { ...Object.fromEntries(lease.headers), Connection: "close" });
            response.end(await lease.text());
            return;
          }
          releaseUpload = lease;
          uploadTimer = setTimeout(abort, portalRoute.portalPhoto ? 85000 : Math.min(uploadTimeoutMs, PORTAL_UPLOAD_TIMEOUT_MS));
        }
        const body = ["GET", "HEAD"].includes(request.method || "") ? void 0 : await readBody(request, bodyMaximum, portalRoute?.portalPhoto ? 40000 : bodyTimeoutMs, controller.signal);
        const apiRequest = new Request(`http://railway-preview.local${rawUrl}`, {
          method: request.method,
          headers: headers2,
          signal: controller.signal,
          ...body === void 0 ? {} : { body }
        });
        uploadSent = !!portalRoute?.rawUpload;
        const pending = (portalPath ? portalApiHandler : apiHandler)(apiRequest);
        const result = portalRoute?.rawUpload || portalRoute?.mcp ? await uploadResult(Promise.resolve(pending), controller.signal) : await pending;
        if (response.destroyed) return;
        result.headers.forEach((value, key) => {
          if (key !== "set-cookie") response.setHeader(key, value);
        });
        const cookies = result.headers.getSetCookie();
        if (cookies.length) response.setHeader("Set-Cookie", cookies);
        response.writeHead(result.status);
        if (request.method === "HEAD" || !result.body) {
          await result.body?.cancel();
          response.end();
        } else await pipeline(Readable.fromWeb(result.body), response, ...portalRoute?.rawUpload ? [{ signal: controller.signal }] : []);
      } catch (error2) {
        if (response.headersSent) {
          response.destroy();
          return;
        }
        const status = [400, 408, 413, 504].includes(error2?.status) ? error2.status : 502;
        if (portalRoute?.mcp) {
          await sendHostMcpError(response, status, error2?.code === "MCP_HEADERS_INVALID" ? "MCP_HEADERS_INVALID"
            : status === 413 ? "REQUEST_TOO_LARGE" : status === 408 ? "REQUEST_BODY_TIMEOUT" : "MCP_GATEWAY_UNAVAILABLE");
          return;
        }
        json2(
          response,
          status,
          status === 413 ? "REQUEST_TOO_LARGE" : status === 408 ? "REQUEST_BODY_TIMEOUT" : "REQUEST_UNAVAILABLE",
          status === 413 ? `\u8ACB\u6C42\u5167\u5BB9\u4E0D\u53EF\u8D85\u904E ${bodyMaximum} bytes\u3002` : "\u8ACB\u6C42\u672A\u80FD\u5B8C\u6210\uFF0C\u8ACB\u4FDD\u7559\u8F38\u5165\u4E26\u6838\u5C0D\u64CD\u4F5C\u7D50\u679C\u3002",
          true,
          uploadSent && status >= 500
        );
      } finally {
        releaseUpload?.();
        releaseMcp?.();
        clearTimeout(uploadTimer);
        clearTimeout(mcpTimer);
        request.off("aborted", abort);
        response.off("close", abort);
      }
      return;
    }
    if (!["GET", "HEAD"].includes(request.method || "")) {
      response.setHeader("Allow", "GET, HEAD");
      json2(response, 405, "METHOD_NOT_ALLOWED", "\u6B64\u8CC7\u6E90\u53EA\u63A5\u53D7\u8B80\u53D6\u3002", true);
      return;
    }
    try {
      const directory = await root;
      if (!directory) throw new Error("Missing static directory");
      async function publicFile(relative) {
        try {
          const candidate = await realpath(path.join(directory, relative));
          if (!candidate.startsWith(directory + path.sep)) return null;
          if (!safePath("/" + path.relative(directory, candidate))) return null;
          const info = await stat(candidate);
          return info.isFile() ? { candidate, info } : null;
        } catch {
          return null;
        }
      }
      let file = await publicFile(pathname === "/" ? "index.html" : pathname.slice(1));
      if (!file && !path.extname(pathname) && !pathname.startsWith("/assets/") && acceptsHtml(request.headers.accept)) file = await publicFile("index.html");
      if (!file) {
        json2(response, 404, "NOT_FOUND", "\u627E\u4E0D\u5230\u9019\u500B\u8CC7\u6E90\u3002");
        return;
      }
      const extension = path.extname(file.candidate).toLowerCase();
      if (!MIME.has(extension)) {
        json2(response, 404, "NOT_FOUND", "\u627E\u4E0D\u5230\u9019\u500B\u8CC7\u6E90\u3002");
        return;
      }
      const immutable = /^\/assets\/.+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/i.test(pathname);
      response.writeHead(200, {
        "Content-Type": MIME.get(extension),
        "Content-Length": file.info.size,
        "Cache-Control": extension === ".html" || pathname === "/sw.js" ? "no-store" : immutable ? "public, max-age=31536000, immutable" : "no-cache"
      });
      if (request.method === "HEAD") {
        response.end();
        return;
      }
      await pipeline(createReadStream(file.candidate), response);
    } catch {
      if (response.headersSent) response.destroy();
      else json2(response, 503, "PREVIEW_UNAVAILABLE", "\u9810\u89BD\u7DB2\u9801\u66AB\u6642\u672A\u80FD\u63D0\u4F9B\u3002");
    }
  });
  server.headersTimeout = 1e4;
  server.requestTimeout = 65e3;
  server.keepAliveTimeout = 5e3;
  return server;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be between 1 and 65535.");
  const server = createRailwayPreviewServer();
  server.listen(port, "0.0.0.0", () => console.log(`Railway frontend preview listening on ${port}.`));
  process.once("SIGTERM", () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5e3).unref();
  });
}
export {
  createRailwayPreviewServer
};
