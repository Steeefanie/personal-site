export {};

// Touch browsers may retain :hover after release. Gate decorative hover without
// blurring controls or changing real keyboard focus and selected states.
let modality = matchMedia('(hover: none)').matches ? 'touch' : 'pointer';
let tappedLink: HTMLAnchorElement | null = null;
let tapTimer = 0;
const apply = () => { document.documentElement.dataset.inputModality = modality; };
const update = (event: PointerEvent) => {
  const next = event.pointerType === 'touch' ? 'touch' : 'pointer';
  if (next === modality) return;
  modality = next;
  apply();
};
const clearTapFeedback = () => {
  if (!tappedLink) return;
  delete tappedLink.dataset.touchActivated;
  tappedLink = null;
  window.clearTimeout(tapTimer);
};
document.addEventListener('pointerdown', (event) => {
  clearTapFeedback();
  update(event);
}, { capture: true, passive: true });
document.addEventListener('pointermove', update, { capture: true, passive: true });
// The browser dispatches a click after a tap, once it has ruled out a scroll.
document.addEventListener('click', (event) => {
  if (modality !== 'touch' || event.detail === 0 || event.button !== 0 || !(event.target instanceof Element)) return;
  const link = event.target.closest<HTMLAnchorElement>('.content-list-item > a[href]');
  if (!link) return;
  clearTapFeedback();
  tappedLink = link;
  link.dataset.touchActivated = '';
  tapTimer = window.setTimeout(clearTapFeedback, 150);
}, { capture: true });
document.addEventListener('astro:before-swap', (event) => {
  clearTapFeedback();
  (event as Event & { newDocument: Document }).newDocument.documentElement.dataset.inputModality = modality;
});
window.addEventListener('pagehide', clearTapFeedback);
apply();
