import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { buildAiEvidence, validateAiReport } from '../src/lib/four-elements-ai.ts';
import { buildNarrativeReport } from '../src/lib/four-elements-report.ts';
import { scoreAnswers } from '../src/lib/four-elements.ts';
import { createReportServer } from '../services/four_elements_api/server.mjs';
import { mockAiReport } from './fixtures/four-elements/ai-response.mjs';
import { syntheticPairedAnswers } from './fixtures/four-elements/ai-response.mjs';
import { validateGeneratedAiReport } from '../src/lib/four-elements-ai.ts';
const input = JSON.parse(readFileSync(new URL('./fixtures/four-elements/input.json', import.meta.url)));
const answers = [...input.likert, ...input.forced];

test('provider evidence contains all 48 original questions, answers and both forced options', () => {
  const evidence = buildAiEvidence(answers);
  assert.equal(evidence.questionnaire.length, 48);
  assert.equal(evidence.scale[3], '一半一半');
  for (const q of evidence.questionnaire) {
    assert.equal(q.answer, answers[q.id - 1]); assert.ok(q.question.length > 5);
    if (q.id > 36) { assert.ok(q.options.A.text); assert.ok(q.options.B.text); assert.equal(q.selectedText, q.options[q.answer].text); }
  }
  assert.deepEqual(evidence.scores, scoreAnswers(answers));
});

test('AI validation rejects missing elements, mismatched evidence and untrusted text', () => {
  assert.equal(validateAiReport(mockAiReport()).elements.length, 4);
  for (const edit of [r => r.elements.pop(), r => r.elements[0].evidenceIds = [3, 7], r => r.conflicts[0].evidenceIds = [37, 43], r => r.overview.headline = '<script>不可信内容</script>', r => r.overview.summary += ' 分数是99', r => r.integration.evidenceIds = [49, 50, 51]]) {
    const report = mockAiReport(); edit(report); assert.throws(() => validateAiReport(report));
  }
});

test('shared report model uses generated prose and preserves authoritative numbers', () => {
  const score = scoreAnswers(answers), ai = mockAiReport(), model = buildNarrativeReport(score, ai);
  assert.equal(model.source, 'ai'); assert.equal(model.headline, ai.overview.headline);
  assert.deepEqual(model.profiles[0].paragraphs, ai.elements[0].paragraphs);
  assert.equal(model.pairs[0].text, ai.conflicts[0].interpretation);
  assert.deepEqual(score, scoreAnswers(answers));
});

async function service(t, overrides = {}, fetchImpl) {
  const server = createReportServer({ env: { DEEPSEEK_API_KEY: 'test-only-not-a-key', ...overrides }, fetchImpl });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/api/v1/four-elements/report`;
  return (body = { answers, consent: true }, origin = 'http://localhost:4322') => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body) });
}
const completion = () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(mockAiReport()) } }] });

test('API recomputes evidence, uses fixed upstream and coalesces identical requests', async t => {
  let calls = 0;
  const post = await service(t, {}, async (url, options) => {
    calls++; assert.equal(url, 'https://api.deepseek.com/chat/completions');
    const payload = JSON.parse(options.body), evidence = JSON.parse(payload.messages[1].content);
    assert.equal(evidence.questionnaire.length, 48); assert.equal(payload.response_format.type, 'json_object');
    await new Promise(resolve => setTimeout(resolve, 15)); return completion();
  });
  const responses = await Promise.all([post(), post()]);
  assert.ok(responses.every(r => r.status === 200));
  assert.equal(calls, 1);
  assert.equal((await responses[0].json()).report.version, 'deepseek-report-v4');
  assert.equal((await post()).status, 200); assert.equal(calls, 2); // Completed reports are never cached on the server.
});

test('API checks consent, rejects client-supplied scores and enforces origin', async t => {
  let calls = 0;
  const post = await service(t, {}, async () => { calls++; return completion(); });
  assert.equal((await post({ answers, consent: false })).status, 400);
  assert.equal((await post({ answers, consent: true, scores: {} })).status, 400);
  assert.equal((await post({ answers: answers.slice(1), consent: true })).status, 400);
  assert.equal((await post(undefined, 'https://unrelated.example')).status, 403);
  assert.equal(calls, 0);
});

test('unconfigured or invalid provider results remain explicit failures without leaking details', async t => {
  const missing = await service(t, { DEEPSEEK_API_KEY: '' }, async () => { throw new Error('must not call'); });
  assert.equal((await missing()).status, 503);
  const invalid = await service(t, {}, async () => Response.json({ choices: [{ finish_reason: 'length', message: { content: 'private-upstream-error' } }] }));
  const response = await invalid(); assert.equal(response.status, 502);
  assert.doesNotMatch(await response.text(), /private-upstream-error|test-only-not-a-key/);
});

test('API enforces IP and paid-call daily limits', async t => {
  const perIp = await service(t, { FOUR_ELEMENTS_HOURLY_LIMIT: '1' }, async () => completion());
  assert.equal((await perIp()).status, 200); assert.equal((await perIp()).status, 429);
  const daily = await service(t, { FOUR_ELEMENTS_DAILY_LIMIT: '1' }, async () => completion());
  assert.equal((await daily()).status, 200);
  const changed = [...answers]; changed[0] = 1;
  assert.equal((await daily({ answers: changed, consent: true })).status, 429);
});


test('generated chapters must cover all elements once and match the scored reading groups', () => {
  assert.doesNotThrow(() => validateAiReport(mockAiReport(), answers));
  const missing = mockAiReport(); missing.readings.pop();
  assert.throws(() => validateAiReport(missing));
  const wrong = mockAiReport(); wrong.readings.reverse();
  assert.throws(() => validateAiReport(wrong, answers));
  const tooLong = mockAiReport(); tooLong.readings[0].paragraphs = Array(4).fill('这段文字用于检查报告篇幅是否超限。'.repeat(15));
  assert.throws(() => validateAiReport(tooLong));
});


test('group readings accept related forced-choice evidence and reject unrelated pairs', () => {
  const report = mockAiReport(); report.readings[1].evidenceIds = [3, 14, 42, 48];
  assert.doesNotThrow(() => validateAiReport(report, answers));
  report.readings[0].evidenceIds = [1, 6, 42];
  assert.throws(() => validateAiReport(report, answers));
});


test('card layouts enforce counts and paired element ownership; emphasis stays literal', () => {
  const report = mockAiReport(); report.readings[0].cards.pop();
  assert.throws(() => validateAiReport(report));
  const mixed = mockAiReport(); mixed.readings[1].cards[0].element = 'fire';
  assert.throws(() => validateAiReport(mixed));
  const keywords = mockAiReport(); keywords.readings[0].cards[0].emphasis = ['not present', '自动测试'];
  assert.deepEqual(validateAiReport(keywords).readings[0].cards[0].emphasis, ['自动测试']);
});

test('generation receives explicit valid evidence IDs for every element, chapter and pair', () => {
  const input = buildAiEvidence(answers);
  for (const policy of input.evidencePolicy.elements) {
    const expected = input.questionnaire.filter(q => q.type === 'likert' ? q.element === policy.element
      : Object.values(q.options).some(o => o.element === policy.element)).map(q => q.id);
    assert.deepEqual(policy.allowedEvidenceIds, expected);
    assert.equal(expected.length, 15);
  }
  for (const plan of input.readingPlan) {
    const expected = [...new Set(input.evidencePolicy.elements.filter(p => plan.elements.includes(p.element)).flatMap(p => p.allowedEvidenceIds))].sort((a, b) => a - b);
    assert.deepEqual(plan.allowedEvidenceIds, expected);
  }
  assert.deepEqual(input.evidencePolicy.conflicts, mockAiReport().conflicts.map(p => ({ pair: p.pair, requiredEvidenceIds: p.evidenceIds })));
});

test('element evidence accepts related choices, deduplicates IDs and rejects unrelated sources', () => {
  const related = mockAiReport(); related.elements[0].evidenceIds = [1, 37, 40, 40];
  assert.deepEqual(validateAiReport(related, answers).elements[0].evidenceIds, [1, 37, 40]);
  // Observed Flash output: ten valid references failed the old nine-ID cap.
  related.elements[0].evidenceIds = [1, 6, 9, 13, 25, 29, 33, 37, 40, 46];
  assert.deepEqual(validateAiReport(related, answers).elements[0].evidenceIds, related.elements[0].evidenceIds);
  related.readings[0].evidenceIds = buildAiEvidence(answers).readingPlan[0].allowedEvidenceIds;
  assert.deepEqual(validateAiReport(related, answers).readings[0].evidenceIds, related.readings[0].evidenceIds);
  for (const ids of [[1, 42], [1, 49], [1, '37'], [1, 1]]) {
    const invalid = mockAiReport(); invalid.elements[0].evidenceIds = ids;
    assert.throws(() => validateAiReport(invalid, answers));
  }
});

test('minor prose formatting differences preserve genuine text without bypassing page limits', () => {
  const report = mockAiReport();
  report.readings[0].paragraphs = [report.readings[0].paragraphs.join('')];
  report.readings[1].paragraphs.push(report.readings[1].paragraphs[0]);
  report.elements[1].nuance = '保留感受，也需要自己的节奏。';
  const result = validateAiReport(report, answers);
  assert.deepEqual(result.readings[0].paragraphs, report.readings[0].paragraphs);
  assert.equal(result.readings[1].paragraphs.length, 3);
  assert.equal(result.elements[1].nuance, report.elements[1].nuance);
  const empty = mockAiReport(); empty.readings[0].paragraphs = [];
  assert.throws(() => validateAiReport(empty, answers));
  const oversized = mockAiReport(); oversized.readings[0].paragraphs = Array(3).fill('这段文字用于检查报告篇幅不能因为放宽段落数量而失去边界。'.repeat(8));
  assert.throws(() => validateAiReport(oversized, answers));
});

test('v4 generation enforces the new plan while v3 remains read-only compatible', () => {
  const values = syntheticPairedAnswers(), old = mockAiReport({ answers: values, version: 'deepseek-report-v3' });
  assert.deepEqual(validateAiReport(old, values).readings.map(r => r.elements.length), [3, 1]);
  assert.throws(() => validateGeneratedAiReport(old, values), /版本较旧/);
  const wrong = structuredClone(old); wrong.version = 'deepseek-report-v4';
  assert.throws(() => validateGeneratedAiReport(wrong, values));
  const report = mockAiReport({ answers: values });
  assert.deepEqual(validateGeneratedAiReport(report, values).readings.map(r => r.elements.length), [2, 2]);
  const context = buildAiEvidence(values);
  assert.equal(context.presentation.overallClose, true);
  assert.deepEqual(context.presentation.groups.map(g => g.length), [2, 2]);
  assert.deepEqual(context.presentation.boundaryGaps.map(g => Number(g.toFixed(1))), [4.4]);
});

test('busy 429 responses do not consume hourly per-IP quota, and validation bounds oversized arrays', async t => {
  let releaseUpstream;
  const hold = new Promise(resolve => { releaseUpstream = resolve; });
  let entered = 0;
  let bothActive;
  const activeReady = new Promise(resolve => { bothActive = resolve; });
  const server = createReportServer({
    env: {
      DEEPSEEK_API_KEY: 'test-only-not-a-key',
      FOUR_ELEMENTS_TRUST_PROXY: 'true',
      FOUR_ELEMENTS_HOURLY_LIMIT: '1',
      FOUR_ELEMENTS_DAILY_LIMIT: '10',
    },
    fetchImpl: async () => {
      entered += 1;
      if (entered <= 2) {
        if (entered === 2) bothActive();
        await hold;
      }
      return completion();
    },
    now: () => Date.UTC(2026, 0, 1, 12, 0, 0),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/api/v1/four-elements/report`;
  const postFrom = (ip, body = { answers, consent: true }) => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:4322', 'X-Real-Ip': ip },
    body: JSON.stringify(body),
  });

  // Occupy both concurrency slots with two distinct payloads.
  const answers2 = [...answers]; answers2[0] = answers2[0] === 5 ? 1 : 5;
  const answers3 = [...answers]; answers3[1] = answers3[1] === 5 ? 1 : 5;
  const p1 = postFrom('10.0.0.1', { answers, consent: true });
  const p2 = postFrom('10.0.0.2', { answers: answers2, consent: true });
  await activeReady;

  // Third distinct request hits busy 429 without burning 10.0.0.3's hourly quota (limit = 1).
  assert.equal((await postFrom('10.0.0.3', { answers: answers3, consent: true })).status, 429);
  releaseUpstream();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);

  // Within the exact same millisecond, 10.0.0.3 still has its full hourly quota of 1.
  assert.equal((await postFrom('10.0.0.3', { answers: answers3, consent: true })).status, 200);
  assert.equal((await postFrom('10.0.0.3', { answers: answers3, consent: true })).status, 429);

  // Oversized evidenceIds array is rejected immediately even with valid duplicate IDs.
  const hugeEvidence = mockAiReport();
  hugeEvidence.overview.evidenceIds = Array(200).fill(1).concat([2]);
  assert.throws(() => validateAiReport(hugeEvidence, answers));

  // Oversized emphasis arrays / huge strings do not crash or allocate unbounded arrays.
  const hugeEmphasis = mockAiReport();
  hugeEmphasis.overview.emphasis = Array(1000).fill('超长'.repeat(500));
  assert.deepEqual(validateAiReport(hugeEmphasis, answers).overview.emphasis, []);
});
