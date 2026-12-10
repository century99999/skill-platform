/* global __ENV, open */

import { check, sleep } from 'k6';
import crypto from 'k6/crypto';
import encoding from 'k6/encoding';
import exec from 'k6/execution';
import http from 'k6/http';
import { Rate, Trend } from 'k6/metrics';

const base = (__ENV.BASE_URL || 'http://127.0.0.1:3405').replace(/\/$/, '');
if (!/^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/.test(base) && !__ENV.STAGING_BASE_URL) {
  throw new Error('Set STAGING_BASE_URL to the exact authorized HTTPS staging destination.');
}
if (__ENV.STAGING_BASE_URL && (base !== __ENV.STAGING_BASE_URL || !base.startsWith('https://'))) {
  throw new Error('Staging runs require an explicitly matching HTTPS base URL.');
}
const origin = `${base}/api/v1`;
const profile = __ENV.SCENARIO || 'read';
const fixtures = __ENV.FIXTURES_FILE ? JSON.parse(open(__ENV.FIXTURES_FILE)) : {};
const reads = new Trend('api_reads', true);
const checkout = new Trend('order_checkout', true);
const failures = new Rate('operation_failed');

const cases = {
  read: ['readPaths', { api_reads: ['p(95)<300'] }],
  order: ['orderPayment', { order_checkout: ['p(95)<800'] }],
  callback: ['callbackBurst', {}],
  demand: ['demandRace', {}],
};
const selection = cases[profile];
if (!selection) throw new Error('SCENARIO must be read, order, callback or demand.');
const [execName, budgets] = selection;
export const options = {
  scenarios: {
    [profile]: {
      executor: 'per-vu-iterations',
      exec: execName,
      vus: Number(__ENV.VUS || 500),
      iterations: Number(__ENV.ITERATIONS || 1),
      maxDuration: '5m',
    },
  },
  thresholds: { operation_failed: ['rate<0.001'], ...budgets },
  summaryTrendStats: ['count', 'avg', 'p(95)', 'max'],
};

const allowConflicts = http.expectedStatuses(200, 409);
const nonce = () =>
  `${__ENV.RUN_ID || 'k6'}-${profile}-${exec.vu.idInTest}-${exec.scenario.iterationInTest}`;
function account() {
  if (!fixtures.buyers?.length) throw new Error('Supply test-only buyers in FIXTURES_FILE.');
  return fixtures.buyers[(exec.vu.idInTest - 1) % fixtures.buyers.length];
}
function get(route, name) {
  return http.get(`${origin}/${route}`, { tags: { name } });
}
function post(route, body, name, token, idempotencyKey) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  return http.post(`${origin}/${route}`, JSON.stringify(body), { tags: { name }, headers });
}
function ok(response, expected, name, metric) {
  metric?.add(response.timings.duration, { route: name });
  const success = check(response, { [name]: (result) => result.status === expected });
  failures.add(!success, { route: name });
  return success;
}

export function readPaths() {
  if (!fixtures.skillId) throw new Error('Supply skillId in FIXTURES_FILE.');
  ok(get('home/feed?city_code=310100', 'home'), 200, 'home', reads);
  ok(
    get('nearby/skills?lat=31.23&lng=121.47&radius_km=10&city_code=310100', 'nearby'),
    200,
    'nearby',
    reads,
  );
  ok(get(`skills/${fixtures.skillId}`, 'skill'), 200, 'skill', reads);
  sleep(Number(__ENV.PAUSE || 0));
}

function placeOrder() {
  const buyer = account();
  const placed = post(
    'orders',
    {
      skill_id: fixtures.skillId,
      quantity: 1,
      service_mode: 'online',
      service_start_at: new Date(Date.now() + 7200000).toISOString(),
    },
    'create order',
    buyer,
    `place-${nonce()}`,
  );
  if (!ok(placed, 201, 'create order', checkout)) return undefined;
  const id = placed.json('data.id');
  const payment = post(
    `orders/${id}/pay`,
    { channel: 'wechat' },
    'initiate mock payment',
    buyer,
    `pay-${nonce()}`,
  );
  if (!ok(payment, 200, 'initiate mock payment')) return undefined;
  const info = payment.json('data');
  if (info.pay_params?.mock !== 'true') throw new Error('The target returned a non-mock payment.');
  return info;
}

function notify(payment) {
  const body = JSON.stringify({
    payment_no: payment.payment_no,
    trade_no: `k6-${payment.payment_no}`,
  });
  return [
    'POST',
    `${origin}/payments/notify/wechat`,
    body,
    {
      tags: { name: 'mock payment callback' },
      headers: {
        'Content-Type': 'application/json',
        'X-Payment-Signature': crypto.hmac(
          'sha256',
          encoding.b64decode(fixtures.webhookKey),
          body,
          'hex',
        ),
      },
    },
  ];
}
function paymentCallbacks(size) {
  if (__ENV.ALLOW_FIXTURE_MODE !== 'mock' || !fixtures.webhookKey) {
    throw new Error(
      'Synthetic payments require ALLOW_FIXTURE_MODE=mock and a mock-only webhook key.',
    );
  }
  const order = placeOrder();
  if (!order) return;
  const responses = http.batch(Array.from({ length: size }, () => notify(order)));
  for (const response of responses) ok(response, 200, 'mock payment callback');
}
export function orderPayment() {
  paymentCallbacks(1);
}
export function callbackBurst() {
  paymentCallbacks(Number(__ENV.CALLBACKS || 10));
}

export function demandRace() {
  const buyer = account();
  if (!fixtures.experts || fixtures.experts.length !== 2)
    throw new Error('Supply two expert test tokens.');
  const published = post(
    'demands',
    {
      category_id: fixtures.categoryId,
      theme: `压测需求 ${nonce()}`,
      service_mode: 'online',
      meeting_time: new Date(Date.now() + 7200000).toISOString(),
      budget: 1000,
      channel: 'balance',
      city_code: '310100',
    },
    'publish demand',
    buyer,
    `demand-${nonce()}`,
  );
  if (!ok(published, 201, 'publish demand')) return;
  const demand = published.json('data.id');
  const applications = fixtures.experts.map((token) =>
    post(`demands/${demand}/applications`, { quote: 1000 }, 'apply for demand', token),
  );
  const accepted = applications.map((response) => ok(response, 201, 'apply for demand'));
  if (!accepted.every(Boolean)) return;
  const choices = http.batch(
    applications.map((application) => [
      'POST',
      `${origin}/demands/${demand}/choose`,
      JSON.stringify({ application_id: application.json('data.id') }),
      {
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer}` },
        tags: { name: 'choose expert' },
        responseCallback: allowConflicts,
      },
    ]),
  );
  const success = check(choices, {
    'only one selection succeeds': (results) =>
      results.filter((response) => response.status === 200).length === 1 &&
      results.filter((response) => response.status === 409).length === 1,
  });
  failures.add(!success, { route: 'choose expert' });
}
