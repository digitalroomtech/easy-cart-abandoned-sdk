import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createEasyCartServer, signWebhook, toEventId } from './server';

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

  it('propaga errores HTTP', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 401, text: async () => 'firma inválida' });
    const ec = createEasyCartServer({ endpoint: 'https://api.test', publicKey: 'pk_1', secret: 'sk_1', fetch: fetchMock });
    await expect(ec.paymentError({ cart_id: 'c1', gateway: 'stripe' })).rejects.toThrow('401');
  });
});
