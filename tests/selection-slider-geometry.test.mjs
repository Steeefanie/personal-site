import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = stripTypeScriptTypes(readFileSync(new URL('../src/lib/selection-slider-geometry.ts', import.meta.url), 'utf8'));
const {
  computeOverhangRects,
  interpolateSliderTrack,
  nearestSlotIndex,
  stepSpring,
  SETTLE_SPRING,
  FOLLOW_SPRING,
} = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

const approx = (actual, expected, eps = 1e-6) => {
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${actual} to be within ${eps} of ${expected}`);
};

test('equal-pitch overhang capsule gives every option the exact same fixed slider width, 0.00px centering, 4px rims, and >= S clearance', () => {
  // Simulate desktop Tier 1 mixed-length ZH recipes:
  // "全部" (28.8), "家常菜" (43.2), "面食" (28.8), "鸡尾酒" (43.2)
  // P = 24, S = 10 -> overhang = 7, halfGap = 17, step = 43.2 + 34 = 77.2, fixedW = 91.2.
  const widths = [28.8, 43.2, 28.8, 43.2];
  const overhang = 7;
  const step = 43.2 + 34;
  const items = widths.map((w, i) => {
    const center = 4 + overhang + i * step + step / 2;
    return { textLeft: center - w / 2, textRight: center + w / 2, top: 4, height: 48 };
  });
  const rimRight = 4 + overhang + widths.length * step + overhang;
  const rects = computeOverhangRects({ rimLeft: 4, rimRight, minGapClearance: 10, items });

  assert.equal(rects.length, 4);
  // Every option in the capsule shares the exact same fixed slider width.
  for (const r of rects) approx(r.width, 91.2);
  // First and last touch the 4px concentric rim.
  approx(rects[0].x, 4);
  approx(rects[3].x + rects[3].width, rimRight);
  // Every option is dead-center inside the fixed slider and keeps >= 10px from neighbor text.
  rects.forEach((r, i) => {
    const inL = items[i].textLeft - r.x;
    const inR = (r.x + r.width) - items[i].textRight;
    approx(inL, inR);
    if (i > 0) assert.ok(r.x - items[i - 1].textRight >= 10 - 1e-6);
    if (i < rects.length - 1) assert.ok(items[i + 1].textLeft - (r.x + r.width) >= 10 - 1e-6);
  });
});

test('stretched full-width capsule keeps fixed slider width across unequal labels while hugging both rims', () => {
  // Simulate EN .side-switch: "By width" (53.2) vs "By height" (57.6) in 291.4px shell.
  const shellW = 291.4;
  const overhang = 5;
  const cellW = (shellW - 2 * (4 + overhang)) / 2; // 136.7
  const items = [53.2, 57.6].map((w, i) => {
    const center = 4 + overhang + i * cellW + cellW / 2;
    return { textLeft: center - w / 2, textRight: center + w / 2, top: 4, height: 36 };
  });
  const rects = computeOverhangRects({ rimLeft: 4, rimRight: shellW - 4, minGapClearance: 10, items });
  approx(rects[0].width, cellW + 2 * overhang);
  approx(rects[1].width, rects[0].width);
  approx(rects[0].x, 4);
  approx(rects[1].x + rects[1].width, shellW - 4);
  rects.forEach((r, i) => approx(items[i].textLeft - r.x, (r.x + r.width) - items[i].textRight));
});

test('interpolateSliderTrack glides steplessly with fixed width and nearestSlotIndex finds closest anchor', () => {
  const slots = [
    { x: 4, y: 4, width: 91.2, height: 48 },     // center = 49.6
    { x: 81.2, y: 4, width: 91.2, height: 48 },  // center = 126.8
    { x: 158.4, y: 4, width: 91.2, height: 48 }, // center = 204.0
  ];

  const arbitrary = interpolateSliderTrack(slots, 95, false);
  approx(arbitrary.width, 91.2);
  approx(arbitrary.x + arbitrary.width / 2, 95);

  const clampedLeft = interpolateSliderTrack(slots, -40, false);
  approx(clampedLeft.x, 4);

  const clampedRight = interpolateSliderTrack(slots, 500, false);
  approx(clampedRight.x + clampedRight.width, 158.4 + 91.2);

  assert.equal(nearestSlotIndex(slots, 60, false), 0);
  assert.equal(nearestSlotIndex(slots, 100, false), 1);
  assert.equal(nearestSlotIndex(slots, 180, false), 2);
});

test('stepSpring produces gentle bounce on settle, respects rim walls, and converges cleanly', () => {
  // Move from center 50 to middle anchor 150 (open space -> subtle overshoot before settling).
  let state = { position: 50, velocity: 0 };
  let maxPos = 50;
  let settled = false;
  for (let i = 0; i < 80; i += 1) {
    const next = stepSpring(state, 150, 1 / 60, { ...SETTLE_SPRING, min: 50, max: 250 });
    state = { position: next.position, velocity: next.velocity };
    if (state.position > maxPos) maxPos = state.position;
    if (next.settled) { settled = true; break; }
  }
  assert.equal(settled, true);
  assert.equal(state.position, 150);
  assert.ok(maxPos > 152 && maxPos < 165, `expected subtle overshoot, got ${maxPos}`);

  // Returning to left rim anchor (min = 50) must never cross below min.
  let wallState = { position: 150, velocity: 0 };
  for (let i = 0; i < 80; i += 1) {
    const next = stepSpring(wallState, 50, 1 / 60, { ...SETTLE_SPRING, min: 50, max: 250 });
    assert.ok(next.position >= 50, `crossed left rim wall: ${next.position}`);
    wallState = { position: next.position, velocity: next.velocity };
    if (next.settled) break;
  }
  assert.equal(wallState.position, 50);

  // Follow spring rapidly converges to pointer without large oscillation.
  let follow = { position: 50, velocity: 0 };
  for (let i = 0; i < 30; i += 1) {
    const next = stepSpring(follow, 150, 1 / 60, { ...FOLLOW_SPRING, min: 50, max: 250 });
    follow = { position: next.position, velocity: next.velocity };
  }
  assert.ok(Math.abs(follow.position - 150) < 0.5);
});

test('slider geometry handles descending slots, narrow overhang overflow, and non-finite spring inputs safely', () => {
  // Descending slots (e.g., RTL) clamp cleanly without inverting minEdge/maxEdge.
  const rtlSlots = [
    { x: 158.4, y: 4, width: 91.2, height: 48 },
    { x: 81.2, y: 4, width: 91.2, height: 48 },
    { x: 4, y: 4, width: 91.2, height: 48 },
  ];
  const midRtl = interpolateSliderTrack(rtlSlots, 126.8, false);
  approx(midRtl.x, 81.2);
  const clampedRtl = interpolateSliderTrack(rtlSlots, 0, false);
  approx(clampedRtl.x, 4);

  // Narrow overflow caps fixedWidth to rimRight - rimLeft.
  const cramped = computeOverhangRects({
    rimLeft: 4,
    rimRight: 84,
    minGapClearance: 8,
    items: [
      { textLeft: 10, textRight: 110, top: 4, height: 40 },
      { textLeft: 120, textRight: 160, top: 4, height: 40 },
    ],
  });
  approx(cramped[0].width, 80);
  approx(cramped[0].x, 4);

  // Non-finite state or out-of-range target settles cleanly without diverging.
  const nanStep = stepSpring({ position: Number.NaN, velocity: 0 }, 120, 1 / 60, { ...SETTLE_SPRING, min: 50, max: 250 });
  assert.equal(nanStep.settled, true);
  assert.equal(nanStep.position, 120);

  let clamped = { position: 200, velocity: 0 };
  let settled = false;
  for (let i = 0; i < 80; i += 1) {
    const next = stepSpring(clamped, 500, 1 / 60, { ...SETTLE_SPRING, min: 50, max: 250 });
    clamped = { position: next.position, velocity: next.velocity };
    if (next.settled) { settled = true; break; }
  }
  assert.equal(settled, true);
  assert.equal(clamped.position, 250);
});
