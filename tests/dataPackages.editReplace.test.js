/**
 * Proof (#285): TAK's `PUT /Marti/api/sync/metadata/{hash}/{field}` only accepts
 * Tool and MIMEType and answers 400 for groups/name. Editing a package's groups
 * or title must replace the TAK row (download, delete, re-upload with the new
 * name and Groups) instead of PUTting those fields.
 */
const assert = require("assert");
const path = require("path");
const { Readable } = require("stream");

const takPath = require.resolve(path.join(__dirname, "../services/tak.service"));
const svcPath = require.resolve(path.join(__dirname, "../services/dataPackages.service"));

// In-memory TAK that behaves like Marti for the endpoints the service uses.
function fakeTak(rows, contents, opts = {}) {
  const calls = [];
  const httpErr = (status) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });
  const client = {
    async get(url, cfg = {}) {
      calls.push(["GET", url]);
      if (url === "/Marti/api/files/metadata") {
        return { status: 200, data: { data: rows.map((r) => ({ ...r })) } };
      }
      if (url === "/Marti/sync/content") {
        const buf = contents[cfg.params.hash];
        if (!buf) throw httpErr(404);
        return { status: 200, data: Readable.from([buf]) };
      }
      throw httpErr(404);
    },
    async put(url, body) {
      calls.push(["PUT", url, body]);
      const m = url.match(/^\/Marti\/api\/sync\/metadata\/([^/]+)\/([^/?]+)(\?.*)?$/);
      if (!m) throw httpErr(404);
      const field = m[2];
      if (field === "keywords" || field === "expiration") return { status: 200 };
      if (!/^(tool|mimetype)$/i.test(field)) throw httpErr(400); // real MetadataApi
      for (const r of rows) if (r.hash === m[1]) r.tool = String(body);
      return { status: 200 };
    },
    async post(url, form, cfg = {}) {
      calls.push(["POST", url]);
      if (url !== "/Marti/sync/missionupload") throw httpErr(404); // no OpenTAK API
      if (opts.failUploadName && cfg.params.get("filename") === opts.failUploadName) throw httpErr(500);
      const file = form.get("assetfile");
      const buf = Buffer.from(await file.arrayBuffer());
      const hash = require("crypto").createHash("sha256").update(buf).digest("hex");
      const filename = cfg.params.get("filename");
      if (rows.some((r) => r.hash === hash && r.filename === filename)) throw httpErr(403);
      contents[hash] = buf;
      rows.push({ hash, filename, groups: cfg.params.getAll("Groups").join(","), tool: "public" });
      return { status: 200, data: `https://tak/Marti/sync/content?hash=${hash}` };
    },
    async delete(url) {
      calls.push(["DELETE", url]);
      const h = decodeURIComponent(url.split("/").pop());
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i].hash === h) rows.splice(i, 1);
      delete contents[h];
      return { status: 200, data: { ok: true } };
    },
  };
  return { client, calls };
}

function loadService(tak) {
  const real = require(takPath);
  require.cache[takPath].exports = {
    ...real,
    buildTakAxios: () => tak.client,
    getTakBaseUrl: () => "https://tak.example:8443",
    isTakConfigured: () => true,
    ensureTakCaAvailable: async () => {},
  };
  delete require.cache[svcPath];
  const svc = require(svcPath);
  require.cache[takPath].exports = real;
  return svc;
}

async function main() {
  const buf = Buffer.from("PK fake package bytes");
  const hash = require("crypto").createHash("sha256").update(buf).digest("hex");
  const freshRows = () => [
    { hash, filename: "Pkg One", groups: "Group A", tool: "private" },
    { hash, filename: "Pkg Twin", groups: "Group T", tool: "private" },
  ];

  // Groups change: saves, keeps the name, keeps the twin row.
  {
    const rows = freshRows();
    const tak = fakeTak(rows, { [hash]: buf });
    const svc = loadService(tak);
    const out = await svc.updateDataPackageMetadata(hash, {
      title: "Pkg One",
      groups: ["Group A", "Group B"],
      priorName: "Pkg One",
    });
    assert.strictEqual(out.replaced, true);
    assert.deepStrictEqual(out.groups, ["Group A", "Group B"]);
    const one = rows.find((r) => r.filename === "Pkg One");
    assert.ok(one, "edited row is back");
    assert.strictEqual(one.groups, "Group A,Group B");
    assert.ok(rows.find((r) => r.filename === "Pkg Twin" && r.groups === "Group T"), "twin kept");
    assert.strictEqual(rows.length, 2);
    assert.ok(
      !tak.calls.some((c) => c[0] === "PUT" && /\/(groups|name|filename)$/.test(c[1])),
      "never PUTs groups/name (TAK answers 400)"
    );
    assert.ok(
      tak.calls.some((c) => c[0] === "PUT" && /\/tool$/.test(c[1]) && c[2] === "private"),
      "tool restored on the re-uploaded row"
    );
  }

  // Title change: renamed, groups kept.
  {
    const rows = freshRows();
    const tak = fakeTak(rows, { [hash]: buf });
    const svc = loadService(tak);
    const out = await svc.updateDataPackageMetadata(hash, {
      title: "Pkg Renamed",
      groups: ["Group A"],
      priorName: "Pkg One",
    });
    assert.strictEqual(out.title, "Pkg Renamed");
    assert.ok(rows.find((r) => r.filename === "Pkg Renamed" && r.groups === "Group A"));
    assert.ok(!rows.find((r) => r.filename === "Pkg One"), "old name gone");
    assert.strictEqual(rows.length, 2);
  }

  // Nothing changed (e.g. only expiration edited): no delete, no upload.
  {
    const rows = freshRows();
    const tak = fakeTak(rows, { [hash]: buf });
    const svc = loadService(tak);
    const out = await svc.updateDataPackageMetadata(hash, {
      title: "Pkg One",
      groups: ["Group A"],
      priorName: "Pkg One",
      expiration: Date.now() + 86400000,
    });
    assert.strictEqual(out.replaced, false);
    assert.ok(!tak.calls.some((c) => c[0] === "DELETE" || c[0] === "POST"));
  }

  // Failed re-upload puts the original row back and reports the error.
  {
    const rows = freshRows();
    const tak = fakeTak(rows, { [hash]: buf }, { failUploadName: "Bad Name" });
    const svc = loadService(tak);
    await assert.rejects(
      svc.updateDataPackageMetadata(hash, { title: "Bad Name", groups: ["Group A"], priorName: "Pkg One" }),
      /HTTP 500/
    );
    assert.ok(rows.find((r) => r.filename === "Pkg One" && r.groups === "Group A"), "original restored");
    assert.ok(rows.find((r) => r.filename === "Pkg Twin"), "twin restored");
  }

  // Unknown prior name: 404-style error, nothing deleted.
  {
    const rows = freshRows();
    const tak = fakeTak(rows, { [hash]: buf });
    const svc = loadService(tak);
    await assert.rejects(
      svc.updateDataPackageMetadata(hash, { groups: ["Group B"], priorName: "Nope" }),
      (err) => err.code === "NOT_FOUND"
    );
    assert.strictEqual(rows.length, 2);
  }

  // Routes pass the clicked row's name so twins resolve correctly.
  const fs = require("fs");
  const routeSrc = fs.readFileSync(path.join(__dirname, "../routes/dataPackages.routes.js"), "utf8");
  assert.ok(/priorName:\s*fileNameHint/.test(routeSrc), "edit route passes priorName");
  const renameSrc = fs.readFileSync(path.join(__dirname, "../services/groupRenamePropagate.service.js"), "utf8");
  assert.ok(/priorName:/.test(renameSrc), "group-rename job passes priorName");
}

main().then(
  () => console.log("dataPackages.editReplace.test.js: ok"),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
