// Security: domutils before 4.1.0 has CVE-2026-145158/145164/145165/145166/145167/145168 (DoS).
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const lock = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package-lock.json'), 'utf8'));
const v = lock.packages['node_modules/domutils'].version.split('.').map(Number);
assert.ok(v[0] > 4 || (v[0] === 4 && v[1] >= 1), `domutils ${v.join('.')} is below the fixed 4.1.0`);
console.log('lockfile.domutils.test.js passed');
