export function architecture(_req, res) {
  res.sendFile("architecture.html", { root: "docs" });
}

export function comparison(_req, res) {
  res.sendFile("compare.html", { root: "public" });
}

export function home(_req, res) {
  res.sendFile("index.html", { root: "public" });
}
