import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sanitizeResponsesRequest as clean, AzureHistoryCompatibilityError } from '../compat.js';

function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
const user = () => ({ type: 'message', role: 'user', content: '继续，保持原始要求。' });
const tool = () => ({ type: 'function_call', id: 'fc_old', call_id: 'call-a', name: 'lookup', arguments: '{"id":"business","encrypted_content":"keep","type":"item_reference"}' });
const output = () => ({ type: 'function_call_output', id: 'fco_old', call_id: 'call-a', output: '{"id":"result","encrypted_content":"business"}' });
const rejects = (body, code) => assert.throws(() => clean(body), error => error instanceof AzureHistoryCompatibilityError && error.code === code);

for (const stream of [true, false]) {
  test(`clean only resource-owned replay state, stream=${stream}`, () => {
    const body = freeze({
      model: 'fixture', stream, store: false, reasoning: { effort: 'high', summary: 'auto' },
      tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object', properties: { id: { type: 'string' } } } }],
      tool_choice: 'auto', metadata: { id: 'root-business-id', encrypted_content: 'not-protocol' },
      include: ['other.before', 'reasoning.encrypted_content', 'message.output_text.logprobs'],
      input: [
        { type: 'message', id: 'msg_valid', role: 'user', content: [{ type: 'input_text', text: '原始目标', metadata: { id: 'nested', encrypted_content: 'keep' } }, { type: 'input_image', image_url: 'data:image/png;base64,AAAA', detail: 'low' }] },
        { type: 'reasoning', id: 'rs_valid', encrypted_content: 'resource-A-only', summary: [{ type: 'summary_text', text: 'old summary' }] },
        { type: 'message', id: 'msg_answer', encrypted_content: 'old-state', role: 'assistant', content: [{ type: 'output_text', text: '已开始', annotations: [{ id: 'citation-id' }] }] },
        tool(), output(), user(),
      ],
    });
    const before = structuredClone(body);
    const expected = structuredClone(body);
    expected.input = expected.input.filter(item => item.type !== 'reasoning');
    for (const item of expected.input) { delete item.id; delete item.encrypted_content; }
    expected.include = ['other.before', 'message.output_text.logprobs'];
    const actual = clean(body);
    assert.deepEqual(actual, expected);
    assert.deepEqual(body, before);
    assert.equal(actual.reasoning, body.reasoning);
    assert.equal(actual.tools, body.tools);
    assert.equal(actual.input[0].content, body.input[0].content);
    assert.equal(clean(actual), actual, 'idempotent; no copy for a clean body');
  });
}

test('no target metadata leaves identity and bytes available for passthrough', () => {
  for (const body of [null, 'plain', [], { model: 'fixture' }, { input: [] }, { input: 'hello' }, { input: [user()], include: ['other'] }]) {
    assert.equal(clean(body), body);
  }
});

test('only the exact include value is removed; all other fields survive', () => {
  const body = { input: 'hello', include: ['reasoning.encrypted_content'], previous_response_id: null, temperature: 0.5 };
  assert.deepEqual(clean(body), { input: 'hello', previous_response_id: null, temperature: 0.5 });
  assert.equal(body.include.length, 1);
  for (const include of ['reasoning.encrypted_content', null, ['reasoning.encrypted_content.extra']]) {
    const safe = { input: 'hello', include };
    assert.equal(clean(safe), safe);
  }
});

test('tool correlation and original parallel-result order are preserved', () => {
  const body = { input: [tool(), { ...tool(), id: 'fc_b', call_id: 'call-b' }, { ...output(), id: 'fco_b', call_id: 'call-b' }, output()] };
  const result = clean(body);
  assert.deepEqual(result.input.map(item => item.call_id), ['call-a', 'call-b', 'call-b', 'call-a']);
  assert.equal(result.input[0].arguments, body.input[0].arguments);
  assert.equal(result.input[2].output, body.input[2].output);
});

test('custom tools retain input/output and nested business JSON unchanged', () => {
  const extra = { id: 'business-id', encrypted_content: 'business-value', children: [{ type: 'item_reference', id: 'business-ref' }] };
  const body = freeze({ input: [
    { type: 'custom_tool_call', id: 'ctc_old', call_id: 'ctc_1', name: 'runner', input: 'echo "id"', extra },
    { type: 'custom_tool_call_output', id: 'cto_old', call_id: 'ctc_1', output: [{ type: 'input_text', text: '{"id":"keep"}', extra }] },
    { type: 'vendor_extension', id: 'unknown-owned-id', payload: extra },
  ] });
  const actual = clean(body);
  assert.equal(actual.input[0].extra, extra);
  assert.equal(actual.input[1].output, body.input[1].output);
  assert.equal(actual.input[2], body.input[2]);
  assert.equal(actual.input[0].call_id, 'ctc_1');
  assert.ok(!Object.hasOwn(actual.input[0], 'id'));
});

test('typeless easy messages lose only their transport-owned ID', () => {
  const body = { input: [{ id: 'msg_legacy', role: 'assistant', content: 'hello' }, user()] };
  assert.deepEqual(clean(body).input, [{ role: 'assistant', content: 'hello' }, user()]);
});

test('previous_response_id is never erased on guesses of complete history', () => {
  for (const input of [[user()], [tool(), output()], [{ type: 'reasoning', encrypted_content: 'old' }, user()]]) {
    rejects(freeze({ previous_response_id: 'resp_old', input }), 'AZURE_COMPAT_REMOTE_HISTORY');
  }
  rejects({ input: [user()], conversation: { id: 'conv_old' } }, 'AZURE_COMPAT_REMOTE_HISTORY');
});

test('server item references are not silently dropped or reduced to empty objects', () => {
  rejects({ input: [{ type: 'item_reference', id: 'msg_old' }, user()] }, 'AZURE_COMPAT_REMOTE_HISTORY');
});

test('known items with only IDs/opaque payload cannot be stripped into empty shells', () => {
  for (const item of [{ type: 'message', id: 'msg_old', role: 'assistant' }, { type: 'function_call', id: 'fc_old', call_id: 'call-1' }, { type: 'function_call_output', id: 'fco_old', encrypted_content: 'sole-history' }]) {
    rejects({ input: [item, user()] }, 'AZURE_COMPAT_REMOTE_HISTORY');
  }
});

test('current encrypted agent task stays protected even behind trailers', () => {
  for (const tail of [[], [{ type: 'compaction_trigger' }], [{ type: 'additional_tools' }], [{ type: 'compaction_trigger' }, { type: 'additional_tools' }]]) {
    const body = freeze({ input: [{ type: 'agent_message', content: [{ type: 'input_text', text: 'NEW_TASK\nPayload:' }, { type: 'encrypted_content', encrypted_content: 'only-task' }] }, ...tail] });
    rejects(body, 'AZURE_COMPAT_OPAQUE_HISTORY');
    assert.equal(body.input[0].content[1].encrypted_content, 'only-task');
  }
});

test('encrypted tool-result and message content parts are not falsely restored by placeholders', () => {
  for (const type of ['function_call_output', 'custom_tool_call_output']) {
    rejects({ input: [{ type, call_id: 'call_1', output: [{ type: 'encrypted_content', encrypted_content: 'tool-result' }] }] }, 'AZURE_COMPAT_OPAQUE_HISTORY');
  }
  rejects({ input: [{ role: 'user', content: [{ type: 'encrypted_content', encrypted_content: 'task' }] }] }, 'AZURE_COMPAT_OPAQUE_HISTORY');
});

test('opaque compaction and unknown encrypted types are rejected', () => {
  for (const type of ['compaction', 'context_compaction', 'vendor_opaque']) {
    rejects({ input: [{ type, encrypted_content: 'only-earlier-goal' }, user()] }, 'AZURE_COMPAT_OPAQUE_HISTORY');
  }
});

test('encrypted-only items cannot hide behind empty plaintext placeholders', () => {
  for (const value of ['', '   ', [], [{ type: 'input_text', text: '' }]]) {
    for (const type of ['message', 'function_call_output', 'custom_tool_call_output']) {
      const key = type === 'message' ? 'content' : 'output';
      const item = { type, call_id: 'call_a', [key]: value, encrypted_content: 'only-task-or-result' };
      assert.throws(() => clean({ input: [item, user()] }), AzureHistoryCompatibilityError);
    }
  }
  for (const output of ['', [], [{ type: 'input_text', text: '' }]]) {
    const item = { type: 'function_call_output', id: 'fco_old', call_id: 'call_a', output };
    assert.deepEqual(clean({ input: [item] }).input, [{ type: 'function_call_output', call_id: 'call_a', output }]);
  }
});

test('trailing protocol markers do not disguise reasoning-only input', () => {
  for (const tail of [[{ type: 'additional_tools' }], [{ type: 'compaction_trigger' }], [{ type: 'compaction_trigger' }, { type: 'additional_tools' }]]) {
    rejects({ input: [{ type: 'reasoning', encrypted_content: 'sole-history' }, ...tail] }, 'AZURE_COMPAT_EMPTY_HISTORY');
  }
});

test('reasoning-only input cannot become an empty successful request', () => {
  rejects({ input: [{ type: 'reasoning', id: 'rs_a', summary: [], encrypted_content: 'sole-input' }] }, 'AZURE_COMPAT_EMPTY_HISTORY');
});
