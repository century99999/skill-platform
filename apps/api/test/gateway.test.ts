import { createHmac, createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { afterEach, expect, it } from 'vitest';

const load = createRequire(import.meta.url);
const { signingGateway } = load('../dist/gateway.js') as typeof import('../src/gateway');

const open = new Set<Server>();

async function start(server: Server) {
  open.add(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  await Promise.all(
    [...open].map(async (server) => {
      server.close();
      await once(server, 'close');
    }),
  );
  open.clear();
});

it('signs the original query and bytes and replaces client-supplied forwarding headers', async () => {
  const secret = randomBytes(32).toString('hex');
  const backend = await start(
    createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        const message = [
          req.method,
          req.url,
          req.headers['x-timestamp'],
          req.headers['x-nonce'],
          createHash('sha256').update(body).digest('hex'),
        ].join('\n');
        const expected = createHmac('sha256', Buffer.from(secret, 'hex'))
          .update(message)
          .digest('hex');
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            signatureMatches: expected === req.headers['x-sign'],
            nonce: req.headers['x-nonce'],
            url: req.url,
            body: body.toString(),
            address: req.headers['x-forwarded-for'],
            host: req.headers['x-forwarded-host'],
            protocol: req.headers['x-forwarded-proto'],
            vendorHeader: req.headers['wechatpay-signature'],
          }),
        );
      });
    }),
  );
  const gateway = await start(signingGateway(new URL(backend), secret));
  const target = '/api/v1/config?a=a%2Fb&x=%E4%B8%AD';
  const json = '{"label": "测试", "extra": 1}';
  const headers = {
    'Content-Type': 'application/json',
    'X-Real-IP': '203.0.113.11',
    'X-Forwarded-For': '192.0.2.23',
    'X-Forwarded-Host': 'wrong.example.invalid',
    'X-Forwarded-Proto': 'http',
    'X-Sign': 'supplied',
    'X-Nonce': 'supplied',
    'Wechatpay-Signature': 'provider-owned-fixture',
  };
  const send = () =>
    fetch(gateway + target, { method: 'POST', headers, body: json }).then((response) =>
      response.json(),
    ) as Promise<{ nonce: string }>;
  const first = await send();
  expect(first).toMatchObject({
    signatureMatches: true,
    url: target,
    body: json,
    address: '203.0.113.11',
    protocol: 'https',
    vendorHeader: 'provider-owned-fixture',
  });
  expect(first).not.toHaveProperty('host');
  expect(first.nonce).not.toBe('supplied');
  expect((await send()).nonce).not.toBe(first.nonce);
});

it('keeps metrics private and rejects compression and oversized bodies', async () => {
  const backend = await start(createServer((_, res) => res.writeHead(200).end()));
  const gateway = await start(signingGateway(new URL(backend), randomBytes(32).toString('hex')));
  expect((await fetch(gateway + '/health/ready')).status).toBe(200);
  expect((await fetch(gateway + '/metrics')).status).toBe(404);
  expect(
    (
      await fetch(gateway + '/api/v1/feedback', {
        method: 'POST',
        headers: { 'Content-Encoding': 'gzip' },
        body: 'ignored',
      })
    ).status,
  ).toBe(415);
  expect(
    (
      await fetch(gateway + '/api/v1/feedback', {
        method: 'POST',
        body: new Uint8Array(1024 * 1024 + 1),
      })
    ).status,
  ).toBe(413);
});
