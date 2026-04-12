// Reset and recreate database
import { getDb, closeDb } from "./schema.js";

console.log("[migrate] Initializing database...");
const db = getDb();
console.log("[migrate] Database ready");
console.log("[migrate] Tables created:");

const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
for (const t of tables as Array<{ name: string }>) {
  const count = db.prepare(`SELECT COUNT(*) as c FROM "${t.name}"`).get() as { c: number };
  console.log(`  - ${t.name} (${count.c} rows)`);
}

closeDb();
console.log("[migrate] Done");
