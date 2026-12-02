export interface SliderRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OverhangTextItem {
  textLeft: number;
  textRight: number;
  top: number;
  height: number;
}

export interface OverhangConfig {
  rimLeft: number;
  rimRight: number;
  minGapClearance: number;
  items: readonly OverhangTextItem[];
}

export interface SpringState {
  position: number;
  velocity: number;
}

export interface SpringParams {
  stiffness: number;
  damping: number;
  min?: number;
  max?: number;
  wallRestitution?: number;
}

export const FOLLOW_SPRING: SpringParams = {
  stiffness: 580,
  damping: 44,
};

export const SETTLE_SPRING: SpringParams = {
  stiffness: 400,
  damping: 25,
  wallRestitution: 0.25,
};

/**
 * Compute uniform-width overhang slider anchor rectangles for a horizontal
 * text capsule. Every option inside the same capsule shares one fixed slider
 * width, stays centered on its own text box, respects outer concentric rims,
 * and keeps at least `minGapClearance` breathing room from neighbor text.
 */
export const computeOverhangRects = ({
  rimLeft,
  rimRight,
  minGapClearance,
  items,
}: OverhangConfig): SliderRect[] => {
  const count = items.length;
  if (!count) return [];

  const centers = items.map((item) => (item.textLeft + item.textRight) / 2);
  const widths = items.map((item) => Math.max(0, item.textRight - item.textLeft));
  const maxTextWidth = Math.max(...widths);

  const endHalf = Math.min(centers[0] - rimLeft, rimRight - centers[count - 1]);

  let maxSafeHalf = endHalf;
  for (let i = 0; i < count; i += 1) {
    let minLeft = rimLeft;
    let maxRight = rimRight;
    if (i > 0) minLeft = Math.max(minLeft, items[i - 1].textRight + minGapClearance);
    if (i < count - 1) maxRight = Math.min(maxRight, items[i + 1].textLeft - minGapClearance);
    const localHalf = Math.min(centers[i] - minLeft, maxRight - centers[i]);
    if (localHalf < maxSafeHalf) maxSafeHalf = localHalf;
  }

  const maxSpan = Math.max(0, rimRight - rimLeft);
  const fixedHalf = Math.min(maxSpan / 2, Math.max(maxTextWidth / 2, Math.min(endHalf, maxSafeHalf)));
  const fixedWidth = fixedHalf * 2;

  return items.map((item, index) => {
    const rawX = centers[index] - fixedHalf;
    const x = Math.max(rimLeft, Math.min(rimRight - fixedWidth, rawX));
    return {
      x,
      y: item.top,
      width: fixedWidth,
      height: item.height,
    };
  });
};

/**
 * Interpolate slider position and size smoothly along the primary axis while
 * clamping strictly within the first and last option rim boundaries.
 */
export const interpolateSliderTrack = (
  slots: readonly SliderRect[],
  axisCenter: number,
  vertical: boolean,
): SliderRect | undefined => {
  const count = slots.length;
  if (!count) return undefined;
  if (count === 1) return { ...slots[0] };

  const centerOf = (slot: SliderRect) => (vertical ? slot.y + slot.height / 2 : slot.x + slot.width / 2);
  const first = slots[0];
  const last = slots[count - 1];
  const firstStart = vertical ? first.y : first.x;
  const firstEnd = vertical ? first.y + first.height : first.x + first.width;
  const lastStart = vertical ? last.y : last.x;
  const lastEnd = vertical ? last.y + last.height : last.x + last.width;
  const minEdge = Math.min(firstStart, lastStart);
  const maxEdge = Math.max(firstEnd, lastEnd);

  const firstCenter = centerOf(first);
  const lastCenter = centerOf(last);
  const lowCenter = Math.min(firstCenter, lastCenter);
  const highCenter = Math.max(firstCenter, lastCenter);
  const target = Math.max(lowCenter, Math.min(highCenter, axisCenter));

  const ascending = lastCenter >= firstCenter;
  let low = 0;
  let high = count - 2;
  let segment = high;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const midStart = centerOf(slots[mid]);
    const midEnd = centerOf(slots[mid + 1]);
    if (ascending ? target < midStart : target > midStart) {
      high = mid - 1;
    } else if (ascending ? target > midEnd : target < midEnd) {
      low = mid + 1;
    } else {
      segment = mid;
      break;
    }
  }

  const a = slots[segment];
  const b = slots[segment + 1];
  const c0 = centerOf(a);
  const c1 = centerOf(b);
  const span = c1 - c0;
  const t = Math.abs(span) > 1e-6 ? Math.max(0, Math.min(1, (target - c0) / span)) : 0;

  const width = a.width + (b.width - a.width) * t;
  const height = a.height + (b.height - a.height) * t;

  if (vertical) {
    const x = a.x + (b.x - a.x) * t;
    const rawY = target - height / 2;
    const y = Math.max(minEdge, Math.min(Math.max(minEdge, maxEdge - height), rawY));
    return { x, y, width, height };
  }

  const y = a.y + (b.y - a.y) * t;
  const rawX = target - width / 2;
  const x = Math.max(minEdge, Math.min(Math.max(minEdge, maxEdge - width), rawX));
  return { x, y, width, height };
};

/**
 * Find the index of the resting anchor closest to the given primary-axis center.
 */
export const nearestSlotIndex = (
  slots: readonly SliderRect[],
  axisCenter: number,
  vertical: boolean,
): number => {
  if (!slots.length) return -1;
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < slots.length; i += 1) {
    const center = vertical ? slots[i].y + slots[i].height / 2 : slots[i].x + slots[i].width / 2;
    const dist = Math.abs(axisCenter - center);
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
};

/**
 * Advance a 1D spring-damper with fixed sub-steps so motion is identical across
 * 60 Hz, 120 Hz, and 144 Hz displays. Optional wall clamping keeps bounce inside
 * the capsule rim without leaking outside the 4 px concentric border.
 */
export const stepSpring = (
  state: SpringState,
  target: number,
  dtSeconds: number,
  params: SpringParams,
): { position: number; velocity: number; settled: boolean } => {
  const safeTargetBase = Number.isFinite(target) ? target : 0;
  const clampedTarget = params.min !== undefined && params.max !== undefined && params.min <= params.max
    ? Math.max(params.min, Math.min(params.max, safeTargetBase))
    : params.min !== undefined
      ? Math.max(params.min, safeTargetBase)
      : params.max !== undefined
        ? Math.min(params.max, safeTargetBase)
        : safeTargetBase;
  if (!Number.isFinite(state.position) || !Number.isFinite(state.velocity) || !Number.isFinite(dtSeconds)) {
    return { position: clampedTarget, velocity: 0, settled: true };
  }

  const clampedDt = Math.max(0, Math.min(dtSeconds, 0.04));
  const steps = Math.max(1, Math.ceil(clampedDt / 0.008));
  const h = clampedDt / steps;
  let pos = state.position;
  let vel = state.velocity;
  const restitution = params.wallRestitution ?? 0;

  for (let i = 0; i < steps; i += 1) {
    const acc = -params.stiffness * (pos - clampedTarget) - params.damping * vel;
    vel += acc * h;
    pos += vel * h;

    if (params.min !== undefined && pos < params.min) {
      pos = params.min;
      vel = vel < 0 ? -vel * restitution : 0;
    } else if (params.max !== undefined && pos > params.max) {
      pos = params.max;
      vel = vel > 0 ? -vel * restitution : 0;
    }
  }

  const settled = Math.abs(pos - clampedTarget) < 0.08 && Math.abs(vel) < 0.8;
  if (settled) {
    return { position: clampedTarget, velocity: 0, settled: true };
  }
  return { position: pos, velocity: vel, settled: false };
};
