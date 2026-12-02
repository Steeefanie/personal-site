import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = stripTypeScriptTypes(readFileSync(new URL('../src/scripts/selection-touch.ts', import.meta.url), 'utf8'));
const { installTouchSlider } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const setup = (vertical = false, extra = {}) => {
  const group = new EventTarget();
  const classes = new Set(), captured = new Set(), previews = [], tracks = [], releases = [], commits = [];
  let resets = 0, clicks = 0;
  group.classList = { add: c => classes.add(c), remove: c => classes.delete(c) };
  group.hasPointerCapture = id => captured.has(id);
  group.setPointerCapture = id => captured.add(id);
  group.releasePointerCapture = id => captured.delete(id);
  group.scrollWidth = group.clientWidth = 300;
  group.scrollHeight = group.clientHeight = 150;
  group.getBoundingClientRect = () => ({ left: 0, right: 300, top: 0, bottom: 150 });
  const options = Array.from({ length: 3 }, (_, index) => ({
    getBoundingClientRect: () => vertical
      ? { left: 0, right: 100, top: index * 50, bottom: (index + 1) * 50 }
      : { left: index * 100, right: (index + 1) * 100, top: 0, bottom: 50 },
    click: () => { commits.push(index); group.dispatchEvent(new Event('click', { cancelable: true })); },
  }));
  installTouchSlider(group, {
    vertical,
    options: () => options,
    selected: () => options[0],
    preview: option => previews.push(options.indexOf(option)),
    track: (coord, vel) => tracks.push({ coord, vel }),
    release: (coord, vel, option) => releases.push({ coord, vel, index: options.indexOf(option) }),
    reset: () => resets++,
    ...extra,
  });
  group.addEventListener('click', () => clicks++);
  const pointer = (type, x = 20, y = 20, pointerType = 'touch', init = {}) => {
    const event = new Event(type, { cancelable: true, bubbles: true });
    Object.assign(event, { pointerType, pointerId: 1, isPrimary: true, clientX: x, clientY: y }, init);
    group.dispatchEvent(event);
    return event;
  };
  return { group, options, classes, captured, previews, tracks, releases, commits, pointer, resets: () => resets, clicks: () => clicks };
};

test('drag tracks continuously without committing, snaps to nearest anchor on release and suppresses ghost click', () => {
  const f = setup();
  f.pointer('pointerdown');
  f.pointer('pointermove', 150);
  // grabOffset = 20 - 50 = -30 -> trackCoord = 150 - (-30) = 180 -> nearest option 1 (center 150)
  assert.equal(f.tracks[0].coord, 180);
  assert.deepEqual(f.previews, [1]);
  assert.deepEqual(f.commits, []);
  assert.ok(f.classes.has('is-slider-dragging'));
  f.pointer('pointerup', 220);
  // releaseCoord = 220 - (-30) = 250 -> nearest option 2 (center 250)
  assert.equal(f.releases.length, 1);
  assert.equal(f.releases[0].index, 2);
  assert.deepEqual(f.commits, [2]);
  assert.equal(f.clicks(), 1);
  const native = new Event('click', { cancelable: true });
  f.group.dispatchEvent(native);
  assert.equal(native.defaultPrevented, true);
  assert.equal(f.clicks(), 1);
  assert.equal(f.captured.size, 0);
});

test('releasing past either capsule edge commits the nearest end option instead of dropping the gesture', () => {
  const f = setup();
  f.pointer('pointerdown', 50, 20);
  f.pointer('pointermove', 160, 20);
  f.pointer('pointerup', 420, 90);
  assert.deepEqual(f.commits, [2]);
  assert.equal(f.captured.size, 0);
});

test('bubbled lostpointercapture from a child button does not abort an active touch drag, while group capture loss resets', () => {
  const listeners = new Map();
  const group = {
    classList: { add: c => classes.add(c), remove: c => classes.delete(c) },
    hasPointerCapture: id => captured.has(id),
    setPointerCapture: id => captured.add(id),
    releasePointerCapture: id => captured.delete(id),
    scrollWidth: 300,
    clientWidth: 300,
    scrollHeight: 150,
    clientHeight: 150,
    getBoundingClientRect: () => ({ left: 0, right: 300, top: 0, bottom: 150 }),
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
  };
  const classes = new Set(), captured = new Set(), previews = [], commits = [];
  let resets = 0;
  const options = Array.from({ length: 3 }, (_, index) => ({
    getBoundingClientRect: () => ({ left: index * 100, right: (index + 1) * 100, top: 0, bottom: 50 }),
    click: () => { commits.push(index); },
  }));
  installTouchSlider(group, {
    vertical: false,
    options: () => options,
    selected: () => options[0],
    preview: option => previews.push(options.indexOf(option)),
    reset: () => resets++,
  });
  const fire = (type, event) => {
    for (const fn of listeners.get(type) ?? []) fn({ target: group, preventDefault() {}, stopImmediatePropagation() {}, ...event });
  };
  const child = {};

  fire('pointerdown', { pointerType: 'touch', pointerId: 1, isPrimary: true, clientX: 50, clientY: 20 });
  fire('pointermove', { pointerType: 'touch', pointerId: 1, isPrimary: true, clientX: 120, clientY: 20 });
  assert.ok(classes.has('is-slider-dragging'));

  fire('lostpointercapture', { target: child, pointerId: 1 });
  assert.ok(classes.has('is-slider-dragging'));
  assert.equal(resets, 0);

  fire('pointermove', { pointerType: 'touch', pointerId: 1, isPrimary: true, clientX: 220, clientY: 20 });
  assert.deepEqual(previews, [1, 2]);

  fire('lostpointercapture', { target: group, pointerId: 1 });
  assert.equal(classes.has('is-slider-dragging'), false);
  assert.equal(resets, 1);
  assert.deepEqual(commits, []);
});

test('touchmove prevents native browser panning along the drag axis while preserving perpendicular scroll', () => {
  const f = setup();
  f.pointer('pointerdown', 50, 20);

  const vertMove = new Event('touchmove', { cancelable: true });
  Object.assign(vertMove, { touches: [{ clientX: 52, clientY: 60 }] });
  f.group.dispatchEvent(vertMove);
  assert.equal(vertMove.defaultPrevented, false);

  const horizMove = new Event('touchmove', { cancelable: true });
  Object.assign(horizMove, { touches: [{ clientX: 80, clientY: 22 }] });
  f.group.dispatchEvent(horizMove);
  assert.equal(horizMove.defaultPrevented, true);
});

test('perpendicular scroll intent and system pointercancel never activate a destination', () => {
  for (const mode of ['scroll', 'cancel']) {
    const f = setup();
    f.pointer('pointerdown');
    if (mode === 'scroll') f.pointer('pointermove', 22, 60);
    else {
      f.pointer('pointermove', 150);
      f.pointer('pointercancel', 150);
    }
    assert.deepEqual(f.commits, []);
    assert.ok(f.resets() > 0);
    assert.equal(f.captured.size, 0);
  }
});

test('vertical menus drag from the selected thumb when requireSelected is true, and from any item when non-scrollable', () => {
  const scrollable = setup(true);
  scrollable.pointer('pointerdown', 20, 70);
  scrollable.pointer('pointermove', 20, 120);
  assert.deepEqual(scrollable.previews, []);
  scrollable.pointer('pointerdown', 20, 20);
  scrollable.pointer('pointermove', 20, 120);
  assert.deepEqual(scrollable.previews, [2]);
  scrollable.pointer('pointerup', 20, 120);
  assert.deepEqual(scrollable.commits, [2]);

  const nonScrollable = setup(true, { requireSelected: () => false });
  nonScrollable.pointer('pointerdown', 20, 70);
  nonScrollable.pointer('pointermove', 20, 120);
  assert.deepEqual(nonScrollable.previews, [2]);
  nonScrollable.pointer('pointerup', 20, 120);
  assert.deepEqual(nonScrollable.commits, [2]);
});

test('a quick tap immediately after a drag is not swallowed by stale click suppression', () => {
  const f = setup();
  f.pointer('pointerdown', 50, 20);
  f.pointer('pointermove', 150, 20);
  f.pointer('pointerup', 150, 20);
  assert.deepEqual(f.commits, [1]);

  f.pointer('pointerdown', 250, 20);
  f.pointer('pointerup', 250, 20);
  const tapClick = new Event('click', { cancelable: true });
  f.group.dispatchEvent(tapClick);
  assert.equal(tapClick.defaultPrevented, false);
});

test('ordinary taps and mouse movement retain their native click behavior', () => {
  const f = setup();
  f.pointer('pointerdown');
  f.pointer('pointermove', 23, 22);
  f.pointer('pointerup', 23, 22);
  f.pointer('pointerdown', 20, 20, 'mouse');
  f.pointer('pointermove', 150, 20, 'mouse');
  assert.deepEqual(f.commits, []);
  const click = new Event('click', { cancelable: true });
  f.group.dispatchEvent(click);
  assert.equal(click.defaultPrevented, false);
});

test('omitting preview skips per-pointermove option queries and hit-testing during drag', () => {
  let optionQueries = 0;
  const f = setup(false, { preview: undefined });
  // Reinstall on a fresh group with counted options() and no preview callback
  const group = new EventTarget();
  group.classList = { add() {}, remove() {} };
  group.hasPointerCapture = () => false;
  group.setPointerCapture = () => {};
  group.releasePointerCapture = () => {};
  group.scrollWidth = group.clientWidth = 300;
  group.scrollHeight = group.clientHeight = 50;
  group.getBoundingClientRect = () => ({ left: 0, right: 300, top: 0, bottom: 50 });
  const commits = [];
  const options = Array.from({ length: 3 }, (_, index) => ({
    getBoundingClientRect: () => ({ left: index * 100, right: (index + 1) * 100, top: 0, bottom: 50 }),
    click: () => commits.push(index),
  }));
  installTouchSlider(group, {
    vertical: false,
    options: () => { optionQueries++; return options; },
    selected: () => options[0],
    track: () => {},
    reset: () => {},
  });
  const fire = (type, x) => {
    const e = new Event(type, { cancelable: true, bubbles: true });
    Object.assign(e, { pointerType: 'touch', pointerId: 1, isPrimary: true, clientX: x, clientY: 20 });
    group.dispatchEvent(e);
  };
  fire('pointerdown', 50);
  const afterDown = optionQueries;
  for (let x = 80; x <= 250; x += 20) fire('pointermove', x);
  assert.equal(optionQueries, afterDown, 'pointermove must not query options when preview is omitted');
  fire('pointerup', 250);
  assert.deepEqual(commits, [2]);
  assert.ok(f.commits.length === 0);
});
