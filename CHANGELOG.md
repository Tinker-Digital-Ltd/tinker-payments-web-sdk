# Changelog

## 0.2.0

- Tinker Pay: `getPaymentMethods`, `pay`, `getPayment`, `getSubscription`, `waitForPayment`, `cancelSubscription`, `isPaid`, `isFinal`.
- Sends `X-Tinker-SDK: web/<version>` on every request.
- Types: `INTRO` period type, `app_account_token`, product `digital`, `store_product_ids` and `product_type`, `APP_STORE` / `PLAY_STORE` entitlement stores.
- `USE_STORE_BILLING` and `STORE_BILLED_SUBSCRIPTION` errors say what to do.

## Unreleased

- `paywallUrl` carries the customer token in the URL fragment (`#token=`), not the query.
- Requires the next backend release.
- An empty customer token throws `INVALID_TOKEN` instead of a network error.
