import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Kept outside the app folder, so downloading a new version never touches your data.
export const DATA_DIR = process.env.DATA_DIR || path.join(os.homedir(), '.coldmail');
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'coldmail.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS inboxes (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,                -- smtp | google | microsoft
  email TEXT NOT NULL UNIQUE,
  from_name TEXT DEFAULT '',
  smtp_host TEXT, smtp_port INTEGER, smtp_secure INTEGER,
  imap_host TEXT, imap_port INTEGER, imap_secure INTEGER,
  username TEXT, password TEXT,
  oauth_refresh TEXT, oauth_access TEXT, oauth_expires INTEGER,
  daily_limit INTEGER DEFAULT 30,
  warmup INTEGER DEFAULT 1,
  signature TEXT DEFAULT '',
  last_uid INTEGER DEFAULT 0,
  uid_validity TEXT,
  last_sync_at INTEGER,
  next_send_at INTEGER DEFAULT 0,
  next_warmup_at INTEGER DEFAULT 0,
  last_error TEXT,
  dns TEXT,
  dns_checked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS lists (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  source TEXT DEFAULT 'csv',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY,
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  first_name TEXT DEFAULT '', last_name TEXT DEFAULT '',
  company TEXT DEFAULT '', title TEXT DEFAULT '', website TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  extra TEXT DEFAULT '{}',
  created_at INTEGER NOT NULL,
  UNIQUE(list_id, email)
);

-- Anyone who bounced or asked to stop. Never emailed again by any campaign.
CREATE TABLE IF NOT EXISTS blocked (
  email TEXT PRIMARY KEY,
  reason TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT DEFAULT 'draft',       -- draft | running | paused | done
  mode TEXT DEFAULT 'template',      -- template | ai
  about TEXT DEFAULT '',             -- what you sell / what Claude should say
  research INTEGER DEFAULT 0,        -- ai mode: let Claude read each lead's website first
  subject TEXT DEFAULT '', body TEXT DEFAULT '',
  followup INTEGER DEFAULT 1,
  followup_days INTEGER DEFAULT 3,
  followup_body TEXT DEFAULT '',
  inbox_ids TEXT DEFAULT '[]',
  start_hour INTEGER DEFAULT 9,
  end_hour INTEGER DEFAULT 17,
  weekdays_only INTEGER DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sends (
  id INTEGER PRIMARY KEY,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  inbox_id INTEGER REFERENCES inboxes(id) ON DELETE SET NULL,
  status TEXT DEFAULT 'queued',      -- queued | sent | followed_up | replied | bounced | stopped | failed
  subject TEXT, body TEXT, followup_body TEXT,
  drafted INTEGER DEFAULT 0,
  message_id TEXT, followup_message_id TEXT,
  sent_at INTEGER, followup_at INTEGER, replied_at INTEGER,
  error TEXT,
  UNIQUE(campaign_id, lead_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  inbox_id INTEGER REFERENCES inboxes(id) ON DELETE CASCADE,
  send_id INTEGER REFERENCES sends(id) ON DELETE SET NULL,
  direction TEXT NOT NULL,           -- in | out
  kind TEXT DEFAULT 'reply',         -- reply | bounce | auto | manual
  message_id TEXT,
  in_reply_to TEXT,
  from_addr TEXT, from_name TEXT, to_addr TEXT,
  subject TEXT, body TEXT,
  date INTEGER NOT NULL,
  is_read INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS warmups (
  id INTEGER PRIMARY KEY,
  from_inbox INTEGER REFERENCES inboxes(id) ON DELETE CASCADE,
  to_inbox INTEGER REFERENCES inboxes(id) ON DELETE CASCADE,
  token TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  landed TEXT                        -- inbox | spam | NULL (not seen yet)
);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  status TEXT DEFAULT 'running',     -- running | done | failed
  input TEXT, result TEXT, error TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sends_status ON sends(campaign_id, status);
CREATE INDEX IF NOT EXISTS idx_messages_mid ON messages(message_id);
CREATE INDEX IF NOT EXISTS idx_leads_email ON leads(email);
`);

// Columns added after the first release.
const addColumn = (table, column, type) => {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
};
addColumn('jobs', 'progress', "TEXT DEFAULT '[]'");
addColumn('jobs', 'list_id', 'INTEGER');

// Jobs that were running when the app stopped will never finish.
db.prepare("UPDATE jobs SET status='failed', error='The app was restarted while this was running.' WHERE status='running'").run();

export const now = () => Date.now();

export function all(sql, ...args) { return db.prepare(sql).all(...args); }
export function get(sql, ...args) { return db.prepare(sql).get(...args); }
export function run(sql, ...args) { return db.prepare(sql).run(...args); }

export function getSetting(key, fallback = null) {
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  return row ? JSON.parse(row.value) : fallback;
}

export function setSetting(key, value) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
}

export function tx(fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
