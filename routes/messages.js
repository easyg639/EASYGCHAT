const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const multer = require('multer');
const { db, getMessage, serializeMany } = require('../database');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
const uploadDir = path.resolve(process.env.UPLOAD_DIR || './data/uploads');
fs.mkdirSync(uploadDir, { recursive: true });
const allowedTypes = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp',
  'application/pdf', 'text/plain',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
]);
function hasExpectedFileSignature(file) {
  const buffer = fs.readFileSync(file.path);
  if (file.mimetype === 'text/plain') {
    return !buffer.includes(0) && !buffer.toString('utf8').includes('\uFFFD');
  }
  if (file.mimetype === 'image/jpeg') return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (file.mimetype === 'image/png') return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (file.mimetype === 'image/gif') return buffer.subarray(0, 3).toString() === 'GIF';
  if (file.mimetype === 'image/webp') return buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP';
  if (file.mimetype === 'application/pdf') return buffer.subarray(0, 5).toString() === '%PDF-';
  if (file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  }
  return false;
}
const storage = multer.diskStorage({
  destination: (_req, _file, callback) => callback(null, uploadDir),
  filename: (_req, file, callback) => callback(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase().slice(0, 10)}`)
});
const upload = multer({
  storage,
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (!allowedTypes.has(file.mimetype)) return callback(new Error('Unsupported file type.'));
    callback(null, true);
  }
});

function privateConversation(userA, userB) {
  return `dm:${Math.min(userA, userB)}:${Math.max(userA, userB)}`;
}

function canAccessConversation(conversation, userId) {
  if (conversation === 'group') return true;
  const match = /^dm:(\d+):(\d+)$/.exec(conversation);
  if (!match) return false;
  const first = Number(match[1]);
  const second = Number(match[2]);
  return first > 0 && first < second && (first === userId || second === userId);
}

function canMessageEachOther(a, b) {
  const blocked = db.prepare('SELECT 1 FROM users WHERE id = ? AND blocked = 1').get(b);
  return !blocked && Boolean(db.prepare('SELECT 1 FROM users WHERE id = ?').get(b));
}

router.get('/', requireAuth, (req, res) => {
  const conversation = typeof req.query.conversation === 'string' ? req.query.conversation : '';
  if (!canAccessConversation(conversation, req.user.id)) {
    return res.status(400).json({ error: 'Invalid conversation.' });
  }
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 50, 1), 100);
  const before = Number.parseInt(req.query.before, 10);
  const query = Number.isSafeInteger(before) && before > 0
    ? db.prepare('SELECT m.id, m.sender_id AS senderId, u.username, m.conversation, m.body, m.reply_to AS replyTo, m.file_name AS fileName, m.file_original_name AS fileOriginalName, m.file_mime AS fileMime, m.file_size AS fileSize, m.created_at AS createdAt, m.deleted_at AS deletedAt FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.conversation = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?')
    : db.prepare('SELECT m.id, m.sender_id AS senderId, u.username, m.conversation, m.body, m.reply_to AS replyTo, m.file_name AS fileName, m.file_original_name AS fileOriginalName, m.file_mime AS fileMime, m.file_size AS fileSize, m.created_at AS createdAt, m.deleted_at AS deletedAt FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.conversation = ? ORDER BY m.id DESC LIMIT ?');
  const rows = Number.isSafeInteger(before) && before > 0
    ? query.all(conversation, before, limit) : query.all(conversation, limit);
  res.json({ messages: serializeMany(rows.reverse(), req.user.id) });
});

router.get('/search', requireAuth, (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  if (query.length < 2) return res.status(400).json({ error: 'Search needs at least 2 characters.' });
  const rows = db.prepare(`
    SELECT m.id, m.sender_id AS senderId, u.username, m.conversation, m.body,
      m.reply_to AS replyTo, m.file_name AS fileName,
      m.file_original_name AS fileOriginalName, m.file_mime AS fileMime,
      m.file_size AS fileSize, m.created_at AS createdAt, m.deleted_at AS deletedAt
    FROM messages m JOIN users u ON u.id = m.sender_id
    WHERE m.body LIKE ? ESCAPE '\\' AND m.deleted_at IS NULL
      AND (m.conversation = 'group' OR m.conversation LIKE ? OR m.conversation LIKE ?)
    ORDER BY m.id DESC LIMIT 50
  `).all(
    `%${query.replace(/[\\%_]/g, '\\$&')}%`,
    `dm:${req.user.id}:%`,
    `dm:%:${req.user.id}`
  )
    .filter((message) => canAccessConversation(message.conversation, req.user.id));
  res.json({ messages: serializeMany(rows, req.user.id) });
});

router.post('/upload', requireAuth, upload.single('file'), (req, res, next) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a file to upload.' });
  if (!hasExpectedFileSignature(req.file)) {
    fs.unlink(req.file.path, (error) => {
      if (error) return next(error);
      res.status(415).json({ error: 'The file content does not match its allowed type.' });
    });
    return;
  }
  const conversation = typeof req.body.conversation === 'string' ? req.body.conversation : '';
  if (!canAccessConversation(conversation, req.user.id)) {
    fs.unlink(req.file.path, () => {});
    return res.status(400).json({ error: 'Invalid conversation.' });
  }
  if (conversation.startsWith('dm:')) {
    const ids = conversation.split(':').slice(1).map(Number);
    const otherId = ids.find((id) => id !== req.user.id);
    if (!otherId || !canMessageEachOther(req.user.id, otherId)) {
      fs.unlink(req.file.path, () => {});
      return res.status(404).json({ error: 'Conversation unavailable.' });
    }
  }
  try {
    const result = db.prepare(`
      INSERT INTO messages (sender_id, conversation, file_name, file_original_name, file_mime, file_size)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(req.user.id, conversation, req.file.filename, path.basename(req.file.originalname).slice(0, 180), req.file.mimetype, req.file.size);
    const { io } = req.app.locals;
    const message = getMessage(Number(result.lastInsertRowid));
    const payload = require('../database').serializeMessage(message, req.user.id);
    if (conversation === 'group') io.to('group').emit('message:new', payload);
    else conversation.split(':').slice(1).forEach((id) => io.to(`user:${id}`).emit('message:new', payload));
    res.status(201).json({ message: payload });
  } catch (error) {
    next(error);
  }
});

router.get('/file/:fileName', requireAuth, (req, res, next) => {
  if (!/^[\w-]+\.[a-z0-9]{1,10}$/i.test(req.params.fileName)) return res.sendStatus(404);
  const message = db.prepare('SELECT conversation, file_mime AS mime, file_original_name AS originalName FROM messages WHERE file_name = ?')
    .get(req.params.fileName);
  if (!message || !canAccessConversation(message.conversation, req.user.id)) return res.sendStatus(404);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Content-Disposition', `${message.mime.startsWith('image/') ? 'inline' : 'attachment'}; filename="${message.originalName.replace(/["\\\r\n]/g, '_')}"`);
  res.type(message.mime);
  res.sendFile(path.join(uploadDir, req.params.fileName), (error) => {
    if (error && !res.headersSent) next(error);
  });
});

module.exports = { router, privateConversation, canAccessConversation };
