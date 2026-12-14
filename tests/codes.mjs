import assert from 'node:assert/strict';
import { code, parseCode } from '../public/codes.js';

for (let n = 1; n <= 200; n++) {
  assert.equal(parseCode(code(n)), n);
  assert.equal(parseCode(String(n)), n);
}
assert.equal(code(1), 'P01');
assert.equal(code(100), 'P100');
assert.equal(parseCode(' p02 '), 2);
for (const value of ['P00', 'P201', '2.5', '2e1', '#10', '', 'P']) {
  assert.equal(parseCode(value), null);
}
console.log('P-codes PASS');
