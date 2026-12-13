// The API.Bible cache must never stop ScriptureFlow from starting (1.9.10 failed on a new PC:
// its data folder did not exist yet, so the SQLite file could not be created).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ApiCache } = require('../src/main/bibles/apicache');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sf cache '));
const structure = [[3]];

// folder missing (first start), with a space in the path like "C:\Users\STATION 01"
const f1 = path.join(tmp, 'new data folder', 'data', 'apibible-cache.sqlite');
let c = new ApiCache(f1, structure);
ok(fs.existsSync(f1) && !c.problem, 'creates the missing folder and the cache');
c.put('kjv', [{ book: 0, chapter: 1, verse: 1, text: 'In the beginning' }]);
c.close();
c = new ApiCache(f1, structure);
ok(c.runs('kjv').length === 1, 'reopens the saved cache');
c.close();

// damaged file: set aside, new cache started
const f2 = path.join(tmp, 'broken.sqlite');
fs.writeFileSync(f2, 'this is not a database '.repeat(200));
c = new ApiCache(f2, structure);
ok(/set aside/.test(c.problem), 'damaged cache is set aside: ' + c.problem);
ok(fs.readdirSync(tmp).some(n => n.startsWith('broken.sqlite.broken-')), 'the damaged file is kept for inspection');
c.put('kjv', [{ book: 0, chapter: 1, verse: 2, text: 'And the earth' }]);
ok(c.runs('kjv').length === 1, 'the new cache works');
c.close();

// cannot be created at all (a file sits where its folder should be): falls back to memory
fs.writeFileSync(path.join(tmp, 'not a folder'), 'x');
const f3 = path.join(tmp, 'not a folder', 'apibible-cache.sqlite');
c = new ApiCache(f3, structure);
ok(/until ScriptureFlow closes/.test(c.problem), 'falls back to memory: ' + c.problem);
c.put('kjv', [{ book: 0, chapter: 1, verse: 3, text: 'And God said' }]);
ok(c.runs('kjv').length === 1, 'the memory cache works');
c.close();

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`apicache open: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
