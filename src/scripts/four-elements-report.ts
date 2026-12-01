import { elementInfo, questions, type Element, type Score } from '../lib/four-elements';
import { buildNarrativeReport } from '../lib/four-elements-report';
import { readingPresentation, reportMethod } from '../lib/four-elements-reading';
import { elementIconLayers, elementIconPalette } from '../lib/element-icons';
import {
  reportNode as node,
  reportProse as prose,
  reportCardGrid,
  reportAccordion,
  reportReflection,
  scrollToReportSection,
} from './report-dom';
import type { AiReport, ReportCard as AiReportCard } from '../lib/four-elements-ai';
import type { ReportEmphasis } from '../lib/report-emphasis';

type ReportCard = Omit<AiReportCard, 'emphasis'> & { emphasis: ReportEmphasis; metric?: string };

function glyph(element: Element, size = 24) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  Object.entries({
    viewBox: '0 0 24 24',
    width: String(size),
    height: String(size),
    fill: 'none',
    'aria-hidden': 'true',
    class: `fe-${element}`,
  }).forEach(([k, v]) => svg.setAttribute(k, v));
  elementIconLayers[element].forEach(({ d, fill }) => {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', fill === 'cutout' ? 'var(--fe-icon-cutout, var(--surface))' : elementIconPalette[element][fill]);
    svg.append(path);
  });
  return svg;
}

function cardGrid(cards: ReportCard[], layout: string) {
  return reportCardGrid(
    cards.map((card) => ({ ...card, accent: card.element ? `var(--fe-${card.element})` : undefined })),
    layout,
    (card, index) => {
      const label = document.createDocumentFragment();
      if (card.element) label.append(glyph(card.element, 20), node('span', elementInfo[card.element].name));
      else label.append(node('span', String(index + 1).padStart(2, '0')));
      return label;
    },
  );
}

export function renderNarrativeReport(container: HTMLElement, result: Score, ai?: AiReport, sourcesContainer?: HTMLElement) {
  const model = buildNarrativeReport(result, ai);
  const presentation = readingPresentation(result);
  container.replaceChildren();

  const chapterIdForElement = (element: Element) => {
    const idx = model.readings.findIndex((r) => r.elements.includes(element));
    return idx >= 0 ? `fe-chapter-${idx + 1}` : 'fe-overview';
  };

  // 1. Hero Bento Overview
  const overview = node('section', undefined, 'report-hero fe-editorial-overview');
  overview.id = 'fe-overview';
  overview.dataset.reportTocHeading = '';
  overview.dataset.tocLabel = '结果总览';
  const ambient = document.querySelector<HTMLElement>('[data-report-ambient]');
  if (ambient) {
    ambient.style.setProperty('--hero-glow-a', `var(--fe-${result.ranking[0]})`);
    ambient.style.setProperty('--hero-glow-b', `var(--fe-${result.ranking[1]})`);
    ambient.style.setProperty('--hero-glow-c', `var(--fe-${result.ranking[2]})`);
  }

  const bento = node('div', undefined, 'report-bento');

  // Left: Summary & Core Takeaway Card
  const summaryCard = node('div', undefined, 'report-hero-card report-hero-summary');
  const heroMain = node('div', undefined, 'report-hero-main');
  const metaRow = node('div', undefined, 'report-badge-row');
  metaRow.append(node('span', '48 题分析', 'report-meta-badge'));
  metaRow.append(node(
    'span',
    presentation.overallClose ? '四项整体接近' : `分差跨度 ${presentation.spread.toFixed(1)}`,
    'report-meta-badge',
  ));
  heroMain.append(metaRow);

  const heading = node('h2', model.headline, 'fe-editorial-title');
  heading.tabIndex = -1;
  heroMain.append(heading);

  if (model.coreSentence.trim()) {
    const core = node('blockquote', model.coreSentence, 'report-core-callout');
    heroMain.append(core);
  }
  summaryCard.append(heroMain);

  // Clickable reading-group jump chips
  const chipsWrap = node('div', undefined, 'report-signal-block');
  chipsWrap.append(node('span', '章节速览', 'report-signal-label'));
  const chips = node('div', undefined, 'report-signal-chips');
  model.readings.forEach((reading, idx) => {
    const chip = node('button', undefined, `report-signal-chip fe-${reading.elements[0]}`);
    chip.type = 'button';
    const icons = node('span', undefined, 'report-chip-icons');
    reading.elements.forEach((e) => icons.append(glyph(e, 16)));
    const topScore = Math.max(...reading.elements.map((e) => result.composite[e]));
    chip.append(
      icons,
      node('span', reading.label, 'report-chip-name'),
      node('span', topScore.toFixed(1), 'report-chip-score'),
    );
    chip.addEventListener('click', () => scrollToReportSection(`fe-chapter-${idx + 1}`));
    chips.append(chip);
  });
  chipsWrap.append(chips);
  summaryCard.append(chipsWrap);

  // Right: Interactive 4-Element Visual Breakdown Card
  const visualCard = node('div', undefined, 'report-hero-card report-hero-visual');
  const visualHead = node('div', undefined, 'report-visual-head');
  visualHead.append(node('p', '四元素倾向', 'fe-eyebrow'), node('span', '综合分 / 100', 'report-visual-unit'));
  visualCard.append(visualHead);

  const chartList = node('div', undefined, 'fe-score-list');
  chartList.setAttribute('aria-label', '四元素综合倾向分，满分一百分，点击元素可跳转对应章节');

  let previousChapter = -1;
  result.ranking.forEach((element) => {
    const chapterIndex = model.readings.findIndex((r) => r.elements.includes(element));
    if (previousChapter !== -1 && chapterIndex !== previousChapter) {
      chartList.append(node('div', undefined, 'fe-score-group-divider'));
    }
    previousChapter = chapterIndex;

    const row = node('button', undefined, `fe-score-row fe-${element}`);
    row.type = 'button';
    row.title = `跳转至「${model.readings[chapterIndex]?.label ?? elementInfo[element].name}」解读`;
    row.addEventListener('click', () => scrollToReportSection(chapterIdForElement(element)));

    const top = node('div', undefined, 'fe-score-row-top');
    const identity = node('div', undefined, 'fe-score-identity');
    identity.append(glyph(element, 22), node('strong', elementInfo[element].name), node('span', elementInfo[element].meaning, 'fe-chart-label'));
    top.append(identity, node('b', result.composite[element].toFixed(1), 'fe-score-value'));

    const track = node('div', undefined, 'fe-chart-track');
    const fill = node('span');
    fill.style.width = `${result.composite[element]}%`;
    track.append(fill);

    const breakdown = node('div', undefined, 'fe-score-breakdown');
    breakdown.append(
      node('span', `评分均分 ${result.raw[element].mean.toFixed(2)} / 5`),
      node('span', `二选一 ${result.forced[element].wins} / 6 胜`),
      node('span', `占比 ${result.relative_share[element].toFixed(1)}%`),
    );

    row.append(top, track, breakdown);
    chartList.append(row);
  });

  visualCard.append(chartList);
  const chartFootnote = node('p', '综合分由评分题 80% 与两两选择 20% 计算，仅用于本次作答内部比较。', 'report-visual-footnote');
  visualCard.append(chartFootnote);
  if (model.distributionNote) {
    visualCard.append(node('p', model.distributionNote, 'report-visual-note'));
  }

  bento.append(summaryCard, visualCard);
  overview.append(bento);

  // Full Overview Narrative Card (zero truncation)
  if (model.introduction.trim()) {
    const narrativeCard = node('div', undefined, 'report-narrative-card');
    narrativeCard.append(node('p', '整体观察', 'fe-eyebrow'), prose([model.introduction], model.overviewEmphasis));
    overview.append(narrativeCard);
  }

  container.append(overview);

  // 2. Method Accordion
  const method = reportAccordion('如何得到这个结果', '计分与编排说明', 'fe-method');
  const methodContent = node('div', undefined, 'fe-method-content');
  const methodNote = prose([model.readingNote]);
  methodNote.classList.add('fe-method-note');
  methodContent.append(
    cardGrid(reportMethod.map((part) => ({ title: part.title, body: [part.text], emphasis: part.emphasis })), 'method'),
    methodNote,
    node('p', '仅供娱乐与自我探索，非标准化心理测验，不用于诊断。', 'fe-report-disclaimer'),
  );
  method.body.append(methodContent);
  container.append(method.details);

  // 3. Reading Chapters
  model.readings.forEach((reading, index) => {
    const chapterNum = String(index + 1).padStart(2, '0');
    const chapter = node('section', undefined, `report-chapter-card fe-report-chapter fe-reading-chapter fe-${reading.elements[0]}`);
    chapter.id = `fe-chapter-${index + 1}`;
    chapter.dataset.reportTocHeading = '';
    chapter.dataset.tocLabel = `${chapterNum} · ${reading.label}`;

    const header = node('div', undefined, 'report-chapter-header');
    const kickerRow = node('div', undefined, 'report-chapter-kicker');
    kickerRow.append(node('span', `解读 ${chapterNum} · ${reading.label}`, 'report-chapter-pill'));
    const icons = node('div', undefined, 'fe-chapter-icons');
    reading.elements.forEach((e) => icons.append(glyph(e, 24)));
    kickerRow.append(icons);
    header.append(kickerRow, node('h2', reading.title));

    // Micro data anchor strip for elements in this chapter
    const metricsStrip = node('div', undefined, 'fe-chapter-metrics');
    reading.elements.forEach((element) => {
      const pill = node('div', undefined, `fe-metric-chip fe-${element}`);
      pill.append(
        glyph(element, 16),
        node('strong', `${elementInfo[element].name} ${result.composite[element].toFixed(1)}`),
        node('span', `评分 ${result.raw[element].mean.toFixed(2)} · 取舍 ${result.forced[element].wins}/6`),
      );
      metricsStrip.append(pill);
    });
    header.append(metricsStrip);

    // Single-element descriptive facet breakdown (straight from four-elements.ts)
    if (reading.elements.length === 1) {
      const profile = model.profiles.find((p) => p.element === reading.elements[0]);
      if (profile?.groups.length) {
        const facetStrip = node('div', undefined, `fe-facet-strip fe-${reading.elements[0]}`);
        profile.groups.forEach((group) => {
          const item = node('div', undefined, 'fe-facet-item');
          const top = node('div', undefined, 'fe-facet-top');
          top.append(node('span', group.title, 'fe-facet-name'), node('b', `${group.mean.toFixed(2)} / 5`, 'fe-facet-score'));
          const bar = node('div', undefined, 'fe-facet-bar');
          const fill = node('span');
          fill.style.width = `${Math.max(4, Math.min(100, ((group.mean - 1) / 4) * 100))}%`;
          bar.append(fill);
          item.append(top, bar);
          facetStrip.append(item);
        });
        header.append(facetStrip);
      }
    }

    chapter.append(header);
    if (reading.paragraphs[0]) chapter.append(prose([reading.paragraphs[0]], reading.emphasis));
    if (reading.cards.length) {
      chapter.append(cardGrid(reading.cards.map((c) => ({
        ...c,
        metric: c.element ? `${result.composite[c.element].toFixed(1)} 分` : undefined,
      })), reading.layout));
    }
    if (reading.paragraphs.length > 1) chapter.append(prose(reading.paragraphs.slice(1), reading.emphasis));
    if (reading.keySentence.trim()) {
      chapter.append(node('blockquote', reading.keySentence, `report-pullquote fe-reading-quote fe-${reading.elements[0]}`));
    }
    container.append(chapter);
  });

  // 4. Integration Chapter
  const integration = node('section', undefined, 'report-chapter-card fe-report-chapter');
  integration.id = 'fe-integration';
  integration.dataset.reportTocHeading = '';
  integration.dataset.tocLabel = '协同机制';
  const intHead = node('div', undefined, 'report-chapter-header');
  intHead.append(
    node('div', undefined, 'report-chapter-kicker'),
    node('h2', model.integration[0]?.title || '这些倾向如何协同'),
  );
  intHead.querySelector('.report-chapter-kicker')!.append(node('span', '协同', 'report-chapter-pill'));
  integration.append(intHead);
  if (model.integration.length) integration.append(prose(model.integration.slice(0, 1).map((p) => p.text), model.integrationEmphasis));
  if (model.integrationCards.length) {
    integration.append(cardGrid(model.integrationCards.map((c) => ({
      ...c,
      metric: c.element ? `${result.composite[c.element].toFixed(1)} 分` : undefined,
    })), 'roles'));
  }
  if (model.integration.length > 1) integration.append(prose(model.integration.slice(1).map((p) => p.text), model.integrationEmphasis));
  container.append(integration);

  // 5. Closing Chapter
  const closing = node('section', undefined, 'report-chapter-card report-closing-card fe-report-chapter fe-reading-closing');
  closing.id = 'fe-closing';
  closing.dataset.reportTocHeading = '';
  closing.dataset.tocLabel = '最后的轮廓';
  const closeHead = node('div', undefined, 'report-chapter-header');
  const closeKicker = node('div', undefined, 'report-chapter-kicker');
  closeKicker.append(node('span', '最后的轮廓', 'report-chapter-pill'));
  closeHead.append(closeKicker, node('h2', '把自己看作一个整体'));
  closing.append(closeHead, prose([model.conclusion], model.conclusionEmphasis));
  if (model.closingCards.length) closing.append(cardGrid(model.closingCards, 'closing'));
  if (model.reflection.trim()) closing.append(reportReflection('留给自己的提示', model.reflection));
  closing.append(node('p', '这是一份基于本次作答的探索性描述，请结合自己的经历理解，不必把它当作固定标签。', 'fe-report-disclaimer'));
  container.append(closing);

  // 6. Sources & Forced-Choice Evidence Accordion
  const sources = reportAccordion('查看解读依据', '36 道评分题与 6 组取舍', 'fe-report-sources');
  const sourcesGrid = node('div', undefined, 'fe-sources-elements');
  model.profiles.forEach((profile) => {
    const group = node('div', undefined, `fe-source-group fe-${profile.element}`);
    const titleRow = node('div', undefined, 'fe-source-group-head');
    const titleLeft = node('div', undefined, 'fe-source-group-title');
    titleLeft.append(glyph(profile.element, 18), node('h3', elementInfo[profile.element].name));
    titleRow.append(titleLeft, node('span', `均分 ${result.raw[profile.element].mean.toFixed(2)}`, 'fe-source-group-meta'));
    group.append(titleRow);
    const list = node('ul', undefined, 'report-evidence-list');
    questions.filter((q) => q.type === 'likert' && q.element === profile.element).forEach((q) => {
      if (q.type !== 'likert') return;
      const li = node('li');
      li.append(
        node('span', String(q.id).padStart(2, '0'), 'fe-review-number'),
        node('span', q.text, 'report-evidence-text'),
        node('span', `${result.raw[profile.element].items[String(q.id)]} 分`, 'report-score-pill'),
      );
      list.append(li);
    });
    group.append(list);
    sourcesGrid.append(group);
  });
  sources.body.append(sourcesGrid);

  const pairsSection = node('div', undefined, 'fe-sources-pairs');
  pairsSection.append(node('h3', '六组两两取舍', 'fe-sources-subhead'));
  const pairsGrid = node('div', undefined, 'fe-sources-pairs-grid');
  model.pairs.forEach((pair) => {
    const card = node('article', undefined, `fe-pair-source-card ${pair.winner ? `fe-${pair.winner}` : ''}`);
    const head = node('div', undefined, 'fe-pair-source-head');
    head.append(
      node('strong', pair.title),
      node('span', pair.winner ? `两次选${elementInfo[pair.winner].name}` : '随情境变化', 'report-score-pill'),
    );
    card.append(head, node('p', pair.text), node('p', `对应第 ${pair.ids.join('、')} 题`, 'fe-small'));
    pairsGrid.append(card);
  });
  pairsSection.append(pairsGrid);
  sources.body.append(pairsSection);

  if (sourcesContainer) sourcesContainer.replaceChildren(sources.details);
  else container.append(sources.details);

  return heading;
}
