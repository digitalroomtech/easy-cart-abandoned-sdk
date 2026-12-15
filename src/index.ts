/**
 * EasyCart SDK: reporta la actividad del carrito a eca-backend.
 *
 *   EasyCart.init({ key: 'pk_…' });
 *   EasyCart.cartCreated('cart-123', { currency: 'MXN' });
 *   EasyCart.itemAdded({ sku: 'GA-01', ticket_type: 'General', event_date: '2026-12-31', quantity: 2, unit_price: 350 });
 *   EasyCart.checkoutStep('customer_data');
 *   EasyCart.identify({ email: 'ana@mail.com', consent: true });
 *   EasyCart.checkoutStep('payment');
 *   EasyCart.paymentStarted();
 *   EasyCart.paymentFailed({ gateway: 'stripe', error_code: 'card_declined' });
 *   EasyCart.reset(); // después de la compra (la compra la confirma el backend por webhook)
 */

import { resolveEndpoint } from './endpoint';

export { DEFAULT_ENDPOINT } from './endpoint';

export interface InitOptions {
  /** Llave pública del tenant (pk_…). */
  key: string;
  /** Opcional: otro backend de EasyCart (pruebas locales). Por defecto, https://ecb.digitalroom.tech. */
  endpoint?: string;
  channel?: 'web' | 'app';
  /** Cada cuánto se envía la cola (ms). */
  flushIntervalMs?: number;
  /** Cada cuánto se reporta que el checkout sigue abierto (ms). */
  heartbeatMs?: number;
  debug?: boolean;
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

type Payload = Record<string, unknown>;
interface QueuedEvent extends Payload {
  event_id: string;
  type: string;
}

const STORAGE = { session: 'eca_sid', queue: 'eca_queue', cart: 'eca_cart', user: 'eca_uid', utm: 'eca_utm' };
const MAX_QUEUE = 200;
const MAX_BATCH = 50;

let config: Required<Omit<InitOptions, 'debug'>> & { debug: boolean } | null = null;
let queue: QueuedEvent[] = [];
let cartId: string | null = null;
let userId: string | null = null;
let sessionId = '';
let utm: Payload | undefined;
let flushTimer: ReturnType<typeof setInterval> | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let backoffUntil = 0;
let failures = 0;
/** Envío en curso; flush() lo espera en vez de mandar el mismo lote dos veces. */
let inFlight: Promise<boolean> | null = null;
let listenersAttached = false;

const hasWindow = typeof window !== 'undefined';

function log(...args: unknown[]) {
  if (config?.debug) console.debug('[EasyCart]', ...args);
}

function storage(kind: 'local' | 'session'): Storage | null {
  try {
    return hasWindow ? (kind === 'local' ? window.localStorage : window.sessionStorage) : null;
  } catch {
    return null; // modo privado o storage bloqueado
  }
}

function uuid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function readUtm(): Payload | undefined {
  const saved = storage('session')?.getItem(STORAGE.utm);
  if (saved) return JSON.parse(saved);
  if (!hasWindow) return undefined;
  const params = new URLSearchParams(window.location.search);
  const found: Payload = {};
  for (const k of ['source', 'medium', 'campaign']) {
    const v = params.get(`utm_${k}`);
    if (v) found[k] = v.slice(0, 128);
  }
  if (!Object.keys(found).length) return undefined;
  storage('session')?.setItem(STORAGE.utm, JSON.stringify(found));
  return found;
}

function deviceType(): string {
  if (!hasWindow) return 'other';
  const ua = navigator.userAgent;
  if (/iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(ua)) return 'tablet';
  if (/Mobi|iPhone|Android/i.test(ua)) return 'mobile';
  return 'desktop';
}

function persistQueue() {
  storage('local')?.setItem(STORAGE.queue, JSON.stringify(queue.slice(-MAX_QUEUE)));
}

function url(): string {
  return `${config!.endpoint}/v1/events?k=${encodeURIComponent(config!.key)}`;
}

function track(type: string, payload: Payload = {}) {
  if (!config) return log('llama a init() primero');
  if (!cartId) return log(`"${type}" ignorado: no hay carrito; llama a cartCreated() primero`);
  const event: QueuedEvent = {
    event_id: uuid(),
    type,
    cart_id: cartId,
    session_id: sessionId,
    occurred_at: new Date().toISOString(),
    channel: config.channel,
    context: { ...(utm ? { utm } : {}), device_type: deviceType() },
    ...(userId ? { user_id: userId } : {}),
    ...payload,
  };
  queue.push(event);
  if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE);
  persistQueue();
  log('evento', event);
  if (queue.length >= 10) void flush();
}

/** Envía la cola. Reintenta con espera exponencial ante errores de red o 5xx; descarta ante 4xx. */
/**
 * Envía la cola. Si ya hay un envío en curso lo espera y después manda lo que haya quedado, así que al
 * terminar `await flush()` todo lo encolado antes de llamarlo ya se entregó (salvo error de red).
 */
export async function flush(): Promise<void> {
  while (config && queue.length && Date.now() >= backoffUntil) {
    if (inFlight) {
      await inFlight;
      continue;
    }
    inFlight = sendBatch().finally(() => {
      inFlight = null;
    });
    if (!(await inFlight)) return;
  }
}

/** Manda un lote. true si avanzó la cola; false si falló y hay que esperar el reintento. */
async function sendBatch(): Promise<boolean> {
  const batch = queue.slice(0, MAX_BATCH);
  try {
    const res = await fetch(url(), {
      method: 'POST',
      // text/plain evita el preflight CORS
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ events: batch }),
      keepalive: true,
    });
    if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 429)) {
      if (!res.ok) log('lote rechazado', res.status, await res.text().catch(() => ''));
      const sent = new Set(batch.map((e) => e.event_id));
      queue = queue.filter((e) => !sent.has(e.event_id));
      persistQueue();
      failures = 0;
      return true;
    }
    throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    failures++;
    backoffUntil = Date.now() + Math.min(60_000, 1000 * 2 ** failures);
    log('envío fallido, se reintentará', err);
    return false;
  }
}

/** Al cerrar la página: sendBeacon no espera respuesta, así que la cola se vacía de forma optimista. */
function beacon() {
  if (!config || !queue.length || !hasWindow || !navigator.sendBeacon) return;
  const batch = queue.slice(0, MAX_BATCH);
  const ok = navigator.sendBeacon(url(), new Blob([JSON.stringify({ events: batch })], { type: 'text/plain' }));
  if (ok) {
    queue = queue.slice(batch.length);
    persistQueue();
  }
}

function startHeartbeat() {
  if (heartbeatTimer || !config) return;
  heartbeatTimer = setInterval(() => {
    if (!hasWindow || document.visibilityState === 'visible') track('heartbeat');
  }, config.heartbeatMs);
}

function stopHeartbeat() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = null;
}

export function init(options: InitOptions): void {
  if (!options?.key) throw new Error('EasyCart.init: key es obligatoria');
  const endpoint = resolveEndpoint(options.endpoint);
  // Idempotente: React (StrictMode) o una SPA pueden llamarlo más de una vez.
  if (config && config.key === options.key && config.endpoint === endpoint) return;
  config = {
    key: options.key,
    endpoint,
    channel: options.channel ?? 'web',
    flushIntervalMs: options.flushIntervalMs ?? 3000,
    heartbeatMs: options.heartbeatMs ?? 60_000,
    debug: options.debug ?? false,
  };
  const local = storage('local');
  sessionId = local?.getItem(STORAGE.session) ?? uuid();
  local?.setItem(STORAGE.session, sessionId);
  cartId = local?.getItem(STORAGE.cart) ?? null;
  userId = local?.getItem(STORAGE.user) ?? null;
  try {
    queue = JSON.parse(local?.getItem(STORAGE.queue) ?? '[]');
  } catch {
    queue = [];
  }
  utm = readUtm();

  if (flushTimer) clearInterval(flushTimer);
  flushTimer = setInterval(() => void flush(), config.flushIntervalMs);
  if (hasWindow && !listenersAttached) {
    listenersAttached = true;
    window.addEventListener('pagehide', beacon);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') beacon();
    });
  }
  log('iniciado', { sessionId, cartId });
  void flush();
}

/** Registra el carrito con el id que usa la plataforma. */
export function cartCreated(id: string, options: { currency?: string } = {}): void {
  cartId = id;
  storage('local')?.setItem(STORAGE.cart, id);
  track('cart_created', options.currency ? { currency: options.currency.toUpperCase() } : {});
}

/** Retoma un carrito existente sin emitir cart_created (p. ej. al recargar la página). */
export function setCart(id: string): void {
  cartId = id;
  storage('local')?.setItem(STORAGE.cart, id);
}

export function itemAdded(item: ItemInput): void {
  track('item_added', { item });
}

/** Sin quantity se quita el ítem completo. */
export function itemRemoved(sku: string, quantity?: number): void {
  track('item_removed', quantity ? { sku, quantity } : { sku });
}

/**
 * Paso del checkout. 'customer_data' y 'payment' son los pasos base; cualquier otra llave es un paso
 * propio del cliente (Dashboard → Configuración → Pasos del checkout), p. ej. checkoutStep('asientos').
 */
export type CheckoutStepKey = 'customer_data' | 'payment' | (string & {});

const STEP_KEY = /^[a-z0-9_-]{1,40}$/;

export function checkoutStep(step: CheckoutStepKey): void {
  if (step === 'customer_data') track('checkout_started');
  else if (step === 'payment') track('customer_data_submitted');
  else if (STEP_KEY.test(step)) track('checkout_step', { step });
  else {
    log('checkoutStep: llave inválida (usa minúsculas, números, - y _; máx. 40)', step);
    return;
  }
  startHeartbeat();
}

/** Asocia el carrito a un usuario y/o email. El consentimiento es la base de la Fase 2 (correos). */
export function identify(identity: { userId?: string; email?: string; consent?: boolean }): void {
  if (identity.userId) {
    userId = identity.userId;
    storage('local')?.setItem(STORAGE.user, userId);
  }
  if (identity.email) {
    track('email_captured', { email: identity.email, consent_marketing: identity.consent ?? false });
  }
}

export function paymentStarted(): void {
  track('payment_started');
}

export function paymentFailed(details: { gateway?: string; error_code?: string; error_message?: string } = {}): void {
  track('payment_failed', details);
}

/** Termina el seguimiento del carrito actual (después de comprar o vaciar). Envía lo pendiente. */
export function reset(): void {
  stopHeartbeat();
  void flush();
  cartId = null;
  storage('local')?.removeItem(STORAGE.cart);
}

export function isInitialized(): boolean {
  return config !== null;
}

/** Id del carrito que se está siguiendo, o null. */
export function currentCart(): string | null {
  return cartId;
}

/** Solo para pruebas. */
export function _state() {
  return { queue: [...queue], cartId, userId, sessionId };
}
