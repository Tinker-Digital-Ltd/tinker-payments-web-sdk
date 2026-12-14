import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { SDK_VERSION, TinkerClient, errors, isFinal, isPaid, type Payment, type PaymentMethod, type PaymentStatus, type TinkerFetch } from '../src';

interface Call {
  method?: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

type Reply = { status: number; body: unknown; headers?: Record<string, string> } | Error;

function setup(responses: Reply[]) {
  const calls: Call[] = [];
  let tokens = 0;
  let next = 0;
  const fetch: TinkerFetch = async (url, init) => {
    calls.push({ method: init?.method, url, headers: init?.headers ?? {}, body: init?.body ? (JSON.parse(init.body) as unknown) : null });
    const response = responses[Math.min(next++, responses.length - 1)];
    if (response instanceof Error) {
      throw response;
    }
    return { status: response.status, text: async () => JSON.stringify(response.body), headers: new Headers(response.headers) };
  };
  const client = new TinkerClient({ publicKey: 'pk_live_abc', fetch, getCustomerToken: async () => `token${++tokens}` });
  return { client, calls };
}

const ok = (data: unknown, status = 200) => ({ status, body: { success: true, data } });
const fail = (status: number, code: string, message: string) => ({ status, body: { success: false, error: { code, message } } });
const API = 'https://api.tinkerpayments.com/v1/';

const checkout: PaymentMethod = { method: 'checkout', name: 'Pay online', fields: [{ name: 'email', required: true }], completes: 'redirect' };
const mobileMoney: PaymentMethod = { method: 'mobile_money', name: 'Mobile money', fields: [{ name: 'phone', required: true }], completes: 'await_customer' };

const redirectPayment: Payment = {
  id: '4ec953c1-887c-5859-9877-a4d023f920e3',
  type: 'payment',
  status: 'pending',
  amount: 25,
  currency: 'USD',
  method: 'checkout',
  product_id: '96c3872f-573d-4864-8dd0-6c676d88c1d7',
  entitlement_ids: ['week'],
  next_action: { type: 'redirect', url: 'https://checkout.example.test/session/2' },
  created_at: '2026-01-15T10:00:00Z'
};
const awaitPayment: Payment = {
  id: '0a0dac4d-4fdb-4bdb-8d44-bcd95cfb61e0',
  type: 'payment',
  status: 'pending',
  amount: 500,
  currency: 'KES',
  method: 'mobile_money',
  product_id: 'fb824766-f270-4b2e-9a10-f6ad965f5cc6',
  entitlement_ids: [],
  next_action: { type: 'await_customer' },
  created_at: '2026-01-15T10:00:00Z'
};
const subscription: Payment = {
  id: '50a26ef2-07f1-474b-8d00-7a5eec861d83',
  type: 'subscription',
  status: 'success',
  amount: 9.99,
  currency: 'USD',
  method: 'checkout',
  product_id: '96c3872f-573d-4864-8dd0-6c676d88c1d7',
  entitlement_ids: ['week'],
  next_action: { type: 'none' },
  created_at: '2026-01-15T10:00:00Z'
};
const inProgress = { operation_id: 'd8dd9f18-a492-4268-9c74-6c0da2cb95fa', execution_status: 'executing', retry_allowed: false };
const { next_action: _omit, ...paidPayment } = { ...redirectPayment, status: 'success' as const };

test('SDK_VERSION matches package.json', () => {
  const { version } = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')) as { version: string };
  assert.equal(SDK_VERSION, version);
});

test('every request sends X-Tinker-SDK', async () => {
  const { client, calls } = setup([ok({})]);
  await client.getCustomerInfo();
  await client.getPayment('p1');
  assert.deepEqual(
    calls.map((call) => call.headers['X-Tinker-SDK']),
    [`web/${SDK_VERSION}`, `web/${SDK_VERSION}`]
  );
});

test('getPaymentMethods filters wallets and sends the query', async () => {
  const methods = [
    checkout,
    { method: 'apple_pay', name: 'Apple Pay', fields: [], completes: 'wallet' },
    { method: 'google_pay', name: 'Google Pay', fields: [], completes: 'wallet' },
    { method: 'bnpl', name: 'Buy now, pay later', fields: [{ name: 'email', required: true }, { name: 'country', required: true }], completes: 'redirect' }
  ];
  const { client, calls } = setup([ok({ methods })]);
  const result = await client.getPaymentMethods({ currency: 'USD', country: 'KE' });
  assert.deepEqual(result.map((m) => m.method), ['checkout', 'bnpl']);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, `${API}client/payment_methods?currency=USD&country=KE`);
  const none = setup([ok({ methods: [mobileMoney] })]);
  assert.deepEqual(await none.client.getPaymentMethods(), [mobileMoney]);
  assert.equal(none.calls[0].url, `${API}client/payment_methods`);
});

test('pay by package sends the body and Idempotency-Key and returns the payment', async () => {
  const { client, calls } = setup([ok(awaitPayment, 201)]);
  const payment = await client.pay({ offering: 'default', package: 'lifetime', method: mobileMoney, details: { phone: '254712345678' } });
  assert.deepEqual(payment, awaitPayment);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, `${API}client/payments`);
  assert.deepEqual(calls[0].body, { offering: 'default', package: 'lifetime', method: 'mobile_money', phone: '254712345678' });
  assert.match(calls[0].headers['Idempotency-Key'], /^[\x21-\x7e]{1,128}$/);
});

test('pay by product id sends return_url and presented_offering_id', async () => {
  const { client, calls } = setup([ok(redirectPayment, 201)]);
  const payment = await client.pay({
    productId: redirectPayment.product_id,
    method: checkout,
    details: { email: 'ada@example.test' },
    returnUrl: 'https://app.example.test/return',
    presentedOfferingId: 'default'
  });
  assert.deepEqual(payment, redirectPayment);
  assert.deepEqual(calls[0].body, {
    product_id: redirectPayment.product_id,
    method: 'checkout',
    email: 'ada@example.test',
    return_url: 'https://app.example.test/return',
    presented_offering_id: 'default'
  });
});

test('pay decodes a subscription', async () => {
  const { client } = setup([ok(subscription, 201)]);
  assert.deepEqual(await client.pay({ productId: subscription.product_id, method: checkout, returnUrl: 'https://app.example.test/r' }), subscription);
});

test('returnUrl is required for redirect methods only', async () => {
  const { client, calls } = setup([ok(awaitPayment, 201)]);
  await assert.rejects(client.pay({ productId: 'p', method: checkout }), errors.InvalidPayloadError);
  assert.equal(calls.length, 0);
  await client.pay({ productId: 'p', method: mobileMoney, details: { phone: '254712345678' } });
  assert.equal(calls.length, 1);
});

test('a new Idempotency-Key per pay call', async () => {
  const { client, calls } = setup([ok(awaitPayment, 201)]);
  await client.pay({ productId: 'p', method: mobileMoney });
  await client.pay({ productId: 'p', method: mobileMoney });
  assert.notEqual(calls[0].headers['Idempotency-Key'], calls[1].headers['Idempotency-Key']);
});

test('pay reuses its key across a network error and a 202', async () => {
  const { client, calls } = setup([new Error('offline'), ok(inProgress, 202), ok(awaitPayment, 200)]);
  assert.deepEqual(await client.pay({ productId: 'p', method: mobileMoney }), awaitPayment);
  assert.equal(calls.length, 3);
  assert.equal(new Set(calls.map((call) => call.headers['Idempotency-Key'])).size, 1);
});

test('pay stops after 5 attempts', async () => {
  const running = setup([ok(inProgress, 202)]);
  await assert.rejects(running.client.pay({ productId: 'p', method: mobileMoney }), { code: 'PAYMENT_IN_PROGRESS' });
  assert.equal(running.calls.length, 5);
  const offline = setup([new Error('offline')]);
  await assert.rejects(offline.client.pay({ productId: 'p', method: mobileMoney }), errors.NetworkError);
  assert.equal(offline.calls.length, 5);
});

test('pay does not retry API errors and maps USE_STORE_BILLING', async () => {
  const { client, calls } = setup([fail(409, 'USE_STORE_BILLING', 'Digital products in a native app are bought with the App Store or Google Play')]);
  await assert.rejects(client.pay({ productId: 'p', method: mobileMoney }), (error: errors.ApiError) => {
    assert.equal(error.errorCode, 'USE_STORE_BILLING');
    assert.match(error.message, /Use the store purchase/);
    return true;
  });
  assert.equal(calls.length, 1);
});

test('getPayment and getSubscription read their routes', async () => {
  const { client, calls } = setup([ok(paidPayment), ok(subscription)]);
  assert.deepEqual(await client.getPayment(redirectPayment.id), paidPayment);
  assert.deepEqual(await client.getSubscription(subscription.id), subscription);
  assert.equal(calls[0].url, `${API}client/payments/${redirectPayment.id}`);
  assert.equal(calls[1].url, `${API}client/subscriptions/${subscription.id}`);
});

test('cancelSubscription posts and maps STORE_BILLED_SUBSCRIPTION', async () => {
  const info = { external_customer_id: 'user_1', app_account_token: '6f1c1c3e-0f4b-4d8a-9a3e-2b7f6c0d9a11' };
  const cancelled = setup([ok(info)]);
  assert.deepEqual(await cancelled.client.cancelSubscription('s1'), info);
  assert.equal(cancelled.calls[0].method, 'POST');
  assert.equal(cancelled.calls[0].url, `${API}client/subscriptions/s1/cancel`);
  const store = setup([fail(409, 'STORE_BILLED_SUBSCRIPTION', 'billed by the store')]);
  await assert.rejects(store.client.cancelSubscription('s1'), (error: errors.ApiError) => error.errorCode === 'STORE_BILLED_SUBSCRIPTION' && /subscription management/.test(error.message));
});

test('new methods refresh the token once on TOKEN_INVALID', async () => {
  const { client, calls } = setup([fail(401, 'TOKEN_INVALID', 'expired'), ok(awaitPayment, 201)]);
  await client.pay({ productId: 'p', method: mobileMoney });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].headers.Authorization, 'Bearer token2');
  assert.equal(calls[1].headers['Idempotency-Key'], calls[0].headers['Idempotency-Key']);
});

test('isPaid and isFinal', () => {
  for (const status of ['success', 'captured', 'partially_refunded'] as const) {
    assert.ok(isPaid(status) && isFinal(status));
  }
  for (const status of ['failed', 'expired', 'cancelled', 'blocked', 'refunded', 'reversed'] as const) {
    assert.ok(!isPaid(status) && isFinal(status));
  }
  for (const status of ['pending', 'authorised', 'paused'] as const) {
    assert.ok(!isPaid(status as PaymentStatus) && !isFinal(status as PaymentStatus));
  }
});

test('waitForPayment keeps polling through authorised and an unknown status, then returns it on timeout', async () => {
  const { client, calls } = setup([ok({ ...awaitPayment, status: 'authorised' }), ok({ ...awaitPayment, status: 'on_hold' }), ok(paidPayment)]);
  assert.equal((await client.waitForPayment({ ...awaitPayment, status: 'authorised' }, { intervalMs: 5 })).status, 'success');
  assert.equal(calls.length, 3);
  const stuck = setup([ok({ ...awaitPayment, status: 'authorised' })]);
  assert.equal((await stuck.client.waitForPayment(awaitPayment, { timeoutMs: 60, intervalMs: 20 })).status, 'authorised');
});

test('waitForPayment polls until paid', async () => {
  const { client, calls } = setup([ok(awaitPayment), ok(paidPayment)]);
  const result = await client.waitForPayment(awaitPayment, { intervalMs: 5 });
  assert.equal(result.status, 'success');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, `${API}client/payments/${awaitPayment.id}`);
});

test('waitForPayment returns a failed payment and an already final one without polling', async () => {
  const { client, calls } = setup([ok({ ...awaitPayment, status: 'failed' })]);
  assert.equal((await client.waitForPayment(awaitPayment, { intervalMs: 5 })).status, 'failed');
  assert.equal((await client.waitForPayment(subscription)).status, 'success');
  assert.equal(calls.length, 1);
});

test('waitForPayment returns the last object on timeout', async () => {
  const { client, calls } = setup([ok(awaitPayment)]);
  const result = await client.waitForPayment(awaitPayment, { timeoutMs: 60, intervalMs: 20 });
  assert.equal(result.status, 'pending');
  assert.ok(calls.length >= 1 && calls.length <= 4);
});

test('waitForPayment keeps polling through network errors, 429 and 5xx, honouring Retry-After', async () => {
  const limited = { ...fail(429, 'RATE_LIMITED', 'Slow down'), headers: { 'Retry-After': '0.05' } };
  const { client, calls } = setup([new Error('offline'), fail(503, 'UNAVAILABLE', 'Down'), limited, ok(paidPayment)]);
  const started = Date.now();
  const result = await client.waitForPayment(awaitPayment, { intervalMs: 5 });
  assert.equal(result.status, 'success');
  assert.equal(calls.length, 4);
  assert.ok(Date.now() - started >= 50);
});

test('waitForPayment still throws on other API errors', async () => {
  const { client } = setup([fail(404, 'NOT_FOUND', 'No such payment')]);
  await assert.rejects(client.waitForPayment(awaitPayment, { intervalMs: 5 }), { status: 404 });
});

test('waitForPayment uses the subscription route for subscriptions', async () => {
  const { client, calls } = setup([ok({ ...subscription, status: 'expired' })]);
  const result = await client.waitForPayment({ ...subscription, status: 'pending' }, { intervalMs: 5 });
  assert.equal(result.status, 'expired');
  assert.equal(calls[0].url, `${API}client/subscriptions/${subscription.id}`);
});

test('waitForPayment can be aborted', async () => {
  const { client, calls } = setup([ok(awaitPayment)]);
  const controller = new AbortController();
  const waiting = client.waitForPayment(awaitPayment, { intervalMs: 10000, signal: controller.signal });
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  assert.equal(calls.length, 0);
  await assert.rejects(client.waitForPayment(awaitPayment, { signal: controller.signal }), { name: 'AbortError' });
});

test('pay retries INITIATION_UNAVAILABLE with the same key', async () => {
  const { client, calls } = setup([fail(503, 'INITIATION_UNAVAILABLE', 'try again'), ok(awaitPayment, 201)]);
  assert.deepEqual(await client.pay({ productId: 'p', method: mobileMoney }), awaitPayment);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers['Idempotency-Key'], calls[1].headers['Idempotency-Key']);
});

test('waitForPayment honours an HTTP-date Retry-After', async () => {
  const limited = { ...fail(429, 'RATE_LIMIT_EXCEEDED', 'Slow down'), headers: { 'Retry-After': new Date(Date.now() + 2000).toUTCString() } };
  const { client } = setup([limited, ok(paidPayment)]);
  const started = Date.now();
  await client.waitForPayment(awaitPayment, { intervalMs: 5 });
  assert.ok(Date.now() - started >= 900);
});

test('pay waits for the Retry-After of a 202 before sending the same key again', async () => {
  const running = { ...ok(inProgress, 202), headers: { 'Retry-After': '2' } };
  const { client, calls } = setup([running, ok(awaitPayment, 200)]);
  const started = Date.now();
  await client.pay({ productId: 'p', method: mobileMoney });
  assert.ok(Date.now() - started >= 1900);
  assert.equal(calls[0].headers['Idempotency-Key'], calls[1].headers['Idempotency-Key']);
});

test('waitForPayment aborts an in-flight poll promptly and passes the signal to fetch', async () => {
  const seen: (AbortSignal | undefined)[] = [];
  const fetch: TinkerFetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      seen.push(init?.signal);
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    });
  const client = new TinkerClient({ publicKey: 'pk_live_abc', fetch, getCustomerToken: async () => 't' });
  const controller = new AbortController();
  const waiting = client.waitForPayment(awaitPayment, { intervalMs: 5, signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 50));
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  assert.equal(seen[0], controller.signal);
});

test('parallel TOKEN_INVALID answers fetch one new token', async () => {
  const { client, calls } = setup([fail(401, 'TOKEN_INVALID', 'expired'), ok(awaitPayment)]);
  let tokenCalls = 0;
  const parallel = new TinkerClient({
    publicKey: 'pk_live_abc',
    fetch: async (url, init) => {
      calls.push({ url, headers: init?.headers ?? {}, body: null });
      const stale = init?.headers?.Authorization === 'Bearer token1';
      return { status: stale ? 401 : 200, text: async () => JSON.stringify(stale ? fail(401, 'TOKEN_INVALID', 'x').body : ok({}).body), headers: new Headers() };
    },
    getCustomerToken: async () => `token${++tokenCalls}`
  });
  void client;
  await Promise.all([1, 2, 3, 4, 5].map(() => parallel.getCustomerInfo()));
  assert.equal(tokenCalls, 2);
});
