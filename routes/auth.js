const express = require('express');
const bcrypt = require('bcryptjs');
const { db, getUserById } = require('../database');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
const usernamePattern = /^[\p{L}\p{N}_.-]{3,24}$/u;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

router.get('/csrf', (req, res) => {
  if (!req.session.csrfToken) {
    req.session.csrfToken = require('node:crypto').randomBytes(32).toString('hex');
  }
  res.json({ token: req.session.csrfToken });
});

router.post('/register', async (req, res, next) => {
  try {
    const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    if (!usernamePattern.test(username)) {
      return res.status(400).json({ error: 'Username must be 3–24 letters, numbers, dots, dashes, or underscores.' });
    }
    if (!emailPattern.test(email) || email.length > 254) {
      return res.status(400).json({ error: 'Enter a valid email address.' });
    }
    const passwordBytes = Buffer.byteLength(password, 'utf8');
    if (password.length < 10 || passwordBytes > 72) {
      return res.status(400).json({ error: 'Password must be between 10 and 72 characters.' });
    }
    const existing = db.prepare('SELECT 1 FROM users WHERE username = ? OR email = ?').get(username, email);
    if (existing) return res.status(409).json({ error: 'That username or email is already registered.' });

    const passwordHash = await bcrypt.hash(password, 12);
    let result;
    try {
      result = db.prepare('INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)')
        .run(username, email, passwordHash);
    } catch (error) {
      if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        return res.status(409).json({ error: 'That username or email is already registered.' });
      }
      throw error;
    }
    await regenerateSession(req);
    req.session.userId = Number(result.lastInsertRowid);
    req.session.csrfToken = require('node:crypto').randomBytes(32).toString('hex');
    res.status(201).json({ user: getUserById(req.session.userId), csrfToken: req.session.csrfToken });
  } catch (error) {
    next(error);
  }
});

router.post('/login', async (req, res, next) => {
  try {
    const identifier = typeof req.body.identifier === 'string' ? req.body.identifier.trim() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    if (Buffer.byteLength(password, 'utf8') > 72) {
      return res.status(401).json({ error: 'Invalid credentials or unavailable account.' });
    }
    const user = db.prepare('SELECT id, password_hash AS passwordHash, blocked FROM users WHERE username = ? OR email = ?')
      .get(identifier, identifier.toLowerCase());
    const valid = user && await bcrypt.compare(password, user.passwordHash);
    if (!valid || user.blocked) return res.status(401).json({ error: 'Invalid credentials or unavailable account.' });
    await regenerateSession(req);
    req.session.userId = user.id;
    req.session.csrfToken = require('node:crypto').randomBytes(32).toString('hex');
    res.json({ user: getUserById(user.id), csrfToken: req.session.csrfToken });
  } catch (error) {
    next(error);
  }
});

router.post('/logout', requireAuth, (req, res, next) => {
  req.app.locals.io.in(`user:${req.user.id}`).disconnectSockets(true);
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie('easychat.sid');
    res.json({ ok: true });
  });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user, csrfToken: req.session.csrfToken });
});

router.get('/members', requireAuth, (req, res) => {
  const users = db.prepare(`
    SELECT id, username, role FROM users WHERE blocked = 0 AND id != ?
    ORDER BY username COLLATE NOCASE
  `).all(req.user.id);
  res.json({ users });
});

function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => error ? reject(error) : resolve());
  });
}

module.exports = router;
