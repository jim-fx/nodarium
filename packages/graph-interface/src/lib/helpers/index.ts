export function snapToGrid(value: number, gridSize: number = 10) {
  return Math.round(value / gridSize) * gridSize;
}

export function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

export const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t);

/** Ends at once instead of gliding when the visitor asked for less motion */
export function animate(duration: number, callback: (progress: number) => void | false) {
  if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    callback(1);
    return;
  }
  const start = performance.now();
  const loop = (time: number) => {
    const progress = (time - start) / duration;
    if (progress < 1) {
      const res = callback(progress);
      if (res !== false) {
        requestAnimationFrame(loop);
      }
    } else {
      callback(1);
    }
  };
  requestAnimationFrame(loop);
}

export function createNodePath({
  depth = 8,
  height = 20,
  y = 50,
  cornerTop = 0,
  cornerBottom = 0,
  leftBump = false,
  rightBump = false,
  aspectRatio = 1
} = {}) {
  return `M0,${cornerTop}
      ${
    cornerTop
      ? ` V${cornerTop}
              Q0,0 ${cornerTop * aspectRatio},0
              H${100 - cornerTop * aspectRatio}
              Q100,0  100,${cornerTop}
            `
      : ` V0
              H100
            `
  }
      V${y - height / 2}
      ${
    rightBump
      ? ` C${100 - depth},${y - height / 2} ${100 - depth},${y + height / 2} 100,${y + height / 2}`
      : ` H100`
  }
      ${
    cornerBottom
      ? ` V${100 - cornerBottom}
              Q100,100 ${100 - cornerBottom * aspectRatio},100
              H${cornerBottom * aspectRatio}
              Q0,100  0,${100 - cornerBottom}
            `
      : `${leftBump ? `V100 H0` : `V100`}`
  }
      ${
    leftBump
      ? ` V${y + height / 2} C${depth},${y + height / 2} ${depth},${y - height / 2} 0,${
        y - height / 2
      }`
      : ` H0`
  }
      Z`.replace(/\s+/g, ' ');
}

export const debounce = (fn: () => void, ms = 300) => {
  let timeoutId: ReturnType<typeof setTimeout>;
  return function(this: unknown, ...args: unknown[]) {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn.apply(this, args as []), ms);
  };
};

// Not structuredClone: it throws a DataCloneError on Svelte $state proxies.
export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

const isDropped = (v: unknown) =>
  v === undefined || typeof v === 'function' || typeof v === 'symbol';

/**
 * The same as `clone` for JSON data, without building the string: walking $state proxies once
 * is what costs, a JSON round trip on top of it doubles that.
 */
export function toPlain<T>(v: T): T {
  if (typeof v === 'number') return (Number.isFinite(v) ? v === 0 ? 0 : v : null) as T;
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    const out = new Array(v.length);
    for (let i = 0; i < v.length; i++) {
      out[i] = isDropped(v[i]) ? null : toPlain(v[i]);
    }
    return out as T;
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(v)) {
    const value = (v as Record<string, unknown>)[key];
    if (!isDropped(value)) out[key] = toPlain(value);
  }
  return out as T;
}

export function distanceFromPointToSegment(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x0: number,
  y0: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;

  if (dx === 0 && dy === 0) {
    return Math.hypot(x0 - x1, y0 - y1);
  }

  const t = ((x0 - x1) * dx + (y0 - y1) * dy) / (dx * dx + dy * dy);
  const clampedT = Math.max(0, Math.min(1, t));

  const px = x1 + clampedT * dx;
  const py = y1 + clampedT * dy;

  return Math.hypot(x0 - px, y0 - py);
}
