import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { store } from '../services/store.js';
import {
  accountsEnabled, accountScope, authenticate, changePassword, createInvite, createMember, listAccounts, updateMember,
} from '../services/accounts.js';
import {
  checkLoginRateLimit, clearAuthCookie, clearLoginFailures, recordLoginFailure,
  requestAccount, requestToken, setAuthCookie, verifyResourceToken,
} from '../services/auth.js';

const publicPaths = new Set([
  '/api/auth/status', '/api/auth/login', '/api/auth/register', '/api/health', '/api/fonts/cjk',
  '/api/proxy/stream/:sessionId', '/api/proxy/live/:sessionId', '/api/proxy/subtitle/:sessionId/:index',
  '/api/transcode/:jobId/:filename',
]);

// 按 Fastify 匹配到的路由判断权限。站点、凭据、备份和账号管理默认只允许管理员使用。
function memberRoute(path: string, readOnly: boolean) {
  if (path === '/api/account/password') return true;
  if (readOnly && [
    '/api/config/summary', '/api/jar-bridge/status', '/api/sites/health', '/api/ratings',
    '/api/live/settings', '/api/extension/direct-play.zip', '/api/shell/latest-release',
    '/api/sports/upcoming', '/api/sports/score/:gameId',
  ].includes(path)) return true;
  if (/^\/api\/(reading|history|favorites|watchlist|search|player|spider|shorts|douban|subtitles)(\/|$)/.test(path)) return true;
  if (/^\/api\/tmdb\/(search|detail|person|match|override|discover|scan|sources|episodes|ai\/match)(\/|$)/.test(path)) return true;
  if (/^\/api\/live\/(favorites|presets|categories|recommend|search|parse|resolve|status|danmaku|emoji)(\/|$)/.test(path)) return true;
  if (/^\/api\/sports\/(schedule|match|resolve-link|go|rooms)(\/|$)/.test(path)) return readOnly;
  if (/^\/api\/sports\/wikisport\/(streams|resolve|cached|cache)(\/|$)/.test(path)) return true;
  if (/^\/api\/sports\/jrskan\/(channels|resolve)(\/|$)/.test(path)) return true;
  if (path === '/api/sports/ingest-html') return true;
  if (/^\/api\/music\/(?!sources)/.test(path)) return true;
  if (/^\/api\/danmaku\/(?!test)/.test(path)) return true;
  return readOnly && (path === '/api/proxy/image' || path.startsWith('/api/iptv/channels'));
}

async function confirmPassword(req: FastifyRequest, reply: FastifyReply, username: unknown, password: unknown) {
  const rate = checkLoginRateLimit(req);
  const account = rate.allowed ? await authenticate(username, password) : null;
  if (account) {
    clearLoginFailures(req);
    return account;
  }
  const { retryAfterSec } = rate.allowed ? recordLoginFailure(req) : rate;
  if (retryAfterSec) {
    reply.header('Retry-After', String(retryAfterSec)).code(429).send({
      error: `尝试次数过多，请 ${Math.ceil(retryAfterSec / 60)} 分钟后再试`,
    });
  } else {
    reply.code(401).send({ error: '用户名或密码不正确' });
  }
  return null;
}

export function registerAccountRoutes(app: FastifyInstance) {
  app.addHook('preHandler', (req, reply, done) => {
    const path = req.routeOptions.url ?? '';
    const readOnly = req.method === 'GET' || req.method === 'HEAD';
    if (!readOnly && req.headers.origin && req.headers.origin !== `${req.protocol}://${req.host}`) {
      reply.code(403).send({ error: '请从本站提交请求' });
      return;
    }
    if (!path.startsWith('/api/')) return done();
    if (path.startsWith('/api/auth/') || (accountsEnabled && !publicPaths.has(path))) {
      reply.header('Cache-Control', 'private, no-store');
    }
    if (publicPaths.has(path)) return done();
    const account = requestAccount(req);
    // EventSource 不能设置请求头，用同一账号标识校验搜索和扫描订阅。身份只由会话决定。
    const expected = req.headers['x-cinebox-account'] ??
      (path.endsWith('/stream') ? (req.query as { viewer?: string }).viewer : undefined);
    if (account && expected && expected !== account.id) {
      reply.header('X-CineBox-Session', 'changed').code(409).send({ error: '当前账号已切换，请刷新页面' });
      return;
    }
    if (path === '/api/auth/logout') return done();
    if (!account && path === '/api/subtitles/download') {
      const q = req.query as { url?: string; exp?: string; sig?: string };
      if (verifyResourceToken('subtitle', (q.url || '').trim(), q.exp, q.sig)) return done();
    }
    if (!account) {
      reply.code(401).send({ error: '请先登录' });
      return;
    }
    if (account.role === 'member' && !memberRoute(path, readOnly)) {
      reply.code(403).send({ error: '仅管理员可操作' });
      return;
    }
    if (!accountsEnabled && path.startsWith('/api/account')) {
      reply.code(403).send({ error: '请先设置 TVBOX_PASSWORD 初始化管理员' });
      return;
    }
    accountScope.run(account, done);
  });

  app.get('/api/auth/status', async req => {
    const user = requestAccount(req);
    return {
      passwordEnabled: accountsEnabled, authenticated: Boolean(user), siteName: store.getSiteName(),
      user: accountsEnabled ? user : null,
    };
  });

  app.post('/api/auth/login', { bodyLimit: 8192 }, async (req, reply) => {
    if (!accountsEnabled) return { ok: true };
    const { username, password } = (req.body ?? {}) as { username?: string; password?: string };
    const user = await confirmPassword(req, reply, username, password);
    if (!user) return;
    setAuthCookie(reply, req, user);
    return { ok: true, user };
  });

  app.post('/api/auth/register', { bodyLimit: 8192 }, async (req, reply) => {
    if (!accountsEnabled) return reply.code(403).send({ error: '本站未启用账号登录' });
    const { username, password, inviteCode } = (req.body ?? {}) as { username?: string; password?: string; inviteCode?: string };
    const user = await createMember(username, password, { inviteCode });
    setAuthCookie(reply, req, user);
    return reply.code(201).send({ ok: true, user });
  });

  app.post('/api/auth/logout', async (req, reply) => {
    clearAuthCookie(reply, req);
    return { ok: true };
  });

  app.get('/api/accounts', async () => ({ users: listAccounts() }));

  app.post('/api/accounts/invites', async (_req, reply) => reply.code(201).send(createInvite()));

  app.post('/api/accounts', async (req, reply) => {
    const body = (req.body ?? {}) as { username?: string; password?: string };
    const user = await createMember(body.username, body.password, 'admin');
    return reply.code(201).send({ user });
  });

  app.patch<{ Params: { id: string }; Body: { disabled?: boolean; password?: string } }>(
    '/api/accounts/:id', async req => {
      await updateMember(req.params.id, req.body ?? {});
      return { ok: true };
    },
  );

  app.put('/api/account/password', async (req, reply) => {
    const { currentPassword, newPassword } = (req.body ?? {}) as { currentPassword?: string; newPassword?: string };
    const current = accountScope.getStore()!;
    const user = await confirmPassword(req, reply, current.username, currentPassword);
    if (!user) return;
    await changePassword(user, newPassword, requestToken(req));
    setAuthCookie(reply, req, user);
    return { ok: true };
  });
}
