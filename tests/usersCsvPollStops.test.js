const assert = require("assert");
const fs = require("fs");
const path = require("path");

const src = fs.readFileSync(path.join(__dirname, "..", "views", "users.ejs"), "utf8");
const start = src.indexOf("const poll = async () => {");
const end = src.indexOf("} catch (err) {", start);
const block = src.slice(start, end);

// poll() reports whether the job finished; the interval is only created when it has not.
assert(/return false;/.test(block), "poll returns false while running");
assert((block.match(/return true;/g) || []).length >= 2, "poll returns true on failed and done");
assert(/const finished = await poll\(\);\s*\n\s*if \(!finished\) pollTimer = setInterval/.test(block),
  "setInterval must only start when the first poll did not finish the job");
assert(!/await poll\(\);\s*\n\s*pollTimer = setInterval/.test(block), "no unconditional setInterval after first poll");
console.log("usersCsvPollStops ok");
