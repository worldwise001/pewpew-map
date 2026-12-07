/* pewpew: the pure helpers, for Node (tests/js, `node --test`). The page does not load this file: index.html lists the
   lib-*.js files as classic scripts, which share one global scope, so a helper in one file can call a helper in
   another. This loader gives Node the same thing: it reads those script tags (the one list of files and their order),
   evaluates the files together in one scope and returns everything they export. No DOM, no d3 in any of them. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const files = [...html.matchAll(/<script[^>]*\ssrc="(lib-[^"]+\.js)"/g)].map((m) => m[1]);
const source = files.map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8')).join('\n');
const shared = { exports: {} };
new Function('module', "'use strict';\n" + source)(shared);
module.exports = shared.exports;
