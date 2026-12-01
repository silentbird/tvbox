import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

export const AUTH_COOKIE = 'tvbox_auth';

const AUTH_PASSWORD = (process.env.TVBOX_PASSWORD || '').trim();
const AUTH_TOKEN = AUTH_PASSWORD
  ? crypto.createHash('sha256').update(`tvbox-web:${AUTH_PASSWORD}`).digest('hex')
  : '';

export function isPasswordEnabled(): boolean {
  return Boolean(AUTH_PASSWORD);
}

export function verifyPassword(input: string | undefined): boolean {
  if (!AUTH_PASSWORD) return true;
  if (!input) return false;
  const a = Buffer.from(input, 'utf8');
  const b = Buffer.from(AUTH_PASSWORD, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function isAuthenticated(req: FastifyRequest): boolean {
  if (!AUTH_PASSWORD) return true;
  const cookieToken = req.cookies?.[AUTH_COOKIE];
  if (cookieToken && cookieToken === AUTH_TOKEN) return true;
  const headerToken = req.headers['x-tvbox-token'];
  if (typeof headerToken === 'string' && headerToken === AUTH_TOKEN) return true;
  return false;
}

export function setAuthCookie(reply: FastifyReply): void {
  reply.setCookie(AUTH_COOKIE, AUTH_TOKEN, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 30 * 24 * 3600,
  });
}

export function clearAuthCookie(reply: FastifyReply): void {
  reply.clearCookie(AUTH_COOKIE, { path: '/' });
}
