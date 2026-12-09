import type { IncomingMessage, ServerResponse } from "node:http";
import multer from "multer";
import {
  extractFileFromBase64Body,
  MAX_OFFLINE_IMAGE_BYTES,
  normalizeUploadedMimeType,
  runOfflinePhotoGrading
} from "../server/offlineGraderCore";

export const config = {
  api: {
    bodyParser: false
  },
  maxDuration: 60
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_OFFLINE_IMAGE_BYTES
  }
});

function sendJson(res: ServerResponse, statusCode: number, payload: Record<string, any>) {
  if (res.headersSent) return;
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

function readRawJsonBody(req: IncomingMessage, maxBytes: number): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    req.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error("Payload too large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error("Invalid JSON body"), { statusCode: 400 }));
      }
    });

    req.on("error", (err) => reject(err));
  });
}

function parseMultipart(req: any, res: any): Promise<void> {
  return new Promise((resolve, reject) => {
    upload.single("file")(req, res, (err: any) => {
      if (err) reject(err);
      else resolve();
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

export default async function handler(req: IncomingMessage & { body?: any; file?: any }, res: ServerResponse) {
  applyCorsHeaders(req, res);

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== "POST") {
    sendJson(res, 405, {
      success: false,
      error: "Metode tidak diizinkan. Gunakan POST untuk koreksi foto."
    });
    return;
  }

  try {
    const contentType = String(req.headers["content-type"] || "").toLowerCase();
    let body: any = {};
    let fileBuffer: Buffer | null = null;
    let mimeType = "image/jpeg";

    if (contentType.includes("multipart/form-data")) {
      try {
        await parseMultipart(req, res);
      } catch (err: any) {
        const isSizeErr = err?.code === "LIMIT_FILE_SIZE";
        sendJson(res, 200, {
          success: false,
          errorCode: isSizeErr ? "PAYLOAD_TOO_LARGE" : "BAD_UPLOAD",
          retryable: !isSizeErr,
          error: isSizeErr
            ? "Ukuran foto terlalu besar (maksimal 20 MB). Kompres atau ambil ulang foto dengan resolusi standar."
            : "Gagal membaca unggahan foto. Silakan coba ulang."
        });
        return;
      }
      body = req.body || {};
      if (req.file) {
        fileBuffer = req.file.buffer;
        mimeType = normalizeUploadedMimeType(req.file.mimetype, req.file.originalname);
      }
    } else {
      if (req.body && typeof req.body === "object" && Object.keys(req.body).length > 0) {
        body = req.body;
      } else {
        try {
          body = await readRawJsonBody(req, 25 * 1024 * 1024);
        } catch (err: any) {
          const code = Number(err?.statusCode) || 400;
          sendJson(res, 200, {
            success: false,
            errorCode: code === 413 ? "PAYLOAD_TOO_LARGE" : "BAD_JSON",
            retryable: code !== 413,
            error:
              code === 413
                ? "Ukuran foto terlalu besar. Silakan gunakan foto dengan resolusi lebih kecil."
                : "Format data koreksi tidak valid. Silakan coba kirim ulang."
          });
          return;
        }
      }
      const extracted = extractFileFromBase64Body(body);
      fileBuffer = extracted.fileBuffer;
      mimeType = extracted.mimeType;
    }

    const outcome = await runOfflinePhotoGrading({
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

    sendJson(res, outcome.httpStatus, outcome.payload);
  } catch (err: any) {
    console.error("[Serverless Grade Offline Photo Error]:", err?.message || err);
    sendJson(res, 200, {
      success: false,
      errorCode: "SERVER_ERROR",
      retryable: true,
      error: "Terjadi kesalahan server saat memproses koreksi foto. Silakan coba lagi."
    });
  }
}
