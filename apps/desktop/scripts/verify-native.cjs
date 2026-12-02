// Runs as an Electron main process (`electron scripts/verify-native.cjs`) and
// checks that better-sqlite3's native binary loads under Electron's runtime,
// not just under plain Node. Prints versions and exits 0 on success, 1 on failure.
const { app } = require('electron');

try {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  const row = db.prepare('SELECT sqlite_version() AS v').get();
  db.close();
  console.log(
    `verify-native OK: electron ${process.versions.electron}, node ${process.versions.node}, ` +
      `modules ABI ${process.versions.modules}, sqlite ${row.v}`,
  );
  app.exit(0);
} catch (err) {
  console.error('verify-native FAILED:', err);
  app.exit(1);
}
