// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

afterEach(cleanup);

async function load() {
  vi.resetModules();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 202, text: async () => '' }));
  const react = await import('./react');
  const core = await import('./index');
  return { ...react, core };
}

describe('React', () => {
  it('el provider inicia el SDK antes de que corran los efectos de los hijos', async () => {
    const { EasyCartProvider, useTrackCart, core } = await load();
    function Cart() {
      useTrackCart('cart-77', { currency: 'MXN' });
      return null;
    }
    render(
      <EasyCartProvider config={{ key: 'pk_1', endpoint: 'https://api.test' }}>
        <Cart />
      </EasyCartProvider>,
    );
    expect(core.currentCart()).toBe('cart-77');
    expect(core._state().queue.map((e) => e.type)).toEqual(['cart_created']);
  });

  it('retomar el mismo carrito no repite cart_created', async () => {
    const { EasyCartProvider, useTrackCart, core } = await load();
    function Cart() {
      useTrackCart('cart-1');
      return null;
    }
    const tree = (
      <EasyCartProvider config={{ key: 'pk_1', endpoint: 'https://api.test' }}>
        <Cart />
      </EasyCartProvider>
    );
    const { unmount } = render(tree);
    unmount();
    render(tree);
    expect(core._state().queue.filter((e) => e.type === 'cart_created')).toHaveLength(1);
  });

  it('useEasyCart exige el provider', async () => {
    const { useEasyCart } = await load();
    function Bad() {
      useEasyCart();
      return null;
    }
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Bad />)).toThrow(/EasyCartProvider/);
  });
});
