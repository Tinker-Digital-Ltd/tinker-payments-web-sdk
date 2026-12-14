import { ApiError, InvalidPayloadError, NetworkError, TinkerError, apiError } from './errors';
import { resolveBaseUrl, resolvePaywallUrl } from './config';
import { SDK_VERSION } from './version';
import {
  errorMessage,
  isFinal,
  isJsonObject,
  type ApiEnvelope,
  type CustomerAttributes,
  type CustomerInfo,
  type CustomerOfferings,
  type PayOptions,
  type Payment,
  type PaymentMethod,
  type PaymentMethodsOptions,
  type EntitlementStatus,
  type PaywallUrlOptions,
  type TinkerClientOptions,
  type TinkerFetch,
  type WaitForPaymentOptions
} from './types';

interface RequestOptions {
  signal?: AbortSignal;
  onHeaders?: (headers: { get(name: string): string | null }) => void;
}

const PAY_ATTEMPTS = 5;
const MAX_RETRY_AFTER_MS = 30000;
const PAY_RETRY_MS = 1000;

const delay = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(signal.reason);
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

const retryAfterMillis = (value: string | null): number => (value && Number.isFinite(Number(value)) ? Number(value) * 1000 : value ? Date.parse(value) - Date.now() : NaN);

const newIdempotencyKey = (): string => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

export default class TinkerClient {
  private readonly publicKey: string;
  private readonly baseUrl: string;
  private readonly paywallUrlBase: string;
  private readonly getCustomerToken: () => Promise<string>;
  private readonly fetchImpl: TinkerFetch;
  private token: string | null = null;
  private pending: Promise<string> | null = null;

  constructor(options: TinkerClientOptions) {
    if (!options.publicKey.startsWith('pk_')) {
      throw new TinkerError('publicKey must start with pk_', 'INVALID_PUBLIC_KEY');
    }
    this.publicKey = options.publicKey;
    this.baseUrl = resolveBaseUrl(options.publicKey, options.baseUrl);
    this.paywallUrlBase = resolvePaywallUrl(options.paywallBaseUrl);
    this.getCustomerToken = options.getCustomerToken;
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
  }

  getCustomerInfo(): Promise<CustomerInfo> {
    return this.request<CustomerInfo>('GET', 'client/customer');
  }

  getEntitlement(identifier: string): Promise<EntitlementStatus> {
    return this.request<EntitlementStatus>('GET', `client/entitlements/${encodeURIComponent(identifier)}`);
  }

  async isEntitled(identifier: string): Promise<boolean> {
    return (await this.getEntitlement(identifier)).is_active;
  }

  getOfferings(): Promise<CustomerOfferings> {
    return this.request<CustomerOfferings>('GET', 'client/offerings');
  }

  setAttributes(attributes: CustomerAttributes): Promise<CustomerInfo> {
    return this.request<CustomerInfo>('POST', 'client/attributes', { attributes });
  }

  async getPaymentMethods({ currency, country }: PaymentMethodsOptions = {}): Promise<PaymentMethod[]> {
    const query = new URLSearchParams();
    if (currency) {
      query.set('currency', currency);
    }
    if (country) {
      query.set('country', country);
    }
    const suffix = query.toString() ? `?${query}` : '';
    const { methods } = await this.request<{ methods: PaymentMethod[] }>('GET', `client/payment_methods${suffix}`);
    return methods.filter((method) => method.completes !== 'wallet');
  }

  async pay(options: PayOptions): Promise<Payment> {
    const { method, details, returnUrl, presentedOfferingId } = options;
    if (method.completes === 'redirect' && !returnUrl) {
      throw new InvalidPayloadError(`returnUrl is required to pay with ${method.method}`);
    }
    const body = {
      ...('productId' in options ? { product_id: options.productId } : { offering: options.offering, package: options.package }),
      method: method.method,
      ...details,
      return_url: returnUrl,
      presented_offering_id: presentedOfferingId
    };
    const headers = { 'Idempotency-Key': newIdempotencyKey() };
    for (let attempt = 1; ; attempt++) {
      let payment: Payment | undefined;
      let retryAfter: string | null = null;
      try {
        const result = await this.request<Payment>('POST', 'client/payments', body, headers, { onHeaders: (h) => (retryAfter = h.get('Retry-After')) });
        payment = result.type ? result : undefined;
      } catch (error) {
        const retryable = error instanceof NetworkError || (error instanceof ApiError && error.errorCode === 'INITIATION_UNAVAILABLE');
        if (!retryable || attempt === PAY_ATTEMPTS) {
          throw error;
        }
      }
      if (payment) {
        return payment;
      }
      if (attempt === PAY_ATTEMPTS) {
        throw new TinkerError('The payment is still being processed; check its status before trying again', 'PAYMENT_IN_PROGRESS');
      }
      const hinted = retryAfterMillis(retryAfter);
      await delay(hinted >= 0 ? Math.min(hinted, MAX_RETRY_AFTER_MS) : PAY_RETRY_MS);
    }
  }

  getPayment(id: string): Promise<Payment> {
    return this.request<Payment>('GET', `client/payments/${encodeURIComponent(id)}`);
  }

  getSubscription(id: string): Promise<Payment> {
    return this.request<Payment>('GET', `client/subscriptions/${encodeURIComponent(id)}`);
  }

  async waitForPayment(payment: Payment, { timeoutMs = 120000, intervalMs = 2500, signal }: WaitForPaymentOptions = {}): Promise<Payment> {
    const deadline = Date.now() + timeoutMs;
    let latest = payment;
    let wait = intervalMs;
    while (!isFinal(latest.status) && Date.now() < deadline) {
      await delay(Math.min(wait, deadline - Date.now()), signal);
      wait = intervalMs;
      try {
        latest = await this.request<Payment>('GET', `client/${payment.type === 'subscription' ? 'subscriptions' : 'payments'}/${encodeURIComponent(payment.id)}`, undefined, undefined, { signal });
      } catch (error) {
        if (signal?.aborted) {
          throw signal.reason;
        }
        const transient = error instanceof NetworkError || (error instanceof ApiError && (error.status === 429 || (error.status ?? 0) >= 500));
        if (!transient) {
          throw error;
        }
        const retryAfterMs = error instanceof ApiError ? retryAfterMillis(error.retryAfter) : NaN;
        if (retryAfterMs > 0) {
          wait = Math.max(intervalMs, retryAfterMs);
        }
      }
    }
    return latest;
  }

  cancelSubscription(id: string): Promise<CustomerInfo> {
    return this.request<CustomerInfo>('POST', `client/subscriptions/${encodeURIComponent(id)}/cancel`);
  }

  async paywallUrl({ returnUrl, offering }: PaywallUrlOptions): Promise<string> {
    const url = new URL(this.paywallUrlBase);
    url.searchParams.set('pk', this.publicKey);
    url.searchParams.set('return_url', returnUrl);
    if (offering) {
      url.searchParams.set('offering', offering);
    }
    url.hash = `token=${encodeURIComponent(await this.currentToken())}`;
    return url.toString();
  }

  private async currentToken(): Promise<string> {
    if (this.token) {
      return this.token;
    }
    try {
      this.pending ??= this.getCustomerToken()
        .then((token) => {
          if (!token) {
            throw new TinkerError('Customer token must not be empty', 'INVALID_TOKEN');
          }
          return (this.token = token);
        })
        .finally(() => {
          this.pending = null;
        });
      return await this.pending;
    } catch (error) {
      if (error instanceof TinkerError) {
        throw error;
      }
      throw new NetworkError(`Failed to communicate with Tinker API: ${errorMessage(error)}`, error);
    }
  }

  private async request<T>(method: string, path: string, data?: unknown, extraHeaders?: Record<string, string>, options: RequestOptions = {}): Promise<T> {
    const token = await this.currentToken();
    try {
      return await this.send<T>(method, path, data, token, extraHeaders, options);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401 || error.errorCode !== 'TOKEN_INVALID') {
        throw error;
      }
      if (this.token === token) {
        this.token = null;
      }
      return await this.send<T>(method, path, data, await this.currentToken(), extraHeaders, options);
    }
  }

  private async send<T>(method: string, path: string, data: unknown, token: string, extraHeaders: Record<string, string> | undefined, options: RequestOptions): Promise<T> {
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          'X-Public-Key': this.publicKey,
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Tinker-SDK': `web/${SDK_VERSION}`,
          ...extraHeaders
        },
        body: data === undefined ? undefined : JSON.stringify(data),
        signal: options.signal
      });
      if (response.headers) {
        options.onHeaders?.(response.headers);
      }
      const text = await response.text();
      let result: unknown;
      try {
        result = text ? (JSON.parse(text) as unknown) : {};
      } catch (error) {
        if (response.status >= 400) {
          throw apiError('Unknown error', response.status, undefined, response.headers);
        }
        throw error;
      }

      if (response.status >= 400) {
        throw apiError(this.extractErrorMessage(result), response.status, result, response.headers);
      }

      if (isJsonObject(result) && Object.prototype.hasOwnProperty.call(result, 'success')) {
        const envelope = result as ApiEnvelope;
        if (envelope.success === false) {
          throw apiError(this.extractErrorMessage(result), response.status, result, response.headers);
        }
        return envelope.data as T;
      }

      return result as T;
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }
      throw new NetworkError(`Failed to communicate with Tinker API: ${errorMessage(error)}`, error);
    }
  }

  private extractErrorMessage(result: unknown): string {
    if (isJsonObject(result)) {
      if (isJsonObject(result.error)) {
        return String(result.error.message || result.error.code || 'Unknown error');
      }
      if (result.message) {
        return String(result.message);
      }
    }
    return 'Unknown error';
  }
}
