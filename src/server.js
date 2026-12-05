import { openDatabase, initializeSchema } from "./db/database.js";
import { createApp } from "./app.js";

const db = openDatabase();
initializeSchema(db);

const userCount = db.prepare("SELECT COUNT(*) AS count FROM users").get().count;
if (userCount === 0) {
  await import("./db/seed.js");
}

const app = createApp(db);
const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`Fish Supplier Tracker listening on http://localhost:${port}`));
