import { routerBase } from './preview';

export interface Account {
  id: string;
  username: string;
  role: 'admin' | 'member';
}

export interface AccountListItem extends Account {
  disabled: boolean;
  createdAt: number;
}

export interface AuthStatus {
  authenticated: boolean;
  passwordEnabled: boolean;
  siteName: string;
  user: Account | null;
}

const sessionEvent = 'cinebox:session-change';
const readingAccount = 'cinebox:offline-reader';
export function offlineAccount() {
  try { return localStorage.getItem(readingAccount); } catch { return null; }
}
function clearReadingAccount() {
  try { localStorage.removeItem(readingAccount); } catch { /* Storage may be disabled. */ }
}
let viewer: Account | null = null;
let leaving = false;

export function currentAccount() {
  return viewer;
}

export function setAccount(user: Account | null, authenticated = true) {
  if (viewer && viewer.id !== user?.id) {
    leaveAccount();
    return;
  }
  viewer = user;
  if (!authenticated) clearReadingAccount();
  else {
    try { localStorage.setItem(readingAccount, user?.id || 'local'); } catch { /* Storage may be disabled. */ }
  }
}

export function accountKey(key: string) {
  return viewer ? `${viewer.id}:${key}` : key;
}

function leaveAccount() {
  if (leaving || typeof window === 'undefined') return;
  leaving = true;
  clearReadingAccount();
  window.location.replace(routerBase === '/' ? '/' : '/preview/');
}

export function sessionChanged(login: boolean) {
  clearReadingAccount();
  try {
    localStorage.setItem(sessionEvent, String(Date.now()));
  } catch { /* 隐私模式下仍可使用 Cookie 会话 */ }
  if (login) {
    window.history.replaceState(null, '', window.location.href);
    window.location.reload();
  } else {
    leaveAccount();
  }
}

export function listenForAccountChange() {
  const sync = (event: StorageEvent) => { if (event.key === sessionEvent) leaveAccount(); };
  const restore = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
  window.addEventListener('storage', sync);
  window.addEventListener('pageshow', restore);
  return () => {
    window.removeEventListener('storage', sync);
    window.removeEventListener('pageshow', restore);
  };
}

// Cookie 在同一浏览器的标签页间共用。旧页面不得把原账号的进度回写给新账号。
export async function accountFetch(url: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (viewer) headers.set('X-CineBox-Account', viewer.id);
  const response = await fetch(url, { ...init, headers });
  if (viewer && (response.headers.get('X-CineBox-Session') === 'changed' ||
      (response.status === 401 && !url.startsWith('/api/account/password')))) leaveAccount();
  return response;
}
