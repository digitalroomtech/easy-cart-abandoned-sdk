/**
 * Helpers de servidor para que el backend de la plataforma confirme compras y errores de pago, y registre
 * los eventos del carrito (pasos del checkout, boletos, email…) sin depender del navegador.
 * Usa Web Crypto: funciona en Node 18+, Next.js (Node y Edge), Deno, Bun y Cloudflare Workers.
 *
 *   import { createEasyCartServer } from '@digitalroom.tech/easycart-sdk/server';
 *   const easycart = createEasyCartServer({
 *     publicKey: process.env.EASYCART_PUBLIC_KEY!,
 *     secret: process.env.EASYCART_SECRET!,
 *   });
 *   await easycart.purchase({ cart_id, order_id, total_amount: 700, currency: 'MXN', email });
 *
 * El secreto nunca debe llegar al navegador.
 */

import { resolveEndpoint } from './endpoint';

export { DEFAULT_ENDPOINT } from './endpoint';

export interface ServerConfig {
  /** Opcional: otro backend de EasyCart (pruebas locales). Por defecto, https://ecb.digitalroom.tech. */
  endpoint?: string;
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
  /** Eventos del lote que el backend no aceptó (solo en los eventos del carrito). */
  rejected?: Array<{ index: number; issues: unknown }>;
}

export interface ServerEventContext {
  utm?: { source?: string; medium?: string; campaign?: string };
  device_type?: 'desktop' | 'mobile' | 'tablet' | 'other';
  user_agent?: string;
}

/** Campos comunes de un evento del carrito enviado desde el servidor. */
export interface ServerEventBase {
  /** El mismo id de carrito que usa la plataforma (y el navegador, si también lo reporta). */
  cart_id: string;
  user_id?: string;
  session_id?: string;
  /** Por defecto 'web'. */
  channel?: 'web' | 'app';
  /** Por defecto, ahora. */
  occurred_at?: string | Date;
  /** Por defecto uno nuevo; pásalo fijo para que un reintento no se cuente dos veces. */
  event_id?: string;
  context?: ServerEventContext;
}

export interface ItemInput {
  sku: string;
  name?: string;
  ticket_type?: string;
  /** YYYY-MM-DD */
  event_date?: string;
  /** HH:mm */
  event_time?: string;
  quantity: number;
  unit_price: number;
}

/**
 * Paso del checkout. 'customer_data' y 'payment' son los pasos base; cualquier otra llave es un paso propio
 * del cliente (Dashboard → Configuración → Pasos del checkout).
 */
export type CheckoutStepKey = 'customer_data' | 'payment' | (string & {});

/** Evento del carrito ya armado, tal como lo recibe el backend (para track()). */
export type ServerEvent = ServerEventBase & { type: string } & Record<string, unknown>;

const STEP_KEY = /^[a-z0-9_-]{1,40}$/;

/** Tipo de dispositivo a partir del user-agent de la petición. */
export function deviceTypeFromUserAgent(ua: string | null | undefined): ServerEventContext['device_type'] {
  if (!ua) return undefined;
  if (/iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(ua)) return 'tablet';
  if (/Mobi|iPhone|Android/i.test(ua)) return 'mobile';
  return 'desktop';
}

function newEventId(): string {
  return `srv_${crypto.randomUUID().replace(/-/g, '')}`;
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
  if (!config.publicKey || !config.secret) {
    throw new Error('createEasyCartServer: publicKey y secret son obligatorios');
  }
  const endpoint = resolveEndpoint(config.endpoint);
  const doFetch = config.fetch ?? fetch;

  /** Manda eventos del carrito firmados; completa event_id, occurred_at y channel si faltan. */
  function track(events: ServerEvent[]): Promise<SendResult> {
    if (!events.length) return Promise.resolve({ accepted: 0, duplicates: 0, rejected: [] });
    return send('/v1/webhooks/events', {
      events: events.map(({ event_id, occurred_at, channel, context, ...rest }) => ({
        ...rest,
        event_id: event_id ?? newEventId(),
        occurred_at: iso(occurred_at),
        channel: channel ?? 'web',
        ...(context
          ? { context: { ...context, ...(context.user_agent ? { user_agent: context.user_agent.slice(0, 512) } : {}) } }
          : {}),
      })),
    });
  }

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
    track,

    /** Registra el carrito con el id que usa la plataforma. */
    cartCreated({ currency, ...base }: ServerEventBase & { currency?: string }): Promise<SendResult> {
      return track([{ ...base, type: 'cart_created', ...(currency ? { currency: currency.toUpperCase() } : {}) }]);
    },

    itemAdded({ item, ...base }: ServerEventBase & { item: ItemInput }): Promise<SendResult> {
      return track([{ ...base, type: 'item_added', item }]);
    },

    /** Sin quantity se quita el ítem completo. */
    itemRemoved({ sku, quantity, ...base }: ServerEventBase & { sku: string; quantity?: number }): Promise<SendResult> {
      return track([{ ...base, type: 'item_removed', sku, ...(quantity ? { quantity } : {}) }]);
    },

    /** Paso del checkout: los mismos que checkoutStep() del navegador. */
    checkoutStep({ step, ...base }: ServerEventBase & { step: CheckoutStepKey }): Promise<SendResult> {
      if (step === 'customer_data') return track([{ ...base, type: 'checkout_started' }]);
      if (step === 'payment') return track([{ ...base, type: 'customer_data_submitted' }]);
      if (!STEP_KEY.test(step)) {
        return Promise.reject(new Error(`checkoutStep: llave inválida "${step}" (minúsculas, números, - y _; máx. 40)`));
      }
      return track([{ ...base, type: 'checkout_step', step }]);
    },

    /** Email del comprador; consent es su permiso para recibir los correos de recuperación. */
    identify({ email, consent, ...base }: ServerEventBase & { email: string; consent?: boolean }): Promise<SendResult> {
      return track([{ ...base, type: 'email_captured', email, consent_marketing: consent ?? false }]);
    },

    paymentStarted(base: ServerEventBase): Promise<SendResult> {
      return track([{ ...base, type: 'payment_started' }]);
    },

    /** Pago rechazado visto desde el checkout (sin firma de la pasarela: para eso está paymentError). */
    paymentFailed({
      gateway,
      error_code,
      error_message,
      ...base
    }: ServerEventBase & { gateway?: string; error_code?: string; error_message?: string }): Promise<SendResult> {
      return track([
        {
          ...base,
          type: 'payment_failed',
          ...(gateway ? { gateway } : {}),
          ...(error_code ? { error_code } : {}),
          ...(error_message ? { error_message } : {}),
        },
      ]);
    },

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

export type EasyCartServer = ReturnType<typeof createEasyCartServer>;
