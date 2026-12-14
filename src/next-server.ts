/**
 * Eventos del carrito desde el servidor de Next.js (App Router): Server Components, Server Functions
 * (Server Actions), Route Handlers y Proxy. Así el registro no depende del navegador del comprador.
 *
 *   // app/checkout/pago/page.tsx (Server Component)
 *   import { cookies } from 'next/headers';
 *   import { checkoutStepServer } from '@digitalroom.tech/easycart-sdk/next/server';
 *
 *   export default async function Pago() {
 *     const cartId = (await cookies()).get('cart_id')?.value;
 *     if (cartId) await checkoutStepServer({ cart_id: cartId, step: 'payment' });
 *     return <FormularioDePago />;
 *   }
 *
 * Configuración (variables de entorno del servidor, sin NEXT_PUBLIC_):
 *   EASYCART_ENDPOINT, EASYCART_PUBLIC_KEY, EASYCART_SECRET
 * o configureEasyCartServer({ endpoint, publicKey, secret }) una vez al arrancar.
 *
 * Cada función:
 *   - envía con after() de Next: la petición sale cuando ya se mandó la página, así no la retrasa (salvo
 *     purchaseServer, que espera el envío: la compra no debe perderse);
 *   - nunca lanza por un fallo de EasyCart (red, llave, validación): lo deja en console.error y la página sigue;
 *   - toma el user-agent de la petición para el tipo de dispositivo (eso hace dinámica la ruta, que es lo
 *     correcto: con un carrito de por medio no debe prerenderizarse).
 */
import { headers } from 'next/headers';
import { unstable_rethrow } from 'next/navigation';
import { after } from 'next/server';
import {
  createEasyCartServer,
  deviceTypeFromUserAgent,
  type CheckoutStepKey,
  type EasyCartServer,
  type ItemInput,
  type PaymentErrorInput,
  type PurchaseInput,
  type ServerConfig,
  type ServerEventBase,
  type ServerEventContext,
} from './server';

export type { CheckoutStepKey, ItemInput, PaymentErrorInput, PurchaseInput, ServerEventBase, ServerEventContext };

let configured: ServerConfig | null = null;
let client: EasyCartServer | null = null;

/** Opcional: configura la conexión en código en vez de con variables de entorno. */
export function configureEasyCartServer(config: ServerConfig): void {
  configured = config;
  client = null;
}

function getClient(): EasyCartServer {
  if (client) return client;
  const config = configured ?? {
    endpoint: process.env.EASYCART_ENDPOINT ?? '',
    publicKey: process.env.EASYCART_PUBLIC_KEY ?? '',
    secret: process.env.EASYCART_SECRET ?? '',
  };
  if (!config.endpoint || !config.publicKey || !config.secret) {
    throw new Error(
      'falta la configuración: define EASYCART_ENDPOINT, EASYCART_PUBLIC_KEY y EASYCART_SECRET, o llama a configureEasyCartServer()',
    );
  }
  client = createEasyCartServer(config);
  return client;
}

/** Contexto de la petición en curso; fuera de una petición de Next (scripts, pruebas) no hay. */
async function requestContext(): Promise<ServerEventContext | undefined> {
  try {
    const ua = (await headers()).get('user-agent');
    if (!ua) return undefined;
    return { device_type: deviceTypeFromUserAgent(ua), user_agent: ua.slice(0, 512) };
  } catch (err) {
    // Al prerenderizar (build), headers() avisa a Next que la ruta es dinámica lanzando un error interno: hay
    // que dejarlo pasar. Si se atrapara, la página se prerenderizaría y el evento se mandaría en cada build.
    unstable_rethrow(err);
    return undefined;
  }
}

function report(name: string, err: unknown) {
  console.error(`[EasyCart] ${name}: no se pudo registrar el evento.`, err instanceof Error ? err.message : err);
}

/**
 * Programa el envío para después de la respuesta. Lo que se lee de la petición se lee antes: en un Server
 * Component, after() no deja usar headers() ni cookies() dentro del callback.
 */
async function schedule(
  name: string,
  run: (api: EasyCartServer, ctx: ServerEventContext | undefined) => Promise<unknown>,
  options: { now?: boolean } = {},
) {
  if (typeof window !== 'undefined') {
    throw new Error(`${name}: es solo para el servidor; en el navegador usa @digitalroom.tech/easycart-sdk/next`);
  }
  const ctx = await requestContext();
  const task = async () => {
    try {
      await run(getClient(), ctx);
    } catch (err) {
      report(name, err);
    }
  };
  if (options.now) return task();
  try {
    after(task);
  } catch {
    await task(); // fuera de una petición de Next: se envía en el momento
  }
}

/** El contexto que pasas gana sobre el de la petición. */
const withContext = <T extends ServerEventBase>(input: T, ctx: ServerEventContext | undefined): T =>
  ctx || input.context ? { ...input, context: { ...ctx, ...input.context } } : input;

/** Registra el carrito con el id que usa la plataforma. */
export function cartCreatedServer(input: ServerEventBase & { currency?: string }): Promise<void> {
  return schedule('cartCreatedServer', (api, ctx) => api.cartCreated(withContext(input, ctx)));
}

export function itemAddedServer(input: ServerEventBase & { item: ItemInput }): Promise<void> {
  return schedule('itemAddedServer', (api, ctx) => api.itemAdded(withContext(input, ctx)));
}

/** Sin quantity se quita el ítem completo. */
export function itemRemovedServer(input: ServerEventBase & { sku: string; quantity?: number }): Promise<void> {
  return schedule('itemRemovedServer', (api, ctx) => api.itemRemoved(withContext(input, ctx)));
}

/**
 * Paso del checkout: 'customer_data', 'payment' o una llave propia (Configuración → Pasos del checkout).
 * Llámalo al renderizar la página de ese paso.
 */
export function checkoutStepServer(input: ServerEventBase & { step: CheckoutStepKey }): Promise<void> {
  return schedule('checkoutStepServer', (api, ctx) => api.checkoutStep(withContext(input, ctx)));
}

/** Email del comprador; consent es su permiso para recibir los correos de recuperación. */
export function identifyServer(input: ServerEventBase & { email: string; consent?: boolean }): Promise<void> {
  return schedule('identifyServer', (api, ctx) => api.identify(withContext(input, ctx)));
}

export function paymentStartedServer(input: ServerEventBase): Promise<void> {
  return schedule('paymentStartedServer', (api, ctx) => api.paymentStarted(withContext(input, ctx)));
}

export function paymentFailedServer(
  input: ServerEventBase & { gateway?: string; error_code?: string; error_message?: string },
): Promise<void> {
  return schedule('paymentFailedServer', (api, ctx) => api.paymentFailed(withContext(input, ctx)));
}

/**
 * Compra confirmada (firmada). Llámala cuando la pasarela confirme el pago (p. ej. en su webhook). A diferencia
 * de las demás, espera el envío en el momento en vez de usar after(), que no reintenta: la compra es lo que
 * cierra el carrito y cuenta la recuperación. Tampoco lanza si falla.
 */
export function purchaseServer(input: PurchaseInput): Promise<void> {
  return schedule('purchaseServer', (api) => api.purchase(input), { now: true });
}
