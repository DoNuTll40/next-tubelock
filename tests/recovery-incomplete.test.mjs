import test from 'node:test';
import assert from 'node:assert/strict';
import {recoverSpeech} from '../scripts/recover-speech.mjs';

const logger={log:async()=>{}};
const run=(checkpoint,listenOverride,extra={})=>recoverSpeech({checkpoint,listenOverride,
  logger,cues:[],intervals:[[0,10000]],durationMs:10000,languageCode:'zh',...extra});
const partial=partialCues=>Object.assign(Error('incomplete'),{transcriptionStatus:'incomplete',partialCues});
test('partial response survives restart during second child without replaying parent or first child',async()=>{
  const calls=[],cp={};
  const listen=async(g,gain)=>{
    calls.push([g.start,g.end,gain]);
    if(calls.length===1) throw partial([{startMs:0,endMs:2000,text:'你好'},null]);
    if(calls.length===3) throw Object.assign(Error('quota'),{httpStatus:429});
    return [];
  };
  await assert.rejects(run(cp,listen),{httpStatus:429});
  const resumed=structuredClone(cp);
  await run(resumed,listen);
  assert.deepEqual(calls.slice(0,4),[[0,10000,18],[2000,6000,18],[6000,10000,18],[6000,10000,18]]);
  assert.equal(Object.values(resumed.audit.incomplete)[0].cues.length,1);
  assert.deepEqual(resumed.recovery.cues,[]);
  await run(resumed,async()=>assert.fail('replayed'));
});
test('legacy first pass skipped and incomplete children stop at one split',async()=>{
  const cp={},calls=[];
  await run(cp,async(g,gain)=>{calls.push([g.start,g.end,gain]);throw partial([]);},{legacyIncomplete:true});
  assert.ok(calls.every(([a,b,gain])=>gain!==18 || b-a===5000));
  assert.equal(cp.recovery.done,1);
  assert.equal(cp.recovery.deferred.length,8);
  assert.equal(calls.length,11);
  assert.equal(Object.keys(cp.audit.requests).length,0);
});
test('unknown provider result blocks replay and failed journal write blocks first request',async()=>{
  const cp={};
  let saved;
  await assert.rejects(run(cp,async()=>{assert.ok(saved.audit.inflight);throw Error('timeout');},
    {save:async()=>{saved=structuredClone(cp);}}),/timeout/);
  await assert.rejects(run(saved,async()=>assert.fail('replayed')),{code:'CHECKPOINT_INCOMPATIBLE'});
  await assert.rejects(run({phase:'recovery'},async()=>assert.fail('sent'),{save:async()=>{throw Error('write');}}),/write/);
});
