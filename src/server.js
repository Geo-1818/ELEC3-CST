import { openDatabase, initializeSchema } from "./db/database.js";
import { createApp } from "./app.js";
import { getJwtSecret } from "./middleware/auth.js";
import { spawn } from "node:child_process";
import fs from "node:fs";

if (fs.existsSync(".env")) process.loadEnvFile(".env");

getJwtSecret();

const db = openDatabase();
initializeSchema(db);

const userCount = db.prepare("SELECT COUNT(*) AS count FROM users").get().count;
if (userCount === 0) {
  await import("./db/seed.js");
}

const app = createApp(db);
const port = Number(process.env.PORT) || 3000;
const host = "0.0.0.0";
const localUrl = `http://localhost:${port}`;

app.listen(port, host, () => {
  console.log(`Fish Supplier Tracker listening at ${localUrl}`);

  if (process.stdout.isTTY && process.env.NODE_ENV !== "production" && process.env.CI !== "true") {
    const command = process.platform === "win32" ? "cmd.exe" : process.platform === "darwin" ? "open" : "xdg-open";
    const args = process.platform === "win32"
      ? ["/c", "start", "", localUrl]
      : [localUrl];
    const browser = spawn(command, args, { detached: true, stdio: "ignore" });
    browser.once("error", (error) => {
      console.error(`Could not open a browser automatically: ${error.message}`);
    });
    browser.unref();
  }
});
