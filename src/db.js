const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

function openDb(file = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'shop.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      price INTEGER NOT NULL,
      description TEXT DEFAULT '',
      image_url TEXT DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      product_id INTEGER,
      product_name TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      buyer_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      address TEXT DEFAULT '',
      memo TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT '접수',
      paid INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      shipped_at TEXT
    );
    CREATE TABLE IF NOT EXISTS changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL REFERENCES orders(id),
      field TEXT NOT NULL,
      value TEXT NOT NULL,
      received_at TEXT NOT NULL,
      note TEXT DEFAULT ''
    );
  `);
  return db;
}

// 주문번호: S01, S02, ... (100건이 넘으면 S100, S101 ...)
function nextOrderId(db) {
  const row = db.prepare(`SELECT MAX(CAST(SUBSTR(id, 2) AS INTEGER)) AS n FROM orders`).get();
  return 'S' + String((row.n || 0) + 1).padStart(2, '0');
}

module.exports = { openDb, nextOrderId };
