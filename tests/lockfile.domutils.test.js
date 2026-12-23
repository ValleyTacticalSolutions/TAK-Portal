// Security: domutils <= 4.0.2 has GHSA-42h4-gpjh-8xhf and five related DoS advisories (fixed in 4.1.0).
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const lock = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package-lock.json'), 'utf8'));
const v = lock.packages['node_modules/domutils'].version.split('.').map(Number);
const ok = v[0] > 4 || (v[0] === 4 && v[1] >= 1);
assert.ok(ok, `domutils ${v.join('.')} is in the vulnerable range (<= 4.0.2)`);
console.log('lockfile.domutils.test.js passed');
