// Upgrade existing linked-calendar metadata blocks to the Oppidum footer format
// (banner + "Open in Oppidum" link). Safe to run repeatedly; skips events without
// owner/visible metadata and events already carrying the footer.
//   docker compose exec oppidum node_modules/.bin/tsx apps/server/src/cli/refresh-footers.ts
import { refreshLegacyFooters } from '../calendarService.ts';

const result = await refreshLegacyFooters();
console.log(`Checked ${result.checked} linked events; updated ${result.updated}.`);
if (result.failed.length > 0) {
  console.error(`Failed: ${result.failed.length}`);
  for (const f of result.failed) console.error(`  ${f.id}: ${f.error}`);
  process.exit(1);
}
