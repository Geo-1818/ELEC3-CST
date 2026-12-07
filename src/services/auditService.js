import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

export const orderEvents = new EventEmitter();

export function attachOrderAudit(db) {
  orderEvents.removeAllListeners("order.created");
  orderEvents.on("order.created", (event) => {
    db.prepare("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,details) VALUES (?,?,?,?,?)")
      .run(event.userId, "ORDER_CREATED", "order", event.orderId, JSON.stringify({ orderCode: event.orderCode }));
    fs.mkdirSync(path.join(process.cwd(), "logs"), { recursive: true });
    fs.appendFile(path.join(process.cwd(), "logs", "audit.log"), `${new Date().toISOString()} order.created ${event.orderId}\n`, (error) => {
      if (error) console.error("Could not write audit log", error);
    });
  });
}
