const { getUserById } = require('../database');

function requireAuth(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: 'Please sign in to continue.' });
  const user = getUserById(req.session.userId);
  if (!user || user.blocked) {
    req.session.destroy(() => {});
    return res.status(401).json({ error: 'This account is unavailable.' });
  }
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Administrator access is required.' });
  }
  next();
}

module.exports = { requireAuth, requireAdmin };
