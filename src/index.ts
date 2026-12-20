/**
 * Official Node.js client for the BudgiePay API.
 *
 *   import { BudgiePay } from "budgiepay";
 *   const budgie = new BudgiePay({ apiKey: process.env.BUDGIEPAY_API_KEY! });
 *
 * Amounts sent to and returned by the API are base units as decimal strings
 * ("12500000" is 12.5 USDT on TRON). Use `toBaseUnits` / `fromBaseUnits`, or
 * `createPaymentForAmount`, which looks up the asset for you.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const DEFAULT_API_BASE = "https://api.budgiepay.online";
export const DEFAULT_APP_BASE = "https://budgiepay.online";

export type PaymentStatus =
  | "awaiting_payment"
  | "confirming"
  | "paid"
  | "overpaid"
  | "underpaid"
  | "expired"
  | "canceled";

export interface Asset {
  id: string;
  network: string;
  contract_address: string;
  symbol: string;
  name: string;
  decimals: number;
  status: string;
  network_tier: string;
}

export interface PaymentIntent {
  id: string;
  merchant_id: string;
  network: string;
  asset_id: string;
  symbol: string;
  decimals: number;
  address: string;
  amount: string;
  amount_received: string;
  amount_pending: string;
  status: PaymentStatus;
  description: string | null;
  reference: string | null;
  expires_at: string;
  created_at: string;
  completed_at: string | null;
  checkout_token: string;
  /** false for a demo payment, made with a demo key (bk_test_): no real money. */
  livemode: boolean;
  [key: string]: unknown;
}

export interface PaymentTransfer {
  tx_hash: string;
  amount: string;
  status: "pending" | "final" | "orphaned";
  [key: string]: unknown;
}

export interface PaymentIntentDetail extends PaymentIntent {
  transfers: PaymentTransfer[];
  history: unknown[];
}

export interface PaymentLink {
  id: string;
  asset_id: string;
  network: string;
  symbol: string;
  decimals: number;
  amount: string;
  description: string | null;
  token: string;
  status: string;
  expires_in_minutes: number;
  intents_created: number;
  intents_paid: number;
  created_at: string;
  livemode: boolean;
  [key: string]: unknown;
}

export interface Balance {
  asset_id: string;
  network: string;
  symbol: string;
  decimals: number;
  available: string;
  incoming: string;
  withdrawing: string;
}

export interface Withdrawal {
  id: string;
  network: string;
  symbol: string;
  decimals: number;
  to_address: string;
  amount: string;
  status: string;
  [key: string]: unknown;
}

export interface CreatePaymentParams {
  asset_id: string;
  /** Base units as a decimal string. */
  amount: string;
  description?: string;
  /** Your order id; unique per business. */
  reference?: string;
  /** 15 to 10080; default 60. */
  expires_in_minutes?: number;
}

/** How a demo payment ends: paid exactly, paid 10% too much, or run out. */
export type SimulatedOutcome = "paid" | "overpaid" | "expired";

export interface RequestOptions {
  /** Repeat-safe creation: the same key and body return the original. */
  idempotencyKey?: string;
}

export interface WebhookEvent<T = PaymentIntent> {
  id: string;
  type: string;
  created_at: string;
  merchant_id: string;
  data: T;
}

export class BudgiePayError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "BudgiePayError";
  }
}

export interface BudgiePayOptions {
  apiKey: string;
  /** Defaults to https://api.budgiepay.online */
  apiBase?: string;
  /** Where payment pages live. Defaults to https://budgiepay.online */
  appBase?: string;
  fetch?: typeof fetch;
  /** Milliseconds; default 30000. */
  timeout?: number;
}

export class BudgiePay {
  private readonly apiKey: string;
  private readonly apiBase: string;
  private readonly appBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeout: number;

  constructor(options: BudgiePayOptions) {
    if (!options?.apiKey) throw new Error("BudgiePay: apiKey is required");
    this.apiKey = options.apiKey;
    this.apiBase = (options.apiBase ?? DEFAULT_API_BASE).replace(/\/+$/, "");
    this.appBase = (options.appBase ?? DEFAULT_APP_BASE).replace(/\/+$/, "");
    this.fetchImpl = options.fetch ?? fetch;
    this.timeout = options.timeout ?? 30_000;
  }

  private async request<T>(method: string, path: string, body?: unknown, opts: RequestOptions & { auth?: boolean } = {}): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "budgiepay-node/0.3.1" };
    if (opts.auth !== false) headers.Authorization = `Bearer ${this.apiKey}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
    const res = await this.fetchImpl(`${this.apiBase}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeout),
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : undefined;
    if (!res.ok) {
      const err = json?.error ?? {};
      throw new BudgiePayError(err.message ?? `HTTP ${res.status}`, res.status, err.code ?? "http_error", err.details);
    }
    return json as T;
  }

  // Assets -----------------------------------------------------------------

  /** Every asset on the platform (public). Filter on status === "enabled". */
  listAssets(): Promise<Asset[]> {
    return this.request("GET", "/api/v1/supported-assets", undefined, { auth: false });
  }

  /** The enabled asset for a symbol and network, for example ("USDT", "tron"). */
  async findAsset(symbol: string, network: string): Promise<Asset> {
    const assets = await this.listAssets();
    const asset = assets.find(
      (a) => a.status === "enabled" && a.symbol.toUpperCase() === symbol.toUpperCase() && a.network === network.toLowerCase(),
    );
    if (!asset) throw new BudgiePayError(`${symbol} on ${network} is not an enabled asset`, 404, "asset_not_found");
    return asset;
  }

  // Payments ---------------------------------------------------------------

  createPayment(params: CreatePaymentParams, opts: RequestOptions = {}): Promise<PaymentIntent> {
    return this.request("POST", "/api/v1/payment-intents", params, opts);
  }

  /** Create a payment from a human amount such as "25.50" and a symbol and network. */
  async createPaymentForAmount(
    params: { amount: string; symbol: string; network: string } & Omit<CreatePaymentParams, "asset_id" | "amount">,
    opts: RequestOptions = {},
  ): Promise<PaymentIntent> {
    const asset = await this.findAsset(params.symbol, params.network);
    const { amount, symbol: _s, network: _n, ...rest } = params;
    return this.createPayment({ ...rest, asset_id: asset.id, amount: toBaseUnits(amount, asset.decimals) }, opts);
  }

  getPayment(id: string): Promise<PaymentIntentDetail> {
    return this.request("GET", `/api/v1/payment-intents/${encodeURIComponent(id)}`);
  }

  listPayments(query: { status?: PaymentStatus; before?: string; limit?: number } = {}): Promise<PaymentIntent[]> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined) qs.set(k, String(v));
    const s = qs.toString();
    return this.request("GET", `/api/v1/payment-intents${s ? `?${s}` : ""}`);
  }

  cancelPayment(id: string): Promise<PaymentIntent> {
    return this.request("POST", `/api/v1/payment-intents/${encodeURIComponent(id)}/cancel`);
  }

  /**
   * Demo keys only: finish an open demo payment as if the customer had paid
   * (or let it run out). Webhooks are sent exactly as for a real payment.
   * A live key gets a 409.
   */
  simulatePayment(id: string, outcome: SimulatedOutcome): Promise<PaymentIntent> {
    return this.request("POST", `/api/v1/payment-intents/${encodeURIComponent(id)}/simulate`, { outcome });
  }

  /** Whether this client uses a demo key (bk_test_): payments move no real money. */
  get isDemo(): boolean {
    return this.apiKey.startsWith("bk_test_");
  }

  /** The hosted payment page for a payment: send your customer here. */
  checkoutUrl(payment: Pick<PaymentIntent, "checkout_token">): string {
    return `${this.appBase}/pay/${payment.checkout_token}`;
  }

  // Payment links ----------------------------------------------------------

  createPaymentLink(params: Omit<CreatePaymentParams, "reference">): Promise<PaymentLink> {
    return this.request("POST", "/api/v1/payment-links", params);
  }

  listPaymentLinks(): Promise<PaymentLink[]> {
    return this.request("GET", "/api/v1/payment-links");
  }

  paymentLinkUrl(link: Pick<PaymentLink, "token">): string {
    return `${this.appBase}/l/${link.token}`;
  }

  // Balances, withdrawals, webhooks ---------------------------------------

  listBalances(): Promise<Balance[]> {
    return this.request("GET", "/api/v1/balances");
  }

  listWithdrawals(): Promise<Withdrawal[]> {
    return this.request("GET", "/api/v1/withdrawals");
  }

  getWithdrawal(id: string): Promise<Withdrawal> {
    return this.request("GET", `/api/v1/withdrawals/${encodeURIComponent(id)}`);
  }

  /** Send a webhook.test event to every active endpoint. */
  sendTestWebhook(): Promise<{ event_id: string; deliveries: number }> {
    return this.request("POST", "/api/v1/webhooks/test");
  }
}

// ---------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------

/** "25.5" with 6 decimals → "25500000". Throws on too many decimals. */
export function toBaseUnits(amount: string, decimals: number): string {
  const s = String(amount).trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`Invalid amount: ${amount}`);
  const [whole, frac = ""] = s.split(".");
  if (frac.length > decimals) throw new Error(`Amount has more than ${decimals} decimals: ${amount}`);
  const units = (whole + frac.padEnd(decimals, "0")).replace(/^0+(?=\d)/, "");
  return units;
}

/** "25500000" with 6 decimals → "25.5". */
export function fromBaseUnits(units: string, decimals: number): string {
  const s = String(units).replace(/^0+(?=\d)/, "");
  if (!/^\d+$/.test(s)) throw new Error(`Invalid base units: ${units}`);
  if (decimals === 0) return s;
  const padded = s.padStart(decimals + 1, "0");
  const whole = padded.slice(0, -decimals);
  const frac = padded.slice(-decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

/** Only paid and overpaid are final. Confirming is not. */
export function isFinal(payment: Pick<PaymentIntent, "status">): boolean {
  return payment.status === "paid" || payment.status === "overpaid";
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

export class WebhookSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookSignatureError";
  }
}

/**
 * Verify a webhook and return the parsed event. Pass the raw request body
 * exactly as received (not re-serialised JSON) and the Budgie-Signature header.
 *
 * `secret` may be a list: while you rotate a signing secret, pass
 * `[newSecret, oldSecret]` and remove the old one when the rotation is done.
 * Every `v1` signature in the header is checked, and one match is enough.
 */
export function verifyWebhook<T = PaymentIntent>(
  rawBody: string | Buffer,
  signatureHeader: string | null | undefined,
  secret: string | readonly string[],
  { toleranceSeconds = 300, now = Math.floor(Date.now() / 1000) }: { toleranceSeconds?: number; now?: number } = {},
): WebhookEvent<T> {
  if (!signatureHeader) throw new WebhookSignatureError("Missing Budgie-Signature header");
  const secrets = (typeof secret === "string" ? [secret] : [...secret]).filter((s) => s !== "");
  if (secrets.length === 0) throw new WebhookSignatureError("No webhook secret configured");
  let t = NaN;
  const signatures: string[] = [];
  for (const part of signatureHeader.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const key = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (key === "t") t = Number(value);
    else if (key === "v1" && value) signatures.push(value.toLowerCase());
  }
  if (!Number.isInteger(t) || signatures.length === 0) throw new WebhookSignatureError("Malformed Budgie-Signature header");
  if (Math.abs(now - t) > toleranceSeconds) throw new WebhookSignatureError("Webhook timestamp outside the tolerance");
  const body = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
  const matches = secrets.some((key) => {
    const expected = Buffer.from(createHmac("sha256", key).update(`${t}.${body}`).digest("hex"), "hex");
    return signatures.some((v1) => {
      const given = Buffer.from(v1, "hex");
      return given.length === expected.length && timingSafeEqual(given, expected);
    });
  });
  if (!matches) throw new WebhookSignatureError("Webhook signature does not match");
  return JSON.parse(body) as WebhookEvent<T>;
}
