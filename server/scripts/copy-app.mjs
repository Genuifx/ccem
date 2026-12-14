// Copies the built H5 (apps/mobile-web/dist) into server/public/app, which the
// relay serves same-origin at /app/. No-op when the H5 has not been built.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.resolve(serverDir, '../apps/mobile-web/dist');
const target = path.join(serverDir, 'public', 'app');

if (!fs.existsSync(path.join(source, 'index.html'))) {
  console.log('[ccem-server] H5 not built; skipping copy');
  process.exit(0);
}
fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.cpSync(source, target, { recursive: true });
console.log(`[ccem-server] H5 copied to ${path.relative(process.cwd(), target)}`);
