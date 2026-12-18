export function architecture(_req, res) {
  res.sendFile("architecture.html", { root: "docs" });
}

export function comparison(_req, res) {
  res.sendFile("compare.html", { root: "public" });
}

export function home(_req, res) {
  res.sendFile("index.html", { root: "public" });
}

export function sitemap(req, res) {
  const configuredBaseUrl = process.env.APP_BASE_URL?.trim();
  const baseUrl = (configuredBaseUrl || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");
  const escapeXml = (value) => String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
  const paths = ["/", "/architecture", "/compare"];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map((path) => `  <url><loc>${escapeXml(`${baseUrl}${path}`)}</loc></url>`).join("\n")}
</urlset>`;
  res.type("application/xml").send(xml);
}
