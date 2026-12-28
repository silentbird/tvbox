import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface Account {
  id: string;
  username: string;
  role: 'admin' | 'member';
}

interface AccountRow extends Account {
  password: string;
  disabled: number;
}

const dataDir = path.resolve(process.env.TVBOX_DATA_DIR || path.join(process.cwd(), 'data'));
const dbPath = path.join(dataDir, 'accounts.sqlite');
const bootstrap = process.env.TVBOX_PASSWORD?.trim();
const owner: Account = { id: 'admin', username: 'admin', role: 'admin' };
export const accountScope = new AsyncLocalStorage<Account>();
export const sessionSeconds = 30 * 24 * 3600;
const cost = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
let deriving = 0;

async function derive(password: string, salt: string): Promise<Buffer> {
  // 每次 scrypt 约占 32 MiB，不能让密集请求占满媒体服务的工作线程和内存。
  if (deriving >= 4) throw new AccountError(429, '登录请求较多，请稍后重试');
  deriving++;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      crypto.scrypt(password, salt, 64, cost, (err, key) => err ? reject(err) : resolve(key));
    });
  } finally {
    deriving--;
  }
}

async function encodePassword(input: unknown): Promise<string> {
  if (typeof input !== 'string' || !input.trim() || input.length < 8 || input.length > 128) {
    throw new AccountError(400, '密码需要 8 到 128 个字符');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + (await derive(input, salt)).toString('hex');
}

export class AccountError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

function openDatabase() {
  if (!bootstrap && !fs.existsSync(dbPath)) return null;
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(dbPath);
  fs.chmodSync(dbPath, 0o600);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, username TEXT NOT NULL, login TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','member')),
      disabled INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      digest TEXT PRIMARY KEY, accountId TEXT NOT NULL REFERENCES accounts(id), expiresAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS session_owner ON sessions(accountId);
    CREATE TABLE IF NOT EXISTS invites (digest TEXT PRIMARY KEY, expiresAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS profiles (
      accountId TEXT NOT NULL REFERENCES accounts(id), section TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (accountId, section)
    );
    CREATE TABLE IF NOT EXISTS secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS revoke_sessions AFTER UPDATE OF password, disabled ON accounts
      BEGIN DELETE FROM sessions WHERE accountId=NEW.id; END;
  `);
  if (!db.prepare("SELECT 1 FROM accounts WHERE id='admin'").get()) {
    if (!bootstrap) throw new Error('需配置 TVBOX_PASSWORD 初始化管理员');
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(bootstrap, salt, 64, cost).toString('hex');
    db.prepare("INSERT INTO accounts(id,username,login,password,role,createdAt) VALUES('admin','admin','admin',?,'admin',?)")
      .run(salt + ':' + hash, Date.now());
  }
  db.prepare("INSERT OR IGNORE INTO secrets(name,value) VALUES('resources',?)").run(crypto.randomBytes(32).toString('hex'));
  return db;
}

const db = openDatabase();
const findSession = db?.prepare(`SELECT id, username, role FROM accounts JOIN sessions ON accounts.id=sessions.accountId
  WHERE digest=? AND expiresAt>? AND disabled=0`);
export const accountsEnabled = Boolean(db);
export const resourceKey = String(db?.prepare("SELECT value FROM secrets WHERE name='resources'").get()?.value ?? '');

function publicAccount(row: Account): Account {
  return { id: row.id, username: row.username, role: row.role };
}

function lookup(username: string): AccountRow | undefined {
  return db?.prepare('SELECT * FROM accounts WHERE login=?').get(username.toLowerCase()) as unknown as AccountRow | undefined;
}

function normalizeName(input: unknown) {
  return typeof input === 'string' ? input.normalize('NFKC').trim() : '';
}

export async function authenticate(username: unknown, password: unknown): Promise<Account | null> {
  if (!db) return owner;
  if (typeof password !== 'string' || !password || password.length > 1024) return null;
  const row = lookup(normalizeName(username));
  const expected = row?.password ?? lookup(owner.username)!.password;
  const [salt, hash] = expected.split(':');
  const actual = await derive(password, salt);
  if (!crypto.timingSafeEqual(actual, Buffer.from(hash, 'hex')) || !row || row.disabled) return null;
  // 计算口令期间，管理员可能停用了账号或重置了密码。
  const latest = lookup(row.username);
  return latest && !latest.disabled && latest.password === expected ? publicAccount(latest) : null;
}

function digest(token: string) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function loginSession(account: Account): string {
  const token = crypto.randomBytes(32).toString('base64url');
  db!.prepare('DELETE FROM sessions WHERE expiresAt<=?').run(Date.now());
  db!.prepare('INSERT INTO sessions(digest, accountId, expiresAt) VALUES(?,?,?)')
    .run(digest(token), account.id, Date.now() + sessionSeconds * 1000);
  return token;
}

export function sessionAccount(token?: string): Account | null {
  if (!db) return owner;
  if (!token || token.length !== 43) return null;
  const row = findSession!.get(digest(token), Date.now());
  return row ? publicAccount(row as unknown as Account) : null;
}

export function logoutSession(token?: string): void {
  if (token) db?.prepare('DELETE FROM sessions WHERE digest=?').run(digest(token));
}

export function listAccounts() {
  return db!.prepare('SELECT id,username,role,disabled,createdAt FROM accounts ORDER BY createdAt').all()
    .map(row => ({ ...row, disabled: !!row.disabled }));
}

export function createInvite() {
  const code = crypto.randomBytes(12).toString('base64url');
  const expiresAt = Date.now() + 7 * 24 * 3600 * 1000;
  db!.prepare('DELETE FROM invites WHERE expiresAt<=?').run(Date.now());
  db!.prepare('INSERT INTO invites(digest, expiresAt) VALUES(?,?)').run(digest(code), expiresAt);
  return { code, expiresAt };
}

export async function createMember(input: unknown, password: unknown, source: 'admin' | { inviteCode: unknown }) {
  const invalidInvite = '邀请码无效、已使用或已过期';
  let invite: string | undefined;
  if (source !== 'admin') {
    if (typeof source.inviteCode !== 'string') throw new AccountError(403, invalidInvite);
    invite = digest(source.inviteCode.trim());
    if (!db!.prepare('SELECT 1 FROM invites WHERE digest=? AND expiresAt>?').get(invite, Date.now())) {
      throw new AccountError(403, invalidInvite);
    }
  }
  const username = normalizeName(input);
  if (!/^[\p{L}\p{N}_-]{2,32}$/u.test(username)) {
    throw new AccountError(400, '用户名限 2 到 32 个字符，可用中文、字母、数字、下划线和短横线');
  }
  const hash = await encodePassword(password);
  const account: Account = { id: crypto.randomUUID(), username, role: 'member' };
  // 密码计算期间可能有其他请求使用同一码。核销与创建账号必须一起提交。
  db!.exec('BEGIN IMMEDIATE');
  try {
    if (invite && !db!.prepare('DELETE FROM invites WHERE digest=? AND expiresAt>?').run(invite, Date.now()).changes) {
      throw new AccountError(403, invalidInvite);
    }
    const result = db!.prepare("INSERT OR IGNORE INTO accounts(id, username, login, password, role, createdAt) VALUES(?,?,?,?,'member',?)")
      .run(account.id, username, username.toLowerCase(), hash, Date.now());
    if (!result.changes) throw new AccountError(409, '用户名已被使用');
    db!.exec('COMMIT');
    return account;
  } catch (err) {
    db!.exec('ROLLBACK');
    throw err;
  }
}

export async function updateMember(id: string, input: { disabled?: boolean; password?: string }) {
  if (id === owner.id) throw new AccountError(400, '请在我的账号中修改管理员密码');
  if (typeof input.disabled === 'boolean') {
    db!.prepare("UPDATE accounts SET disabled=? WHERE role='member' AND id=?").run(Number(input.disabled), id);
  } else if (typeof input.password === 'string') {
    const hash = await encodePassword(input.password);
    db!.prepare("UPDATE accounts SET password=? WHERE role='member' AND id=?").run(hash, id);
  } else {
    throw new AccountError(400, '请提供新密码或账号状态');
  }
  if (!db!.prepare('SELECT 1 FROM accounts WHERE id=?').get(id)) throw new AccountError(404, '找不到该账号');
}

export async function changePassword(account: Account, password: unknown, token: string) {
  const hash = await encodePassword(password);
  if (sessionAccount(token)?.id !== account.id) throw new AccountError(401, '登录已失效，请重新登录');
  db!.prepare('UPDATE accounts SET password=? WHERE id=?').run(hash, account.id);
}

export function memberId(): string | undefined {
  const user = accountScope.getStore();
  return user?.role === 'member' ? user.id : undefined;
}

// 只有初始管理员沿用旧文件。其他账号升为管理员后仍使用自己的资料和缓存。
export function profileId(): string | undefined {
  const id = accountScope.getStore()?.id;
  return id === owner.id ? undefined : id;
}

export class MemberSection<T> {
  private readonly entries = new Map<string, T>();

  constructor(private readonly section: string, private readonly defaults: () => T) {}

  get(): T | undefined {
    const id = profileId();
    if (!id) return undefined;
    if (!this.entries.has(id)) {
      const row = db!.prepare('SELECT data FROM profiles WHERE accountId=? AND section=?').get(id, this.section);
      this.entries.set(id, row ? JSON.parse(String(row.data)) as T : this.defaults());
    }
    return this.entries.get(id);
  }

  save(): boolean {
    const id = profileId();
    if (!id) return false;
    db!.prepare('INSERT OR REPLACE INTO profiles(accountId, section, data) VALUES(?,?,?)')
      .run(id, this.section, JSON.stringify(this.get()));
    return true;
  }
}
