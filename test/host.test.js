import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getGlobalDispatcher } from 'undici';
import { apply, Config, SETTINGS_NAMESPACE } from '../index.js';

function host(t, namespace = SETTINGS_NAMESPACE) {
  const state = { providers: {} };
  const disposers = [];
  const events = new Map();
  const writes = [];
  let tool;
  let rejection;
  let available = true;
  const ctx = {
    fiber: { entry: { options: { id: namespace } } },
    effect: callback => { const dispose = callback(); if (dispose) disposers.push(dispose); },
    on: (name, listener) => { events.set(name, listener); disposers.push(() => events.delete(name)); },
    inject: (_names, callback) => callback(ctx),
    settings: {
      configure: policy => { assert.deepEqual(policy, { auto: false }); return () => {}; },
      describe: options => { assert.equal(options.redactSecrets, true); return available ? [{ ns: namespace, revision: 19 }] : []; },
      mutate: async (ns, ops, revision) => {
        if (rejection) throw rejection;
        writes.push({ ns, ops, revision });
        for (const op of ops) state.providers[op.path[1]] = op.value;
      },
    },
    llm: {
      listConfigurableProviders: () => [
        { provider: 'azure-a', settingsNs: 'llm-pi-ai' },
        { provider: 'relay', settingsNs: 'llm-pi-ai' },
        { provider: 'dormant', settingsNs: 'llm-pi-ai' },
        { provider: 'direct', settingsNs: 'llm-deepseek' },
      ],
      listProviders: () => [{ id: 'azure-a' }, { id: 'relay' }, { id: 'direct' }],
    },
    tools: { register: definition => { tool = definition; return () => { tool = undefined; }; } },
  };
  const previous = getGlobalDispatcher();
  apply(ctx, { providers: { get: () => state.providers } });
  t.after(() => {
    for (const dispose of disposers.reverse()) dispose();
    assert.equal(getGlobalDispatcher(), previous);
    assert.equal(events.size, 0);
    assert.equal(tool, undefined);
  });
  return { state, writes, events, tool, reject: error => { rejection = error; }, unavailable: () => { available = false; } };
}

test('new installation is opt-in with no provider writes', t => {
  assert.deepEqual(Config({}).providers.get(), {});
  assert.throws(() => Config({ providers: { a: 'true' } }));
  const h = host(t);
  assert.deepEqual(h.state.providers, {});
  assert.deepEqual(h.writes, []);
  assert.equal(h.tool.name, 'azure_history_compat');
});

test('tool lists active routes and writes one provider through the shared CAS operation', async t => {
  const h = host(t);
  assert.deepEqual((await h.tool.execute({})).providers, [{ provider: 'azure-a', enabled: false }, { provider: 'relay', enabled: false }]);
  assert.deepEqual((await h.tool.execute({ provider: 'azure-a', enabled: true })).providers, [{ provider: 'azure-a', enabled: true }]);
  assert.deepEqual(h.writes[0], { ns: SETTINGS_NAMESPACE, ops: [{ op: 'set', path: ['providers', 'azure-a'], value: true }], revision: 19 });
  await h.tool.execute({ provider: 'relay', enabled: true });
  await h.tool.execute({ provider: 'azure-a', enabled: false });
  assert.deepEqual(h.state.providers, { 'azure-a': false, relay: true });
  assert.deepEqual((await h.tool.execute({ provider: 'dormant' })).providers, [{ provider: 'dormant', enabled: false }]);
});

test('explicit entry identity is used for persistence', async t => {
  const h = host(t, 'fixture-entry-alias');
  await h.tool.execute({ provider: 'azure-a', enabled: true });
  assert.equal(h.writes[0].ns, 'fixture-entry-alias');
});

test('invalid routes/arguments and rejected writes never report success', async t => {
  const h = host(t);
  await assert.rejects(h.tool.execute({ enabled: true }), /provider and boolean enabled/);
  await assert.rejects(h.tool.execute({ provider: 'azure-a', enabled: 'true' }), /boolean enabled/);
  await assert.rejects(h.tool.execute({ provider: 'direct', enabled: true }), /Unknown pi-ai/);
  await assert.rejects(h.tool.execute({ provider: 'not-a-provider' }), /Unknown pi-ai/);
  const conflict = new Error('settings/conflict');
  h.reject(conflict);
  await assert.rejects(h.tool.execute({ provider: 'azure-a', enabled: true }), error => error === conflict);
  assert.deepEqual(h.state.providers, {});
  assert.deepEqual(h.writes, []);
});

test('unavailable settings produce an explicit error', async t => {
  const h = host(t);
  h.unavailable();
  await assert.rejects(h.tool.execute({ provider: 'azure-a', enabled: true }), /unavailable/);
  assert.deepEqual(h.writes, []);
});

test('header waterfall always continues without modifying authentication or UA', t => {
  const h = host(t);
  const request = Object.freeze({ provider: 'azure-a', baseURL: 'http://127.0.0.1/v1' });
  const headers = new Headers({ authorization: 'Bearer fixture-only', 'user-agent': 'original' });
  let continued = 0;
  const result = h.events.get('llm-pi-ai/request-headers')(request, headers, () => { continued++; return headers; });
  assert.equal(result, headers);
  assert.equal(continued, 1);
  assert.equal(headers.get('authorization'), 'Bearer fixture-only');
  assert.equal(headers.get('user-agent'), 'original');
});
