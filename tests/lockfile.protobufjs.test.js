// Security: protobufjs 8.0.0 - 8.7.2 has GHSA-85hq-9rm8-3w8q, GHSA-v773-3wx6-qc35, GHSA-vr58-973w-rrxh.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const lock = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package-lock.json'), 'utf8'));
const v = lock.packages['node_modules/protobufjs'].version.split('.').map(Number);
const ok = v[0] > 8 || (v[0] === 8 && (v[1] > 7 || (v[1] === 7 && v[2] > 2)));
assert.ok(ok, `protobufjs ${v.join('.')} is in the vulnerable range (8.0.0 - 8.7.2)`);
console.log('lockfile.protobufjs.test.js passed');
