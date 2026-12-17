// Run with the installed Electron runtime and ELECTRON_RUN_AS_NODE=1.
// Synthetic local endpoints/credentials only; never uses a configured provider.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createTransport } from '../transport.js';
import { sanitizeResponsesRequest, AzureHistoryCompatibilityError } from '../compat.js';
import { NOTICE_KEY, attachCleanupNotice } from '../notice.js';
import { noticeDefinition, receiptFromEvent } from '../notice-definition.js';

if (!process.env.DSH_INSTALL_DIR || !process.versions.electron) throw new Error('Use the installed DSH Electron runtime, with DSH_INSTALL_DIR set.');
const fromDsh = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
const { version: dshVersion } = fromDsh('./package.json');
const { evaluatePluginCompatibility } = await import(pathToFileURL(fromDsh.resolve('@deepseek-ai/dsh-app-boot')));
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
assert.equal(evaluatePluginCompatibility(manifest, {}, dshVersion), undefined,
  `DSH ${dshVersion} must accept ${manifest.name}@${manifest.version} without an exemption`);
console.log(`PASS DSH ${dshVersion} accepts ${manifest.name}@${manifest.version} without an exemption`);
const pi = await import(pathToFileURL(fromDsh.resolve('@deepseek-ai/dsh-llm-pi-ai')));
const requests = [];
let sequence = 0;

function sendResponse(res) {
  const reasoning = { type: 'reasoning', id: 'rs_resource_a', summary: [{ type: 'summary_text', text: 'synthetic reasoning' }], encrypted_content: 'fixture-resource-a-encrypted' };
  const message = { type: 'message', id: 'msg_resource_a', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'fixture answer', annotations: [] }] };
  const call = { type: 'function_call', id: 'fc_resource_a', call_id: 'call_fixture_a', name: 'lookup', arguments: '{"id":"business-id"}', status: 'completed' };
  const response = { id: 'resp_resource_a', object: 'response', model: 'fixture-model', status: 'completed', output: [reasoning, message, call], usage: { input_tokens: 12, output_tokens: 8, total_tokens: 20, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 3 } } };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const event = (type, value) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...value })}\n\n`);
  event('response.created', { response: { ...response, status: 'in_progress', output: [] } });
  event('response.output_item.added', { output_index: 0, item: { ...reasoning, summary: [] } });
  event('response.reasoning_summary_part.added', { item_id: reasoning.id, output_index: 0, summary_index: 0, part: { type: 'summary_text', text: '' } });
  event('response.reasoning_summary_text.delta', { item_id: reasoning.id, output_index: 0, summary_index: 0, delta: 'synthetic reasoning' });
  event('response.reasoning_summary_text.done', { item_id: reasoning.id, output_index: 0, summary_index: 0, text: 'synthetic reasoning' });
  event('response.output_item.done', { output_index: 0, item: reasoning });
  event('response.output_item.added', { output_index: 1, item: { ...message, status: 'in_progress', content: [] } });
  event('response.content_part.added', { item_id: message.id, output_index: 1, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
  event('response.output_text.delta', { item_id: message.id, output_index: 1, content_index: 0, delta: 'fixture answer' });
  event('response.output_text.done', { item_id: message.id, output_index: 1, content_index: 0, text: 'fixture answer' });
  event('response.output_item.done', { output_index: 1, item: message });
  event('response.output_item.added', { output_index: 2, item: { ...call, arguments: '', status: 'in_progress' } });
  event('response.function_call_arguments.delta', { item_id: call.id, output_index: 2, delta: call.arguments });
  event('response.function_call_arguments.done', { item_id: call.id, output_index: 2, arguments: call.arguments });
  event('response.output_item.done', { output_index: 2, item: call });
  event('response.completed', { response });
  res.end();
}

const server = createServer(async (req, res) => {
  const parts = [];
  for await (const part of req) parts.push(part);
  const body = JSON.parse(Buffer.concat(parts).toString());
  requests.push({ body, userAgent: req.headers['user-agent'] });
  if (req.url === '/responses/v1/responses') {
    // Simulate another Azure resource rejecting replay state produced by A.
    const bound = Array.isArray(body.input) && body.input.some(item => item?.id || item?.encrypted_content);
    if (bound) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'invalid_request_error', message: 'The item was created under a different Azure resource.' } }));
    } else sendResponse(res);
  } else {
    // Intentional transport-only probe of the other SDKs, not a fake success.
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 'fixture_error', type: 'fixture_error', message: 'Intentional local protocol probe.' } }));
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
let config = { providers: {} };
const transport = createTransport(() => config);
const dispose = transport.install();
let layers = [transport];
let adapter;
const handle = Object.assign(() => {}, { replace() {} });
const credentials = { resolve: async () => ({ value: 'synthetic-not-a-real-key' }) };
const ctx = {
  fiber: { entry: { options: { id: 'llm-pi-ai' } } },
  reflect: { provide() {} },
  inject() {}, on() {},
  get: name => name === 'credentials' ? credentials : undefined,
  logger: { warn() {}, debug() {}, error() {} },
  waterfall: (_name, request, _headers, next) => {
    for (const layer of layers) layer.prepare(request);
    return next();
  },
  llm: {
    registerConfigurableProviders: () => handle,
    registerModelDiscovery() {},
    registerAdapter: (_routes, value) => { adapter = value; return handle; },
  },
};
const user = text => ({ role: 'user', content: [{ type: 'text', text }] });
const tools = [{ name: 'lookup', description: 'Synthetic lookup', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }];
const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
function mount(api, segment) {
  const profile = { api, baseURL: `${origin}/${segment}/v1`, apiKeyEnv: 'AZURE_HISTORY_SYNTHETIC_KEY', models: [{ id: 'fixture-model', contextWindow: 8192, maxTokens: 512, reasoningEfforts: { high: 'high' } }] };
  pi.apply(ctx, { providers: { get: () => ({ fixture: profile }) } });
}
async function run(messages, reasoning = true) {
  const options = { provider: 'fixture', model: 'fixture-model', messages, tools, ...(reasoning ? { reasoningEffort: 'high' } : {}), signal: AbortSignal.timeout(10000) };
  const chunks = [];
  const stream = layers.reduceRight((next, layer) => () => layer.stream(options, next), () => adapter.stream(options));
  for await (const chunk of stream()) chunks.push(chunk);
  return chunks;
}

try {
  const { Context } = await import(pathToFileURL(fromDsh.resolve('@deepseek-ai/cordis')));
  const { LlmRuntime, LlmAdapter } = await import(pathToFileURL(fromDsh.resolve('@deepseek-ai/dsh-llm')));
  const isolated = new Context();
  const runtime = new LlmRuntime(isolated);
  class RejectingAdapter extends LlmAdapter {
    async *stream() { throw new AzureHistoryCompatibilityError('AZURE_COMPAT_REMOTE_HISTORY', 'Azure history compatibility fixture rejection.'); }
  }
  const unregister = runtime.registerAdapter(['normalization-fixture'], new RejectingAdapter());
  try {
    const normalized = [];
    for await (const chunk of runtime.stream({ provider: 'normalization-fixture', model: 'fixture', messages: [user('local normalization probe')] })) normalized.push(chunk);
    const failure = normalized.find(chunk => chunk.type === 'finish').reason.failure;
    assert.equal(failure.code, 'AZURE_COMPAT_REMOTE_HISTORY');
    assert.match(failure.message, /Azure history compatibility/);
    assert.ok(!runtime.providerRetryPolicy('normalization-fixture').retryableCodes.includes(failure.code));
    console.log('PASS actual LlmRuntime normalization retains the compatibility code outside default retries');
  } finally { unregister(); }

  mount('openai-responses', 'responses');
  const seed = await run([user('synthetic original goal')]);
  const finish = seed.find(chunk => chunk.type === 'finish');
  assert.equal(finish?.reason.kind, 'tool-calls', 'synthetic Responses SSE must fully parse through the shipped SDK');
  const blocks = seed.filter(chunk => chunk.type === 'block-end').sort((a, b) => a.index - b.index).map(chunk => chunk.block);
  assert.ok(blocks.some(block => block.type === 'reasoning'));
  const toolCall = blocks.find(block => block.type === 'tool-call');
  assert.ok(toolCall);
  assert.ok(finish.replayState, 'capture real adapter replay metadata, not a hand-crafted envelope');
  const history = freeze([
    user('synthetic original goal'),
    { id: 'assistant-fixture', role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'fixture-model', replayState: finish.replayState }, content: blocks },
    { id: 'tool-fixture', role: 'tool', toolCallId: toolCall.id, source: { kind: 'tool', callId: toolCall.id }, content: [{ type: 'text', text: '{"id":"business-result","encrypted_content":"business-data"}' }] },
    user('continue with the original goal'),
  ]);
  const before = structuredClone(history);
  const rejected = await run(history);
  const { body: raw, userAgent: originalUA } = requests.at(-1);
  assert.ok(raw.input.some(item => item.id === 'msg_resource_a'));
  assert.ok(raw.input.some(item => item.type === 'reasoning' && item.encrypted_content === 'fixture-resource-a-encrypted'));
  assert.ok(rejected.some(chunk => chunk.type === 'finish' && chunk.reason.kind === 'error'));
  assert.equal(requests.length, 2, 'a 400 is not retried by the plugin');

  config = { providers: { fixture: true } };
  const success = await run(history);
  assert.deepEqual(requests.at(-1).body, sanitizeResponsesRequest(raw));
  assert.ok(success.some(chunk => chunk.type === 'text-delta' && chunk.text === 'fixture answer'));
  assert.ok(success.some(chunk => chunk.type === 'finish' && chunk.reason.kind === 'tool-calls'));
  assert.deepEqual(history, before, 'original frozen local history/replay metadata remains unchanged');
  console.log('PASS installed pi-ai Responses: real SSE replay → Azure-like 400 → opt-in cleaned request succeeds');
  console.log('PASS valid msg/fc/rs IDs, encrypted reasoning, tool pairing, business JSON and frozen history');

  const { BlockAssembler, AssistantStreamAccumulator, expandAssistantStream, createAssistantMessage } = await import(pathToFileURL(fromDsh.resolve('@deepseek-ai/dsh-llm')));
  const { buildSessionHeader } = await import(pathToFileURL(fromDsh.resolve('@deepseek-ai/dsh-session')));
  const { ArraySessionData, SessionDataService } = await import(pathToFileURL(fromDsh.resolve('@deepseek-ai/dsh-session-data')));
  const { Session } = await import(pathToFileURL(fromDsh.resolve('@deepseek-ai/dsh-session-store')));
  const assembler = new BlockAssembler();
  const accumulator = new AssistantStreamAccumulator();
  for (const [index, chunk] of success.entries()) {
    const timed = accumulator.push({ time: 1000 + index, chunk });
    assembler.push(timed.chunk);
  }
  const notice = assembler.replayState.response[NOTICE_KEY];
  assert.deepEqual({ requests: notice.requests, reasoningItems: notice.reasoningItems, resourceIds: notice.resourceIds, encryptedFields: notice.encryptedFields }, { requests: 1, reasoningItems: 1, resourceIds: 3, encryptedFields: 1 });
  const snapshot = accumulator.snapshot();
  assert.deepEqual(expandAssistantStream(JSON.parse(JSON.stringify(snapshot))).map(item => item.chunk), success);
  const completedMessage = createAssistantMessage({ content: assembler.blocks(), source: { provider: 'fixture', model: 'fixture-model', replayState: assembler.replayState } });
  class MemorySessionData extends SessionDataService {
    createData(header) { return new ArraySessionData({ header, inheritedEventCount: 0, events: [] }, this); }
  }
  const sessionDataService = new MemorySessionData(isolated);
  const session = Session.fromData(new ArraySessionData({ header: buildSessionHeader('azure-notice-synthetic-session'), inheritedEventCount: 0, events: [] }, sessionDataService), { mode: 'create' });
  session.append('turn/start', { turn: 0 });
  session.append('step/start', { turn: 0, step: 0 });
  const committed = session.append('assistant/message', { turn: 0, step: 0, message: completedMessage, stream: snapshot }, { surfaceOp: 'append' });
  const durable = JSON.parse(JSON.stringify(committed));
  assert.equal(receiptFromEvent(durable).requestId, notice.requestId);
  assert.deepEqual(session.deriveMessages()[0].content, assembler.blocks());
  assert.deepEqual(noticeDefinition.match(durable), { id: '0', role: 'start' });
  const markedHistory = structuredClone(history);
  markedHistory[1].source.replayState = assembler.replayState;
  markedHistory[1].content = assembler.blocks();
  const originalPost = requests.at(-1).body;
  await run(markedHistory);
  assert.deepEqual(requests.at(-1).body, originalPost, 'model-hidden notice never changes later provider input');
  assert.doesNotMatch(JSON.stringify(requests.at(-1).body), /dsh\.azure-history-compat|requestId/);
  console.log('PASS actual Session/BlockAssembler/stream roundtrip: receipt persists and is never replayed to the model');

  const failureChunks = attachCleanupNotice({ type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'synthetic server rejection' } } }, notice.requestId, notice);
  const interrupted = createAssistantMessage({ content: [{ type: 'text', text: 'partial synthetic answer' }], source: { provider: 'fixture', model: 'fixture-model', replayState: failureChunks.replayState } });
  const interruptedHistory = [user('synthetic original goal'), interrupted, user('continue')];
  await run(interruptedHistory);
  assert.doesNotMatch(JSON.stringify(requests.at(-1).body), /dsh\.azure-history-compat|requestId/);
  assert.ok(requests.at(-1).body.input.some(item => JSON.stringify(item).includes('partial synthetic answer')));
  console.log('PASS error-finish/cancellation receipt degrades safely to neutral replay without losing partial text');

  const opaqueHistory = structuredClone(history);
  const nativeReasoning = opaqueHistory[1].source.replayState.blocks.find(block => block.type === 'reasoning');
  nativeReasoning.thinkingSignature = JSON.stringify({ type: 'compaction', encrypted_content: 'synthetic-only-history' });
  const protectedChunks = await run(opaqueHistory);
  const protectedFinish = protectedChunks.find(chunk => chunk.type === 'finish');
  assert.equal(protectedFinish?.reason.kind, 'error');
  assert.equal(protectedFinish.reason.failure.code, 'AZURE_COMPAT_OPAQUE_HISTORY');
  assert.match(protectedFinish.reason.failure.message, /Azure history compatibility/, 'a safe compatibility error must not be hidden behind an SDK connection error');
  console.log('PASS opaque-history rejection reaches the user as an explicit compatibility error');

  // Optional: pass the checkout of dsh-codex-ua to test the actual peer, not a mock.
  if (process.argv[2]) {
    const { createTransport: createCodexTransport } = await import(pathToFileURL(resolve(process.argv[2], 'transport.js')));
    const userAgent = 'codex-ua-coexistence-fixture';
    let codexEnabled = true;
    const codex = createCodexTransport(() => ({ providers: { fixture: codexEnabled }, userAgent }));
    const disposeCodex = codex.install();
    layers = [transport, codex];
    try {
      await run(history);
      assert.deepEqual(requests.at(-1), { body: sanitizeResponsesRequest(raw), userAgent });
      config = { providers: {} };
      await run(history);
      assert.deepEqual(requests.at(-1), { body: raw, userAgent });
      config = { providers: { fixture: true } };
      codexEnabled = false;
      await run(history);
      assert.deepEqual(requests.at(-1), { body: sanitizeResponsesRequest(raw), userAgent: originalUA });
      console.log('PASS both real plugins together: either switch can be turned off without disabling the other');
    } finally {
      layers = [transport];
      disposeCodex();
    }
  }

  for (const api of ['openai-completions', 'anthropic-messages', 'google-generative-ai']) {
    mount(api, api);
    config = { providers: {} };
    const start = requests.length;
    await run([user('synthetic protocol probe')], false);
    const baseline = requests.at(-1).body;
    config = { providers: { fixture: true } };
    await run([user('synthetic protocol probe')], false);
    assert.equal(requests.length, start + 2);
    assert.deepEqual(requests.at(-1).body, baseline);
    console.log(`PASS installed pi-ai ${api}: enabling Azure compatibility does not alter the request`);
  }
  console.log('PASS no production provider, credential or endpoint accessed');
} finally {
  dispose();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
