import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createEasyCartServer, deviceTypeFromUserAgent, signWebhook, toEventId } from './server';

describe('server', () => {
  it('firma igual que el backend (HMAC-SHA256 de "timestamp.cuerpo")', async () => {
    const expected = `v1=${createHmac('sha256', 'sk_x').update('1700000000.{"a":1}').digest('hex')}`;
    expect(await signWebhook('sk_x', 1700000000, '{"a":1}')).toBe(expected);
  });

  it('genera event_id válidos y estables', () => {
    expect(toEventId('purchase', 'A-100/2')).toBe('purchase_A-100_2');
    expect(toEventId('p', '1')).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(toEventId('purchase', 'x'.repeat(100))).toHaveLength(64);
  });

  it('envía la compra firmada', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ accepted: 1, duplicates: 0 }) });
    const ec = createEasyCartServer({ endpoint: 'https://api.test/', publicKey: 'pk_1', secret: 'sk_1', fetch: fetchMock });
    const res = await ec.purchase({ cart_id: 'c1', order_id: 'A-1', total_amount: 700, currency: 'mxn' });
    expect(res.accepted).toBe(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.test/v1/webhooks/purchase');
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ cart_id: 'c1', order_id: 'A-1', currency: 'MXN', event_id: 'purchase_A-1' });
    const ts = Number(init.headers['x-eca-timestamp']);
    expect(init.headers['x-eca-signature']).toBe(await signWebhook('sk_1', ts, init.body));
  });

  it('sin endpoint usa el de EasyCart', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ accepted: 1, duplicates: 0 }) });
    const ec = createEasyCartServer({ publicKey: 'pk_1', secret: 'sk_1', fetch: fetchMock });
    await ec.purchase({ cart_id: 'c1', order_id: 'A-1', total_amount: 700, currency: 'MXN' });
    expect(fetchMock.mock.calls[0]![0]).toBe('https://ecb.digitalroom.tech/v1/webhooks/purchase');
  });

  it('propaga errores HTTP', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 401, text: async () => 'firma inválida' });
    const ec = createEasyCartServer({ endpoint: 'https://api.test', publicKey: 'pk_1', secret: 'sk_1', fetch: fetchMock });
    await expect(ec.paymentError({ cart_id: 'c1', gateway: 'stripe' })).rejects.toThrow('401');
  });
});

describe('eventos del carrito desde el servidor', () => {
  const setup = () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ accepted: 1, duplicates: 0, rejected: [] }) });
    const ec = createEasyCartServer({ endpoint: 'https://api.test', publicKey: 'pk_1', secret: 'sk_1', fetch: fetchMock });
    const sent = () => {
      const [url, init] = fetchMock.mock.calls.at(-1)!;
      return { url, init, events: JSON.parse(init.body).events as Array<Record<string, unknown>> };
    };
    return { ec, fetchMock, sent };
  };

  it('checkoutStep usa los mismos tipos que el navegador y va firmado a /v1/webhooks/events', async () => {
    const { ec, sent } = setup();
    await ec.checkoutStep({ cart_id: 'c1', step: 'customer_data' });
    expect(sent().events[0]!.type).toBe('checkout_started');
    await ec.checkoutStep({ cart_id: 'c1', step: 'payment' });
    expect(sent().events[0]!.type).toBe('customer_data_submitted');
    await ec.checkoutStep({ cart_id: 'c1', step: 'asientos', event_id: 'step_asientos_c1' });
    const { url, init, events } = sent();
    expect(url).toBe('https://api.test/v1/webhooks/events');
    expect(events[0]).toMatchObject({ type: 'checkout_step', step: 'asientos', cart_id: 'c1', channel: 'web', event_id: 'step_asientos_c1' });
    expect(Date.parse(events[0]!.occurred_at as string)).not.toBeNaN();
    const ts = Number(init.headers['x-eca-timestamp']);
    expect(init.headers['x-eca-signature']).toBe(await signWebhook('sk_1', ts, init.body));
  });

  it('rechaza una llave de paso inválida sin enviar nada', async () => {
    const { ec, fetchMock } = setup();
    await expect(ec.checkoutStep({ cart_id: 'c1', step: 'Paso Raro' })).rejects.toThrow('llave inválida');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('arma cada evento con ids válidos y sus campos', async () => {
    const { ec, sent } = setup();
    await ec.cartCreated({ cart_id: 'c1', currency: 'mxn' });
    expect(sent().events[0]).toMatchObject({ type: 'cart_created', currency: 'MXN' });
    expect(sent().events[0]!.event_id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    await ec.itemAdded({ cart_id: 'c1', item: { sku: 'GA', quantity: 2, unit_price: 350 } });
    expect(sent().events[0]).toMatchObject({ type: 'item_added', item: { sku: 'GA', quantity: 2 } });
    await ec.itemRemoved({ cart_id: 'c1', sku: 'GA' });
    expect(sent().events[0]).toEqual(expect.not.objectContaining({ quantity: expect.anything() }));
    await ec.identify({ cart_id: 'c1', email: 'ana@mail.com', consent: true });
    expect(sent().events[0]).toMatchObject({ type: 'email_captured', email: 'ana@mail.com', consent_marketing: true });
    await ec.paymentStarted({ cart_id: 'c1', context: { user_agent: 'x'.repeat(600) } });
    expect((sent().events[0]!.context as { user_agent: string }).user_agent).toHaveLength(512);
    await ec.paymentFailed({ cart_id: 'c1', error_code: 'card_declined' });
    expect(sent().events[0]).toMatchObject({ type: 'payment_failed', error_code: 'card_declined' });
  });

  it('distingue el dispositivo por user-agent', () => {
    expect(deviceTypeFromUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile')).toBe('mobile');
    expect(deviceTypeFromUserAgent('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe('tablet');
    expect(deviceTypeFromUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')).toBe('desktop');
    expect(deviceTypeFromUserAgent(null)).toBeUndefined();
  });
});
