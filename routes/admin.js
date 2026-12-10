const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { db } = require('../database');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth, requireAdmin);

router.get('/stats', (_req, res) => {
  const onlineMembers = new Set(
    [..._req.app.locals.io.sockets.sockets.values()].map((socket) => socket.user.id)
  ).size;
  const totalMembers = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  const blockedMembers = db.prepare('SELECT COUNT(*) AS count FROM users WHERE blocked = 1').get().count;
  const messages = db.prepare('SELECT COUNT(*) AS count FROM messages WHERE deleted_at IS NULL').get().count;
  res.json({ totalMembers, onlineMembers, blockedMembers, messages });
});

router.get('/users', (req, res) => {
  const online = new Set([...req.app.locals.io.sockets.sockets.values()].map((socket) => socket.user.id));
  const users = db.prepare(`
    SELECT id, username, email, role, blocked, created_at AS createdAt
    FROM users ORDER BY created_at DESC
  `).all().map((user) => ({ ...user, online: online.has(user.id) }));
  res.json({ users });
});

router.get('/messages', (_req, res) => {
  const messages = db.prepare(`
    SELECT m.id, m.sender_id AS senderId, u.username, m.conversation,
      m.body, m.file_original_name AS fileName, m.created_at AS createdAt
    FROM messages m JOIN users u ON u.id = m.sender_id
    WHERE m.deleted_at IS NULL
    ORDER BY m.id DESC LIMIT 50
  `).all();
  res.json({ messages });
});

router.patch('/users/:id/block', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isSafeInteger(id) || id < 1 || id === req.user.id) {
    return res.status(400).json({ error: 'Invalid account.' });
  }
  const target = db.prepare('SELECT id, blocked FROM users WHERE id = ?').get(id);
  if (!target) return res.status(404).json({ error: 'Account not found.' });
  const blocked = target.blocked ? 0 : 1;
  db.prepare('UPDATE users SET blocked = ? WHERE id = ?').run(blocked, id);
  if (blocked) {
    const sessions = db.prepare('SELECT sid, sess FROM sessions').all()
      .filter((session) => JSON.parse(session.sess).userId === id)
      .map((session) => session.sid);
    if (sessions.length) {
      db.prepare(`DELETE FROM sessions WHERE sid IN (${sessions.map(() => '?').join(',')})`).run(...sessions);
    }
    const { io } = req.app.locals;
    io.to(`user:${id}`).emit('account:blocked');
    setTimeout(() => io.in(`user:${id}`).disconnectSockets(true), 250);
  }
  res.json({ id, blocked: Boolean(blocked) });
});

router.delete('/messages/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid message.' });
  const message = db.prepare('SELECT id, conversation, file_name AS fileName FROM messages WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!message) return res.status(404).json({ error: 'Message not found.' });
  db.prepare('UPDATE messages SET body = ?, deleted_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\', \'now\') WHERE id = ?')
    .run('', id);
  db.prepare('DELETE FROM reactions WHERE message_id = ?').run(id);
  if (message.fileName) {
    const uploadDir = path.resolve(process.env.UPLOAD_DIR || './data/uploads');
    fs.unlink(path.join(uploadDir, message.fileName), (error) => {
      if (error && error.code !== 'ENOENT') console.error('Unable to remove deleted attachment:', error);
    });
    db.prepare('UPDATE messages SET file_name = NULL, file_original_name = NULL, file_mime = NULL, file_size = NULL WHERE id = ?').run(id);
  }
  const io = req.app.locals.io;
  if (message.conversation === 'group') io.to('group').emit('message:deleted', { id });
  else message.conversation.split(':').slice(1).forEach((userId) => io.to(`user:${userId}`).emit('message:deleted', { id }));
  res.json({ ok: true });
});

module.exports = router;
