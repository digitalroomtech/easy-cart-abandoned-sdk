# @digitalroom.tech/easycart-sdk

SDK de EasyCartAbandoned. Reporta la actividad del carrito de una tienda de boletos (desde el navegador, la app o el servidor) y confirma las compras desde el servidor, para detectar, medir y recuperar carritos abandonados.

El dashboard (**Configuración → Integración**) genera todo este código con la llave y la moneda de cada cliente. Este documento es la referencia completa.

## Cómo encaja

| Pieza | Corre en | Credencial | Qué hace |
| --- | --- | --- | --- |
| SDK web / React / Next.js | Navegador o app | Llave pública `pk_…` | Carrito, boletos, pasos del checkout, correo del cliente |
| `@digitalroom.tech/easycart-sdk/server` | Servidor de la tienda | Secreto de webhooks | Confirma compras y errores de pago, y registra los eventos del carrito; todo con firma HMAC |
| `@digitalroom.tech/easycart-sdk/next/server` | Servidor de Next.js | Secreto de webhooks | Lo mismo, listo para Server Components, Server Actions y Route Handlers (`checkoutStepServer`, …) |
| Página de recuperación | Navegador | Llave pública | Reabre el carrito que abandonó el cliente (el botón de los correos) |

La compra **solo** la confirma el servidor: un evento del navegador no puede marcar un carrito como comprado.

## Antes de empezar

1. En el dashboard, **Configuración → Integración → Nueva llave**. En *Orígenes permitidos* pon los dominios de la tienda (por ejemplo `https://boletos.cliente.com`, sin barra final). Si queda vacío, cualquier sitio podría mandar eventos con la llave.
2. Copia la **llave pública** y el **secreto de webhooks**. El secreto solo se muestra al crear la llave.
3. Ten a mano el **endpoint** de EasyCart (la URL pública de `eca-backend`).

## Instalación

```bash
npm install @digitalroom.tech/easycart-sdk
```

| Entrada | Para |
| --- | --- |
| `@digitalroom.tech/easycart-sdk` | JavaScript/TypeScript en el navegador |
| `@digitalroom.tech/easycart-sdk/react` | React (provider y hooks) |
| `@digitalroom.tech/easycart-sdk/next` | Next.js en el navegador; ya trae `'use client'` y se importa desde un layout de servidor |
| `@digitalroom.tech/easycart-sdk/next/server` | Next.js 15.1+ en el servidor: eventos al renderizar, en Server Actions y Route Handlers |
| `@digitalroom.tech/easycart-sdk/server` | Node 18+, Next.js (Node y Edge), Deno, Bun, Cloudflare Workers |
| `easycart.global.js` | `<script>` sin bundler; expone `window.EasyCart` |

## Integración paso a paso

### 1. Iniciar

```html
<script src="https://cdn…/easycart.global.js"></script>
<script>
  EasyCart.init({ key: 'pk_…', endpoint: 'https://api.easycart…' });
</script>
```

`init` es idempotente: llamarlo varias veces con la misma llave no hace nada (sirve para SPAs y `StrictMode`).

| Opción | Por defecto | |
| --- | --- | --- |
| `key` | — | Llave pública (obligatoria) |
| `endpoint` | — | URL de EasyCart, sin barra final (obligatoria) |
| `channel` | `'web'` | `'web'` o `'app'` |
| `debug` | `false` | Muestra cada evento y cada envío en la consola |
| `flushIntervalMs` | `3000` | Cada cuánto se envía la cola |
| `heartbeatMs` | `60000` | Cada cuánto se avisa que el checkout sigue abierto (solo con la pestaña visible) |

### 2. Carrito y boletos

```js
EasyCart.cartCreated(cartId, { currency: 'MXN' }); // el id que ya usa la plataforma

EasyCart.itemAdded({
  sku: 'GA-01', name: 'Acceso general', ticket_type: 'General',
  event_date: '2026-12-31', event_time: '20:00', quantity: 2, unit_price: 350,
});
EasyCart.itemRemoved('GA-01', 1); // sin cantidad se quita el boleto completo
```

- Usa **el mismo `cartId`** que después mandará el servidor en la compra. Si no coinciden, el carrito se queda abandonado aunque se haya pagado.
- `itemAdded` **suma** la cantidad al boleto con el mismo `sku`. No lo repitas por boletos que ya estaban en el carrito.
- Los demás métodos se ignoran mientras no haya carrito (con `debug` se avisa en la consola).

### 3. Checkout y correo del cliente

```js
EasyCart.checkoutStep('customer_data');                      // datos del cliente
EasyCart.identify({ email: 'ana@mail.com', consent: true }); // consent: aceptó recibir avisos
EasyCart.checkoutStep('payment');                            // pago
EasyCart.paymentStarted();
EasyCart.paymentFailed({ gateway: 'stripe', error_code: 'card_declined' });
```

- Los pasos base son `'customer_data'` y `'payment'`. Si el cliente definió pasos propios en **Configuración → Checkout** (por ejemplo `'seleccion_de_asientos'`), usa esas llaves: minúsculas, números, `-` y `_`, hasta 40 caracteres. Una llave que no está configurada se guarda en la bitácora, pero no mueve el carrito.
- **Sin `consent: true` no se envían correos de recuperación** a ese cliente. Pásalo solo si de verdad aceptó.
- `identify({ userId })` liga el carrito al usuario de la plataforma.

### 4. Después de comprar

```js
EasyCart.reset(); // deja de seguir el carrito y envía lo pendiente
```

### 5. Confirmar la compra desde el servidor

```ts
import { createEasyCartServer } from '@digitalroom.tech/easycart-sdk/server';

const easycart = createEasyCartServer({
  endpoint: process.env.EASYCART_ENDPOINT!,
  publicKey: process.env.EASYCART_PUBLIC_KEY!,
  secret: process.env.EASYCART_SECRET!, // nunca en el navegador
});

// Cuando la pasarela aprueba el pago:
await easycart.purchase({ cart_id, order_id, total_amount: 700, currency: 'MXN', email });

// Si la pasarela rechaza el pago del lado del servidor:
await easycart.paymentError({ cart_id, gateway: 'stripe', error_code: 'card_declined' });
```

`purchase` deriva el `event_id` del `order_id`, así que reintentarla no duplica la compra. Lanza un error si EasyCart responde con un código distinto de 2xx.

### 6. A dónde lleva el botón del correo

Los correos de recuperación llevan un botón a la **URL del botón** de cada recordatorio, en **Configuración → Correos**. Se agregan `utm_source=easycart`, `utm_medium=email`, `utm_campaign=carrito-abandonado` y `utm_content=correo-N`. Si un recordatorio no tiene URL, ese correo sale sin botón.

- **Checkout fijo**, por ejemplo `https://elmuseodelgato.com/comprar/tickets/checkout`: si la tienda guarda el carrito en la sesión o en una cookie, usa esa URL tal cual. En el mismo navegador, el SDK sigue el mismo carrito (lo guarda en `localStorage`), así que la compra cuenta como recuperada. Si el cliente abre el correo en otro dispositivo, la tienda crea otro carrito; la compra se liga al abandonado por el correo del cliente (`identify` o el `email` de `purchase`).
- **Página que abre un carrito por su id**: pon `{cart_id}` en la URL, por ejemplo `https://boletos.cliente.com/carrito/{cart_id}`, y se sustituye por el id del carrito.

En el segundo caso, esa página debe:

1. restaurar los boletos del carrito en la plataforma;
2. iniciar el SDK y llamar a `EasyCart.setCart(cartId)`, para seguir el **mismo** carrito;
3. **no** volver a mandar `itemAdded` por los boletos restaurados, porque se sumarían otra vez.

```js
EasyCart.init({ key: 'pk_…', endpoint: 'https://api.easycart…' });
const cartId = location.pathname.split('/').pop();
await restaurarCarrito(cartId);
EasyCart.setCart(cartId);
```

La compra se confirma igual que siempre, con `purchase` y ese mismo `cart_id`.

## React y Next.js

```tsx
// React: src/main.tsx  ·  Next.js: app/layout.tsx (importa desde '/next')
import { EasyCartProvider } from '@digitalroom.tech/easycart-sdk/react';

<EasyCartProvider config={{ key: 'pk_…', endpoint: 'https://api.easycart…' }}>
  <App />
</EasyCartProvider>;
```

```tsx
import { useEasyCart, useTrackCart, useCheckoutStep } from '@digitalroom.tech/easycart-sdk/react';

function Checkout({ cart, step }) {
  const easycart = useEasyCart();               // los mismos métodos de la versión web
  useTrackCart(cart.id, { currency: 'MXN' });   // crea el carrito o lo retoma si ya se seguía
  useCheckoutStep(step);                        // marca el paso mientras el componente está montado
  // easycart.itemAdded(…), easycart.identify(…), easycart.reset()…
}
```

`useTrackCart` emite `cart_created` la primera vez que ve un id y, si ya se estaba siguiendo (por ejemplo al recargar), solo lo retoma. En Next.js, `NEXT_PUBLIC_EASYCART_KEY` y `NEXT_PUBLIC_EASYCART_ENDPOINT` pueden ser públicas; el secreto va en `EASYCART_SECRET`, **sin** prefijo `NEXT_PUBLIC_`, y solo se usa en Route Handlers o Server Actions.

## Next.js: eventos desde el servidor

Con `@digitalroom.tech/easycart-sdk/next/server` los eventos se registran en el servidor de Next.js, al renderizar cada paso del checkout. No dependen del navegador del comprador: un bloqueador de anuncios, una red lenta o una pestaña cerrada ya no hacen que se pierdan.

```bash
# .env.local (solo servidor: sin prefijo NEXT_PUBLIC_)
EASYCART_ENDPOINT=https://api.easycart…
EASYCART_PUBLIC_KEY=pk_…
EASYCART_SECRET=<secreto de webhooks>
```

```tsx
// app/checkout/pago/page.tsx (Server Component)
import { cookies } from 'next/headers';
import { checkoutStepServer } from '@digitalroom.tech/easycart-sdk/next/server';

export default async function Pago() {
  const cartId = (await cookies()).get('cart_id')?.value; // el id de carrito de tu plataforma
  if (cartId) await checkoutStepServer({ cart_id: cartId, step: 'payment' });
  return <FormularioDePago />;
}
```

```ts
// app/checkout/actions.ts (Server Action)
'use server';
import { identifyServer, itemAddedServer } from '@digitalroom.tech/easycart-sdk/next/server';

export async function agregarBoleto(cartId: string, boleto: Boleto) {
  await guardarEnCarrito(cartId, boleto);
  await itemAddedServer({ cart_id: cartId, item: { sku: boleto.sku, quantity: 1, unit_price: boleto.precio } });
}
```

Cómo se comportan:

- **No retrasan la página.** El envío se programa con `after()` de Next y sale cuando la respuesta ya se mandó. La excepción es `purchaseServer`: espera el envío, porque `after()` no reintenta y la compra no debe perderse.
- **Nunca rompen la página.** Si EasyCart no responde, la llave es inválida o falta la configuración, el error queda en `console.error` (`[EasyCart] checkoutStepServer: …`) y la página se muestra igual.
- **Leen el user-agent de la petición** para el tipo de dispositivo. Eso hace dinámica la ruta, que es lo correcto en un checkout. Al compilar (`next build`) no se manda ningún evento.
- **Se pueden combinar con los del navegador,** con el mismo `cart_id` que en `useTrackCart`. Los pasos, la etapa y el correo solo avanzan, así que repetirlos por los dos lados no cambia nada. **Los boletos (`itemAdded` / `itemRemoved`) regístralos de un solo lado:** si llegan por los dos, se suman dos veces.
- **Configuración en código**, en lugar de variables de entorno: `configureEasyCartServer({ endpoint, publicKey, secret })`.

| Función | Evento |
| --- | --- |
| `cartCreatedServer({ cart_id, currency? })` | Carrito creado |
| `itemAddedServer({ cart_id, item })` | Boletos agregados (`item` como en `itemAdded`) |
| `itemRemovedServer({ cart_id, sku, quantity? })` | Boletos quitados |
| `checkoutStepServer({ cart_id, step })` | Paso del checkout: `'customer_data'`, `'payment'` o una llave propia |
| `identifyServer({ cart_id, email, consent? })` | Correo del cliente y su consentimiento |
| `paymentStartedServer({ cart_id })` | Pago enviado a la pasarela |
| `paymentFailedServer({ cart_id, gateway?, error_code?, error_message? })` | Pago rechazado |
| `purchaseServer({ cart_id, order_id, total_amount, currency, email? })` | Compra confirmada (espera el envío) |

Todas aceptan además `user_id`, `session_id`, `channel`, `occurred_at`, `event_id` y `context`. Pasa un `event_id` fijo si quieres que un reintento no se cuente dos veces.

## Referencia

### Navegador (`EasyCart.*`, `useEasyCart()`)

| Método | |
| --- | --- |
| `init(options)` | Inicia el SDK |
| `cartCreated(id, { currency? })` | Registra el carrito (id de hasta 128 caracteres) |
| `setCart(id)` | Retoma un carrito sin emitir eventos |
| `itemAdded(item)` | `sku`, `quantity` (1–1000) y `unit_price` obligatorios; `name`, `ticket_type`, `event_date` (`AAAA-MM-DD`), `event_time` (`HH:mm`) opcionales |
| `itemRemoved(sku, quantity?)` | Quita boletos |
| `checkoutStep(llave)` | Paso del checkout; inicia el heartbeat |
| `identify({ email?, consent?, userId? })` | Correo y consentimiento del cliente |
| `paymentStarted()` | Pago enviado a la pasarela |
| `paymentFailed({ gateway?, error_code?, error_message? })` | Pago rechazado |
| `flush()` | Envía la cola ahora (devuelve una promesa) |
| `reset()` | Deja de seguir el carrito |
| `currentCart()` | Id del carrito que se sigue, o `null` |

### Servidor (`createEasyCartServer`)

| Método | Endpoint |
| --- | --- |
| `purchase({ cart_id, order_id, total_amount, currency, email?, user_id?, channel?, occurred_at?, event_id? })` | `POST /v1/webhooks/purchase` |
| `paymentError({ cart_id, gateway, error_code?, error_message?, occurred_at?, event_id? })` | `POST /v1/webhooks/payment-error` |
| `cartCreated`, `itemAdded`, `itemRemoved`, `checkoutStep`, `identify`, `paymentStarted`, `paymentFailed` (mismos campos que en Next.js) | `POST /v1/webhooks/events` |
| `track(eventos)` | `POST /v1/webhooks/events`, con los eventos ya armados (hasta 50) |
| `signWebhook(secret, timestamp, body)` | Firma para llamar a la API desde otro lenguaje |

### Webhooks sin el SDK (cualquier lenguaje)

```http
POST {endpoint}/v1/webhooks/purchase
content-type: application/json
x-eca-key: pk_…
x-eca-timestamp: 1765555200
x-eca-signature: v1=<hex de HMAC-SHA256(secreto, "<timestamp>.<cuerpo>")>

{"event_id":"purchase_A-100","cart_id":"cart-123","order_id":"A-100",
 "occurred_at":"2026-12-11T18:00:00Z","total_amount":700,"currency":"MXN"}
```

- La firma se calcula sobre el **cuerpo exacto** que se envía; el timestamp va en segundos y no puede diferir más de 5 minutos del reloj de EasyCart.
- `event_id`: 8 a 64 caracteres `[A-Za-z0-9_-]`, único por evento. Repetirlo no duplica nada.
- La respuesta es `{ "accepted": n, "duplicates": n }`.

## Cómo envía los eventos

- Se encolan en `localStorage` (máximo 200) y se mandan en lotes de hasta 50 cada `flushIntervalMs`, o antes si se juntan 10.
- Si falla la red o EasyCart responde 5xx o 429, se reintenta con espera exponencial (hasta 1 minuto). Un 4xx descarta el lote (con `debug` se ve el motivo).
- Al ocultar o cerrar la página se envía lo pendiente con `sendBeacon`.
- Las peticiones van como `text/plain`, así que no hay preflight CORS.
- Los parámetros `utm_source`, `utm_medium` y `utm_campaign` de la URL de entrada se guardan para la sesión.

## Problemas comunes

| Síntoma | Causa probable |
| --- | --- |
| No aparece ningún carrito | No se llamó a `cartCreated`, o la llave está revocada o equivocada. Inicia con `debug: true`. |
| `403` en `/v1/events` | El dominio no está en los orígenes permitidos de la llave. |
| `401` en los webhooks | Secreto que no corresponde a la llave, cuerpo distinto al firmado o reloj desfasado más de 5 minutos. |
| Carrito abandonado aunque se pagó | El `cart_id` de `purchase` no coincide con el de `cartCreated`. |
| Boletos duplicados | Se repitió `itemAdded` al restaurar un carrito; usa `setCart`. |
| El cliente no recibe correos | Falta `consent: true`, los correos están desactivados o falta la cuenta de ZeptoMail. |

## Desarrollo

```bash
npm run build      # dist/ (ESM, tipos y easycart.global.js)
npm test
npm run typecheck
```

`example/index.html` es una página para probar el SDK a mano contra un backend local.

## Publicar una versión

La publica GitHub Actions (`.github/workflows/publish.yml`) al subir un tag, con el token de npm del secreto `NPM_TOKEN` del repositorio (Granular Access Token con escritura sobre `@digitalroom.tech` y «Bypass 2FA»). El token caduca: al renovarlo, actualiza el secreto.

```bash
npm version patch          # o minor / major: sube la versión, hace commit y crea el tag vX.Y.Z
git push --follow-tags     # el workflow corre typecheck, tests y build, y publica
```

Si el tag no coincide con la versión de `package.json`, el workflow falla sin publicar.

Cómo generar el token y configurar el secreto, paso a paso: [docs/publicar-en-npm.md](docs/publicar-en-npm.md).
