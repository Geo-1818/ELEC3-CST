export function createSuppliersController(db) {
  return {
    list(_req, res) {
      res.json(db.prepare("SELECT s.*,u.name,u.email FROM suppliers s JOIN users u ON u.id=s.user_id ORDER BY s.id").all());
    }
  };
}
