// Build seed SQL from data/*.json:  node scripts/seed.mjs > seed.sql
// Creates the app settings, the first boat and the club calendar. Safe to run once.
import { readFileSync } from 'node:fs';
const season = JSON.parse(readFileSync(new URL('../data/season-2027.json', import.meta.url)));
const boat = JSON.parse(readFileSync(new URL('../data/boat.json', import.meta.url)));
const app = JSON.parse(readFileSync(new URL('../data/app.json', import.meta.url)));
const q = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const out = [];
for (const [k, v] of Object.entries(app)) if (!k.startsWith('_')) out.push(`INSERT OR REPLACE INTO settings (key, value) VALUES (${q(k)}, ${q(JSON.stringify(v))});`);
const settings = { minCrew: boat.minCrew, tags: boat.tags, requiredTags: boat.requiredTags };
out.push(`INSERT OR IGNORE INTO boats (slug, name, settings) VALUES (${q(boat.slug)}, ${q(boat.boat)}, ${q(JSON.stringify(settings))});`);
for (const e of season.events) {
  out.push(`INSERT INTO events (boat_id, date, days, series, race, start_time, status, note) VALUES (NULL, ${[e.date, e.days, e.series, e.race, e.start, e.status, e.note].map(q).join(', ')});`);
}
console.log(out.join('\n'));
