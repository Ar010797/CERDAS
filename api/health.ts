import type { IncomingMessage, ServerResponse } from "node:http";

export default function handler(req: IncomingMessage, res: ServerResponse) {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
  if (origin && origin !== "null") {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Origin, X-Requested-With, Content-Type, Accept, Authorization, Cache-Control"
  );
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  const apiKeyConfigured = Boolean(
    [
      process.env.GEMINI_API_KEY,
      process.env.GOOGLE_API_KEY,
      process.env.GOOGLE_GENERATIVE_AI_API_KEY,
      process.env.GEMINI_KEY,
      process.env.GOOGLE_GEMINI_API_KEY,
      process.env.AI_API_KEY
    ].find((v) => {
      const t = String(v || "").trim();
      return Boolean(t && t !== "MY_GEMINI_API_KEY");
    })
  );

  res.statusCode = 200;
  res.end(
    JSON.stringify({
      status: "ok",
      graderReady: apiKeyConfigured,
      apiKeyConfigured,
      runtime: "vercel-serverless"
    })
  );
}
