import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import multer from "multer";
import {
  extractFileFromBase64Body,
  MAX_OFFLINE_IMAGE_BYTES,
  normalizeUploadedMimeType,
  resolveServerGeminiApiKey,
  runOfflinePhotoGrading
} from "../server/offlineGraderCore.js";

export const config = {
  api: {
    bodyParser: false
  },
  maxDuration: 60
};

const STREAM_READ_TIMEOUT_MS = 18_000;
const MAX_JSON_BODY_BYTES = 25 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_OFFLINE_IMAGE_BYTES
  }
});

function createRequestId(): string {
  return `og_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
}

function logDiag(
  level: "info" | "warn" | "error",
  requestId: string,
  stage: string,
  meta: Record<string, unknown> = {}
) {
  const entry = {
    tag: "OfflineGraderVercel",
    requestId,
    stage,
    ts: new Date().toISOString(),
    ...meta
  };
  const line = JSON.stringify(entry);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

function safeErrorText(err: unknown): string {
  if (!err) return "Unknown error";
  if (typeof err === "string") return err.slice(0, 260);
  if (err instanceof Error) return (err.message || err.name || "Error").slice(0, 260);
  if (typeof err === "object") {
    const o = err as Record<string, unknown>;
    const candidate = o.message ?? o.error ?? o.code ?? o.statusText;
    if (typeof candidate === "string" && candidate.trim()) return candidate.slice(0, 260);
    try {
      return JSON.stringify(o).slice(0, 260);
    } catch {
      return "Unserializable error object";
    }
  }
  return String(err).slice(0, 260);
}

function sendJson(res: ServerResponse, statusCode: number, payload: Record<string, any>) {
  if (res.headersSent) return;
  // Guarantee `error` is always a plain readable string (never an object causing [object Object])
  const safePayload = { ...payload };
  if (safePayload.error !== undefined && typeof safePayload.error !== "string") {
    safePayload.error = safeErrorText(safePayload.error);
  }
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(JSON.stringify(safePayload));
}

function readStreamToBuffer(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finishErr = (err: Error & { statusCode?: number; code?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };

    const timer = setTimeout(() => {
      const err = Object.assign(new Error("Request body read timeout"), {
        statusCode: 408,
        code: "BODY_TIMEOUT"
      });
      finishErr(err);
    }, STREAM_READ_TIMEOUT_MS);

    req.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        const err = Object.assign(new Error("Payload too large"), {
          statusCode: 413,
          code: "PAYLOAD_TOO_LARGE"
        });
        req.destroy();
        finishErr(err);
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(Buffer.concat(chunks));
    });

    req.on("aborted", () => {
      finishErr(
        Object.assign(new Error("Upload aborted by client"), {
          statusCode: 400,
          code: "UPLOAD_ABORTED"
        })
      );
    });

    req.on("error", (err) => {
      finishErr(err as Error & { statusCode?: number; code?: string });
    });
  });
}

/**
 * Safely read JSON payload on BOTH raw Node streams AND Vercel `@vercel/node`
 * (where `req.body` may already be pre-parsed as an object, string, or Buffer,
 * and attempting to re-read an already-ended stream would hang until 504 timeout!).
 */
async function readJsonPayloadSafe(
  req: IncomingMessage & { body?: any; rawBody?: Buffer | string },
  maxBytes: number
): Promise<Record<string, any>> {
  let preParsed: any;
  let hasPreParsed = false;

  // Check `req.body` safely inside try/catch (Vercel lazy getter throws if malformed JSON)
  if ("body" in req) {
    try {
      preParsed = req.body;
      if (preParsed !== undefined && preParsed !== null) {
        hasPreParsed = true;
      }
    } catch (bodyErr: any) {
      throw Object.assign(new Error(`Invalid pre-parsed JSON body: ${safeErrorText(bodyErr)}`), {
        statusCode: 400,
        code: "BAD_JSON"
      });
    }
  }

  if (hasPreParsed) {
    // Already a plain JS object — NEVER call JSON.parse on it!
    if (typeof preParsed === "object" && !Buffer.isBuffer(preParsed) && !Array.isArray(preParsed)) {
      if (Object.keys(preParsed).length > 0 || req.readableEnded) {
        return preParsed;
      }
    } else if (typeof preParsed === "string") {
      const trimmed = preParsed.trim();
      if (!trimmed) return {};
      try {
        const parsed = JSON.parse(trimmed);
        return parsed && typeof parsed === "object" ? parsed : {};
      } catch {
        throw Object.assign(new Error("Invalid JSON string body"), {
          statusCode: 400,
          code: "BAD_JSON"
        });
      }
    } else if (Buffer.isBuffer(preParsed)) {
      if (preParsed.length > maxBytes) {
        throw Object.assign(new Error("Payload too large"), {
          statusCode: 413,
          code: "PAYLOAD_TOO_LARGE"
        });
      }
      const trimmed = preParsed.toString("utf8").trim();
      if (!trimmed) return {};
      try {
        const parsed = JSON.parse(trimmed);
        return parsed && typeof parsed === "object" ? parsed : {};
      } catch {
        throw Object.assign(new Error("Invalid JSON buffer body"), {
          statusCode: 400,
          code: "BAD_JSON"
        });
      }
    }
  }

  if (req.rawBody) {
    const rawStr = Buffer.isBuffer(req.rawBody)
      ? req.rawBody.toString("utf8").trim()
      : String(req.rawBody).trim();
    if (!rawStr) return {};
    try {
      const parsed = JSON.parse(rawStr);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      throw Object.assign(new Error("Invalid rawBody JSON"), {
        statusCode: 400,
        code: "BAD_JSON"
      });
    }
  }

  // Guard against hanging forever if Vercel already drained the stream
  if (req.readableEnded) {
    return {};
  }

  const buf = await readStreamToBuffer(req, maxBytes);
  const raw = buf.toString("utf8").trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    throw Object.assign(new Error("Invalid JSON body"), {
      statusCode: 400,
      code: "BAD_JSON"
    });
  }
}

function parseMultipartSafe(req: any, res: any): Promise<void> {
  return new Promise((resolve, reject) => {
    let targetReq = req;
    // If Vercel already ended the request stream and stored bytes in req.body/rawBody, replay via Readable
    if (req.readableEnded) {
      const existingBuf = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.isBuffer(req.rawBody)
          ? req.rawBody
          : typeof req.body === "string"
            ? Buffer.from(req.body, "latin1")
            : null;
      if (!existingBuf || existingBuf.length === 0) {
        reject(
          Object.assign(new Error("Multipart stream already consumed without buffer"), {
            code: "STREAM_ENDED"
          })
        );
        return;
      }
      const replay: any = Readable.from(existingBuf);
      replay.headers = req.headers;
      replay.method = req.method;
      replay.url = req.url;
      targetReq = replay;
    }

    upload.single("file")(targetReq, res, (err: any) => {
      if (err) {
        reject(err);
        return;
      }
      if (targetReq !== req) {
        req.body = targetReq.body;
        req.file = targetReq.file;
      }
      resolve();
    });
  });
}

function applyCorsHeaders(req: IncomingMessage, res: ServerResponse) {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
  if (origin && origin !== "null") {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Origin, X-Requested-With, Content-Type, Accept, Authorization, Cache-Control"
  );
  res.setHeader("Access-Control-Max-Age", "86400");
}

export default async function handler(
  req: IncomingMessage & { body?: any; rawBody?: Buffer | string; file?: any },
  res: ServerResponse
) {
  const requestId = createRequestId();
  const startedAt = Date.now();
  applyCorsHeaders(req, res);
  res.setHeader("X-Request-Id", requestId);

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== "POST") {
    sendJson(res, 405, {
      success: false,
      requestId,
      errorCode: "METHOD_NOT_ALLOWED",
      retryable: false,
      error: "Metode tidak diizinkan. Gunakan POST untuk koreksi foto."
    });
    return;
  }

  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  const contentLength = Number(req.headers["content-length"] || 0) || 0;
  const transport = contentType.includes("multipart/form-data") ? "multipart" : "json";

  logDiag("info", requestId, "receive_request", {
    transport,
    contentLength,
    readableEnded: Boolean(req.readableEnded),
    apiKeyConfigured: Boolean(resolveServerGeminiApiKey())
  });

  try {
    let body: Record<string, any> = {};
    let fileBuffer: Buffer | null = null;
    let mimeType = "image/jpeg";

    if (transport === "multipart") {
      try {
        await parseMultipartSafe(req, res);
      } catch (err: any) {
        const isSizeErr = err?.code === "LIMIT_FILE_SIZE";
        logDiag("warn", requestId, "parse_multipart_failed", {
          code: err?.code || "BAD_UPLOAD",
          reason: safeErrorText(err)
        });
        sendJson(res, 200, {
          success: false,
          requestId,
          errorCode: isSizeErr ? "PAYLOAD_TOO_LARGE" : "BAD_UPLOAD",
          retryable: !isSizeErr,
          error: isSizeErr
            ? "Ukuran foto terlalu besar. Kompres atau ambil ulang foto dengan resolusi standar."
            : "Foto gagal dikirim ke server (format multipart tidak terbaca). Sistem akan mencoba mode kirim ulang otomatis."
        });
        return;
      }
      body = req.body && typeof req.body === "object" ? req.body : {};
      if (req.file) {
        fileBuffer = req.file.buffer;
        mimeType = normalizeUploadedMimeType(req.file.mimetype, req.file.originalname);
      }
    } else {
      try {
        body = await readJsonPayloadSafe(req, MAX_JSON_BODY_BYTES);
      } catch (err: any) {
        const code = Number(err?.statusCode) || 400;
        const errCode =
          code === 413
            ? "PAYLOAD_TOO_LARGE"
            : code === 408
              ? "BODY_TIMEOUT"
              : "BAD_JSON";
        logDiag("warn", requestId, "parse_json_failed", {
          httpStatus: code,
          errorCode: errCode,
          reason: safeErrorText(err)
        });
        sendJson(res, 200, {
          success: false,
          requestId,
          errorCode: errCode,
          retryable: code !== 413,
          error:
            code === 413
              ? "Ukuran foto terlalu besar untuk server hosting (maksimal 4 MB). Gunakan foto dengan resolusi lebih kecil."
              : code === 408
                ? "Foto gagal dikirim karena koneksi lambat (waktu unggah habis). Coba kirim ulang."
                : "Foto gagal dikirim karena format data koreksi tidak valid. Silakan coba kirim ulang."
        });
        return;
      }
      const extracted = extractFileFromBase64Body(body);
      fileBuffer = extracted.fileBuffer;
      mimeType = extracted.mimeType;
    }

    logDiag("info", requestId, "body_parsed", {
      transport,
      imageBytes: fileBuffer ? fileBuffer.length : 0,
      mimeType,
      hasAnswerKey: Boolean(body?.answerKey),
      recheckMode: Boolean(body?.recheckMode)
    });

    const outcome = await runOfflinePhotoGrading({
      requestId,
      fileBuffer,
      mimeType,
      rawAnswerKey: body?.answerKey,
      subject: body?.subject,
      title: body?.title,
      assessmentCategory: body?.assessmentCategory,
      assessmentDate: body?.assessmentDate,
      skipQualityCheck: body?.skipQualityCheck,
      sheetFirstNumber: body?.sheetFirstNumber,
      sheetLastNumber: body?.sheetLastNumber,
      recheckMode: body?.recheckMode,
      previousReadings: body?.previousReadings
    });

    logDiag(outcome.payload?.success ? "info" : "warn", requestId, "response_ready", {
      httpStatus: outcome.httpStatus,
      success: Boolean(outcome.payload?.success),
      photoRejected: Boolean(outcome.payload?.photoRejected),
      ...(outcome.payload?.errorCode ? { errorCode: outcome.payload.errorCode } : {}),
      durationMs: Date.now() - startedAt
    });

    sendJson(res, outcome.httpStatus, {
      ...outcome.payload,
      requestId
    });
  } catch (err: any) {
    logDiag("error", requestId, "unhandled_exception", {
      errorName: err?.name || "Error",
      reason: safeErrorText(err),
      durationMs: Date.now() - startedAt
    });
    sendJson(res, 200, {
      success: false,
      requestId,
      errorCode: "SERVER_ERROR",
      retryable: true,
      error: `Terjadi kesalahan server saat memproses koreksi foto (ID: ${requestId}). Silakan coba lagi.`
    });
  }
}
