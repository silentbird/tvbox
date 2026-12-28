import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { accountsEnabled, loginSession, logoutSession, resourceKey, sessionAccount, sessionSeconds, type Account } from './accounts.js';

export const AUTH_COOKIE = 'tvbox_auth';

const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const LOGIN_LOCK_MS = 10 * 60 * 1000;

interface LoginAttemptRecord {
  failures: number;
  firstFailureAt: number;
  lockedUntil: number;
}

const loginAttempts = new Map<string, LoginAttemptRecord>();

setInterval(() => {
  const now = Date.now();
  for (const [ip, rec] of loginAttempts.entries()) {
    if (rec.lockedUntil <= now && now - rec.firstFailureAt > LOGIN_WINDOW_MS) {
      loginAttempts.delete(ip);
    }
  }
}, 5 * 60 * 1000).unref();

function getClientIp(req: FastifyRequest): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function isPasswordEnabled(): boolean {
  return accountsEnabled;
}

export function checkLoginRateLimit(req: FastifyRequest): { allowed: boolean; retryAfterSec?: number } {
  const ip = getClientIp(req);
  const rec = loginAttempts.get(ip);
  if (!rec) return { allowed: true };
  const now = Date.now();
  if (rec.lockedUntil > now) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((rec.lockedUntil - now) / 1000)) };
  }
  if (now - rec.firstFailureAt > LOGIN_WINDOW_MS) {
    loginAttempts.delete(ip);
  }
  return { allowed: true };
}

export function recordLoginFailure(req: FastifyRequest): { locked: boolean; retryAfterSec?: number } {
  const ip = getClientIp(req);
  const now = Date.now();
  const prev = loginAttempts.get(ip);
  const rec: LoginAttemptRecord =
    prev && now - prev.firstFailureAt <= LOGIN_WINDOW_MS
      ? { ...prev, failures: prev.failures + 1 }
      : { failures: 1, firstFailureAt: now, lockedUntil: 0 };

  if (rec.failures >= LOGIN_MAX_FAILURES) {
    rec.lockedUntil = now + LOGIN_LOCK_MS;
    loginAttempts.set(ip, rec);
    return { locked: true, retryAfterSec: Math.ceil(LOGIN_LOCK_MS / 1000) };
  }
  loginAttempts.set(ip, rec);
  return { locked: false };
}

export function clearLoginFailures(req: FastifyRequest): void {
  loginAttempts.delete(getClientIp(req));
}

export function requestToken(req: FastifyRequest): string {
  const token = req.headers['x-tvbox-token'];
  return req.cookies?.[AUTH_COOKIE] || (typeof token === 'string' ? token : '');
}

export function requestAccount(req: FastifyRequest) {
  return sessionAccount(requestToken(req));
}

// 直连播放器会将请求头交给终端，成员只能使用不携带私人凭据的线路。
export function shareableHeaders(headers?: Record<string, string>): boolean {
  return !headers || Object.keys(headers).every(key =>
    /^(user-agent|referer|origin|range|accept|accept-language|accept-encoding|connection|host|cache-control|pragma|x-requested-with)$/i.test(key));
}

/** 为无 Cookie 客户端（如桌面壳 libmpv 加载在线字幕）签发限时 HMAC 链接签名 */
export function signResourceToken(scope: string, target: string, expiresAtSec: number): string {
  if (!resourceKey) return '';
  return crypto
    .createHmac('sha256', resourceKey)
    .update(`${scope}:${expiresAtSec}:${target}`)
    .digest('hex')
    .slice(0, 32);
}

export function verifyResourceToken(
  scope: string,
  target: string | undefined,
  expParam: string | undefined,
  sigParam: string | undefined,
): boolean {
  if (!accountsEnabled) return true;
  if (!target || !expParam || !sigParam) return false;
  const exp = Number.parseInt(expParam, 10);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const expected = signResourceToken(scope, target, exp);
  if (!expected) return false;
  const a = Buffer.from(sigParam, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isSecureRequest(req?: FastifyRequest): boolean {
  if (!req) return false;
  if (req.protocol === 'https') return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

export function setAuthCookie(reply: FastifyReply, req: FastifyRequest, account: Account): void {
  logoutSession(requestToken(req));
  reply.setCookie(AUTH_COOKIE, loginSession(account), {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(req),
    maxAge: sessionSeconds,
  });
}

export function clearAuthCookie(reply: FastifyReply, req: FastifyRequest): void {
  logoutSession(requestToken(req));
  reply.clearCookie(AUTH_COOKIE, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(req),
  });
}
