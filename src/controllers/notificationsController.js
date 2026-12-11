import { notFound } from "../utils/errors.js";

export function createNotificationsController(db) {
  return {
    list(req, res) {
      const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
      const notifications = db.prepare(`
        SELECT id,title,message,read,created_at
        FROM notifications
        WHERE user_id=?
        ORDER BY created_at DESC,id DESC
        LIMIT ?
      `).all(req.user.id, limit);
      const unreadCount = db.prepare("SELECT COUNT(*) AS count FROM notifications WHERE user_id=? AND read=0")
        .get(req.user.id).count;
      res.json({ notifications, unreadCount });
    },
    markRead(req, res, next) {
      const id = Number(req.params.id);
      const result = db.prepare("UPDATE notifications SET read=1 WHERE id=? AND user_id=?").run(id, req.user.id);
      if (result.changes === 0) {
        const notification = db.prepare("SELECT id,read FROM notifications WHERE id=? AND user_id=?").get(id, req.user.id);
        if (!notification) return next(notFound("Notification"));
      }
      res.json({ id, read: 1 });
    },
    markAllRead(req, res) {
      const result = db.prepare("UPDATE notifications SET read=1 WHERE user_id=? AND read=0").run(req.user.id);
      res.json({ updated: result.changes });
    }
  };
}
