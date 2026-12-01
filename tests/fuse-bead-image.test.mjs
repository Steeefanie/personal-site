import assert from 'node:assert/strict';
import test from 'node:test';
import { visibleContentSize } from '../src/lib/fuse-bead/image.ts';

const runWithCanvas = (width, height, fillAlpha, sourceWidth = width, sourceHeight = height) => {
  const created = [];
  const prevDocument = globalThis.document;
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const canvas = {
        width: 0,
        height: 0,
        getContext() {
          return {
            drawImage() {},
            getImageData(_x, _y, w, h) {
              const data = new Uint8ClampedArray(w * h * 4);
              for (let y = 0; y < h; y += 1) {
                for (let x = 0; x < w; x += 1) {
                  data[(y * w + x) * 4 + 3] = fillAlpha(x, y, w, h);
                }
              }
              return { data };
            },
          };
        },
      };
      created.push(canvas);
      return canvas;
    },
  };
  try {
    const result = visibleContentSize({}, sourceWidth, sourceHeight);
    assert.equal(created.length, 1);
    assert.equal(created[0].width, 0);
    assert.equal(created[0].height, 0);
    return result;
  } finally {
    globalThis.document = prevDocument;
  }
};

test('visibleContentSize trims transparent margins and releases canvas backing memory', () => {
  assert.deepEqual(
    runWithCanvas(20, 12, (x, y) => (x >= 4 && x <= 13 && y >= 2 && y <= 9 ? 255 : 0)),
    { width: 10, height: 8 },
  );
  assert.deepEqual(
    runWithCanvas(20, 12, (x, y) => (x >= 4 && x <= 13 && y >= 2 && y <= 9 ? 2 : 1)),
    { width: 10, height: 8 },
  );
});

test('visibleContentSize returns original source dimensions for opaque and fully transparent images', () => {
  assert.deepEqual(runWithCanvas(1600, 800, () => 255, 3200, 1600), { width: 3200, height: 1600 });
  assert.deepEqual(runWithCanvas(100, 50, () => 0, 100, 50), { width: 100, height: 50 });
});
