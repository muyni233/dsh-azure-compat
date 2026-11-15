import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sanitizeResponsesRequest } from '../compat.js';
import { attachCleanupNotice, combineCleaned, NOTICE_KEY } from '../notice.js';
import { receiptFromEvent, noticeDefinition } from '../notice-definition.js';
const ID_A = '00000000-0000-4000-8000-000000000001';
const ID_B = '00000000-0000-4000-8000-000000000002';
const ID_C = '00000000-0000-4000-8000-000000000003';
const counts = { requests: 1, reasoningItems: 1, resourceIds: 2, encryptedFields: 1 };
const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
function event({ id = ID_A, seq = 8, turn = 1, step = 0, type = 'assistant/message', both = true } = {}) {
  const finish = attachCleanupNotice({ type: 'finish', reason: { kind: type === 'assistant/attempt' ? 'error' : 'stop' }, replayState: { response: { kind: 'pi-ai', version: 2 }, blocks: [] } }, id, counts);
  return { type, seq, time: 1000, data: { turn, step, message: { source: { replayState: both ? finish.replayState : undefined } }, stream: [{ type: 'chunk', chunk: finish }] } };
}
function location(control = 4, start = 0) {
  const turn = { turn: 1, start: start === undefined ? undefined : { seq: start }, data: { get: key => key === 'turn-process' ? { controlAnchorSeq: control } : undefined } };
  return { kind: 'step', turn, step: { step: 0 } };
}
function build(events, place = location()) {
  const context = { key: '19:azure-history-compat1', id: '1', matches: [], state: undefined };
  for (const e of events) {
    const matched = noticeDefinition.match(e);
    if (!matched) continue;
    const match = { event: e, role: matched.role, location: place };
    context.matches.push(match);
    if (!context.start) { context.start = match; context.state = noticeDefinition.start(context, match); }
    else context.state = noticeDefinition.update(context, match);
  }
  return { context, node: noticeDefinition.buildViewNode(context) };
}

test('sanitizer emits only redacted numeric counts after actual successful history cleanup', () => {
  const summaries = [];
  const body = freeze({ input: [{ type: 'message', role: 'user', id: 'msg-secret', content: 'private text' }, { type: 'reasoning', id: 'rs-secret', encrypted_content: 'secret-cipher' }], include: ['reasoning.encrypted_content'] });
  sanitizeResponsesRequest(body, value => summaries.push(value));
  assert.deepEqual(summaries, [{ reasoningItems: 1, resourceIds: 2, encryptedFields: 1 }]);
  assert.doesNotMatch(JSON.stringify(summaries), /secret|private/);
  assert.equal(body.input[0].id, 'msg-secret');
});

test('include-only, unchanged, disabled-boundary and refused cleanups emit no history receipt', () => {
  let called = 0;
  for (const body of [{ input: 'hello' }, { input: 'hello', include: ['reasoning.encrypted_content'] }, { input: [] }]) sanitizeResponsesRequest(body, () => called++);
  assert.throws(() => sanitizeResponsesRequest({ input: [{ type: 'reasoning' }, { type: 'item_reference', id: 'x' }] }, () => called++));
  assert.equal(called, 0);
});

test('finish receipt preserves every existing native replay field and block reference', () => {
  const original = freeze({ type: 'finish', reason: { kind: 'stop' }, replayState: { response: { kind: 'pi-ai', version: 2, provider: 'azure', responseId: 'native-id', unknownNative: { keep: true } }, blocks: [{ type: 'text', textSignature: 'native' }] } });
  const result = attachCleanupNotice(original, ID_A, counts);
  assert.notEqual(result, original);
  assert.equal(result.reason, original.reason);
  assert.equal(result.replayState.blocks, original.replayState.blocks);
  assert.equal(result.replayState.response.unknownNative, original.replayState.response.unknownNative);
  assert.equal(original.replayState.response[NOTICE_KEY], undefined);
  assert.deepEqual(result.replayState.response[NOTICE_KEY], { version: 1, requestId: ID_A, ...counts });
});

test('success without native replay is not fabricated; error-only receipts cannot impersonate pi-ai', () => {
  const success = { type: 'finish', reason: { kind: 'stop' } };
  assert.equal(attachCleanupNotice(success, ID_A, counts), success);
  const error = { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'fixture' } } };
  const marked = attachCleanupNotice(error, ID_A, counts);
  assert.equal(marked.reason, error.reason);
  assert.deepEqual(Object.keys(marked.replayState.response), [NOTICE_KEY]);
  assert.equal(marked.replayState.response.kind, undefined);
  assert.equal(attachCleanupNotice(success, ID_A, undefined), success);
});

test('multiple HTTP cleanups within one model call have one combined receipt', () => {
  let value = combineCleaned(undefined, { reasoningItems: 1, resourceIds: 2, encryptedFields: 1 });
  value = combineCleaned(value, { reasoningItems: 2, resourceIds: 3, encryptedFields: 1 });
  assert.deepEqual(value, { requests: 2, reasoningItems: 3, resourceIds: 5, encryptedFields: 2 });
  assert.equal(combineCleaned(value, { reasoningItems: 0, resourceIds: 0, encryptedFields: 0 }), value);
});

test('source plus stream is counted once; event receipts copy only numeric fields and opaque request key', () => {
  const sample = event();
  sample.data.stream[0].chunk.replayState.response[NOTICE_KEY].unexpected = 'secret';
  assert.deepEqual(receiptFromEvent(sample), { requestId: ID_A, ...counts });
  const { node } = build([sample]);
  assert.deepEqual(node.data, counts);
  assert.equal(node.groupTree, 'turn');
  assert.equal(node.anchorSeq, 3.99);
  assert.equal(noticeDefinition.match(sample).exclusive, undefined);
});

test('one row per turn aggregates steps/failed attempts and deduplicates repeated receipts', () => {
  const { node } = build([event(), event({ id: ID_A, seq: 9 }), event({ id: ID_B, seq: 12, step: 1 }), event({ id: ID_C, seq: 15, step: 2, type: 'assistant/attempt' })]);
  assert.deepEqual(node.data, { requests: 3, reasoningItems: 3, resourceIds: 6, encryptedFields: 3 });
  assert.equal(node.id, '1');
  assert.equal(node.anchorSeq, 3.99);
  assert.equal(noticeDefinition.match(event({ turn: 2 })).id, '2');
});

test('invalid/unrecognized metadata and older histories never manufacture a row', () => {
  for (const value of [null, {}, { version: 2, requestId: ID_A, ...counts }, { version: 1, requestId: 'bad', ...counts }, { version: 1, requestId: ID_A, ...counts, resourceIds: -1 }, { version: 1, requestId: ID_A, ...counts, requests: NaN }]) {
    const sample = event({ both: false });
    sample.data.stream[0].chunk.replayState.response[NOTICE_KEY] = value;
    assert.equal(noticeDefinition.match(sample), null);
  }
  assert.equal(noticeDefinition.match({ type: 'assistant/live-chunk', seq: 3, data: {} }), null);
  assert.equal(noticeDefinition.buildViewNode({ state: undefined }), null);
});

test('page prepend/rebuild and fork prefixes replay from evidence without global counters', () => {
  const prefix = [event({ id: ID_A, seq: 8 }), event({ id: ID_B, seq: 10 })];
  const lateOnly = build(prefix.slice(1)).node;
  assert.equal(lateOnly.data.requests, 1);
  assert.equal(build(prefix).node.data.requests, 2);
  assert.equal(build(prefix.slice(0, 1)).node.data.requests, 1, 'fork at first event excludes later parent work');
  assert.deepEqual(build(prefix).node.data, build(prefix).node.data, 'refresh/reload is deterministic');
});

test('fallback placement never follows final assistant or precedes a known opening input', () => {
  assert.equal(build([event()], location(0, 0)).node.anchorSeq, 7.99, 'turn/start fallback is not output evidence');
  assert.equal(build([event()], location(30, 0)).node.anchorSeq, 7.99, 'never move after first qualifying assistant event');
  const { context } = build([event()]);
  context.start.location = { kind: 'unresolved' };
  context.matches[0].location = { kind: 'unresolved' };
  assert.equal(noticeDefinition.buildViewNode(context), null);
});

test('interrupted assistant keeps a receipt from its already recorded error finish', () => {
  const sample = event({ type: 'assistant/attempt' });
  sample.type = 'assistant/message';
  sample.data.interrupted = true;
  assert.deepEqual(build([sample]).node.data, counts);
});
