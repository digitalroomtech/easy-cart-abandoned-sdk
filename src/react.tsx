import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import * as core from './index';
import type { CheckoutStepKey, InitOptions } from './index';

export type EasyCartApi = Pick<
  typeof core,
  | 'cartCreated'
  | 'setCart'
  | 'itemAdded'
  | 'itemRemoved'
  | 'checkoutStep'
  | 'identify'
  | 'paymentStarted'
  | 'paymentFailed'
  | 'flush'
  | 'reset'
  | 'currentCart'
>;

const api: EasyCartApi = {
  cartCreated: core.cartCreated,
  setCart: core.setCart,
  itemAdded: core.itemAdded,
  itemRemoved: core.itemRemoved,
  checkoutStep: core.checkoutStep,
  identify: core.identify,
  paymentStarted: core.paymentStarted,
  paymentFailed: core.paymentFailed,
  flush: core.flush,
  reset: core.reset,
  currentCart: core.currentCart,
};

const Ctx = createContext<EasyCartApi | null>(null);

/**
 * Inicia el SDK una sola vez y expone su API a los componentes hijos.
 *
 *   <EasyCartProvider config={{ key: 'pk_…', endpoint: 'https://api.easycart…' }}>
 *     <App />
 *   </EasyCartProvider>
 */
export function EasyCartProvider({ config, children }: { config: InitOptions; children: ReactNode }) {
  const started = useRef(false);
  // Se inicia durante el primer render (solo en el navegador) para que los efectos de los hijos,
  // que corren antes que los del padre, ya encuentren el SDK listo. init() es idempotente.
  if (!started.current && typeof window !== 'undefined') {
    core.init(config);
    started.current = true;
  }
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export function useEasyCart(): EasyCartApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useEasyCart debe usarse dentro de <EasyCartProvider>');
  return ctx;
}

/**
 * Sigue el carrito de la plataforma. Emite cart_created la primera vez que ve un id y lo retoma
 * (sin evento) si ya se estaba siguiendo, p. ej. al recargar la página.
 */
export function useTrackCart(cartId: string | null | undefined, options: { currency?: string } = {}): void {
  useContext(Ctx); // exige el provider en el árbol
  const { currency } = options;
  useEffect(() => {
    if (!cartId) return;
    if (core.currentCart() === cartId) core.setCart(cartId);
    else core.cartCreated(cartId, { currency });
  }, [cartId, currency]);
}

/** Marca el paso del checkout en que está el usuario mientras el componente está montado. */
export function useCheckoutStep(step: CheckoutStepKey | null | undefined): void {
  useEffect(() => {
    if (step) core.checkoutStep(step);
  }, [step]);
}

export type { CheckoutStepKey, InitOptions, ItemInput } from './index';
