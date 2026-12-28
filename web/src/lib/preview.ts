// 新界面已全量启用。旧版预览链接沿用原路由前缀，书签、参数和站内跳转保持有效。
export const isPreview = true;
export const routerBase = typeof window !== 'undefined' && /^\/preview(?:\/|$)/.test(window.location.pathname)
  ? '/preview' : '/';
