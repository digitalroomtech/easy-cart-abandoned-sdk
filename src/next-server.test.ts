import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// next/server y next/headers simulados: after() guarda la tarea y la corremos como lo haría Next al terminar.
const pending: Array<() => Promise<unknown>> = [];
let insideRequest = true;
vi.mock('next/server', () => ({
  after: (task: () => Promise<unknown>) => {
    if (!insideRequest) throw new Error('`after` was called outside a request scope');
    pending.push(task);
  },
}));
// Error interno de Next al prerenderizar una ruta que lee la petición (lo que lanza headers() en el build).
class DynamicUsage extends Error {
  digest = 'DYNAMIC_SERVER_USAGE';
}
let prerendering = false;
vi.mock('next/navigation', () => ({
  unstable_rethrow: (err: unknown) => {
    if (err instanceof DynamicUsage) throw err;
  },
}));
vi.mock('next/headers', () => ({
  headers: async () => {
    if (prerendering) throw new DynamicUsage('Route used `headers()`');
    if (!insideRequest) throw new Error('`headers` was called outside a request scope');
    return new Headers({ 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile' });
  },
}));

const runAfter = async () => {
  while (pending.length) await pending.shift()!();
};

describe('next/server', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    vi.resetModules();
    pending.length = 0;
    insideRequest = true;
    prerendering = false;
    fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ accepted: 1, duplicates: 0, rejected: [] }) });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('EASYCART_ENDPOINT', 'https://api.test');
    vi.stubEnv('EASYCART_PUBLIC_KEY', 'pk_1');
    vi.stubEnv('EASYCART_SECRET', 'sk_1');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('checkoutStepServer no envía durante el render: lo deja para after(), con el dispositivo de la petición', async () => {
    const { checkoutStepServer } = await import('./next-server');
    await checkoutStepServer({ cart_id: 'c1', step: 'payment' });
    expect(fetchMock).not.toHaveBeenCalled();
    await runAfter();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.test/v1/webhooks/events');
    const [event] = JSON.parse(init.body).events;
    expect(event).toMatchObject({ type: 'customer_data_submitted', cart_id: 'c1', context: { device_type: 'mobile' } });
    expect(init.headers['x-eca-key']).toBe('pk_1');
  });

  it('un fallo de EasyCart no rompe la página: queda en console.error', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
    const { checkoutStepServer } = await import('./next-server');
    await expect(checkoutStepServer({ cart_id: 'c1', step: 'asientos' })).resolves.toBeUndefined();
    await expect(runAfter()).resolves.toBeUndefined();
    expect(errors.mock.calls[0]!.join(' ')).toContain('checkoutStepServer');
    expect(errors.mock.calls[0]!.join(' ')).toContain('ECONNREFUSED');
  });

  it('sin configuración avisa en console.error, sin lanzar', async () => {
    vi.stubEnv('EASYCART_SECRET', '');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { itemAddedServer } = await import('./next-server');
    await itemAddedServer({ cart_id: 'c1', item: { sku: 'GA', quantity: 1, unit_price: 100 } });
    await runAfter();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(errors.mock.calls[0]!.join(' ')).toContain('EASYCART_SECRET');
  });

  it('purchaseServer envía en el momento, sin after()', async () => {
    const { purchaseServer } = await import('./next-server');
    await purchaseServer({ cart_id: 'c1', order_id: 'A-1', total_amount: 700, currency: 'MXN' });
    expect(pending).toHaveLength(0);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.test/v1/webhooks/purchase');
  });

  it('fuera de una petición de Next envía en el momento; configureEasyCartServer gana sobre las variables', async () => {
    insideRequest = false;
    const { configureEasyCartServer, identifyServer } = await import('./next-server');
    configureEasyCartServer({ endpoint: 'https://otro.test', publicKey: 'pk_2', secret: 'sk_2' });
    await identifyServer({ cart_id: 'c1', email: 'ana@mail.com', consent: true });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://otro.test/v1/webhooks/events');
    expect(JSON.parse(init.body).events[0]).not.toHaveProperty('context');
  });

  it('al prerenderizar en el build deja pasar el aviso de ruta dinámica y no manda nada', async () => {
    prerendering = true;
    const { checkoutStepServer } = await import('./next-server');
    await expect(checkoutStepServer({ cart_id: 'c1', step: 'payment' })).rejects.toBeInstanceOf(DynamicUsage);
    await runAfter();
    expect(pending).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
