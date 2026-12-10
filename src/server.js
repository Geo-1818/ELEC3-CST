import { openDatabase, initializeSchema } from "./db/database.js";
import { createApp } from "./app.js";
import { getJwtSecret } from "./middleware/auth.js";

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

app.listen(port, host, () => {
  console.log(`Fish Supplier Tracker listening on http://${host}:${port}`);
});
