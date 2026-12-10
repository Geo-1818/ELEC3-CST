import fs from "node:fs";
import path from "node:path";

const logDirectory = path.resolve("logs");
const requestLogPath = path.join(logDirectory, "requests.log");

// Create the log directory once at startup; request logging itself stays non-blocking.
fs.mkdirSync(logDirectory, { recursive: true });

export function recordCallDuration(label, durationMs) {
  const line = `${new Date().toISOString()} ${label} ${durationMs}ms\n`;
  fs.appendFile(requestLogPath, line, (error) => {
    if (error) console.error("Could not write request log", error);
  });
}

export function requestLogger(req, res, next) {
  const start = Date.now();
  res.on("finish", () => {
    const line = `${new Date().toISOString()} ${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - start}ms\n`;
    fs.appendFile(requestLogPath, line, (error) => {
      if (error) console.error("Could not write request log", error);
    });
  });
  next();
}
