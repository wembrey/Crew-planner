// Build seed SQL from data/*.json:  node scripts/seed.mjs > seed.sql
import { readFileSync } from 'node:fs';
const season = JSON.parse(readFileSync(new URL('../data/season-2027.json', import.meta.url)));
const boat = JSON.parse(readFileSync(new URL('../data/boat.json', import.meta.url)));
const q = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const out = [];
for (const [k, v] of Object.entries({ boat: boat.boat, club: boat.club, minCrew: boat.minCrew, tags: boat.tags, requiredTags: boat.requiredTags })) {
  out.push(`INSERT OR REPLACE INTO settings (key, value) VALUES (${q(k)}, ${q(JSON.stringify(v))});`);
}
for (const e of season.events) {
  out.push(`INSERT INTO events (date, days, series, race, start_time, status, note) VALUES (${[e.date, e.days, e.series, e.race, e.start, e.status, e.note].map(q).join(', ')});`);
}
console.log(out.join('\n'));
