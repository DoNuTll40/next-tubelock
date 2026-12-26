import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTENT_WARNING_LABELS, normalizeContentWarnings } from '../src/lib/contentWarnings.mjs';
import { extractContentAdvisory } from '../src/lib/mediaBadges.mjs';

process.env.GEMINI_API_KEY = 'mock-only';
const { analyzeGrid, compareRating, normalizeVision } = await import('../scripts/vision-rating.mjs');
const high = { suggestedRating: '18+', contentWarnings: ['sexual_content'],
  safetyScores: [{ name:'Sexual Content', status:'HIGH' }] };
const reply = data => Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(data) }] } }] });

test('warning vocabulary is shared across UI, allows multiple codes and excludes untrusted values', () => {
  const codes = Object.keys(CONTENT_WARNING_LABELS);
  for (const code of codes) {
    const display = extractContentAdvisory({ vision_analysis: { contentWarnings: [code] } });
    assert.deepEqual(display.descriptors, [CONTENT_WARNING_LABELS[code]]);
  }
  assert.deepEqual(normalizeContentWarnings(['mild_violence','violence','gore','violence','__proto__','constructor',null]),
    ['violence','gore']);
});

test('independent evidence enforces mature even for one frame with a generic or missing warning', () => {
  for (const evidence of [{ hasNudity:true }, { explicitActivityFrames:[25] }, { nudityFrames:[1] },
    { hasExplicitSexualActivity:true }, { contentWarnings:['exposed_genitals'] }, { contentWarnings:['nudity'] },
    { contentWarnings:['explicit_sexual_content'] }, { contentWarnings:['full_nudity'] }]) {
    const result = normalizeVision({ ...high, suggestedRating:'all', ...evidence });
    assert.equal(result.suggestedRating,'mature');
    assert.ok(result.contentWarnings.includes('nudity') || result.contentWarnings.includes('explicit_sexual_content'));
  }
  const invalid = normalizeVision({ ...high, hasNudity:'false', nudityFrames:[0,26,-1,'3'] });
  assert.equal(invalid.suggestedRating,'18+');
  assert.equal(invalid.needsReview,true);
});

test('997: vague HIGH gets one review and retains both types of supported warning', async () => {
  let calls = 0;
  const result = await analyzeGrid(Buffer.from('sample'), async (_, options) => {
    const prompt = JSON.parse(options.body).contents[0].parts[1].text;
    for (const code of Object.keys(CONTENT_WARNING_LABELS)) assert.ok(prompt.includes(code));
    if (++calls === 1) return reply(high);
    assert.match(prompt,/ตรวจทานซ้ำ/);
    return reply({ ...high, hasNudity:true, hasExplicitSexualActivity:true, nudityFrames:[13,12,13], explicitActivityFrames:[14] });
  });
  assert.equal(calls,2);
  assert.equal(result.needsReview,false);
  assert.deepEqual(result.nudityFrames,[12,13]);
  assert.deepEqual(result.contentWarnings,['nudity','explicit_sexual_content']);
  const decision = compareRating(result,'all',{ previousRating:'18+', autoApply:false });
  assert.equal(decision.finalAppliedRating,'mature');
  assert.equal(decision.verificationStatus,'MISMATCH_UPGRADED');
});

test('HIGH without explicit evidence remains reviewable, never loops, and covered clothing alone is not mature', async () => {
  let calls = 0;
  const result = await analyzeGrid(Buffer.from('sample'), async () => {
    calls++;
    return reply({ ...high, suggestedRating:'all', contentWarnings:['revealing_clothing','partial_nudity'] });
  });
  assert.equal(calls,2);
  assert.equal(result.suggestedRating,'18+');
  assert.equal(result.needsReview,true);
  const medium = normalizeVision({ ...high, suggestedRating:'13+', safetyScores:[{ name:'Sexual Content',status:'MEDIUM' }] });
  assert.equal(medium.suggestedRating,'18+');
});

test('violence and older user choices retain their rules and an existing mature rating cannot silently drop', () => {
  const result = normalizeVision({ suggestedRating:'15+', contentWarnings:['violence','blood'],
    safetyScores:[{name:'Sexual Content', status:'SAFE (Negligible)'}] });
  assert.equal(compareRating(result,'15+').verificationStatus,'VERIFIED_MATCH');
  assert.equal(compareRating(result,'20+',{autoApply:false}).finalAppliedRating,'20+');
  assert.equal(compareRating(result,'auto',{auto:true}).finalAppliedRating,'15+');
  for (const previousRating of ['mature','restricted','nsfw']) {
    const decision = compareRating(result,'all',{auto:true,previousRating});
    assert.equal(decision.finalAppliedRating,'mature');
    assert.equal(decision.verificationStatus,'MISMATCH_WARNING');
  }
});

test('malformed or unclassified provider results cannot become all ages', async () => {
  const analyze = data => analyzeGrid(Buffer.from('sample'), async () => Response.json(data));
  assert.throws(() => normalizeVision({ suggestedRating:'all' }));
  await assert.rejects(analyze({ candidates:[{finishReason:'SAFETY'}] }));
  await assert.rejects(analyze({ candidates:[{finishReason:'STOP',content:{parts:[{text:'broken'}]}}] }));
  const blocked = await analyze({ promptFeedback:{blockReason:'SAFETY', safetyRatings:[
    { category:'HARM_CATEGORY_SEXUALLY_EXPLICIT', probability:'HIGH' },
  ]} });
  assert.equal(blocked.suggestedRating,'mature');
  assert.equal(blocked.needsReview,true);
});

test('an unavailable second opinion preserves the first rating with a review flag', async () => {
  let calls = 0;
  const result = await analyzeGrid(Buffer.from('sample'), async () => {
    if (++calls === 1) return reply(high);
    throw Error('offline');
  });
  const decision = compareRating(result, 'all');
  assert.equal(calls, 2);
  assert.equal(decision.finalAppliedRating, '18+');
  assert.equal(decision.verificationStatus, 'MISMATCH_WARNING');
  assert.equal(decision.needsReview, true);
});
