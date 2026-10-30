import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ignored = new Set(['.git', 'node_modules', 'coverage']);
const forbiddenFiles = /(^|\/)(?:\.env(?:\..+)?|catalog\.json|providers\.json|serial-index\.json|CNAME|[^/]+\.(?:sqlite(?:-.*)?|db(?:-.*)?|pem|key|docx|xlsx|zip|log))$/i;
const forbiddenDirs = new Set(['runtime', 'private', 'data', 'backups', 'logs', '.deploy', '.openai', '.vercel']);
const extra = [];
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] !== '--forbid-string' || !process.argv[i + 1]) throw new Error('Usage: check-public.mjs [--forbid-string VALUE]');
  extra.push(process.argv[++i].toLowerCase());
}
const findings = [];
let checked = 0;
async function walk(directory, prefix = '') {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (ignored.has(entry.name)) continue;
    const name = prefix + entry.name;
    if (entry.isSymbolicLink()) { findings.push(name + ': symbolic links are not allowed'); continue; }
    if (entry.isDirectory()) {
      if (forbiddenDirs.has(entry.name)) findings.push(name + ': private runtime directory in source checkout');
      else await walk(path.join(directory, entry.name), name + '/');
      continue;
    }
    if (entry.name !== '.env.example' && forbiddenFiles.test(name)) { findings.push(name + ': private file'); continue; }
    const text = await readFile(path.join(directory, entry.name), 'utf8');
    if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text) || /\bgh[pousr]_[a-zA-Z0-9]{30,}\b/.test(text)) findings.push(name + ': potential credential');
    if (extra.some(value => text.toLowerCase().includes(value))) findings.push(name + ': deployment-specific string');
    checked++;
  }
}
await walk(root);
if (findings.length) { console.error(findings.join('\n')); process.exitCode = 1; }
else console.log(`Privacy check passed: ${checked} source files; no private runtime files or forbidden strings.`);
