require('dotenv').config();
const path = require('path');
const fs = require('fs');
const express = require('express');
const mysql = require('mysql2/promise');

const app = express();
app.disable('x-powered-by');
const PORT = Number(process.env.PORT || 3000);
const USERNAMES_CACHE_TTL_MS = Math.max(0, Number(process.env.USERNAMES_CACHE_TTL_MS ?? 5000));

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'christmas',
  charset: 'utf8mb4',
  waitForConnections: true,
  connectionLimit: Math.max(2, Number(process.env.DB_POOL_LIMIT || 5)),
  maxIdle: Math.max(1, Number(process.env.DB_POOL_MAX_IDLE || 2)),
  idleTimeout: 60000,
  queueLimit: 50,
  connectTimeout: 10000,
  enableKeepAlive: true,
  keepAliveInitialDelay: 15000
});

let usernamesCache = { users: null, expiresAt: 0 };

app.use(express.json({ limit: '64kb' }));

// CORS headers in case frontend dev server runs on another port
app.use('/api', (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

function sanitizeUsername(raw) {
  return String(raw || '').trim().replace(/\s+/g, ' ').slice(0, 80);
}

// Match exact Vietnamese diacritics (NFC) while ignoring upper/lower case
function normalizeVietnameseKey(str) {
  return sanitizeUsername(str).normalize('NFC').toLocaleLowerCase('vi-VN');
}

function cleanGiftField(val) {
  if (val === null || val === undefined) return null;
  const text = String(val).trim();
  return text.length > 0 ? text : null;
}

function mapRowToGifts(row) {
  if (!row) return null;
  return {
    health: cleanGiftField(row.special_gift),       // Hộp Đặc biệt
    friendship: cleanGiftField(row.friend_gift),    // Hộp Tình Bạn
    joy: cleanGiftField(row.happiness_gift),        // Hộp Hạnh Phúc
    success: cleanGiftField(row.success_gift),      // Hộp Thành Công
    peace: cleanGiftField(row.peace_gift)           // Hộp Bình An
  };
}

async function lookupCardContentById(id) {
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) return null;
  const [rows] = await pool.execute(
    `SELECT id, username, special_gift, friend_gift, happiness_gift, success_gift, peace_gift
     FROM card_content
     WHERE id = ?
     LIMIT 1`,
    [numericId]
  );
  if (!rows.length) return null;
  return {
    id: rows[0].id,
    username: sanitizeUsername(rows[0].username),
    gifts: mapRowToGifts(rows[0])
  };
}

async function lookupCardContentByUsername(username) {
  const targetKey = normalizeVietnameseKey(username);
  if (!targetKey) return null;

  // Query candidate rows via parameterized query, then enforce exact Vietnamese diacritic match in JS
  const [rows] = await pool.execute(
    `SELECT id, username, special_gift, friend_gift, happiness_gift, success_gift, peace_gift
     FROM card_content
     WHERE TRIM(username) = ?
     ORDER BY id DESC`,
    [username]
  );

  const exactMatch = rows.find((row) => normalizeVietnameseKey(row.username) === targetKey);
  if (!exactMatch) return null;

  return mapRowToGifts(exactMatch);
}

// Health check endpoint to verify MySQL connectivity
app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, db: 'connected' });
  } catch (err) {
    console.error('[DB Health Error]', err.message);
    res.status(503).json({ ok: false, error: err.message });
  }
});

const DEFAULT_HOME_AUDIO_URL =
  'https://res.cloudinary.com/bzlhomeu/video/upload/v1797905138/ch%E1%BB%9D_ch%C3%BAt..._CONGB_-_TINH_H%C3%80_SAY_HI_-_OFFICIAL_VISUALIZER_iasa0q.mp3';
const DEFAULT_LOGIN_AUDIO_URL =
  'https://res.cloudinary.com/bzlhomeu/video/upload/v1797906821/intro-christmas_kesgbv.mp4';
const PINNED_FIRST_KEY = normalizeVietnameseKey('Người từng thương');

function getNameSortParts(username) {
  const parts = sanitizeUsername(username).split(' ').filter(Boolean);
  if (parts.length >= 2) {
    return { primary: parts[1], secondary: parts[0], full: parts.join(' ') };
  }
  return { primary: parts[0] || '', secondary: '', full: parts.join(' ') };
}

function compareVietnameseWords(a, b) {
  const cmpBase = a.localeCompare(b, 'vi', { sensitivity: 'base' });
  if (cmpBase !== 0) return cmpBase;
  return a.localeCompare(b, 'vi', { sensitivity: 'accent' });
}

function sortLoginUsers(users) {
  return [...users].sort((a, b) => {
    const aPinned = normalizeVietnameseKey(a.username) === PINNED_FIRST_KEY;
    const bPinned = normalizeVietnameseKey(b.username) === PINNED_FIRST_KEY;
    if (aPinned && !bPinned) return -1;
    if (!aPinned && bPinned) return 1;

    const pA = getNameSortParts(a.username);
    const pB = getNameSortParts(b.username);

    // Ưu tiên xếp theo chữ thứ 2 (nếu có >= 2 chữ), nếu giống hệt nhau thì xếp tiếp theo chữ đầu
    const cmpPrimary = compareVietnameseWords(pA.primary, pB.primary);
    if (cmpPrimary !== 0) return cmpPrimary;

    const cmpSecondary = compareVietnameseWords(pA.secondary, pB.secondary);
    if (cmpSecondary !== 0) return cmpSecondary;

    return compareVietnameseWords(pA.full, pB.full);
  });
}

// Public audio config (reads from .env, never exposes Cloudinary API key/secret)
app.get('/api/media-config', (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=60');
  res.json({
    ok: true,
    homeAudioUrl: (process.env.HOME_AUDIO_URL || '').trim() || DEFAULT_HOME_AUDIO_URL,
    loginAudioUrl: (process.env.LOGIN_AUDIO_URL || '').trim() || DEFAULT_LOGIN_AUDIO_URL
  });
});

// List all distinct usernames from `card_content` for the /login dropdown
// Sorted: "Người từng thương" first, remaining alphabetically (2-word names prioritized by 2nd word)
app.get('/api/usernames', async (_req, res) => {
  const now = Date.now();
  if (USERNAMES_CACHE_TTL_MS > 0 && usernamesCache.users && now < usernamesCache.expiresAt) {
    res.setHeader('Cache-Control', 'public, max-age=5');
    return res.json({ ok: true, users: usernamesCache.users });
  }

  try {
    const [rows] = await pool.query(
      `SELECT id, username
       FROM card_content
       WHERE username IS NOT NULL AND TRIM(username) <> ''
       ORDER BY id ASC`
    );

    const seen = new Set();
    const users = [];
    for (const row of rows) {
      const clean = sanitizeUsername(row.username);
      const key = normalizeVietnameseKey(clean);
      if (!clean || seen.has(key)) continue;
      seen.add(key);
      users.push({ id: row.id, username: clean });
    }

    const sortedUsers = sortLoginUsers(users);
    if (USERNAMES_CACHE_TTL_MS > 0) {
      usernamesCache = { users: sortedUsers, expiresAt: now + USERNAMES_CACHE_TTL_MS };
    }
    res.setHeader('Cache-Control', 'public, max-age=5');
    return res.json({ ok: true, users: sortedUsers });
  } catch (err) {
    console.error('[DB Select usernames Error]', err.message);
    return res.status(503).json({ ok: false, users: [], error: 'DB_QUERY_FAILED' });
  }
});

// Called when user submits on /login (index2.html):
// - If selecting an existing user (id provided, !isOther): loads exact record from `card_content` + logs `supervisor`
// - If selecting "Khác" (isOther === true): logs name (or "Khác") into `supervisor`, returns gifts: null (default wishes)
app.post('/api/enter', async (req, res) => {
  const body = req.body || {};
  const isOther = Boolean(body.isOther);
  const requestedId = body.id !== undefined && body.id !== null && body.id !== '' ? Number(body.id) : null;
  let username = sanitizeUsername(body.username);

  if (isOther) {
    if (!username) {
      return res.status(400).json({ ok: false, error: 'MISSING_USERNAME' });
    }
    let logged = false;
    try {
      await pool.execute(
        'INSERT INTO supervisor (username, access_time) VALUES (?, NOW())',
        [username]
      );
      logged = true;
    } catch (err) {
      console.error('[DB Insert supervisor Error]', err.message);
    }
    return res.json({
      ok: true,
      id: null,
      username,
      isOther: true,
      logged,
      found: false,
      gifts: null
    });
  }

  let matchedRecord = null;
  let gifts = null;

  try {
    if (requestedId && Number.isInteger(requestedId) && requestedId > 0) {
      matchedRecord = await lookupCardContentById(requestedId);
      if (matchedRecord) {
        username = matchedRecord.username;
        gifts = matchedRecord.gifts;
      }
    }
    if (!gifts && username) {
      gifts = await lookupCardContentByUsername(username);
    }
  } catch (err) {
    console.error('[DB Select card_content Error]', err.message);
    return res.status(503).json({
      ok: false,
      logged: false,
      found: false,
      gifts: null,
      error: 'DB_QUERY_FAILED'
    });
  }

  if (!username) {
    return res.status(400).json({ ok: false, error: 'MISSING_USERNAME' });
  }

  let logged = false;
  try {
    await pool.execute(
      'INSERT INTO supervisor (username, access_time) VALUES (?, NOW())',
      [username]
    );
    logged = true;
  } catch (err) {
    console.error('[DB Insert supervisor Error]', err.message);
  }

  return res.json({
    ok: true,
    id: matchedRecord ? matchedRecord.id : null,
    username,
    isOther: false,
    logged,
    found: Boolean(gifts),
    gifts
  });
});

// Read-only refresh endpoint used by /christmas-village (does NOT write duplicate rows into `supervisor`)
app.get('/api/wishes', async (req, res) => {
  const requestedId = req.query && req.query.id ? Number(req.query.id) : null;
  const username = sanitizeUsername(req.query && req.query.username);
  if (!requestedId && !username) {
    return res.status(400).json({ ok: false, error: 'MISSING_USERNAME' });
  }

  try {
    let gifts = null;
    let resolvedUsername = username;
    if (requestedId && Number.isInteger(requestedId) && requestedId > 0) {
      const rec = await lookupCardContentById(requestedId);
      if (rec) {
        gifts = rec.gifts;
        resolvedUsername = rec.username;
      }
    }
    if (!gifts && username) {
      gifts = await lookupCardContentByUsername(username);
    }
    return res.json({
      ok: true,
      username: resolvedUsername,
      found: Boolean(gifts),
      gifts
    });
  } catch (err) {
    console.error('[DB Select card_content Error]', err.message);
    return res.status(503).json({
      ok: false,
      found: false,
      gifts: null,
      error: 'DB_QUERY_FAILED'
    });
  }
});

// Clean semantic URL routing (/login -> index2.html, /christmas-village -> index.html)
const DIST_DIR = path.join(__dirname, 'dist');
const useDist = fs.existsSync(path.join(DIST_DIR, 'index.html'));
const SERVE_DIR = useDist ? DIST_DIR : __dirname;

app.get('/', (_req, res) => {
  res.redirect(302, '/christmas-village');
});

app.get(['/index.html', '/index'], (_req, res) => {
  res.redirect(302, '/christmas-village');
});

app.get(['/index2.html', '/index2'], (_req, res) => {
  res.redirect(302, '/login');
});

function sendHtmlNoCache(res, filePath) {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(filePath);
}

app.get(['/login', '/login/'], (_req, res) => {
  sendHtmlNoCache(res, path.join(SERVE_DIR, 'index2.html'));
});

app.get(['/christmas-village', '/christmas-village/'], (_req, res) => {
  sendHtmlNoCache(res, path.join(SERVE_DIR, 'index.html'));
});

app.get(['/special-heart', '/special-heart/'], (_req, res) => {
  sendHtmlNoCache(res, path.join(SERVE_DIR, 'index3.html'));
});

if (useDist) {
  app.use(express.static(DIST_DIR, {
    index: false,
    etag: true,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      } else {
        // Parcel fingerprints static assets (e.g. index.<hash>.js/css/ico)
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    }
  }));
} else {
  const PUBLIC_FILES = new Set(['index3.html', 'style.css', 'script.js', 'favicon.ico']);
  app.get('/:file', (req, res, next) => {
    if (PUBLIC_FILES.has(req.params.file)) {
      return res.sendFile(path.join(__dirname, req.params.file));
    }
    next();
  });
}

async function start() {
  try {
    await pool.query('SELECT 1');
    console.log(`[MySQL] Connected to ${process.env.DB_HOST || '127.0.0.1'}:${process.env.DB_PORT || 3306}/${process.env.DB_NAME || 'christmas'}`);
  } catch (err) {
    console.warn(`[MySQL] Warning: initial connection check failed (${err.message}). Server will still start with graceful fallback.`);
  }

  const HOST = process.env.HOST || '0.0.0.0';
  const server = app.listen(PORT, HOST, () => {
    console.log(`[Server] Christmas Village running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  });

  const shutdown = (signal) => {
    console.log(`[Server] Received ${signal}, shutting down gracefully...`);
    server.close(async () => {
      try {
        await pool.end();
      } catch (err) {
        console.error('[MySQL] Pool close error:', err.message);
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 8000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (require.main === module) {
  start();
}

module.exports = { app, pool, lookupCardContentByUsername, normalizeVietnameseKey };
