import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { db, type UserRow } from './db.ts';

const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-book-learning-secret-change-me';

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, key] = stored.split(':');
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(key, 'hex'), Buffer.from(derived, 'hex'));
}

export function signToken(userId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ uid: userId, exp: Date.now() + 1000 * 60 * 60 * 24 * 30 })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyToken(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!parsed.uid || Date.now() > parsed.exp) return null;
    return parsed.uid as string;
  } catch {
    return null;
  }
}

export function isInviteCodeValid(code: string): boolean {
  const raw = (process.env.INVITE_CODES || '').trim();
  if (!raw) return true;
  const allowed = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length === 0) return true;
  return allowed.includes(code.trim().toLowerCase());
}

export interface AuthedRequest extends Request {
  user?: UserRow;
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const uid = token ? verifyToken(token) : null;
  if (!uid) {
    res.status(401).json({ error: '请先登录' });
    return;
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(uid) as UserRow | undefined;
  if (!user) {
    res.status(401).json({ error: '用户不存在，请重新登录' });
    return;
  }
  req.user = user;
  next();
}
