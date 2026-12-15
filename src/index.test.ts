// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

async function load() {
  vi.resetModules();
  localStorage.clear();
  sessionStorage.clear();
  return import('./index');
}

describe('EasyCart SDK', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 202, text: async () => '' });
    vi.stubGlobal('fetch', fetchMock);
  });

  it('no registra eventos sin carrito', async () => {
    const sdk = await load();
    sdk.init({ key: 'pk_1', endpoint: 'https://ingest.test/' });
    sdk.itemAdded({ sku: 'GA', quantity: 1, unit_price: 100 });
    expect(sdk._state().queue).toHaveLength(0);
  });

  it('sin endpoint usa el de EasyCart', async () => {
    const sdk = await load();
    sdk.init({ key: 'pk_1' });
    sdk.cartCreated('cart-1');
    await sdk.flush();
    expect(fetchMock).toHaveBeenLastCalledWith('https://ecb.digitalroom.tech/v1/events?k=pk_1', expect.anything());
  });

  it('arma eventos con sesión, carrito y usuario', async () => {
    const sdk = await load();
    sdk.init({ key: 'pk_1', endpoint: 'https://ingest.test' });
    sdk.cartCreated('cart-9', { currency: 'mxn' });
    sdk.identify({ userId: 'u-1', email: 'ana@mail.com', consent: true });
    sdk.itemAdded({ sku: 'GA', quantity: 2, unit_price: 100 });
    const [created, email, added] = sdk._state().queue;
    expect(created).toMatchObject({ type: 'cart_created', cart_id: 'cart-9', currency: 'MXN', channel: 'web' });
    expect(email).toMatchObject({ type: 'email_captured', email: 'ana@mail.com', consent_marketing: true, user_id: 'u-1' });
    expect(added).toMatchObject({ type: 'item_added', item: { sku: 'GA', quantity: 2 } });
    expect(added!.session_id).toBe(created!.session_id);
    expect(added!.event_id).not.toBe(created!.event_id);
  });

  it('envía la cola en text/plain y la vacía', async () => {
    const sdk = await load();
    sdk.init({ key: 'pk_1', endpoint: 'https://ingest.test' });
    sdk.cartCreated('cart-1');
    await sdk.flush();
    expect(fetchMock).toHaveBeenCalledWith(
      'https://ingest.test/v1/events?k=pk_1',
      expect.objectContaining({ method: 'POST', headers: { 'content-type': 'text/plain' }, keepalive: true }),
    );
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).events).toHaveLength(1);
    expect(sdk._state().queue).toHaveLength(0);
  });

  it('flush espera el envío en curso y manda lo que se encoló mientras tanto', async () => {
    let release!: () => void;
    fetchMock.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve({ ok: true, status: 202, text: async () => '' }))),
    );
    const sdk = await load();
    sdk.init({ key: 'pk_1', endpoint: 'https://ingest.test' }); // init ya inicia un envío (vacío)
    sdk.cartCreated('cart-1');
    const first = sdk.flush(); // queda colgado en el primer fetch
    await Promise.resolve();
    sdk.itemAdded({ sku: 'GA', quantity: 1, unit_price: 100 });
    const second = sdk.flush(); // debe esperar al primero y luego mandar el ítem
    release();
    await Promise.all([first, second]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body).events.map((e: { type: string }) => e.type)).toEqual(['item_added']);
    expect(sdk._state().queue).toHaveLength(0);
  });

  it('conserva la cola si el servidor falla', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503, text: async () => '' });
    const sdk = await load();
    sdk.init({ key: 'pk_1', endpoint: 'https://ingest.test' });
    sdk.cartCreated('cart-1');
    await sdk.flush();
    expect(sdk._state().queue).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem('eca_queue')!)).toHaveLength(1);
  });

  it('checkoutStep traduce el paso al evento correcto', async () => {
    const sdk = await load();
    sdk.init({ key: 'pk_1', endpoint: 'https://ingest.test' });
    sdk.cartCreated('cart-1');
    sdk.checkoutStep('customer_data');
    sdk.checkoutStep('payment');
    expect(sdk._state().queue.map((e) => e.type)).toEqual(['cart_created', 'checkout_started', 'customer_data_submitted']);
    sdk.reset();
  });

  it('checkoutStep manda los pasos propios y descarta llaves inválidas', async () => {
    const sdk = await load();
    sdk.init({ key: 'pk_1', endpoint: 'https://ingest.test' });
    sdk.cartCreated('cart-1');
    sdk.checkoutStep('seleccion_asientos');
    sdk.checkoutStep('Con Espacios');
    const steps = sdk._state().queue.filter((e) => e.type === 'checkout_step');
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ step: 'seleccion_asientos' });
    sdk.reset();
  });

  it('reset olvida el carrito', async () => {
    const sdk = await load();
    sdk.init({ key: 'pk_1', endpoint: 'https://ingest.test' });
    sdk.cartCreated('cart-1');
    sdk.reset();
    expect(sdk._state().cartId).toBeNull();
    expect(localStorage.getItem('eca_cart')).toBeNull();
  });
});
