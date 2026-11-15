import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { createTransport, headerPairs, matchesResponsesRequest, rewriteDispatchOptions, withoutContentLength, MAX_BODY_BYTES } from '../transport.js';
import { sanitizeResponsesRequest } from '../compat.js';

const payload = () => ({ model: 'fixture', stream: true, reasoning: { effort: 'high' },
  input: [{ type: 'message', id: 'msg_a', role: 'user', content: '中文任务 🎯' }, { type: 'reasoning', id: 'rs_a', encrypted_content: 'resource-a-only', summary: [] }, { type: 'function_call', id: 'fc_a', call_id: 'call_a', name: 'search', arguments: '{"id":"keep"}' }, { type: 'function_call_output', call_id: 'call_a', output: '{"id":"result"}' }],
  include: ['reasoning.encrypted_content'],
});
const serialized = () => JSON.stringify(payload());

async function receiver(t, reply) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    try {
      for await (const chunk of req) chunks.push(chunk);
      requests.push({ url: req.url, method: req.method, headers: req.headers, text: Buffer.concat(chunks).toString() });
      if (reply) reply(req, res);
      else { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end('data: fixture\n\ndata: [DONE]\n\n'); }
    } catch { if (!res.destroyed) res.destroy(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return { requests, origin: `http://127.0.0.1:${server.address().port}` };
}

function install(t, value = { providers: { a: true } }) {
  let config = value;
  const previous = getGlobalDispatcher();
  const transport = createTransport(() => config);
  const dispose = transport.install();
  t.after(() => { dispose(); if (getGlobalDispatcher() !== previous) setGlobalDispatcher(previous); });
  return { transport, dispose, previous, setConfig: next => { config = next; } };
}

async function collect(iterable) {
  const results = [];
  for await (const value of iterable) results.push(value);
  return results;
}

function requestStream(transport, origin, { provider = 'a', target = `${origin}/v1`, url = `${origin}/v1/responses`, body = serialized(), headers = {}, prepareProvider = provider, signal = AbortSignal.timeout(5000), method = 'POST', prepare = true } = {}) {
  return transport.stream(Object.freeze({ provider, model: 'fixture', messages: [], signal }), async function* () {
    if (prepare) transport.prepare(Object.freeze({ provider: prepareProvider, baseURL: target }));
    const response = await fetch(url, { method, ...(method === 'GET' ? {} : { body, duplex: 'half' }), headers: { 'content-type': 'application/json', ...headers }, signal });
    yield { status: response.status, body: await response.text() };
  });
}

function isClean(request) { return !Object.hasOwn(JSON.parse(request.text).input[0], 'id'); }

test('matches only JSON POST Responses inside the exact endpoint boundary', () => {
  const target = new URL('https://fixture.invalid/openai/v1');
  const base = { method: 'POST', origin: 'https://fixture.invalid', path: '/openai/v1/responses?api-version=fixture', headers: { 'content-type': 'application/json; charset=utf-8' } };
  assert.equal(matchesResponsesRequest(base, target), true);
  for (const patch of [
    { method: 'GET' }, { origin: 'https://other.invalid' }, { path: '/openai/v10/responses' },
    { path: '/openai/v1/responses/compact' }, { path: '/openai/v1/chat/completions' },
    { path: '/other/responses' }, { headers: { 'content-type': 'text/plain' } },
  ]) assert.equal(matchesResponsesRequest({ ...base, ...patch }, target), false);
  assert.equal(matchesResponsesRequest(base, undefined), false);
});

test('header rewrite preserves duplicates, spelling, UA and auth', () => {
  for (const input of [
    ['Authorization', 'Bearer fixture', 'Content-Length', '100', 'X-Same', 'one', 'X-Same', 'two', 'User-Agent', 'codex'],
    [['Authorization', 'Bearer fixture'], ['Content-Length', '100'], ['X-Same', 'one'], ['X-Same', 'two'], ['User-Agent', 'codex']],
    { Authorization: 'Bearer fixture', 'Content-Length': '100', 'X-Same': ['one', 'two'], 'User-Agent': 'codex' },
  ]) assert.deepEqual(withoutContentLength(input), ['Authorization', 'Bearer fixture', 'X-Same', 'one', 'X-Same', 'two', 'User-Agent', 'codex']);
  assert.deepEqual(withoutContentLength(new Headers({ 'content-length': '5', 'x-preserve': 'yes' })), ['x-preserve', 'yes']);
});

test('synchronous string/Buffer/view bodies are rewritten without mutating options', () => {
  const buffer = Buffer.from(serialized());
  const padded = Buffer.concat([Buffer.from('prefix'), buffer, Buffer.from('suffix')]);
  for (const body of [serialized(), buffer, new Uint8Array(padded.buffer, padded.byteOffset + 6, buffer.length), buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.length)]) {
    const options = Object.freeze({ body, headers: Object.freeze({ 'content-length': String(buffer.length), authorization: 'Bearer fixture' }) });
    const result = rewriteDispatchOptions(options);
    assert.deepEqual(JSON.parse(Buffer.from(result.body).toString()), sanitizeResponsesRequest(payload()));
    assert.equal(options.body, body);
    assert.equal(options.headers['content-length'], String(buffer.length));
    assert.deepEqual(result.headers, ['authorization', 'Bearer fixture']);
  }
});

test('unchanged and malformed synchronous bodies are byte-for-byte passthrough', () => {
  for (const body of ['{ malformed', '  { "input": "hello" }\n', 'null', '[1,2]']) {
    const options = { body, headers: { 'content-length': String(Buffer.byteLength(body)) } };
    assert.equal(rewriteDispatchOptions(options), options);
  }
});

test('streamed and Blob JSON bodies are buffered only within a bounded request', async () => {
  const buffer = Buffer.from(serialized());
  const source = async function* () { yield buffer.subarray(0, 13); yield buffer.subarray(13); };
  for (const body of [source(), new Blob([buffer])]) {
    const result = rewriteDispatchOptions({ body, headers: { 'content-length': String(buffer.length) } });
    const parts = await collect(result.body);
    assert.deepEqual(JSON.parse(Buffer.concat(parts).toString()), sanitizeResponsesRequest(payload()));
    assert.deepEqual(result.headers, []);
  }
});

test('unsupported encodings/body shapes and oversized bodies fail clearly', async () => {
  assert.throws(() => rewriteDispatchOptions({ body: serialized(), headers: { 'content-encoding': 'gzip' } }), { code: 'AZURE_COMPAT_BODY_ENCODING' });
  assert.throws(() => rewriteDispatchOptions({ body: {}, headers: {} }), { code: 'AZURE_COMPAT_BODY_TYPE' });
  const huge = Buffer.alloc(MAX_BODY_BYTES + 1, 32);
  assert.throws(() => rewriteDispatchOptions({ body: huge, headers: {} }), { code: 'AZURE_COMPAT_BODY_TOO_LARGE' });
  const invalid = rewriteDispatchOptions({ body: (async function* () { yield {}; })(), headers: {} });
  await assert.rejects(collect(invalid.body), { code: 'AZURE_COMPAT_BODY_TYPE' });
});

test('real HTTP: changed JSON length, Unicode, auth and SSE response all survive', async t => {
  const fixture = await receiver(t);
  const { transport } = install(t);
  const raw = serialized();
  const results = await collect(requestStream(transport, fixture.origin, { body: raw, headers: { 'content-length': String(Buffer.byteLength(raw)), authorization: 'Bearer fixture-secret', 'user-agent': 'codex-fixture' } }));
  assert.equal(fixture.requests.length, 1);
  const request = fixture.requests[0];
  assert.deepEqual(JSON.parse(request.text), sanitizeResponsesRequest(payload()));
  assert.equal(request.headers.authorization, 'Bearer fixture-secret');
  assert.equal(request.headers['user-agent'], 'codex-fixture');
  if (request.headers['content-length']) assert.equal(Number(request.headers['content-length']), Buffer.byteLength(request.text));
  assert.deepEqual(results, [{ status: 200, body: 'data: fixture\n\ndata: [DONE]\n\n' }]);
});

test('real HTTP: enabled/disabled concurrent calls at one endpoint never leak scope', async t => {
  const fixture = await receiver(t);
  const { transport } = install(t);
  await Promise.all(Array.from({ length: 16 }, (_, i) => collect(requestStream(transport, fixture.origin, { provider: i % 2 ? 'b' : 'a' }))));
  assert.equal(fixture.requests.length, 16);
  assert.equal(fixture.requests.filter(isClean).length, 8);
  assert.equal(fixture.requests.filter(item => item.text === serialized()).length, 8);
});

test('discovery, other protocols, wrong endpoints and unprepared calls are unchanged', async t => {
  const fixture = await receiver(t);
  const other = await receiver(t);
  const { transport } = install(t);
  const variants = [
    { url: `${fixture.origin}/v1/chat/completions` }, { url: `${fixture.origin}/v1/responses/compact` },
    { url: `${fixture.origin}/outside/responses` }, { url: `${fixture.origin}/v10/responses` },
    { headers: { 'content-type': 'text/plain' } }, { prepare: false }, { prepareProvider: 'b' },
    { url: `${other.origin}/v1/responses` },
  ];
  for (const value of variants) await collect(requestStream(transport, fixture.origin, value));
  const outside = await fetch(`${fixture.origin}/v1/responses`, { method: 'POST', body: serialized(), headers: { 'content-type': 'application/json' } });
  await outside.text();
  await collect(requestStream(transport, fixture.origin, { method: 'GET', url: `${fixture.origin}/v1/models` }));
  assert.ok(fixture.requests.filter(item => item.method === 'POST').every(item => item.text === serialized()));
  assert.equal(other.requests[0].text, serialized());
  assert.equal(fixture.requests.at(-1).method, 'GET');
});

test('nested disabled requests do not inherit an enabled parent’s scope', async t => {
  const fixture = await receiver(t);
  const { transport } = install(t);
  await collect(transport.stream({ provider: 'a' }, async function* () {
    transport.prepare({ provider: 'a', baseURL: `${fixture.origin}/v1` });
    await collect(requestStream(transport, fixture.origin, { provider: 'b' }));
    const response = await fetch(`${fixture.origin}/v1/responses`, { method: 'POST', body: serialized(), headers: { 'content-type': 'application/json' } });
    yield await response.text();
  }));
  assert.equal(fixture.requests.length, 2);
  assert.equal(isClean(fixture.requests[0]), false);
  assert.equal(isClean(fixture.requests[1]), true);
});

test('config changes affect new requests, not a previously captured stream', async t => {
  const fixture = await receiver(t);
  const { transport, setConfig } = install(t);
  const pending = requestStream(transport, fixture.origin);
  setConfig({ providers: { a: false } });
  await collect(pending);
  await collect(requestStream(transport, fixture.origin));
  assert.equal(isClean(fixture.requests[0]), true);
  assert.equal(isClean(fixture.requests[1]), false);
});

for (const operation of ['return', 'throw']) {
  test(`iterator ${operation} cleanup runs inside its own request scope`, async t => {
    const fixture = await receiver(t);
    const { transport } = install(t);
    const iterator = transport.stream({ provider: 'a' }, async function* () {
      transport.prepare({ provider: 'a', baseURL: `${fixture.origin}/v1` });
      try { yield 'ready'; }
      finally {
        const response = await fetch(`${fixture.origin}/v1/responses`, { method: 'POST', body: serialized(), headers: { 'content-type': 'application/json' } });
        await response.text();
      }
    })[Symbol.asyncIterator]();
    assert.equal((await iterator.next()).value, 'ready');
    if (operation === 'throw') await assert.rejects(iterator.throw(new Error('fixture-stop')), /fixture-stop/);
    else await iterator.return();
    assert.equal(fixture.requests.length, 1);
    assert.equal(isClean(fixture.requests[0]), true);
  });
}

test('unload preserves later dispatcher layers and turns retained wrappers into passthrough', async t => {
  const fixture = await receiver(t);
  const { transport, dispose, previous } = install(t);
  let laterCalls = 0;
  const ours = getGlobalDispatcher();
  const later = ours.compose(dispatch => (options, handler) => { laterCalls++; return dispatch(options, handler); });
  setGlobalDispatcher(later);
  dispose();
  assert.equal(getGlobalDispatcher(), later);
  await collect(requestStream(transport, fixture.origin));
  assert.equal(laterCalls, 1);
  assert.equal(fixture.requests[0].text, serialized());
  setGlobalDispatcher(previous);
});

test('coexists with a Codex-UA-style dispatcher before or after our layer', async t => {
  const fixture = await receiver(t);
  const original = getGlobalDispatcher();
  t.after(() => setGlobalDispatcher(original));
  for (const order of ['ua-first', 'azure-first']) {
    setGlobalDispatcher(original);
    const addUA = () => {
      const previous = getGlobalDispatcher();
      const dispatcher = previous.compose(dispatch => (options, handler) => {
        const headers = headerPairs(options.headers).flatMap(([name, value]) => String(name).toLowerCase() === 'user-agent' ? [] : [name, value]);
        return dispatch({ ...options, headers: [...headers, 'user-agent', 'codex-fixture'] }, handler);
      });
      setGlobalDispatcher(dispatcher);
      return dispatcher;
    };
    if (order === 'ua-first') addUA();
    const transport = createTransport(() => ({ providers: { a: true } }));
    const dispose = transport.install();
    if (order === 'azure-first') addUA();
    try {
      await collect(requestStream(transport, fixture.origin));
      const request = fixture.requests.at(-1);
      assert.equal(request.headers['user-agent'], 'codex-fixture');
      assert.equal(isClean(request), true);
    } finally { dispose(); setGlobalDispatcher(original); }
  }
});

test('upstream errors are passed through once, never rectified/retried here', async t => {
  const fixture = await receiver(t, (_req, res) => { res.writeHead(400, { 'content-type': 'application/json' }); res.end('{"error":{"message":"created under a different resource"}}'); });
  const { transport } = install(t);
  const [result] = await collect(requestStream(transport, fixture.origin));
  assert.equal(result.status, 400);
  assert.match(result.body, /different resource/);
  assert.equal(fixture.requests.length, 1);
});

test('a stream producer may reuse its buffer without corrupting collected bytes', async () => {
  const data = Buffer.from(serialized());
  const scratch = Buffer.alloc(11);
  const body = (async function* () {
    for (let offset = 0; offset < data.length; offset += scratch.length) {
      const length = Math.min(scratch.length, data.length - offset);
      data.copy(scratch, 0, offset, offset + length);
      yield scratch.subarray(0, length);
    }
  })();
  const parts = await collect(rewriteDispatchOptions({ body, headers: {} }).body);
  assert.deepEqual(JSON.parse(Buffer.concat(parts).toString()), sanitizeResponsesRequest(payload()));
});

for (const streamed of [false, true]) test(`SDK-masked local errors remain explicit and isolated, async body=${streamed}`, async t => {
  const fixture = await receiver(t);
  const { transport } = install(t);
  const invalid = JSON.stringify({ previous_response_id: 'remote-only', input: [{ role: 'user', content: 'continue' }] });
  const sdk = bad => transport.stream({ provider: 'a' }, async function* () {
    transport.prepare({ provider: 'a', baseURL: `${fixture.origin}/v1` });
    const raw = bad ? invalid : serialized();
    const body = streamed ? (async function* () { yield Buffer.from(raw); })() : raw;
    try {
      const response = await fetch(`${fixture.origin}/v1/responses`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, duplex: 'half' });
      await response.text();
      yield { type: 'finish', reason: { kind: 'stop' } };
    } catch {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'TRANSPORT', message: 'Connection error.' } } };
    }
  });
  const [failed, good] = await Promise.all([collect(sdk(true)), collect(sdk(false))]);
  assert.equal(failed[0].reason.failure.code, 'AZURE_COMPAT_REMOTE_HISTORY');
  assert.match(failed[0].reason.failure.message, /Azure history compatibility/);
  assert.equal(good[0].reason.kind, 'stop');
  assert.equal(fixture.requests.length, 1, 'the rejected input never reaches the model');
});

test('direct iterator errors retain a validated DSH failure snapshot', async t => {
  const fixture = await receiver(t);
  const { transport } = install(t);
  const body = JSON.stringify({ previous_response_id: 'old-response', input: 'continue' });
  await assert.rejects(collect(requestStream(transport, fixture.origin, { body })), error => error.code === 'AZURE_COMPAT_REMOTE_HISTORY' && error.failure.code === error.code && error.failure.message === error.message);
  assert.equal(fixture.requests.length, 0);
});

test('aborting while the source is buffering preserves cancellation and closes the producer', { timeout: 5000 }, async t => {
  const fixture = await receiver(t);
  const { transport } = install(t);
  const controller = new AbortController();
  let began, release, ended;
  const started = new Promise(resolve => { began = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const closed = new Promise(resolve => { ended = resolve; });
  const body = (async function* () {
    try {
      yield Buffer.from('{"input":[');
      began();
      await gate;
      yield Buffer.from('{"type":"compaction","encrypted_content":"synthetic-task"}]}');
    } finally { ended(); }
  })();
  const running = collect(requestStream(transport, fixture.origin, { body, signal: controller.signal }));
  const rejected = assert.rejects(running, /fixture mid-body cancellation/);
  await started;
  controller.abort(new Error('fixture mid-body cancellation'));
  release();
  await rejected;
  await closed;
  assert.equal(fixture.requests.length, 0);
});

test('only actual HTTP history cleanup annotates the existing finish record', async t => {
  const fixture = await receiver(t);
  const { transport } = install(t);
  const run = (provider, body, kind = 'stop') => collect(transport.stream({ provider }, async function* () {
    transport.prepare({ provider, baseURL: `${fixture.origin}/v1` });
    const response = await fetch(`${fixture.origin}/v1/responses`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    await response.text();
    yield { type: 'finish', reason: { kind }, ...(kind === 'stop' ? { replayState: { response: { kind: 'pi-ai', version: 2 }, blocks: [] } } : {}) };
  }));
  const key = 'dsh.azure-history-compat';
  const [on, off, includeOnly, failed] = await Promise.all([
    run('a', serialized()), run('b', serialized()),
    run('a', JSON.stringify({ input: 'hello', include: ['reasoning.encrypted_content'] })),
    run('a', serialized(), 'error'),
  ]);
  assert.equal(on[0].replayState.response[key].requests, 1);
  assert.equal(on[0].replayState.response[key].reasoningItems, 1);
  assert.equal(off[0].replayState.response[key], undefined);
  assert.equal(includeOnly[0].replayState.response[key], undefined);
  assert.equal(failed[0].reason.kind, 'error', 'cleanup notice is not a claim of success');
  assert.equal(failed[0].replayState.response[key].requests, 1);
  assert.notEqual(failed[0].replayState.response[key].requestId, on[0].replayState.response[key].requestId);
  assert.ok(fixture.requests.every(request => !request.text.includes(key)));
});

test('an already aborted request sends nothing and retains caller cancellation', async t => {
  const fixture = await receiver(t);
  const { transport } = install(t);
  const controller = new AbortController();
  controller.abort(new Error('fixture cancellation'));
  await assert.rejects(collect(requestStream(transport, fixture.origin, { signal: controller.signal })), /fixture cancellation/);
  assert.equal(fixture.requests.length, 0);
});
