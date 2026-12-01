import { buildReportModel } from '../lib/seven-traits-report.ts';
import { reverseIds, selectPairs, type Result } from '../lib/seven-traits.ts';
import type { AiReport } from '../lib/seven-traits-ai.ts';
import { radar } from './seven-traits-chart.ts';
import {
  reportNode as node,
  reportProse as prose,
  reportCardGrid,
  reportAccordion,
  reportReflection,
  scrollToReportSection,
} from './report-dom';

export function renderReport(container: HTMLElement, result: Result, ai: AiReport) {
  const model = buildReportModel(result, ai);

  const evidenceBlock = (items: Result[number]['items'], ids?: number[]) => {
    const acc = reportAccordion('查看解读依据', `${items.length} 题`, 'fe-report-sources');
    if (ids?.length) acc.body.append(node('p', `解读引用第 ${ids.join('、')} 题。`, 'fe-small report-evidence-note'));
    const list = node('ul', undefined, 'report-evidence-list');
    items.forEach((q) => {
      const li = node('li');
      const isReverse = reverseIds.includes(q.id);
      const pillText = isReverse ? `原 ${q.raw} → 计 ${q.adjusted}` : `${q.raw} 分`;
      li.append(
        node('span', String(q.id).padStart(2, '0'), 'fe-review-number'),
        node('span', q.text, 'report-evidence-text'),
        node('span', pillText, 'report-score-pill'),
      );
      list.append(li);
    });
    acc.body.append(list);
    return acc.details;
  };

  container.replaceChildren();

  // 1. Hero Bento Overview
  const overview = node('section', undefined, 'report-hero fe-editorial-overview');
  overview.id = 'st-overview';
  overview.dataset.reportTocHeading = '';
  overview.dataset.tocLabel = '结果总览';

  const bento = node('div', undefined, 'report-bento st-hero-bento');

  // Left: Summary & Notable Pairs Card
  const summaryCard = node('div', undefined, 'report-hero-card report-hero-summary');
  const heroMain = node('div', undefined, 'report-hero-main');
  const badgeRow = node('div', undefined, 'report-badge-row');
  badgeRow.append(node('span', '56 题分析', 'report-meta-badge'), node('span', '14 维独立计分', 'report-meta-badge'));
  heroMain.append(badgeRow);

  const heading = node('h2', model.headline, 'fe-editorial-title');
  heading.tabIndex = -1;
  heroMain.append(heading);

  if (model.coreSentence.trim()) {
    heroMain.append(node('blockquote', model.coreSentence, 'report-core-callout'));
  }
  summaryCard.append(heroMain);

  // Highlighted pairs from selectPairs(result)
  const notable = selectPairs(result).slice(0, 3);
  if (notable.length) {
    const chipsWrap = node('div', undefined, 'report-signal-block');
    chipsWrap.append(node('span', '优先观察', 'report-signal-label'));
    const chips = node('div', undefined, 'report-signal-chips');
    notable.forEach((pair) => {
      const pairIndex = Math.floor(pair.a.index / 2);
      const diff = Math.abs(pair.a.score - pair.b.score);
      const tag = pair.a.mean >= 4 && pair.b.mean >= 4
        ? '双侧同高'
        : diff >= 20
          ? `差 ${diff.toFixed(1)}`
          : '组内差异';
      const chip = node('button', undefined, 'report-signal-chip st-signal-chip');
      chip.type = 'button';
      chip.append(
        node('span', `${pair.a.name} × ${pair.b.name}`, 'report-chip-name'),
        node('span', tag, 'report-chip-score'),
      );
      chip.addEventListener('click', () => scrollToReportSection(`st-pair-${pairIndex}`));
      chips.append(chip);
    });
    chipsWrap.append(chips);
    summaryCard.append(chipsWrap);
  }

  // Right: Visual Card with Segmented Switch (Radar <-> 7-Pair Butterfly Bars)
  const visualCard = node('div', undefined, 'report-hero-card report-hero-visual st-visual-card');
  const visualHead = node('div', undefined, 'report-visual-head st-visual-head');
  visualHead.append(node('p', '十四维倾向', 'fe-eyebrow'));

  const switchGroup = node('div', undefined, 'radio-slider-group st-chart-switch');
  switchGroup.setAttribute('role', 'radiogroup');
  switchGroup.setAttribute('aria-label', '十四维图表视图切换');
  const radioName = `st-chart-view-${Math.random().toString(36).slice(2, 7)}`;
  const radarLabel = node('label');
  const radarInput = document.createElement('input');
  radarInput.type = 'radio'; radarInput.name = radioName; radarInput.value = 'radar'; radarInput.checked = true;
  radarLabel.append(radarInput, node('span', '雷达图'));

  const pairsLabel = node('label');
  const pairsInput = document.createElement('input');
  pairsInput.type = 'radio'; pairsInput.name = radioName; pairsInput.value = 'pairs';
  pairsLabel.append(pairsInput, node('span', '七组对照'));

  switchGroup.append(radarLabel, pairsLabel);
  visualHead.append(switchGroup);
  visualCard.append(visualHead);

  const legend = node('div', undefined, 'st-chart-legend');
  legend.append(node('span', '七宗罪侧', 'st-legend-sin'), node('span', '七美德侧', 'st-legend-virtue'));
  visualCard.append(legend);

  // Panel A: Radar
  const radarPanel = node('div', undefined, 'st-radar-view');
  radarPanel.append(radar(result), radar(result, true));

  // Panel B: 7-Pair Butterfly Comparison Bars
  const pairsPanel = node('div', undefined, 'st-butterfly-view');
  pairsPanel.hidden = true;
  const butterflyList = node('div', undefined, 'st-butterfly-list');
  model.chapters.forEach((p) => {
    const row = node('button', undefined, 'st-butterfly-row');
    row.type = 'button';
    row.title = `跳转至「${p.a.name}与${p.b.name}」解读`;
    row.addEventListener('click', () => scrollToReportSection(`st-pair-${p.index}`));

    const leftMeta = node('div', undefined, 'st-butterfly-meta st-butterfly-meta--sin');
    leftMeta.append(node('span', p.a.name, 'st-butterfly-name'), node('b', p.a.score.toFixed(1), 'st-butterfly-score'));
    const leftTrack = node('div', undefined, 'st-butterfly-track st-butterfly-track--sin');
    const leftFill = node('span');
    leftFill.style.width = `${p.a.score}%`;
    leftTrack.append(leftFill);

    const rightTrack = node('div', undefined, 'st-butterfly-track st-butterfly-track--virtue');
    const rightFill = node('span');
    rightFill.style.width = `${p.b.score}%`;
    rightTrack.append(rightFill);
    const rightMeta = node('div', undefined, 'st-butterfly-meta st-butterfly-meta--virtue');
    rightMeta.append(node('b', p.b.score.toFixed(1), 'st-butterfly-score'), node('span', p.b.name, 'st-butterfly-name'));

    row.append(leftMeta, leftTrack, rightTrack, rightMeta);
    butterflyList.append(row);
  });
  pairsPanel.append(butterflyList, node('p', '点击任意一组可直达下方深度解读；两侧独立计分，不互相抵消。', 'report-visual-footnote'));

  switchGroup.addEventListener('change', () => {
    const showPairs = pairsInput.checked;
    radarPanel.hidden = showPairs;
    pairsPanel.hidden = !showPairs;
  });

  visualCard.append(radarPanel, pairsPanel);
  bento.append(summaryCard, visualCard);
  overview.append(bento);

  // Full Overview Narrative Card
  if (model.summary.trim()) {
    const narrativeCard = node('div', undefined, 'report-narrative-card');
    narrativeCard.append(node('p', '整体观察', 'fe-eyebrow'), prose([model.summary], model.overviewEmphasis));
    overview.append(narrativeCard);
  }
  container.append(overview);

  // 2. Method Accordion
  const method = reportAccordion('如何得到这个结果', '十四维独立计分说明', 'fe-method');
  const methodBody = node('div', undefined, 'fe-method-content');
  const methodNote = prose([model.boundary]);
  methodNote.classList.add('fe-method-note');
  methodBody.append(
    reportCardGrid(model.methodParts.map((p) => ({
      title: p.title,
      body: [p.text],
      emphasis: ['独立计分', '不互相抵消', '完整作答'],
    })), 'method'),
    methodNote,
  );
  method.body.append(methodBody);
  container.append(method.details);

  // 3. Seven Pair Chapters
  model.chapters.forEach((p) => {
    const num = String(p.index + 1).padStart(2, '0');
    const section = node('section', undefined, 'report-chapter-card fe-report-chapter st-section st-pair');
    section.id = `st-pair-${p.index}`;
    section.dataset.reportTocHeading = '';
    section.dataset.tocLabel = `${num} · ${p.a.name}与${p.b.name}`;

    const header = node('div', undefined, 'report-chapter-header');
    const kicker = node('div', undefined, 'report-chapter-kicker');
    kicker.append(node('span', `解读 ${num} · ${p.a.name}与${p.b.name}`, 'report-chapter-pill'));
    const diff = Math.abs(p.a.score - p.b.score);
    const statusText = p.a.mean >= 4 && p.b.mean >= 4
      ? '双侧同高并存'
      : diff <= 6.25
        ? '两侧分值接近'
        : `两侧相差 ${diff.toFixed(1)} 分`;
    kicker.append(node('span', statusText, 'report-chapter-status'));
    header.append(kicker, node('h2', p.title));

    // Dual-side micro comparison meter right in the chapter header
    const meter = node('div', undefined, 'st-pair-meter');
    meter.setAttribute('aria-label', `${p.a.name} ${p.a.score.toFixed(1)} 分，${p.b.name} ${p.b.score.toFixed(1)} 分`);
    const sideA = node('div', undefined, 'st-meter-side st-meter-side--sin');
    const headA = node('div', undefined, 'st-meter-head');
    headA.append(node('span', p.a.name, 'st-meter-label'), node('b', `${p.a.score.toFixed(1)}`, 'st-meter-value'));
    const trackA = node('div', undefined, 'st-meter-track');
    const fillA = node('span'); fillA.style.width = `${p.a.score}%`; trackA.append(fillA);
    sideA.append(headA, trackA);

    const sideB = node('div', undefined, 'st-meter-side st-meter-side--virtue');
    const headB = node('div', undefined, 'st-meter-head');
    headB.append(node('span', p.b.name, 'st-meter-label'), node('b', `${p.b.score.toFixed(1)}`, 'st-meter-value'));
    const trackB = node('div', undefined, 'st-meter-track');
    const fillB = node('span'); fillB.style.width = `${p.b.score}%`; trackB.append(fillB);
    sideB.append(headB, trackB);

    meter.append(sideA, sideB);
    header.append(meter);
    section.append(header);

    if (p.observation.trim()) section.append(prose([p.observation], p.emphasis));

    section.append(reportCardGrid([p.a, p.b].map((d) => ({
      title: d.title,
      label: d.name,
      metric: `${d.score.toFixed(1)} 分`,
      dot: true,
      body: d.paragraphs,
      nuance: d.nuance,
      emphasis: d.emphasis,
      accent: d.index % 2 ? 'var(--st-virtue)' : 'var(--st-sin)',
    })), 'dimensions'));

    if (p.interpretation.trim()) section.append(prose([p.interpretation], p.emphasis));

    if (p.uncertainty.trim()) {
      const note = node('div', undefined, 'st-uncertainty-note');
      note.append(node('span', '边界与待核实', 'st-uncertainty-label'), prose([p.uncertainty], p.emphasis));
      section.append(note);
    }

    if (p.keySentence.trim()) section.append(node('blockquote', p.keySentence, 'report-pullquote fe-reading-quote'));
    if (p.question.trim()) section.append(reportReflection('留给自己的观察', p.question));

    section.append(evidenceBlock([...p.a.items, ...p.b.items], p.evidenceIds));
    container.append(section);
  });

  // 4. Integration Chapter
  const integration = node('section', undefined, 'report-chapter-card fe-report-chapter st-section');
  integration.id = 'st-integration';
  integration.dataset.reportTocHeading = '';
  integration.dataset.tocLabel = '综合解读';
  const intHead = node('div', undefined, 'report-chapter-header');
  const intKicker = node('div', undefined, 'report-chapter-kicker');
  intKicker.append(node('span', '综合解读', 'report-chapter-pill'));
  intHead.append(intKicker, node('h2', model.integration.title));
  integration.append(intHead);
  if (model.integration.paragraphs.length) integration.append(prose(model.integration.paragraphs.slice(0, 1), model.integration.emphasis));
  if (model.integration.cards.length) integration.append(reportCardGrid(model.integration.cards, 'integration'));
  if (model.integration.paragraphs.length > 1) integration.append(prose(model.integration.paragraphs.slice(1), model.integration.emphasis));
  const integrationIds = [...new Set([...model.integration.evidenceIds, ...model.integration.cards.flatMap((c) => c.evidenceIds)])];
  integration.append(evidenceBlock(model.profiles.flatMap((d) => d.items).filter((q) => integrationIds.includes(q.id)), integrationIds));
  container.append(integration);

  // 5. Closing Chapter
  const closing = node('section', undefined, 'report-chapter-card report-closing-card fe-report-chapter st-section fe-reading-closing');
  closing.id = 'st-closing';
  closing.dataset.reportTocHeading = '';
  closing.dataset.tocLabel = '最后的轮廓';
  const closeHead = node('div', undefined, 'report-chapter-header');
  const closeKicker = node('div', undefined, 'report-chapter-kicker');
  closeKicker.append(node('span', '最后的轮廓', 'report-chapter-pill'));
  closeHead.append(closeKicker, node('h2', '把自己看作一个整体'));
  closing.append(closeHead, prose([model.closing.summary], model.closing.emphasis));
  if (model.actions.length) {
    closing.append(reportCardGrid(model.actions.map((a, idx) => ({
      title: a.title,
      body: [a.text],
      emphasis: [],
      label: `日常观察 ${String(idx + 1).padStart(2, '0')}`,
    })), 'closing'));
  }
  if (model.closing.reflection.trim()) closing.append(reportReflection('写给自己的问题', model.closing.reflection));
  closing.append(node('p', model.boundary, 'fe-report-disclaimer'));
  const closingIds = [...new Set([...model.closing.evidenceIds, ...model.actions.flatMap((a) => a.evidenceIds)])];
  closing.append(evidenceBlock(model.profiles.flatMap((d) => d.items).filter((q) => closingIds.includes(q.id)), closingIds));
  container.append(closing);

  return heading;
}
