// Builds public/ for the Worker: the real app from web/ plus shared assets from dist/.
// The demo (dist/app.js, browser storage only) is deliberately NOT copied into the real app.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
const out = 'public';
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
for (const f of ['style.css', 'feather.min.js', 'feather-LICENSE.txt', 'icon.svg', 'institution-logo.jpg']) cpSync(`dist/${f}`, `${out}/${f}`);
cpSync('web', out, { recursive: true });
console.log('Built public/');
