import fs from "node:fs";
import path from "node:path";

export function requestLogger(req, res, next) {
  const start = Date.now();
  res.on("finish", () => {
    const line = `${new Date().toISOString()} ${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - start}ms\n`;
    const directory = "./logs";
    fs.mkdirSync(directory, { recursive: true });
    fs.appendFile(path.join(directory, "requests.log"), line, (error) => {
      if (error) console.error("Could not write request log", error);
    });
  });
  next();
}
