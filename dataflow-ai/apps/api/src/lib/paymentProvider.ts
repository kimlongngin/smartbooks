import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export interface CheckoutSessionRequest {
  companyId: string;
  invoiceId: string;
  planCode: string;
  billingCycle: 'MONTHLY' | 'ANNUAL';
  amountCents: number;
  currency: string;
  idempotencyKey: string;
}

export interface CheckoutSessionResult {
  provider: string;
  externalPaymentId: string;
  checkoutUrl: string;
  status: 'PENDING_PAYMENT';
}

export interface WebhookVerificationResult {
  valid: boolean;
  eventId: string;
  eventType: 'payment.succeeded' | 'payment.failed' | 'subscription.canceled' | string;
  invoiceId?: string;
  externalPaymentId?: string;
  errorMessage?: string;
  raw: Record<string, unknown>;
}

export interface PaymentProvider {
  readonly name: string;
  createCheckout(req: CheckoutSessionRequest): Promise<CheckoutSessionResult>;
  verifyWebhook(rawBody: string, signatureHeader: string | undefined): WebhookVerificationResult;
  signWebhookPayload(rawBody: string): string;
}

/**
 * Modular HMAC-SHA256 payment provider adapter.
 * Swap or register Stripe / ABA PayWay / Wing adapters here without changing subscription business logic.
 */
export class SandboxHmacPaymentProvider implements PaymentProvider {
  readonly name = 'sandbox_hmac';
  private readonly secret: string;

  constructor(secret = process.env.PAYMENT_WEBHOOK_SECRET ?? 'nexora-dev-webhook-secret-change-in-prod') {
    this.secret = secret;
  }

  async createCheckout(req: CheckoutSessionRequest): Promise<CheckoutSessionResult> {
    const externalPaymentId = `pay_${randomUUID().replace(/-/g, '').slice(0, 18)}`;
    return {
      provider: this.name,
      externalPaymentId,
      checkoutUrl: `/app/billing?invoice=${encodeURIComponent(req.invoiceId)}&payment=${encodeURIComponent(externalPaymentId)}`,
      status: 'PENDING_PAYMENT',
    };
  }

  signWebhookPayload(rawBody: string): string {
    return createHmac('sha256', this.secret).update(rawBody).digest('hex');
  }

  verifyWebhook(rawBody: string, signatureHeader: string | undefined): WebhookVerificationResult {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return { valid: false, eventId: '', eventType: 'invalid_json', raw: {} };
    }

    const expected = this.signWebhookPayload(rawBody);
    const provided = (signatureHeader ?? '').replace(/^sha256=/i, '').trim();
    let valid = false;
    if (provided.length === expected.length && provided.length > 0) {
      try {
        valid = timingSafeEqual(Buffer.from(provided, 'hex'), Buffer.from(expected, 'hex'));
      } catch {
        valid = false;
      }
    }

    return {
      valid,
      eventId: String(parsed.eventId ?? parsed.id ?? ''),
      eventType: String(parsed.eventType ?? parsed.type ?? ''),
      invoiceId: parsed.invoiceId ? String(parsed.invoiceId) : undefined,
      externalPaymentId: parsed.externalPaymentId ? String(parsed.externalPaymentId) : undefined,
      errorMessage: parsed.errorMessage ? String(parsed.errorMessage) : undefined,
      raw: parsed,
    };
  }
}

const providers = new Map<string, PaymentProvider>();
const defaultProvider = new SandboxHmacPaymentProvider();
providers.set(defaultProvider.name, defaultProvider);

export function registerPaymentProvider(provider: PaymentProvider) {
  providers.set(provider.name, provider);
}

export function getPaymentProvider(name?: string): PaymentProvider {
  if (name && providers.has(name)) return providers.get(name)!;
  return defaultProvider;
}
