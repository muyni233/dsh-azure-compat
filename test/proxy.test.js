import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';
import { getGlobalDispatcher, setGlobalDispatcher, ProxyAgent } from 'undici';
import { createTransport } from '../transport.js';

for (const proxyTunnel of [false, true]) test(`preserves existing proxy policy, tunnel=${proxyTunnel}`, { timeout: 10000 }, async () => {
  const seen = [];
  const sockets = new Set();
  const receiver = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    seen.push({ body: JSON.parse(Buffer.concat(chunks).toString()), headers: req.headers });
    res.end('fixture');
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  let forwards = 0;
  const proxy = createServer((req, res) => {
    forwards++;
    const upstream = request({ hostname: '127.0.0.1', port: receiver.address().port, method: req.method, path: new URL(req.url).pathname, headers: req.headers }, response => { res.writeHead(response.statusCode, response.headers); response.pipe(res); });
    upstream.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });
  proxy.on('connect', (_req, socket, head) => {
    forwards++;
    const upstream = connect(receiver.address().port, '127.0.0.1');
    for (const stream of [socket, upstream]) {
      sockets.add(stream);
      stream.on('close', () => sockets.delete(stream));
      stream.on('error', () => { socket.destroy(); upstream.destroy(); });
    }
    upstream.on('connect', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const original = getGlobalDispatcher();
  const proxyDispatcher = new ProxyAgent({ uri: `http://127.0.0.1:${proxy.address().port}`, proxyTunnel });
  setGlobalDispatcher(proxyDispatcher);
  const transport = createTransport(() => ({ providers: { fixture: true } }));
  const dispose = transport.install();
  const baseURL = 'http://fixture.invalid/v1';
  const body = { input: [{ type: 'message', id: 'msg_old', role: 'user', content: 'local fixture' }] };
  const send = () => fetch(`${baseURL}/responses`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer fixture-only' }, body: JSON.stringify(body), signal: AbortSignal.timeout(3000) });
  try {
    for await (const _ of transport.stream({ provider: 'fixture' }, async function* () {
      transport.prepare({ provider: 'fixture', baseURL });
      yield await (await send()).text();
    })) {}
    assert.ok(!Object.hasOwn(seen[0].body.input[0], 'id'));
    assert.equal(seen[0].headers.authorization, 'Bearer fixture-only');
    dispose();
    assert.equal(getGlobalDispatcher(), proxyDispatcher);
    await (await send()).text();
    assert.deepEqual(seen[1].body, body);
    assert.ok(forwards > 0, 'deliberately unresolvable destination is reached only through the proxy');
  } finally {
    dispose();
    setGlobalDispatcher(original);
    await proxyDispatcher.close();
    for (const socket of sockets) socket.destroy();
    receiver.closeAllConnections();
    proxy.closeAllConnections();
    await Promise.all([receiver, proxy].map(server => new Promise(resolve => server.close(resolve))));
  }
});
