export type JsonObject = Record<string, unknown>;

export interface TinkerHttpResponse {
  status: number;
  text(): Promise<string>;
  headers?: { get(name: string): string | null };
}

export interface TinkerFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export type TinkerFetch = (url: string, init?: TinkerFetchInit) => Promise<TinkerHttpResponse>;

export interface TinkerClientOptions {
  publicKey: string;
  getCustomerToken: () => Promise<string>;
  baseUrl?: string | null;
  paywallBaseUrl?: string | null;
  fetch?: TinkerFetch;
}

export interface PaywallUrlOptions {
  returnUrl: string;
  offering?: string;
}

export interface ApiEnvelope {
  success?: boolean;
  data?: unknown;
  error?: { message?: unknown; code?: unknown } | null;
  message?: unknown;
  meta?: unknown;
}

export interface EntitlementStatus {
  identifier: string;
  is_active: boolean;
  will_renew: boolean;
  period_type: 'NORMAL' | 'TRIAL' | 'INTRO' | 'PROMOTIONAL';
  store: 'APP_STORE' | 'PLAY_STORE' | (string & {}) | null;
  product_identifier: string | null;
  latest_purchase_date: string | null;
  original_purchase_date: string | null;
  expiration_date: string | null;
  grace_period_expiration_date: string | null;
  unsubscribe_detected_at: string | null;
  billing_issue_detected_at: string | null;
  is_sandbox: boolean;
}

export interface CustomerInfo {
  external_customer_id: string;
  aliases: string[];
  first_seen: string;
  management_url: string | null;
  entitlements: {
    active: Record<string, EntitlementStatus>;
    all: Record<string, EntitlementStatus>;
  };
  active_subscriptions: string[];
  all_purchased_product_identifiers: string[];
  latest_expiration_date: string | null;
  non_subscription_transactions: {
    id: string;
    product_identifier: string;
    purchase_date: string;
    store: string | null;
    is_sandbox: boolean;
  }[];
  attributes: JsonObject;
  app_account_token: string;
}

export interface Product {
  id: string;
  type: 'subscription' | 'one_time';
  name: string;
  price: number;
  currency: string;
  access_period: string | null;
  billing_prices?: Record<string, number>;
  product_type?: 'consumable' | 'non_consumable';
  store_product_ids: { APP_STORE?: string; PLAY_STORE?: string };
  digital: boolean;
  is_active: boolean;
  created_at: string;
}

export interface CustomerOfferings {
  current_offering_identifier: string | null;
  offerings: {
    identifier: string;
    display_name: string;
    metadata: JsonObject | null;
    packages: { identifier: string; billing_period: string | null; price: number; currency: string; product: Product }[];
  }[];
  experiment: { id: string; variant: 'control' | 'treatment' } | null;
}

export interface PaymentMethod {
  method: string;
  name: string;
  fields: { name: string; required: boolean }[];
  completes: 'redirect' | 'await_customer' | 'wallet';
}

export interface PaymentMethodsOptions {
  currency?: string;
  country?: string;
}

export type PaymentStatus =
  | 'pending'
  | 'success'
  | 'captured'
  | 'authorised'
  | 'failed'
  | 'expired'
  | 'cancelled'
  | 'blocked'
  | 'refunded'
  | 'partially_refunded'
  | 'reversed';

export type NextAction =
  | { type: 'redirect'; url: string }
  | { type: 'await_customer' }
  | { type: 'wallet'; client_secret: string; publishable_key: string; country?: string; merchant_name?: string; return_url?: string }
  | { type: 'none' };

export interface Payment {
  id: string;
  type: 'payment' | 'subscription';
  status: PaymentStatus;
  amount: number;
  currency: string;
  method: string;
  product_id: string;
  entitlement_ids: string[];
  next_action?: NextAction;
  created_at: string;
}

export interface PaymentDetails {
  phone?: string;
  email?: string;
  name?: string;
  country?: string;
}

export type PayOptions = {
  method: PaymentMethod;
  details?: PaymentDetails;
  returnUrl?: string;
  presentedOfferingId?: string;
} & ({ productId: string } | { offering: string; package: string });

export interface WaitForPaymentOptions {
  timeoutMs?: number;
  intervalMs?: number;
  signal?: AbortSignal;
}

const UNPAID_FINAL: PaymentStatus[] = ['failed', 'expired', 'cancelled', 'blocked', 'refunded', 'partially_refunded', 'reversed'];

export function isPaid(status: PaymentStatus): boolean {
  return status === 'success' || status === 'captured' || status === 'authorised';
}

export function isFinal(status: PaymentStatus): boolean {
  return isPaid(status) || UNPAID_FINAL.includes(status);
}

export type CustomerAttributes = Record<string, string | null>;

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function toJsonObject(value: unknown): JsonObject {
  return isJsonObject(value) ? value : {};
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
