import express from 'express';
import multer from 'multer';
import pg from 'pg';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const app = express();
const PORT = Number(process.env.PORT || 3099);
const UPLOAD_DIR = process.env.UPLOAD_DIR || '/uploads';
const MAX_IMAGE_BYTES = Number(process.env.MAX_IMAGE_BYTES || 10 * 1024 * 1024);
const MAX_PDF_BYTES = Number(process.env.MAX_PDF_BYTES || 20 * 1024 * 1024);
const JWT_SECRET = process.env.JWT_SECRET || '';

const ALLOWED = {
  'image/jpeg': { ext: '.jpg', kind: 'image' },
  'image/jpg': { ext: '.jpg', kind: 'image' },
  'image/png': { ext: '.png', kind: 'image' },
  'image/webp': { ext: '.webp', kind: 'image' },
  'image/gif': { ext: '.gif', kind: 'image' },
  'application/pdf': { ext: '.pdf', kind: 'pdf' }
};

const pool = new pg.Pool({
  connectionString: process.env.PGRST_DB_URI,
  max: 5
});

function base64UrlDecode(input) {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

function base64UrlEncode(buffer) {
  return Buffer.from(buffer)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function verifyJwt(token) {
  if (!JWT_SECRET) throw new Error('JWT_SECRET is not configured');
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('Invalid token');
  const [headerPart, payloadPart, signaturePart] = parts;
  const header = JSON.parse(base64UrlDecode(headerPart).toString('utf8'));
  if (header.alg !== 'HS256') throw new Error('Unsupported token algorithm');

  const data = `${headerPart}.${payloadPart}`;
  const expected = base64UrlEncode(crypto.createHmac('sha256', JWT_SECRET).update(data).digest());
  const actual = Buffer.from(signaturePart);
  const expectedBuf = Buffer.from(expected);
  if (actual.length !== expectedBuf.length || !crypto.timingSafeEqual(actual, expectedBuf)) {
    throw new Error('Invalid token signature');
  }

  const payload = JSON.parse(base64UrlDecode(payloadPart).toString('utf8'));
  if (!payload.exp || Number(payload.exp) * 1000 < Date.now()) {
    throw new Error('Token expired');
  }
  return payload;
}

function getBearerToken(req) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1] : null;
}

async function requireAuth(req, res, next) {
  try {
    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Missing authorization token' });
    const claims = verifyJwt(token);
    const role = claims.role_name;
    if (!role || !['admin', 'psychologist'].includes(role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    const userId = String(claims.user_id || '');
    if (!/^[0-9a-f-]{36}$/i.test(userId)) {
      return res.status(401).json({ error: 'Invalid token' });
    }
    const userResult = await pool.query(
      'SELECT id, role, is_active, token_version FROM public.users WHERE id = $1',
      [userId]
    );
    const user = userResult.rows[0];
    if (!user || user.is_active !== true ||
        String(user.token_version) !== String(claims.token_version) ||
        user.role !== role) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    req.user = {
      id: claims.user_id,
      role,
      email: claims.email || null,
      name: claims.name || null
    };
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function safeCategory(value) {
  const raw = String(value || 'general').trim().toLowerCase();
  const cleaned = raw.replace(/[^a-z0-9_-]/g, '').slice(0, 40);
  return cleaned || 'general';
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    try {
      const now = new Date();
      const year = String(now.getUTCFullYear());
      const month = String(now.getUTCMonth() + 1).padStart(2, '0');
      const relativeDir = path.join(year, month);
      const absoluteDir = path.join(UPLOAD_DIR, relativeDir);
      ensureDir(absoluteDir);
      req.uploadRelativeDir = relativeDir;
      cb(null, absoluteDir);
    } catch (err) {
      cb(err);
    }
  },
  filename: (req, file, cb) => {
    try {
      const rule = ALLOWED[file.mimetype];
      if (!rule) return cb(new Error('Unsupported file type'));
      const id = crypto.randomUUID();
      req.uploadId = id;
      req.uploadExt = rule.ext;
      cb(null, id + rule.ext);
    } catch (err) {
      cb(err);
    }
  }
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_PDF_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    const rule = ALLOWED[file.mimetype];
    if (!rule) return cb(new Error('Unsupported file type'));
    cb(null, true);
  }
});

app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/upload', requireAuth, (req, res) => {
  upload.single('file')(req, res, async (err) => {
    if (err) {
      const message = err.message || 'Upload failed';
      const status = /too large|unsupported|file type/i.test(message) ? 400 : 500;
      return res.status(status).json({ error: message });
    }
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const rule = ALLOWED[req.file.mimetype];
    if (!rule) {
      try { fs.unlinkSync(req.file.path); } catch (_) {}
      return res.status(400).json({ error: 'Unsupported file type' });
    }

    const max = rule.kind === 'image' ? MAX_IMAGE_BYTES : MAX_PDF_BYTES;
    if (req.file.size > max) {
      try { fs.unlinkSync(req.file.path); } catch (_) {}
      return res.status(400).json({ error: `File too large (max ${Math.floor(max / (1024 * 1024))} MB)` });
    }

    const id = req.uploadId || crypto.randomUUID();
    const relativePath = path.posix.join(req.uploadRelativeDir.replace(/\\/g, '/'), req.file.filename);
    const url = `/uploads/${relativePath}`;
    const category = safeCategory(req.body?.category);
    const originalName = String(req.file.originalname || req.file.filename).slice(0, 255);
    const uploadedBy = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(req.user.id || ''))
      ? req.user.id
      : null;

    try {
      const result = await pool.query(
        `INSERT INTO public.files (id, original_name, stored_name, stored_path, url, mime_type, size_bytes, category, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, original_name, stored_name, stored_path, url, mime_type, size_bytes, category, uploaded_by, created`,
        [id, originalName, req.file.filename, relativePath, url, req.file.mimetype, req.file.size, category, uploadedBy]
      );
      return res.status(201).json({ file: result.rows[0] });
    } catch (dbErr) {
      try { fs.unlinkSync(req.file.path); } catch (_) {}
      return res.status(500).json({ error: dbErr.message || 'Failed to save file metadata' });
    }
  });
});

app.get('/files', requireAuth, async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit || '50', 10) || 50, 1), 200);
    const offset = Math.max(parseInt(req.query.offset || '0', 10) || 0, 0);
    const category = req.query.category ? safeCategory(req.query.category) : null;
    const params = [];
    let where = '';
    if (category) {
      params.push(category);
      where = `WHERE category = $${params.length}`;
    }
    params.push(limit);
    params.push(offset);
    const result = await pool.query(
      `SELECT id, original_name, stored_name, stored_path, url, mime_type, size_bytes, category, uploaded_by, created
       FROM public.files
       ${where}
       ORDER BY created DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    res.json({ files: result.rows, limit, offset });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to list files' });
  }
});

app.get('/files/:id/content', requireAuth, async (req, res) => {
  const id = String(req.params.id || '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: 'Invalid file id' });
  }
  try {
    const result = await pool.query(
      'SELECT id, original_name, stored_path, mime_type FROM public.files WHERE id = $1',
      [id]
    );
    const file = result.rows[0];
    if (!file) return res.status(404).json({ error: 'File not found' });

    const relative = String(file.stored_path || '').replace(/\\/g, '/');
    if (relative.includes('..') || path.isAbsolute(relative)) {
      return res.status(400).json({ error: 'Invalid file path' });
    }
    const root = path.resolve(UPLOAD_DIR);
    const absolute = path.resolve(root, relative);
    if (!absolute.startsWith(root + path.sep)) {
      return res.status(400).json({ error: 'Invalid file path' });
    }
    if (!fs.existsSync(absolute)) return res.status(404).json({ error: 'File not found' });

    const mime = String(file.mime_type || 'application/octet-stream');
    const isPdf = mime === 'application/pdf';
    const safeName = String(file.original_name || 'file').replace(/[\r\n"\\/]/g, '_');
    res.setHeader('Content-Type', mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', isPdf ? 'private, no-store' : 'private, max-age=300');
    res.setHeader('Content-Disposition', `${isPdf ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(safeName)}`);
    fs.createReadStream(absolute).pipe(res);
  } catch (err) {
    console.error('File download failed:', err.message);
    return res.status(500).json({ error: 'Failed to read file' });
  }
});

app.delete('/files/:id', requireAuth, async (req, res) => {
  const id = String(req.params.id || '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: 'Invalid file id' });
  }
  try {
    const existing = await pool.query('SELECT id, stored_path FROM public.files WHERE id = $1', [id]);
    if (!existing.rows[0]) return res.status(404).json({ error: 'File not found' });

    await pool.query('DELETE FROM public.files WHERE id = $1', [id]);
    const absolutePath = path.join(UPLOAD_DIR, existing.rows[0].stored_path);
    try {
      if (absolutePath.startsWith(path.resolve(UPLOAD_DIR) + path.sep)) {
        fs.unlinkSync(absolutePath);
      }
    } catch (_) {}
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to delete file' });
  }
});

app.use((err, req, res, next) => {
  if (!err) return next();
  const status = /too large|unsupported|file type/i.test(err.message || '') ? 400 : 500;
  res.status(status).json({ error: err.message || 'Upload error' });
});

ensureDir(UPLOAD_DIR);
app.listen(PORT, () => {
  console.log(`Upload service listening on port ${PORT}`);
});
