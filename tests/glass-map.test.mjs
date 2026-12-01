import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = stripTypeScriptTypes(readFileSync(new URL('../src/lib/glass-map.ts', import.meta.url), 'utf8'));
const { GLASS_REFRACTION, buildRefractionProfile, computeSquircleMapData, webglBlur } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`,
);

test('refraction profile decays monotonically to zero with no cliff or clipping', () => {
  for (const [width, height] of [[292, 56], [56, 56], [240, 320], [800, 700]]) {
    const profile = buildRefractionProfile(width, height);
    assert.ok(profile.maxDisplacement > 0);
    assert.equal(profile.table[profile.table.length - 1], 0);
    for (let i = 1; i < profile.table.length; i += 1) {
      assert.ok(
        profile.table[i] <= profile.table[i - 1] + 1e-12,
        `profile must be monotonically non-increasing at ${i} for ${width}x${height}`,
      );
    }
    const maxAllowedStep = GLASS_REFRACTION.slope * profile.step + 1e-9;
    for (let i = 1; i < profile.table.length; i += 1) {
      assert.ok(
        profile.table[i - 1] - profile.table[i] <= maxAllowedStep,
        `slope must remain bounded at ${i} for ${width}x${height}`,
      );
    }
  }
});

test('squircle map encodes exact neutral interior, inward rim pull, four-quadrant symmetry, and no odd-size seams', () => {
  for (const [width, height, radius] of [[307, 56, 28], [123, 123, 28], [240, 320, 28], [800, 700, 28]]) {
    const map = computeSquircleMapData(width, height, radius);
    const { mapWidth, mapHeight, data } = map;
    assert.ok(mapWidth * mapHeight <= GLASS_REFRACTION.maxMapPixels + mapWidth + mapHeight);

    // Every pixel must have full alpha (no unfilled center crosshair rows/columns on odd dimensions).
    for (let i = 3; i < data.length; i += 4) {
      assert.equal(data[i], 255);
    }

    // Center pixel on elements wider/taller than 2*bevel must be exactly neutral (128, 128).
    const cx = Math.floor(mapWidth / 2);
    const cy = Math.floor(mapHeight / 2);
    const centerIdx = (cy * mapWidth + cx) * 4;
    assert.equal(data[centerIdx], 128);
    assert.equal(data[centerIdx + 1], 128);

    // Top-center pixel samples inward (downward -> G > 128) and has symmetric bottom-center mirror (G < 128).
    const topIdx = (0 * mapWidth + cx) * 4;
    const bottomIdx = ((mapHeight - 1) * mapWidth + cx) * 4;
    assert.ok(data[topIdx + 1] > 200, `expected strong inward pull at top rim for ${width}x${height}`);
    assert.equal(data[topIdx + 1] + data[bottomIdx + 1], 256);

    // Left-center pixel samples inward (rightward -> R > 128) and mirrors right-center (R < 128).
    const leftIdx = (cy * mapWidth + 0) * 4;
    const rightIdx = (cy * mapWidth + (mapWidth - 1)) * 4;
    assert.ok(data[leftIdx] > 200, `expected strong inward pull at left rim for ${width}x${height}`);
    assert.equal(data[leftIdx] + data[rightIdx], 256);

    // Scale maps normalized max byte (255 -> 127/255 above neutral) back to exact maxDisplacement px.
    assert.ok(Math.abs(((255 - 128) / 255) * map.scale - map.maxDisplacement) < 1e-9);
    assert.equal(map.neutralPoint, 128 / 255);
  }
});

test('bevel width stays bounded in absolute pixels across small and large panels', () => {
  const pill = computeSquircleMapData(292, 56, 28);
  const menu = computeSquircleMapData(240, 320, 28);
  const modal = computeSquircleMapData(800, 700, 28);
  assert.equal(pill.bevel, 27);
  assert.equal(menu.bevel, 37);
  assert.equal(modal.bevel, 37);
  // Large modals keep the same absolute bevel displacement instead of exploding with diagonal length.
  assert.equal(modal.maxDisplacement, menu.maxDisplacement);
});

test('webglBlur calibrates 6-pass half-res blur back to target CSS Gaussian sigma across DPRs', () => {
  assert.equal(webglBlur(0, 2), 0);
  const sigmaCss = (blurParam, dpr) => Math.sqrt((4.138129 * blurParam) ** 2 + 0.85) / Math.min(dpr, 3);
  for (const dpr of [1, 2, 3, 4]) {
    for (const target of [2, 3]) {
      const calibrated = webglBlur(target, dpr);
      assert.ok(Math.abs(sigmaCss(calibrated, dpr) - target) < 0.01, `expected ~${target}px CSS sigma at dpr=${dpr}, got ${sigmaCss(calibrated, dpr)}`);
    }
  }
});
