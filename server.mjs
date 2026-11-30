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
function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store, max-age=0",
      "Netlify-CDN-Cache-Control": "no-store",
      "CDN-Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers
    }
  });
}
function failure(status, code, error, outcomeUnknown = false, headers) {
  return json({ error, code, outcomeUnknown }, status, headers);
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
  } catch (error) {
    void reader.cancel().catch(() => {
    });
    throw error;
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
    const upstream = await (options.fetcher ?? fetch)(LEGACY_ORIGIN + url.pathname, {
      method: request.method,
      headers: { Accept: "application/json", ...isPost ? { "Content-Type": "application/json" } : {} },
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
var MAX_BODY_BYTES = 5 * 1024 * 1024;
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
function json2(response, status, code, message, close = false) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...close ? { Connection: "close" } : {}
  });
  response.end(JSON.stringify({ code, error: message }));
}
function readBody(request, limit, timeoutMs) {
  return new Promise((resolve, reject) => {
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
      request.off("error", error);
      request.off("aborted", aborted);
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
    const error = () => fail(400);
    const aborted = () => fail(400);
    const timer = setTimeout(() => fail(408), timeoutMs);
    request.on("data", data);
    request.once("end", end);
    request.once("error", error);
    request.once("aborted", aborted);
  });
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
  bodyLimit = MAX_BODY_BYTES,
  bodyTimeoutMs = 1e4,
  env = process.env
} = {}) {
  const runtimeScript = railwayPublicConfigScript(readRailwayPublicConfig(env));
  const root = realpath(staticDir).then(async (directory) => (await stat(path.join(directory, "index.html"))).isFile() ? directory : null).catch(() => null);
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
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      const controller = new AbortController();
      const abort = () => controller.abort();
      request.once("aborted", abort);
      response.once("close", abort);
      try {
        if (["GET", "HEAD"].includes(request.method || "") && (request.headers["transfer-encoding"] || Number(request.headers["content-length"] || 0) > 0)) {
          throw Object.assign(new Error("Read requests cannot contain a body"), { status: 400 });
        }
        const body = ["GET", "HEAD"].includes(request.method || "") ? void 0 : await readBody(request, Math.min(bodyLimit, MAX_BODY_BYTES), bodyTimeoutMs);
        const headers = new Headers();
        if (request.headers["content-type"]) headers.set("Content-Type", request.headers["content-type"]);
        const apiRequest = new Request(`http://railway-preview.local${rawUrl}`, {
          method: request.method,
          headers,
          signal: controller.signal,
          ...body === void 0 ? {} : { body }
        });
        const result = await apiHandler(apiRequest);
        if (response.destroyed) return;
        result.headers.forEach((value, key) => response.setHeader(key, value));
        response.writeHead(result.status);
        if (request.method === "HEAD" || !result.body) {
          await result.body?.cancel();
          response.end();
        } else await pipeline(Readable.fromWeb(result.body), response);
      } catch (error) {
        if (response.headersSent) {
          response.destroy();
          return;
        }
        const status = [400, 408, 413].includes(error?.status) ? error.status : 502;
        json2(
          response,
          status,
          status === 413 ? "REQUEST_TOO_LARGE" : status === 408 ? "REQUEST_BODY_TIMEOUT" : "REQUEST_UNAVAILABLE",
          status === 413 ? "\u8ACB\u6C42\u5167\u5BB9\u4E0D\u53EF\u8D85\u904E 5 MiB\u3002" : "\u8ACB\u6C42\u672A\u80FD\u5B8C\u6210\uFF0C\u8ACB\u4FDD\u7559\u8F38\u5165\u4E26\u6838\u5C0D\u64CD\u4F5C\u7D50\u679C\u3002",
          true
        );
      } finally {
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
