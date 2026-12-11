export function createSuppliersController(db) {
  return {
    list(_req, res) {
      res.json(db.prepare(`
        SELECT s.*,u.name,u.email,u.active AS user_active
        FROM suppliers s JOIN users u ON u.id=s.user_id
        WHERE s.active=1 AND u.active=1 AND u.role='supplier'
        ORDER BY s.id
      `).all());
    }
  };
}
