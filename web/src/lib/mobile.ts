import { useEffect, useRef, useState } from 'react';
import { getAndroidShell, getIosShell, isNativeShell } from './nativeShellBridge';

/** 检测是否为移动设备（手机 / 平板浏览器，含 iPadOS 桌面 UA 伪装） */
export function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|Mobi/i.test(ua)) {
    return true;
  }
  // iPadOS 13+ Safari 默认上报 Macintosh UA，但具备多点触控
  if (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1) {
    return true;
  }
  return false;
}

/** 是否为普通移动浏览器（非桌面端，也非已内置直连能力的原生客户端壳） */
export function isMobileBrowser(): boolean {
  if (isNativeShell()) return false;
  return isMobileDevice();
}

/** 是否为 iOS / iPadOS 设备 */
export function isIosDevice(): boolean {
  if (getIosShell()) return true;
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  if (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1) return true;
  return false;
}

/** 是否为 Android 设备 */
export function isAndroidDevice(): boolean {
  if (getAndroidShell()) return true;
  if (typeof navigator === 'undefined') return false;
  return /Android/i.test(navigator.userAgent || '');
}

/** 是否为触控为主的设备 */
export function isTouchPrimaryDevice(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.matchMedia?.('(pointer: coarse)').matches) return true;
  return isMobileDevice();
}

/** 是否适合安装桌面版 Chrome / Edge 直连扩展（排除原生壳与移动浏览器） */
export function canInstallDesktopExtension(): boolean {
  if (isNativeShell()) return false;
  if (isMobileDevice()) return false;
  return true;
}

/**
 * 兼容局域网 HTTP 环境的剪贴板复制：
 * 优先调用 navigator.clipboard.writeText，不支持或被非 HTTPS 拒绝时回退 textarea + execCommand('copy')。
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to legacy copy
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return Boolean(ok);
  } catch {
    return false;
  }
}

let activeScrollLockCount = 0;
let savedHtmlOverflow = '';
let savedBodyOverflow = '';

/** 弹窗 / 底部抽屉打开时锁定底层页面滚动，支持多层嵌套 */
export function useBodyScrollLock(locked: boolean): void {
  useEffect(() => {
    if (!locked || typeof document === 'undefined') return;
    const html = document.documentElement;
    const body = document.body;
    if (activeScrollLockCount === 0) {
      savedHtmlOverflow = html.style.overflow;
      savedBodyOverflow = body.style.overflow;
      html.style.overflow = 'hidden';
      body.style.overflow = 'hidden';
    }
    activeScrollLockCount += 1;

    return () => {
      activeScrollLockCount = Math.max(0, activeScrollLockCount - 1);
      if (activeScrollLockCount === 0) {
        html.style.overflow = savedHtmlOverflow;
        body.style.overflow = savedBodyOverflow;
      }
    };
  }, [locked]);
}

/** 弹窗 ESC 关闭监听 */
export function useEscapeKey(active: boolean, onEscape: () => void): void {
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onEscapeRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active]);
}

/** 监听浏览器在线/离线状态 */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  return online;
}
