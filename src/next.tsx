/**
 * Entrada para Next.js (App Router y Pages Router). El build agrega 'use client', así que se puede
 * importar directamente desde un layout de servidor:
 *
 *   // app/layout.tsx
 *   import { EasyCartProvider } from '@digitalroom.tech/easycart-sdk/next';
 *   <EasyCartProvider config={{ key: process.env.NEXT_PUBLIC_EASYCART_KEY!, endpoint: process.env.NEXT_PUBLIC_EASYCART_ENDPOINT! }}>
 *
 * Para confirmar compras desde un Route Handler o Server Action usa '@digitalroom.tech/easycart-sdk/server'.
 */
export { EasyCartProvider, useEasyCart, useTrackCart, useCheckoutStep } from './react';
export type { EasyCartApi, InitOptions, ItemInput } from './react';
