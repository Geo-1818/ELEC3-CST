import { notFound } from "../utils/errors.js";

export function createNotificationsController(db) {
  return {
    list(req, res) {
      const notifications = db.prepare(`
        SELECT id,title,message,entity_type,entity_id,read,created_at
        FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 30
      `).all(req.user.id);
      res.json({
        unreadCount: notifications.filter((notification) => notification.read === 0).length,
        notifications
      });
    },
    markRead(req, res, next) {
      const id = Number(req.params.id);
      const result = db.prepare("UPDATE notifications SET read=1 WHERE id=? AND user_id=?").run(id, req.user.id);
      if (result.changes !== 1) return next(notFound("Notification"));
      res.status(204).send();
    }
  };
}
