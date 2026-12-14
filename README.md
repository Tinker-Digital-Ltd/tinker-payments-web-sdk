# tinker-payments-web-sdk

Browser SDK for Tinker Payments customer access. It never holds your app secret: it uses your public key and a short-lived customer token.

## Install

```sh
npm install tinker-payments-web-sdk
```

## Setup

Your backend mints the customer token with the server SDK (`POST /v1/merchant/customers/{id}/token`). Pass a callback that fetches it:

```ts
import { TinkerClient } from 'tinker-payments-web-sdk';

const tinker = new TinkerClient({
  publicKey: 'pk_live_...',
  getCustomerToken: async () => (await fetch('/api/tinker-token')).text()
});
```

The token is cached. On a `TOKEN_INVALID` response the SDK calls `getCustomerToken` again and retries the request once.

Keys starting with `pk_test_` use `https://sandbox-api.tinkerpayments.com`, others `https://api.tinkerpayments.com`. Pass `baseUrl` to override (`/v1` is appended if missing).

## Usage

```ts
const info = await tinker.getCustomerInfo();

const entitlement = await tinker.getEntitlement('pro');
const hasPro = await tinker.isEntitled('pro');

const { current_offering_identifier, offerings } = await tinker.getOfferings();

await tinker.setAttributes({ plan_hint: 'annual', old_key: null });
```

`getCustomerInfo` returns 404 `CUSTOMER_NOT_FOUND` for a customer with no purchases, promotions or attributes yet.

`setAttributes` rejects keys starting with `$` with 403 `RESERVED_ATTRIBUTE`; those are set from the server only.

Errors are `errors.ApiError` (with `errorCode`, `status`, `requestId`), `errors.FeatureNotSupportedError` or `errors.NetworkError`, matching the server SDKs. An empty customer token throws `errors.TinkerError` with code `INVALID_TOKEN`.

## Purchases

Purchases are started from your backend with the server SDK's payment initiate, using `productId`, `externalCustomerId` and `presentedOfferingId`.

## Pay with Tinker Pay

Cards, mobile money and bank, through Tinker's own gateways. The SDK never navigates: your app decides when to send the browser to `next_action.url`. Use `isPaid` and `isFinal` on a payment's `status`: `success`, `captured` and `partially_refunded` are paid; `failed`, `expired`, `cancelled`, `blocked`, `refunded` and `reversed` are final and not paid; `pending`, `authorised` (funds held, no access yet) and any status the SDK does not know mean keep waiting.

```ts
import { isPaid } from 'tinker-payments-web-sdk';

const methods = await tinker.getPaymentMethods({ currency: 'USD', country: 'US' }); // wallet methods are left out
const card = methods.find((m) => m.method === 'checkout')!;

const payment = await tinker.pay({
  offering: 'default',
  package: 'monthly',
  method: card,
  details: { email: 'ada@example.com' },
  returnUrl: 'https://app.example.com/return'
});
if (payment.next_action?.type === 'redirect') {
  window.location.assign(payment.next_action.url);
}

// on https://app.example.com/return
const result = await tinker.waitForPayment(await tinker.getPayment(paymentId));
if (isPaid(result.status)) unlock();
```

`method.fields` lists what to collect first and pass as `details` (`email`, `phone`, `name`, `country`). `returnUrl` is required for methods that complete by redirect (`https`, or `http://localhost`). Pass `productId` instead of `offering` and `package` to pay for a product. A plan returns `type: 'subscription'`; read it with `getSubscription(id)`.

Mobile money sends a prompt to the customer's phone:

```ts
const mobileMoney = (await tinker.getPaymentMethods({ currency: 'KES', country: 'KE' })).find((m) => m.method === 'mobile_money')!;
const payment = await tinker.pay({ productId, method: mobileMoney, details: { phone: '254712345678' } });
const result = await tinker.waitForPayment(payment, { timeoutMs: 120000, signal });
```

`waitForPayment` polls every `intervalMs` (2500) until the status is final or `timeoutMs` (120000) passes, then returns the last object (still `pending` or `authorised` on timeout); abort it with `signal`. `pay` keeps one `Idempotency-Key` across its own retries (network error or 202, up to 5 attempts, 1 s apart) and throws `TinkerError` `PAYMENT_IN_PROGRESS` if the payment is still running after that: check it before paying again.

`cancelSubscription(id)` cancels a Tinker-billed subscription at period end and returns the customer info. A subscription bought in the App Store or Google Play answers `STORE_BILLED_SUBSCRIPTION`. Every request sends `X-Tinker-SDK: web/<version>`.

## Hosted paywall

```ts
const url = await tinker.paywallUrl({ returnUrl: 'https://app.example.com/after-purchase', offering: 'default' });
window.location.assign(url);
```

The URL carries `pk`, `return_url` and the optional `offering` (omit it for the current offering) in the query, and the current customer token in the fragment (`#token=…`), which browsers never send to servers or in the `Referer` header; all URL-encoded. Do not log or store the URL. `returnUrl` must be `https`, or `http://localhost`. The customer comes back to `returnUrl` with `package`, `offering`, `product_id` and `billing_period` appended. Pass `paywallBaseUrl` to override the site origin (default `https://tinkerpayments.com`, path `/paywall`).

## Options

- `fetch`: custom fetch implementation, useful for tests.

## License

MIT. See [LICENSE](LICENSE).
