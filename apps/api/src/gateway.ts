import { randomBytes } from 'node:crypto';
import { createServer, request, type IncomingMessage, type OutgoingHttpHeaders } from 'node:http';
import { isIP } from 'node:net';
import { pipeline } from 'node:stream';
import { signRequest } from './common/request-signature';

const limit = 1024 * 1024;
const forwarded = [
  'accept',
  'accept-language',
  'access-control-request-headers',
  'access-control-request-method',
  'authorization',
  'content-type',
  'idempotency-key',
  'origin',
  'user-agent',
  'x-device-id',
  'x-device-risk-token',
  'wechatpay-nonce',
  'wechatpay-serial',
  'wechatpay-signature',
  'wechatpay-timestamp',
];
const hopByHop = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  let overflow = false;
  for await (const part of req) {
    const chunk = part as Buffer;
    size += chunk.length;
    if (size > limit) overflow = true;
    else chunks.push(chunk);
  }
  return overflow ? undefined : Buffer.concat(chunks, size);
}

export function signingGateway(upstream: URL, secret: string) {
  if (
    !/^[a-f0-9]{64}$/i.test(secret) ||
    upstream.protocol !== 'http:' ||
    upstream.pathname !== '/' ||
    upstream.search ||
    upstream.hash ||
    upstream.username ||
    upstream.password
  )
    throw new Error('Invalid signing gateway configuration');

  return createServer({ requestTimeout: 30000, headersTimeout: 10000 }, (client, response) => {
    void (async () => {
      const target = client.url ?? '';
      const method = client.method ?? '';
      const pathname = target.split('?', 1)[0];
      const health = ['/health/live', '/health/ready'].includes(pathname);
      if (!pathname.startsWith('/api/v1/') && !health) {
        response.writeHead(404).end();
        client.resume();
        return;
      }
      if (!/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method)) {
        response.writeHead(405).end();
        client.resume();
        return;
      }
      if (client.headers['content-encoding'] && client.headers['content-encoding'] !== 'identity') {
        response.writeHead(415).end();
        client.resume();
        return;
      }
      if (Number(client.headers['content-length']) > limit) {
        response.writeHead(413, { Connection: 'close' }).end();
        client.resume();
        return;
      }
      const body = await readBody(client);
      if (!body) {
        response.writeHead(413).end();
        return;
      }

      const headers: OutgoingHttpHeaders = {};
      for (const name of forwarded) {
        const value = client.headers[name];
        if (typeof value === 'string') headers[name] = value;
      }
      const ip = client.headers['x-real-ip'];
      if (typeof ip === 'string' && isIP(ip)) headers['x-forwarded-for'] = ip;
      headers['x-forwarded-proto'] = 'https';
      // A zero-length JSON request must retain its content length for Express.
      if (body.length || client.headers['content-length']) headers['content-length'] = body.length;
      if (!health) {
        const timestamp = String(Math.floor(Date.now() / 1000));
        const nonce = randomBytes(24).toString('base64url');
        headers['x-timestamp'] = timestamp;
        headers['x-nonce'] = nonce;
        headers['x-sign'] = signRequest(secret, method, target, timestamp, nonce, body).toString(
          'hex',
        );
      }
      const call = request(
        {
          hostname: upstream.hostname,
          port: upstream.port,
          path: target,
          method,
          headers,
          timeout: 45000,
        },
        (result) => {
          const excluded = new Set(hopByHop);
          const connection = result.headers.connection;
          if (connection)
            for (const token of connection.split(',')) excluded.add(token.trim().toLowerCase());
          response.writeHead(
            result.statusCode ?? 502,
            Object.fromEntries(
              Object.entries(result.headers).filter(([name]) => !excluded.has(name)),
            ),
          );
          pipeline(result, response, () => undefined);
        },
      );
      call.on('timeout', () => call.destroy());
      call.on('error', () => {
        if (!response.headersSent) response.writeHead(502).end();
        else response.destroy();
      });
      response.on('close', () => {
        if (!response.writableFinished) call.destroy();
      });
      call.end(body);
    })().catch(() => {
      if (!response.headersSent) response.writeHead(502).end();
      else response.destroy();
    });
  });
}

if (require.main === module) {
  try {
    const gateway = signingGateway(
      new URL(process.env.API_UPSTREAM ?? 'http://api:3000'),
      process.env.REQUEST_SIGNING_SECRET ?? '',
    );
    gateway.listen(Number(process.env.GATEWAY_PORT ?? 3001), '0.0.0.0');
    for (const signal of ['SIGTERM', 'SIGINT'] as const)
      process.once(signal, () => gateway.close());
  } catch {
    process.stderr.write(
      'Signing gateway rejected API_UPSTREAM or REQUEST_SIGNING_SECRET configuration\n',
    );
    process.exitCode = 1;
  }
}
