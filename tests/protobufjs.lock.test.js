const assert = require('assert');
const lock = require('../package-lock.json');
const v = lock.packages['node_modules/protobufjs'].version.split('.').map(Number);
// CVE-2026-137192 / CVE-2026-137194 are fixed in 8.8.0
assert(v[0] > 8 || (v[0] === 8 && v[1] >= 8), `protobufjs ${v.join('.')} is below 8.8.0`);
console.log('ok');
