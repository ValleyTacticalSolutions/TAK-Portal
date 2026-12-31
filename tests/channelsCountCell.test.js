/**
 * Data Packages and Data Sync tables show a count ("1 Group / Channel",
 * "10 Groups / Channels") like the Templates page, not the list of channel names.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");

function loadFormatter(viewFile) {
  const src = fs.readFileSync(path.join(__dirname, "../views", viewFile), "utf8");
  const pick = (name) => {
    const m = src.match(new RegExp("  function " + name + "\\([\\s\\S]*?\\n  \\}"));
    assert.ok(m, `${viewFile}: ${name} not found`);
    return m[0];
  };
  return new Function(pick("esc") + "\n" + pick("formatChannelsCellHtml") + "\nreturn formatChannelsCellHtml;")();
}

for (const view of ["data-package.ejs", "data-sync.ejs"]) {
  const fmt = loadFormatter(view);
  const one = fmt(["Alpha"]);
  assert.ok(one.includes(">1 Group / Channel<"), `${view}: single count`);
  assert.ok(!one.includes(">Alpha<"), `${view}: name not listed`);
  const many = fmt(Array.from({ length: 10 }, (_, i) => "G" + i));
  assert.ok(many.includes(">10 Groups / Channels<"), `${view}: plural count`);
  assert.ok(fmt(['A"<b>']).includes('title="A&quot;&lt;b&gt;"'), `${view}: names escaped in tooltip`);
  assert.ok(!fs.readFileSync(path.join(__dirname, "../views", view), "utf8").includes("channel-item"), `${view}: old list markup gone`);
}

console.log("channelsCountCell: ok");
