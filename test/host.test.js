import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getGlobalDispatcher } from 'undici';
import { apply, Config, inject } from '../index.js';

function host(t) {
  const disposers = [];
  const events = new Map();
  const ctx = {
    effect: callback => { const dispose = callback(); if (dispose) disposers.push(dispose); },
    on: (name, listener) => { events.set(name, listener); disposers.push(() => events.delete(name)); },
    inject: () => assert.fail('No optional Agent services should be injected'),
    get tools() { assert.fail('No model-callable tools should be registered'); },
    settings: {
      configure: policy => { assert.deepEqual(policy, { auto: false }); return () => {}; },
      mutate: () => assert.fail('The transport does not write provider settings'),
    },
  };
  const previous = getGlobalDispatcher();
  apply(ctx, Config({}));
  t.after(() => {
    for (const dispose of disposers.reverse()) dispose();
    assert.equal(getGlobalDispatcher(), previous);
    assert.equal(events.size, 0);
  });
  return events;
}

test('activation is opt-in and attaches only transport hooks, not tools or prompt hooks', t => {
  assert.deepEqual(Config({}).providers.get(), {});
  assert.throws(() => Config({ providers: { a: 'true' } }));
  assert.deepEqual(inject, ['llm', 'settings']);
  assert.deepEqual([...host(t).keys()], ['llm/stream', 'llm-pi-ai/request-headers']);
});

test('header waterfall always continues without modifying authentication or UA', t => {
  const events = host(t);
  const request = Object.freeze({ provider: 'azure-a', baseURL: 'http://127.0.0.1/v1' });
  const headers = new Headers({ authorization: 'Bearer fixture-only', 'user-agent': 'original' });
  let continued = 0;
  const result = events.get('llm-pi-ai/request-headers')(request, headers, () => { continued++; return headers; });
  assert.equal(result, headers);
  assert.equal(continued, 1);
  assert.equal(headers.get('authorization'), 'Bearer fixture-only');
  assert.equal(headers.get('user-agent'), 'original');
});
