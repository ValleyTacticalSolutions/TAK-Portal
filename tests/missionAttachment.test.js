const assert = require("assert");
const fs = require("fs");
const path = require("path");
const att = require("../services/missionAttachment.service");

// Renderable types open inline; anything that could run script downloads instead.
const pdf = att.describeAttachment({ hash: "h1", name: "plan.pdf" }, "h1");
assert.strictEqual(pdf.disposition, "inline");
assert.strictEqual(pdf.contentType, "application/pdf");
const png = att.describeAttachment({ hash: "h2", name: "pic.PNG" }, "h2");
assert.deepStrictEqual([png.disposition, png.contentType], ["inline", "image/png"]);
for (const name of ["x.html", "x.svg", "x.xml", "x.js", "x.exe", "x.docx"]) {
  const d = att.describeAttachment({ hash: "h", name }, "h");
  assert.strictEqual(d.disposition, "attachment", name + " must download, not render");
  assert.strictEqual(d.contentType, "application/octet-stream");
}
// A claimed mime type cannot make an html/svg file render inline.
assert.strictEqual(
  att.describeAttachment({ hash: "h", name: "x.html", mimeType: "text/html" }, "h").disposition,
  "attachment"
);
assert.strictEqual(
  att.safeFileName(["a/b", "\\", '"c', "\r\n.pdf"].join("")),
  "a_b_c.pdf",
  "path separators, quotes and CR/LF are stripped from the filename"
);

// Only hashes the mission lists can be fetched.
const mission = { contents: [{ data: { hash: "ABC123", name: "a.pdf" } }] };
assert.ok(att.findAttachmentEntry(mission, "abc123"), "listed hash is found (case-insensitive)");
assert.strictEqual(att.findAttachmentEntry(mission, "other"), null, "unlisted hash is refused");
assert.strictEqual(att.findAttachmentEntry(mission, ""), null);

// Headers: nosniff always, sandbox CSP except for PDFs.
function fakeRes() {
  const h = {};
  return { h, setHeader: (k, v) => (h[k] = v) };
}
const r1 = fakeRes();
att.applyAttachmentHeaders(r1, png, 10);
assert.strictEqual(r1.h["X-Content-Type-Options"], "nosniff");
assert.ok(/sandbox/.test(r1.h["Content-Security-Policy"]));
const r2 = fakeRes();
att.applyAttachmentHeaders(r2, pdf, 10);
assert.strictEqual(r2.h["Content-Security-Policy"], undefined, "PDF viewer needs no sandbox CSP");

// Route and client wiring.
const root = path.join(__dirname, "..");
const routes = fs.readFileSync(path.join(root, "routes/map.routes.js"), "utf8");
assert.ok(routes.includes('"/missions/:missionName/attachment/:hash"'), "attachment route exists");
const client = fs.readFileSync(path.join(root, "client/map/legacy/map-missions.js"), "utf8");
assert.ok(client.includes('"/attachment/"'), "attachment rows link to the route");
assert.ok(client.includes('nameEl.target = "_blank"'), "attachments open in a new tab");
assert.ok(client.includes('"noopener noreferrer"'), "new-tab link is noopener");
const css = fs.readFileSync(path.join(root, "public/map.css"), "utf8");
assert.ok(css.includes("a.map-mission-item-link"), "link style exists");

console.log("missionAttachment.test.js OK");
