import type { ComicTurnMode } from '../../../server/shared/reading';

export type TurnDirection = 1 | -1;
export type PageTurnStyle = Exclude<ComicTurnMode, 'ribbon' | 'none'>;

export interface PageTurn {
  drag: (ratio: number, y?: number) => void;
  finish: (commit: boolean) => void;
  cancel: () => void;
}

interface TurnOptions {
  front: HTMLElement;
  next?: HTMLElement;
  style?: PageTurnStyle;
  forward?: boolean;
  rtl?: boolean;
  spread?: boolean;
  startY?: number;
  acrossChapters?: boolean;
  dispose?: () => void;
}

export interface HorizontalTurnFrame {
  style: Exclude<PageTurnStyle, 'curl'>;
  progress: number;
  frontX: number;
  nextX: number;
  frontScale: number;
  nextScale: number;
  frontOpacity: number;
  nextOpacity: number;
  topLayer: 'front' | 'next';
  shadowEdge: 'left' | 'right';
  shadowOpacity: number;
  scrimTarget: 'front' | 'next' | 'none';
  scrimOpacity: number;
  // 3D book flip parameters
  book3dMode?: 'spread' | 'single';
  book3dHalf?: 'first' | 'second';
  book3dAngle?: number;
  book3dHinge?: '0% 50%' | '50% 50%' | '100% 50%';
  book3dLeafShade?: number;
  book3dUnderShadow?: number;
}

const SLIDE_GUTTER_PX = 18;
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const active = new WeakMap<Element, { cancel: () => void; sheet?: HTMLElement }>();

export function computeHorizontalTurn(
  style: Exclude<PageTurnStyle, 'curl'>,
  width: number,
  direction: TurnDirection,
  forward: boolean,
  rtl: boolean,
  spread: boolean,
  hasNext: boolean,
  progress: number,
): HorizontalTurnFrame {
  const p = clamp(progress);
  const w = Math.max(1, width);
  const base: HorizontalTurnFrame = {
    style,
    progress: p,
    frontX: 0,
    nextX: 0,
    frontScale: 1,
    nextScale: 1,
    frontOpacity: 1,
    nextOpacity: 1,
    topLayer: 'front',
    shadowEdge: direction === 1 ? 'right' : 'left',
    shadowOpacity: 0,
    scrimTarget: 'none',
    scrimOpacity: 0,
  };

  if (style === 'slide') {
    const travel = w + SLIDE_GUTTER_PX;
    return {
      ...base,
      frontX: -direction * travel * p,
      nextX: direction * travel * (1 - p),
    };
  }

  if (style === 'cover') {
    const shadow = Math.sin(Math.PI * p);
    if (forward || !hasNext) {
      return {
        ...base,
        topLayer: 'front',
        frontX: -direction * w * p,
        nextX: 0,
        shadowEdge: direction === 1 ? 'right' : 'left',
        shadowOpacity: shadow,
      };
    }
    return {
      ...base,
      topLayer: 'next',
      frontX: 0,
      nextX: direction * w * (1 - p),
      shadowEdge: direction === 1 ? 'left' : 'right',
      shadowOpacity: shadow,
    };
  }

  if (style === 'depth') {
    const shadow = Math.sin(Math.PI * p);
    if (forward || !hasNext) {
      return {
        ...base,
        topLayer: 'front',
        frontX: -direction * w * p,
        nextX: direction * w * 0.045 * (1 - p),
        nextScale: 0.92 + 0.08 * p,
        shadowEdge: direction === 1 ? 'right' : 'left',
        shadowOpacity: shadow,
        scrimTarget: 'next',
        scrimOpacity: 0.38 * (1 - p),
      };
    }
    return {
      ...base,
      topLayer: 'next',
      frontX: -direction * w * 0.045 * p,
      frontScale: 1 - 0.08 * p,
      nextX: direction * w * (1 - p),
      shadowEdge: direction === 1 ? 'left' : 'right',
      shadowOpacity: shadow,
      scrimTarget: 'front',
      scrimOpacity: 0.38 * p,
    };
  }

  if (style === 'book3d') {
    if (spread && hasNext) {
      const half = p < 0.5 ? 'first' : 'second';
      const angle = half === 'first'
        ? -direction * p * 180
        : direction * (1 - p) * 180;
      const leafShade = half === 'first' ? p * 0.52 : (1 - p) * 0.52;
      const underShadow = half === 'first' ? (1 - p * 2) * 0.42 : (p - 0.5) * 2 * 0.42;
      return {
        ...base,
        book3dMode: 'spread',
        book3dHalf: half,
        book3dAngle: angle,
        book3dHinge: '50% 50%',
        book3dLeafShade: leafShade,
        book3dUnderShadow: underShadow,
      };
    }
    const hinge: '0% 50%' | '100% 50%' = rtl ? '100% 50%' : '0% 50%';
    const sign = rtl ? 1 : -1;
    if (forward || !hasNext) {
      return {
        ...base,
        topLayer: 'front',
        frontOpacity: p > 0.84 ? Math.max(0, (1 - p) / 0.16) : 1,
        scrimTarget: 'next',
        scrimOpacity: 0.36 * (1 - p),
        book3dMode: 'single',
        book3dHinge: hinge,
        book3dAngle: sign * p * 105,
        book3dLeafShade: Math.min(0.48, p * 0.54),
      };
    }
    return {
      ...base,
      topLayer: 'next',
      nextOpacity: p < 0.16 ? Math.max(0, p / 0.16) : 1,
      scrimTarget: 'front',
      scrimOpacity: 0.36 * p,
      book3dMode: 'single',
      book3dHinge: hinge,
      book3dAngle: sign * (1 - p) * 105,
      book3dLeafShade: Math.min(0.48, (1 - p) * 0.54),
    };
  }

  // 'fade' — gentle crossfade dissolve with micro breath scale
  return {
    ...base,
    topLayer: 'front',
    frontOpacity: 1 - p,
    nextOpacity: 1,
    nextScale: 0.986 + 0.014 * p,
  };
}

// A CBZ turn or chapter change mounts a fresh reading stage, but the sheet
// should finish moving below the controls without covering or resetting them.
export function resumePageTurn(stage: HTMLElement) {
  const session = stage.closest('.rd-book-session');
  const sheet = session && active.get(session)?.sheet;
  if (sheet && !sheet.isConnected) stage.after(sheet);
}

// The crease is the perpendicular bisector of the pulled edge and its reflection.
// Limit its tilt near the ends so neither corner pulls across a bound spine.
export function pageFold(width: number, height: number, direction: TurnDirection, spread: boolean, progress: number, tilt: number) {
  const p = clamp(progress);
  const leaf = spread ? width / 2 : width;
  const lift = Math.sin(Math.PI * p);
  const x = direction === 1 ? width - leaf * p : leaf * p;
  const slope = tilt * Math.min(0.42 * lift, 1.6 * leaf * Math.min(p, 1 - p) / height);
  const nx = direction / Math.hypot(1, slope);
  const ny = Math.abs(nx) * slope;
  const d = x * nx + height / 2 * ny;
  // Foreshorten the lifted side along the normal, leaving the crease fixed.
  const k = 2 - 0.22 * lift;
  const dy = direction * slope * height / 2;
  return {
    top: x + dy, bottom: x - dy, x, lift,
    angle: Math.atan2(ny, nx),
    matrix: [1 - k * nx * nx, -k * nx * ny, -k * nx * ny, 1 - k * ny * ny, k * d * nx, k * d * ny],
  };
}

function duplicate(node: HTMLElement) {
  const copy = node.cloneNode(true) as HTMLElement;
  if (node instanceof HTMLCanvasElement && copy instanceof HTMLCanvasElement) {
    copy.getContext('2d')?.drawImage(node, 0, 0);
  }
  return copy;
}

export function beginPageTurn(stage: HTMLElement, direction: TurnDirection, options: TurnOptions): PageTurn {
  const {
    front,
    next,
    style = 'curl',
    forward = true,
    rtl = false,
    spread = false,
    startY = .82,
  } = options;
  // The paper reaches the reader edges. Only the print is inset by the toolbars.
  const { width, height, top } = stage.parentElement!.getBoundingClientRect();
  const print = stage.getBoundingClientRect();
  const host = stage.closest('.rd-book-session') ?? stage;
  active.get(host)?.cancel();
  const root = document.createElement('div');
  root.className = 'rd-page-turn';
  root.dataset.style = style;
  root.setAttribute('aria-hidden', 'true');
  root.inert = true;

  function placeContent(el: HTMLElement, content?: HTMLElement) {
    if (!content) return;
    content.style.top = `${print.top - top}px`;
    content.style.height = `${print.height}px`;
    el.append(content);
  }

  function layer(name: string, content?: HTMLElement) {
    const el = document.createElement('div');
    el.className = 'rd-turn-' + name;
    placeContent(el, content);
    root.append(el);
    return el;
  }

  let progress = 0;
  let tilt = Math.min(1, Math.max(-1, (startY - .5) * 2));
  let frame = 0;
  let settled = false;

  const cancel = () => {
    cancelAnimationFrame(frame);
    settled = true;
    if (active.get(host)?.cancel !== cancel) return;
    root.remove();
    active.delete(host);
    options.dispose?.();
    window.removeEventListener('resize', cancel);
    window.removeEventListener('pagehide', cancel);
  };
  active.set(host, { cancel, sheet: options.acrossChapters ? root : undefined });
  window.addEventListener('resize', cancel);
  window.addEventListener('pagehide', cancel);

  if (style === 'curl') {
    const under = layer('under', next);
    const face = layer('front', front);
    const flap = layer('flap');
    const verso = layer('back', duplicate(spread && next ? next : front));
    flap.append(verso);
    if (spread && next) verso.classList.add('rd-turn-reverse');
    const ridge = layer('ridge');
    ridge.style.height = Math.ceil(Math.hypot(width, height) * 2) + 'px';
    stage.after(root);

    const outer = direction === 1 ? width : 0;
    const inner = direction === 1 ? '0%' : '100%';
    const curved = CSS.supports('clip-path', 'path("M0 0H1V1Z")');
    const render = (p: number) => {
      const { top: topX, bottom, x, lift, angle, matrix } = pageFold(width, height, direction, spread, p, tilt);
      face.style.clipPath = `polygon(${inner} 0, ${topX}px 0, ${bottom}px 100%, ${inner} 100%)`;
      // The free edge bows while the sheet is lifted, then flattens on landing.
      const bow = Math.min(width * .035, height * .04) * lift;
      const middle = outer - direction * bow;
      verso.style.clipPath = curved
        ? `path("M ${topX} 0 Q ${(topX + outer) / 2} ${bow} ${outer} ${bow * .45} Q ${middle} ${height / 2} ${outer} ${height - bow * .45} Q ${(bottom + outer) / 2} ${height - bow} ${bottom} ${height} Z")`
        : `polygon(${topX}px 0, ${outer}px 0, ${outer}px 100%, ${bottom}px 100%)`;
      verso.style.transform = `matrix(${matrix.join(',')})`;
      // The light band and the cast shadow share the same tangent as the paper.
      ridge.style.transform = `translate3d(${x}px,-50%,0) rotate(${angle}rad) scaleX(${lift})`;
      ridge.style.opacity = String(Math.min(1, lift * 5));
      verso.style.opacity = String(Math.min(1, p * 12));
    };
    render(0);

    return {
      drag(ratio, y = startY) {
        if (settled) return;
        progress = Math.min(.99, clamp(ratio) * (spread ? 1 : .56));
        const lean = (startY - .5) * 1.8 + (startY - y) * 2.6;
        tilt = Math.max(-1, Math.min(1, lean));
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => render(progress));
      },
      finish(commit) {
        if (settled) return;
        settled = true;
        cancelAnimationFrame(frame);
        if (commit) under.remove();
        const target = commit ? 1 : 0;
        const duration = commit ? 460 - 270 * progress : 140 + 150 * progress;
        const start = performance.now();
        const tick = (now: number) => {
          const t = clamp((now - start) / duration);
          if (t === 1 || !root.isConnected) return cancel();
          const eased = progress > 0 ? 1 - (1 - t) ** 2 : t * t * (3 - 2 * t);
          render(progress + (target - progress) * eased);
          frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
      },
      cancel,
    };
  }

  // Non-curl horizontal transitions: slide, cover, depth, book3d, fade
  const hasNext = Boolean(next);

  // Special dual-page 3D rigid-spine flip
  if (style === 'book3d' && spread && next) {
    const leftClip = 'inset(0 50% 0 0)';
    const rightClip = 'inset(0 0 0 50%)';
    // Base halves stay stationary: the side being covered holds `front`, the side being uncovered holds `next`.
    const staticBase = layer('under', duplicate(front));
    const exposedBase = layer('under', duplicate(next));
    staticBase.style.clipPath = direction === 1 ? leftClip : rightClip;
    exposedBase.style.clipPath = direction === 1 ? rightClip : leftClip;

    const exposedShade = document.createElement('div');
    exposedShade.className = 'rd-turn-scrim';
    exposedBase.append(exposedShade);
    const staticShade = document.createElement('div');
    staticShade.className = 'rd-turn-scrim';
    staticBase.append(staticShade);

    const leafFirst = layer('3d-leaf', front);
    leafFirst.style.clipPath = direction === 1 ? rightClip : leftClip;
    leafFirst.style.transformOrigin = '50% 50%';
    const leafFirstShade = document.createElement('div');
    leafFirstShade.className = 'rd-turn-3d-shade';
    leafFirst.append(leafFirstShade);

    const leafSecond = layer('3d-leaf', next);
    leafSecond.style.clipPath = direction === 1 ? leftClip : rightClip;
    leafSecond.style.transformOrigin = '50% 50%';
    const leafSecondShade = document.createElement('div');
    leafSecondShade.className = 'rd-turn-3d-shade';
    leafSecond.append(leafSecondShade);

    stage.after(root);

    const render = (p: number) => {
      const f = computeHorizontalTurn('book3d', width, direction, forward, rtl, true, true, p);
      if (f.book3dHalf === 'first') {
        leafFirst.style.visibility = 'visible';
        leafSecond.style.visibility = 'hidden';
        leafFirst.style.transform = `perspective(2200px) rotateY(${f.book3dAngle ?? 0}deg)`;
        leafFirstShade.style.opacity = String(f.book3dLeafShade ?? 0);
        exposedShade.style.opacity = String(f.book3dUnderShadow ?? 0);
        staticShade.style.opacity = '0';
      } else {
        leafFirst.style.visibility = 'hidden';
        leafSecond.style.visibility = 'visible';
        leafSecond.style.transform = `perspective(2200px) rotateY(${f.book3dAngle ?? 0}deg)`;
        leafSecondShade.style.opacity = String(f.book3dLeafShade ?? 0);
        exposedShade.style.opacity = '0';
        staticShade.style.opacity = String(f.book3dUnderShadow ?? 0);
      }
    };
    render(0);

    return {
      drag(ratio) {
        if (settled) return;
        progress = Math.min(.99, clamp(ratio * 1.15));
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => render(progress));
      },
      finish(commit) {
        if (settled) return;
        settled = true;
        cancelAnimationFrame(frame);
        const target = commit ? 1 : 0;
        const duration = commit ? 360 - 180 * progress : 180 + 110 * progress;
        const start = performance.now();
        const tick = (now: number) => {
          const t = clamp((now - start) / duration);
          if (t === 1 || !root.isConnected) return cancel();
          const eased = progress > 0 ? 1 - (1 - t) ** 3 : (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
          render(progress + (target - progress) * eased);
          frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
      },
      cancel,
    };
  }

  // Unified two-layer engine for slide, cover, depth, single-page book3d, fade
  const nextLayer = next ? layer('under', next) : null;
  const frontLayer = layer('front', front);

  const frontScrim = document.createElement('div');
  frontScrim.className = 'rd-turn-scrim';
  frontLayer.append(frontScrim);

  const nextScrim = document.createElement('div');
  nextScrim.className = 'rd-turn-scrim';
  nextLayer?.append(nextScrim);

  const shadowEl = document.createElement('div');
  shadowEl.className = 'rd-turn-shadow';
  const isBackwardOverlay = (style === 'cover' || style === 'depth' || style === 'book3d') && !forward && Boolean(nextLayer);
  if (isBackwardOverlay && nextLayer) {
    nextLayer.style.zIndex = '2';
    frontLayer.style.zIndex = '1';
    nextLayer.append(shadowEl);
  } else {
    frontLayer.style.zIndex = '2';
    if (nextLayer) nextLayer.style.zIndex = '1';
    frontLayer.append(shadowEl);
  }

  let leafShadeEl: HTMLDivElement | null = null;
  if (style === 'book3d') {
    leafShadeEl = document.createElement('div');
    leafShadeEl.className = 'rd-turn-3d-shade';
    (isBackwardOverlay && nextLayer ? nextLayer : frontLayer).append(leafShadeEl);
  }

  stage.after(root);

  const render = (p: number) => {
    const f = computeHorizontalTurn(style, width, direction, forward, rtl, false, hasNext, p);

    if (style === 'book3d') {
      const hinge = f.book3dHinge || '0% 50%';
      const activeLeaf = f.topLayer === 'next' && nextLayer ? nextLayer : frontLayer;
      const idleLayer = f.topLayer === 'next' ? frontLayer : nextLayer;
      activeLeaf.style.transformOrigin = hinge;
      activeLeaf.style.transform = `perspective(2200px) rotateY(${f.book3dAngle ?? 0}deg)`;
      activeLeaf.style.opacity = String(f.topLayer === 'next' ? f.nextOpacity : f.frontOpacity);
      if (idleLayer) {
        idleLayer.style.transformOrigin = '50% 50%';
        idleLayer.style.transform = 'none';
        idleLayer.style.opacity = '1';
      }
      if (leafShadeEl) leafShadeEl.style.opacity = String(f.book3dLeafShade ?? 0);
      shadowEl.style.opacity = '0';
    } else {
      frontLayer.style.transformOrigin = '50% 50%';
      frontLayer.style.transform = f.frontScale !== 1
        ? `translate3d(${f.frontX}px, 0, 0) scale(${f.frontScale})`
        : `translate3d(${f.frontX}px, 0, 0)`;
      frontLayer.style.opacity = String(f.frontOpacity);

      if (nextLayer) {
        nextLayer.style.transformOrigin = '50% 50%';
        nextLayer.style.transform = f.nextScale !== 1
          ? `translate3d(${f.nextX}px, 0, 0) scale(${f.nextScale})`
          : `translate3d(${f.nextX}px, 0, 0)`;
        nextLayer.style.opacity = String(f.nextOpacity);
      }

      if (f.shadowOpacity > 0) {
        shadowEl.dataset.edge = f.shadowEdge;
        shadowEl.style.opacity = String(f.shadowOpacity);
      } else {
        shadowEl.style.opacity = '0';
      }
    }

    frontScrim.style.opacity = f.scrimTarget === 'front' ? String(f.scrimOpacity) : '0';
    nextScrim.style.opacity = f.scrimTarget === 'next' ? String(f.scrimOpacity) : '0';
  };
  render(0);

  const dragGain = style === 'fade' ? 1.25 : style === 'book3d' ? 1.15 : 1;

  return {
    drag(ratio) {
      if (settled) return;
      progress = Math.min(.99, clamp(ratio * dragGain));
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => render(progress));
    },
    finish(commit) {
      if (settled) return;
      settled = true;
      cancelAnimationFrame(frame);
      const target = commit ? 1 : 0;
      const duration = style === 'fade'
        ? (commit ? 230 - 110 * progress : 140 + 80 * progress)
        : style === 'book3d'
          ? (commit ? 340 - 170 * progress : 170 + 100 * progress)
          : (commit ? 270 - 140 * progress : 160 + 100 * progress);
      const start = performance.now();
      const tick = (now: number) => {
        const t = clamp((now - start) / duration);
        if (t === 1 || !root.isConnected) return cancel();
        const eased = 1 - (1 - t) ** 3;
        render(progress + (target - progress) * eased);
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    },
    cancel,
  };
}
