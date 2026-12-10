require('dotenv').config();
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const { Server } = require('socket.io');
const { db, getUserById, getMessage, serializeMessage } = require('./database');
const authRoutes = require('./routes/auth');
const { router: messageRoutes, canAccessConversation } = require('./routes/messages');
const adminRoutes = require('./routes/admin');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 64 * 1024,
  cors: { origin: false }
});
const port = Number.parseInt(process.env.PORT || '3000', 10);
const host = process.env.HOST || '0.0.0.0';
const sessionSecret = process.env.SESSION_SECRET;

if (!sessionSecret || sessionSecret.length < 32) {
  throw new Error('SESSION_SECRET must be set to a random value of at least 32 characters.');
}
if (process.env.TRUST_PROXY && process.env.TRUST_PROXY !== '0') {
  app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : Number(process.env.TRUST_PROXY));
}

app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'", 'ws:', 'wss:'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"]
    }
  },
  crossOriginEmbedderPolicy: false
}));
app.use(express.json({ limit: '16kb' }));

class SQLiteSessionStore extends session.Store {
  constructor() {
    super();
    this.getSession = db.prepare('SELECT sess, expires FROM sessions WHERE sid = ?');
    this.putSession = db.prepare(`
      INSERT INTO sessions (sid, sess, expires) VALUES (?, ?, ?)
      ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires = excluded.expires
    `);
    this.removeSession = db.prepare('DELETE FROM sessions WHERE sid = ?');
  }

  get(sid, callback) {
    try {
      const row = this.getSession.get(sid);
      if (!row) return callback(null, null);
      if (row.expires <= Date.now()) {
        this.removeSession.run(sid);
        return callback(null, null);
      }
      callback(null, JSON.parse(row.sess));
    } catch (error) { callback(error); }
  }

  set(sid, sessionData, callback = () => {}) {
    try {
      const expiresAt = sessionData.cookie && sessionData.cookie.expires
        ? new Date(sessionData.cookie.expires).getTime()
        : Date.now() + 7 * 24 * 60 * 60 * 1000;
      this.putSession.run(sid, JSON.stringify(sessionData), expiresAt);
      callback(null);
    } catch (error) { callback(error); }
  }

  touch(sid, sessionData, callback = () => {}) {
    this.set(sid, sessionData, callback);
  }

  destroy(sid, callback = () => {}) {
    try {
      this.removeSession.run(sid);
      callback(null);
    } catch (error) { callback(error); }
  }
}

const sessionCleanup = setInterval(() => {
  db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now());
}, 60 * 60 * 1000);
sessionCleanup.unref();

const sessionMiddleware = session({
  name: 'easychat.sid',
  store: new SQLiteSessionStore(),
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
});
app.use(sessionMiddleware);
app.locals.io = io;

app.use('/api', (req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  const token = req.get('x-csrf-token');
  if (!token || !req.session.csrfToken || token !== req.session.csrfToken) {
    return res.status(403).json({ error: 'Security token expired. Refresh the page and try again.' });
  }
  next();
});

function createAuthLimiter(limit) {
  return rateLimit({
  windowMs: 15 * 60 * 1000,
  limit,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a while and try again.' }
  });
}
app.use('/api/auth/register', createAuthLimiter(5));
app.use('/api/auth/login', createAuthLimiter(10));
app.use('/api/auth', authRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/admin', adminRoutes);
app.use('/public', express.static(path.join(__dirname, 'public'), {
  dotfiles: 'deny',
  index: false,
  maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0
}));
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/login', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'login.html')));
app.get('/register', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'register.html')));
app.get('/admin', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found.' }));
app.use((error, _req, res, _next) => {
  if (error instanceof SyntaxError && error.status === 400 && 'body' in error) {
    return res.status(400).json({ error: 'Invalid request body.' });
  }
  if (error.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Files must be 8 MB or smaller.' });
  if (error.message === 'Unsupported file type.') return res.status(415).json({ error: error.message });
  console.error(error);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

io.engine.use((req, res, next) => sessionMiddleware(req, res, next));
const online = new Set();
io.use((socket, next) => {
  const origin = socket.handshake.headers.origin;
  const hostHeader = socket.handshake.headers.host;
  if (origin && hostHeader) {
    try {
      if (new URL(origin).host !== hostHeader) return next(new Error('Invalid origin.'));
    } catch {
      return next(new Error('Invalid origin.'));
    }
  }
  const userId = socket.request.session && socket.request.session.userId;
  const user = userId && getUserById(userId);
  if (!user || user.blocked) return next(new Error('Authentication required.'));
  socket.user = user;
  next();
});

function emitPersonalized(room, messageId) {
  for (const socketId of io.sockets.adapter.rooms.get(room) || []) {
    const socket = io.sockets.sockets.get(socketId);
    if (socket) socket.emit('message:new', serializeMessage(getMessage(messageId), socket.user.id));
  }
}

function emitToConversation(conversation, eventName, payload, excludedSocketId = null) {
  const rooms = conversation === 'group'
    ? ['group']
    : conversation.split(':').slice(1).map((id) => `user:${id}`);
  const delivered = new Set();
  for (const room of rooms) {
    for (const socketId of io.sockets.adapter.rooms.get(room) || []) {
      if (socketId === excludedSocketId || delivered.has(socketId)) continue;
      delivered.add(socketId);
      io.sockets.sockets.get(socketId)?.emit(eventName, payload);
    }
  }
}

function emitMessageToConversation(conversation, messageId) {
  if (conversation === 'group') return emitPersonalized('group', messageId);
  const userIds = conversation.split(':').slice(1);
  for (const userId of userIds) {
    for (const socketId of io.sockets.adapter.rooms.get(`user:${userId}`) || []) {
      const socket = io.sockets.sockets.get(socketId);
      if (socket) socket.emit('message:new', serializeMessage(getMessage(messageId), socket.user.id));
    }
  }
}

io.on('connection', (socket) => {
  const userId = socket.user.id;
  socket.join(`user:${userId}`);
  socket.join('group');
  socket.on('presence:request', () => socket.emit('presence:snapshot', [...online]));
  const becameOnline = !online.has(userId);
  online.add(userId);
  if (becameOnline) io.emit('presence', { userId, online: true });

  let lastMessageAt = 0;
  let recentMessages = 0;
  let windowStartedAt = Date.now();
  socket.on('message:send', (input, acknowledge) => {
    const reply = typeof acknowledge === 'function' ? acknowledge : () => {};
    if (!input || typeof input !== 'object') return reply({ error: 'Invalid message.' });
    const conversation = typeof input.conversation === 'string' ? input.conversation : '';
    const body = typeof input.body === 'string' ? input.body.trim() : '';
    const replyTo = input.replyTo === null || input.replyTo === undefined ? null : Number(input.replyTo);
    if (!canAccessConversation(conversation, userId)) return reply({ error: 'Invalid conversation.' });
    if (!body || body.length > 4000) return reply({ error: 'Messages must be 1–4000 characters.' });
    if (replyTo !== null) {
      const parent = db.prepare('SELECT conversation FROM messages WHERE id = ? AND deleted_at IS NULL').get(replyTo);
      if (!Number.isSafeInteger(replyTo) || !parent || parent.conversation !== conversation) {
        return reply({ error: 'The replied-to message is unavailable.' });
      }
    }
    if (conversation.startsWith('dm:')) {
      const otherId = conversation.split(':').slice(1).map(Number).find((id) => id !== userId);
      const other = otherId && getUserById(otherId);
      if (!other || other.blocked) return reply({ error: 'Conversation unavailable.' });
    }
    const now = Date.now();
    if (now - windowStartedAt > 10_000) {
      windowStartedAt = now;
      recentMessages = 0;
    }
    recentMessages += 1;
    if (recentMessages > 20 || now - lastMessageAt < 250) return reply({ error: 'You are sending messages too quickly.' });
    lastMessageAt = now;
    try {
      const result = db.prepare('INSERT INTO messages (sender_id, conversation, body, reply_to) VALUES (?, ?, ?, ?)')
        .run(userId, conversation, body, replyTo);
      emitMessageToConversation(conversation, Number(result.lastInsertRowid));
      reply({ ok: true, id: Number(result.lastInsertRowid) });
    } catch (error) {
      console.error(error);
      reply({ error: 'Message could not be saved.' });
    }
  });

  socket.on('typing', (input) => {
    const conversation = input && typeof input.conversation === 'string' ? input.conversation : '';
    if (!canAccessConversation(conversation, userId)) return;
    if (conversation.startsWith('dm:')) {
      const otherId = conversation.split(':').slice(1).map(Number).find((id) => id !== userId);
      const other = otherId && getUserById(otherId);
      if (!other || other.blocked) return;
    }
    const payload = { userId, username: socket.user.username, conversation };
    if (conversation === 'group') socket.to('group').emit('typing', payload);
    else {
      const otherId = conversation.split(':').slice(1).map(Number).find((id) => id !== userId);
      if (otherId) io.to(`user:${otherId}`).emit('typing', payload);
    }
  });

  socket.on('reaction:toggle', (input, acknowledge) => {
    const reply = typeof acknowledge === 'function' ? acknowledge : () => {};
    const id = Number(input && input.messageId);
    const emoji = input && input.emoji;
    const message = Number.isSafeInteger(id) ? getMessage(id) : null;
    if (!message || message.deletedAt || !canAccessConversation(message.conversation, userId)) {
      return reply({ error: 'Message unavailable.' });
    }
    if (!['👍', '❤️', '😂', '😮', '😢', '🎉'].includes(emoji)) return reply({ error: 'Unsupported reaction.' });
    const existing = db.prepare('SELECT 1 FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?')
      .get(id, userId, emoji);
    if (existing) db.prepare('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').run(id, userId, emoji);
    else db.prepare('INSERT INTO reactions (message_id, user_id, emoji) VALUES (?, ?, ?)').run(id, userId, emoji);
    const recipients = message.conversation === 'group'
      ? [...(io.sockets.adapter.rooms.get('group') || [])]
      : message.conversation.split(':').slice(1).flatMap((recipientId) => [...(io.sockets.adapter.rooms.get(`user:${recipientId}`) || [])]);
    for (const socketId of new Set(recipients)) {
      const recipient = io.sockets.sockets.get(socketId);
      if (recipient) recipient.emit('message:updated', serializeMessage(getMessage(id), recipient.user.id));
    }
    reply({ ok: true });
  });

  socket.on('message:delete', (input, acknowledge) => {
    const reply = typeof acknowledge === 'function' ? acknowledge : () => {};
    const id = Number(input && input.messageId);
    const message = Number.isSafeInteger(id) ? getMessage(id) : null;
    if (!message || message.senderId !== userId || message.deletedAt) {
      return reply({ error: 'You can only delete your own active messages.' });
    }
    db.prepare('UPDATE messages SET body = ?, deleted_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\', \'now\') WHERE id = ?').run('', id);
    db.prepare('DELETE FROM reactions WHERE message_id = ?').run(id);
    if (message.fileName) {
      const uploadPath = path.join(path.resolve(process.env.UPLOAD_DIR || './data/uploads'), message.fileName);
      require('node:fs').unlink(uploadPath, (error) => {
        if (error && error.code !== 'ENOENT') console.error('Unable to remove deleted attachment:', error);
      });
      db.prepare('UPDATE messages SET file_name = NULL, file_original_name = NULL, file_mime = NULL, file_size = NULL WHERE id = ?').run(id);
    }
    emitToConversation(message.conversation, 'message:deleted', { id });
    reply({ ok: true });
  });

  socket.on('disconnect', () => {
    const stillConnected = [...(io.sockets.adapter.rooms.get(`user:${userId}`) || [])].length > 0;
    if (!stillConnected) {
      online.delete(userId);
      io.emit('presence', { userId, online: false });
    }
  });
});

async function bootstrapAdmin() {
  const username = process.env.ADMIN_USERNAME;
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (!username && !email && !password) return;
  if (!username || !email || !password || password.length < 16) {
    throw new Error('Set ADMIN_USERNAME, ADMIN_EMAIL, and ADMIN_PASSWORD (at least 16 characters) together.');
  }
  const existing = db.prepare('SELECT id FROM users WHERE username = ? OR email = ?').get(username, email);
  if (existing) {
    db.prepare('UPDATE users SET role = \'admin\' WHERE id = ?').run(existing.id);
    return;
  }
  const passwordHash = await bcrypt.hash(password, 12);
  db.prepare('INSERT INTO users (username, email, password_hash, role) VALUES (?, ?, ?, \'admin\')')
    .run(username, email, passwordHash);
}

bootstrapAdmin().then(() => {
  server.listen(port, host, () => {
    console.log(`EasyChat listening at http://${host}:${port}`);
  });
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

module.exports = { app, server, io };
