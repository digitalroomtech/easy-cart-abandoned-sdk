/**
 * Helpers de servidor para que el backend de la plataforma confirme compras y errores de pago.
 * Usa Web Crypto: funciona en Node 18+, Next.js (Node y Edge), Deno, Bun y Cloudflare Workers.
 *
 *   import { createEasyCartServer } from '@digitalroom.tech/easycart-sdk/server';
 *   const easycart = createEasyCartServer({
 *     endpoint: process.env.EASYCART_ENDPOINT!,
 *     publicKey: process.env.EASYCART_PUBLIC_KEY!,
 *     secret: process.env.EASYCART_SECRET!,
 *   });
 *   await easycart.purchase({ cart_id, order_id, total_amount: 700, currency: 'MXN', email });
 *
 * El secreto nunca debe llegar al navegador.
 */

export interface ServerConfig {
  endpoint: string;
  publicKey: string;
  secret: string;
  /** fetch alternativo (pruebas o entornos sin fetch global). */
  fetch?: typeof fetch;
}

export interface PurchaseInput {
  cart_id: string;
  order_id: string;
  total_amount: number;
  /** ISO 4217, p. ej. MXN */
  currency: string;
  email?: string;
  user_id?: string;
  channel?: 'web' | 'app';
  /** Por defecto, ahora. */
  occurred_at?: string | Date;
  /** Por defecto se deriva de order_id, así un reintento no duplica la compra. */
  event_id?: string;
}

export interface PaymentErrorInput {
  cart_id: string;
  gateway: string;
  error_code?: string;
  error_message?: string;
  occurred_at?: string | Date;
  event_id?: string;
}

export interface SendResult {
  accepted: number;
  duplicates: number;
}

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Firma `v1=<hex>` = HMAC-SHA256(secreto, `${timestamp}.${cuerpo}`). */
export async function signWebhook(secret: string, timestamp: number, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `v1=${toHex(await crypto.subtle.sign('HMAC', key, enc.encode(`${timestamp}.${body}`)))}`;
}

/** Ids válidos para la ingesta: [A-Za-z0-9_-]{8,64}. */
export function toEventId(prefix: string, value: string): string {
  return `${prefix}_${value.replace(/[^A-Za-z0-9_-]/g, '_')}`.padEnd(8, '0').slice(0, 64);
}

const iso = (d?: string | Date) => (d instanceof Date ? d.toISOString() : d ?? new Date().toISOString());

export function createEasyCartServer(config: ServerConfig) {
  if (!config.endpoint || !config.publicKey || !config.secret) {
    throw new Error('createEasyCartServer: endpoint, publicKey y secret son obligatorios');
  }
  const endpoint = config.endpoint.replace(/\/+$/, '');
  const doFetch = config.fetch ?? fetch;

  async function send(path: string, payload: object): Promise<SendResult> {
    const body = JSON.stringify(payload);
    const timestamp = Math.floor(Date.now() / 1000);
    const res = await doFetch(`${endpoint}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-eca-key': config.publicKey,
        'x-eca-timestamp': String(timestamp),
        'x-eca-signature': await signWebhook(config.secret, timestamp, body),
      },
      body,
    });
    if (!res.ok) throw new Error(`EasyCart respondió ${res.status}: ${await res.text().catch(() => '')}`);
    return (await res.json()) as SendResult;
  }

  return {
    purchase(input: PurchaseInput): Promise<SendResult> {
      const { event_id, occurred_at, ...rest } = input;
      return send('/v1/webhooks/purchase', {
        ...rest,
        currency: input.currency.toUpperCase(),
        occurred_at: iso(occurred_at),
        event_id: event_id ?? toEventId('purchase', input.order_id),
      });
    },
    paymentError(input: PaymentErrorInput): Promise<SendResult> {
      const { event_id, occurred_at, ...rest } = input;
      return send('/v1/webhooks/payment-error', {
        ...rest,
        occurred_at: iso(occurred_at),
        event_id: event_id ?? toEventId('payerr', `${input.cart_id}_${Date.now()}`),
      });
    },
  };
}
