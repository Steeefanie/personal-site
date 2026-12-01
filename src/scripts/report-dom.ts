import { emphasisRuns, type ReportEmphasis } from '../lib/report-emphasis';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function reportNode<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

export function reportSvg(paths: string[], className?: string, viewBox = '0 0 24 24') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  if (className) svg.setAttribute('class', className);
  paths.forEach((d) => {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.75');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);
  });
  return svg;
}

export function richReportParagraph(text: string, emphasis: ReportEmphasis = [], className?: string) {
  const p = reportNode('p', undefined, className);
  emphasisRuns(text, emphasis).forEach((run) => p.append(run.bold ? reportNode('strong', run.text) : document.createTextNode(run.text)));
  return p;
}

export function reportProse(paragraphs: string[], emphasis: ReportEmphasis = []) {
  const body = reportNode('div', undefined, 'prose fe-reading-prose');
  paragraphs.filter((text) => text.trim()).forEach((text) => body.append(richReportParagraph(text, emphasis)));
  return body;
}

export function reportAccordion(title: string, meta?: string, className = '') {
  const details = reportNode('details', undefined, `report-accordion ${className}`.trim());
  const summary = reportNode('summary');
  summary.append(reportNode('span', title, 'report-accordion-title'));
  if (meta) summary.append(reportNode('span', meta, 'report-accordion-meta'));
  summary.append(reportSvg(['m6 9 6 6 6-6'], 'report-accordion-chevron'));
  const body = reportNode('div', undefined, 'report-accordion-body');
  details.append(summary, body);
  return { details, body };
}

export function reportReflection(label: string, text: string, emphasis: ReportEmphasis = []) {
  const card = reportNode('div', undefined, 'report-reflection-card');
  const head = reportNode('div', undefined, 'report-reflection-head');
  head.append(
    reportSvg([
      'M12 3a9 9 0 1 0 9 9 9 9 0 0 0-9-9Z',
      'm15.2 8.8-2.2 5.4-5.4 2.2 2.2-5.4 5.4-2.2Z',
    ], 'report-reflection-icon'),
    reportNode('span', label, 'fe-eyebrow'),
  );
  card.append(head, richReportParagraph(text, emphasis, 'report-reflection-text'));
  return card;
}

export function scrollToReportSection(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  const rootStyle = getComputedStyle(document.documentElement);
  const headerHeight = Number.parseFloat(rootStyle.getPropertyValue('--header-height')) || 72;
  const chromeTop = Number.parseFloat(rootStyle.getPropertyValue('--chrome-top')) || 12;
  const tocOverlay = document.documentElement.dataset.articleTocLayout === 'overlay';
  const offset = headerHeight + chromeTop + (tocOverlay ? 64 : 24);
  const top = Math.max(0, window.scrollY + target.getBoundingClientRect().top - offset);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  window.scrollTo({ top, behavior: reduced ? 'instant' : 'smooth' });
}

export type ReportCardView = {
  title: string;
  body: string[];
  emphasis: ReportEmphasis;
  label?: string;
  metric?: string;
  accent?: string;
  dot?: boolean;
  nuance?: string;
};

export function reportCardGrid<T extends ReportCardView>(
  cards: T[],
  layout: string,
  labelContent?: (card: T, index: number) => Node,
) {
  const grid = reportNode('div', undefined, `fe-content-cards fe-cards-${layout}`);
  grid.dataset.cardCount = String(cards.length);
  cards.forEach((card, index) => {
    const item = reportNode('article', undefined, 'fe-content-card');
    if (card.accent) item.style.setProperty('--element', card.accent);
    const header = reportNode('div', undefined, 'fe-card-head');
    const label = reportNode('div', undefined, 'fe-card-label');
    if (labelContent) {
      label.append(labelContent(card, index));
    } else {
      if (card.dot) label.append(reportNode('span', undefined, 'report-color-dot'));
      label.append(reportNode('span', card.label || String(index + 1).padStart(2, '0')));
    }
    header.append(label);
    if (card.metric) header.append(reportNode('span', card.metric, 'fe-card-metric'));
    item.append(header, reportNode('h3', card.title));
    const body = reportNode('div', undefined, 'fe-card-prose');
    card.body.filter((text) => text.trim()).forEach((text) => body.append(richReportParagraph(text, card.emphasis)));
    if (card.nuance?.trim()) body.append(richReportParagraph(card.nuance, card.emphasis, 'fe-card-nuance'));
    item.append(body);
    grid.append(item);
  });
  return grid;
}
