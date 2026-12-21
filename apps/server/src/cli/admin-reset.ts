// Reset an admin password from the server console.
// Usage (inside the container):
//   printf '%s' 'new-long-password' | docker compose exec -T oppidum node_modules/.bin/tsx apps/server/src/cli/admin-reset.ts <email>
// or: ADMIN_NEW_PASSWORD='new-long-password' docker compose exec -T oppidum node_modules/.bin/tsx apps/server/src/cli/admin-reset.ts <email>
// Avoid passing passwords as command-line arguments (visible in `ps`/shell history).
import fs from 'node:fs';
import { getEntity, qAll, updateEntity } from '../db.ts';
import { hashPassword } from '../util.ts';

const [email] = process.argv.slice(2);
let password = process.env.ADMIN_NEW_PASSWORD || '';
if (!password && !process.stdin.isTTY) {
  try {
    password = fs.readFileSync(0, 'utf8').trim();
  } catch {
    /* ignore */
  }
}
if (!email || !password || password.length < 10) {
  console.error('Usage: admin-reset.ts <admin-email>  (password via ADMIN_NEW_PASSWORD env or stdin, 10+ chars)');
  process.exit(1);
}
const row = qAll<any>(
  "SELECT id FROM members WHERE lower(email) = lower(?) AND role = 'admin' AND deleted_at IS NULL LIMIT 1",
  email,
)[0];
if (!row) {
  console.error('No admin account with that email.');
  process.exit(1);
}
const existing = getEntity('member', row.id);
if (!existing) process.exit(1);
updateEntity('member', existing.id, { password_hash: await hashPassword(password), active: true });
console.log(`Password updated for ${existing.name} <${existing.email}>.`);
