const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const databaseFile = path.resolve(process.env.DATABASE_FILE || './data/easychat.sqlite');
fs.mkdirSync(path.dirname(databaseFile), { recursive: true });

const db = new Database(databaseFile);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('member', 'admin')),
    blocked INTEGER NOT NULL DEFAULT 0 CHECK(blocked IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    sess TEXT NOT NULL,
    expires INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires);
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id INTEGER NOT NULL REFERENCES users(id),
    conversation TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    reply_to INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    file_name TEXT,
    file_original_name TEXT,
    file_mime TEXT,
    file_size INTEGER,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    deleted_at TEXT
  );
  CREATE TABLE IF NOT EXISTS reactions (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    PRIMARY KEY (message_id, user_id, emoji)
  );
  CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
    ON messages(conversation, id DESC);
  CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages(sender_id);
`);

function getUserById(id) {
  return db.prepare(`
    SELECT id, username, email, role, blocked, created_at AS createdAt
    FROM users WHERE id = ?
  `).get(id);
}

function getMessage(id) {
  return db.prepare(`
    SELECT m.id, m.sender_id AS senderId, u.username, m.conversation, m.body,
      m.reply_to AS replyTo, m.file_name AS fileName,
      m.file_original_name AS fileOriginalName, m.file_mime AS fileMime,
      m.file_size AS fileSize, m.created_at AS createdAt, m.deleted_at AS deletedAt
    FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.id = ?
  `).get(id);
}

function serializeMessage(message, viewerId) {
  if (!message) return null;
  const reactions = db.prepare(`
    SELECT emoji, COUNT(*) AS count,
      MAX(CASE WHEN user_id = ? THEN 1 ELSE 0 END) AS mine
    FROM reactions WHERE message_id = ? GROUP BY emoji
  `).all(viewerId, message.id).map((reaction) => ({
    emoji: reaction.emoji,
    count: reaction.count,
    mine: Boolean(reaction.mine)
  }));
  let reply = null;
  if (message.replyTo) {
    reply = db.prepare(`
      SELECT m.id, m.body, m.deleted_at AS deletedAt, u.username
      FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.id = ?
    `).get(message.replyTo);
    if (reply && reply.deletedAt) reply.body = 'Message deleted';
  }
  return { ...message, deletedAt: Boolean(message.deletedAt), reactions, reply };
}

function serializeMany(messages, viewerId) {
  return messages.map((message) => serializeMessage(message, viewerId));
}

module.exports = { db, getUserById, getMessage, serializeMessage, serializeMany };
