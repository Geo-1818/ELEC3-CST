export function health(_req, res) {
  res.json({ status: "ok", service: "fish-supplier-tracker" });
}
