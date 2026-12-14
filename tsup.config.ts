import { defineConfig } from 'tsup';

export default defineConfig([
  // dist se limpia en prebuild: con clean aquí, esta config borraba los archivos de las otras (corren en paralelo).
  // Navegador (ESM), React y Next.js. Comparten el núcleo en un chunk para que haya un solo estado.
  // 'use client' permite importarlos desde componentes de servidor de Next.js.
  {
    entry: { index: 'src/index.ts', react: 'src/react.tsx', next: 'src/next.tsx' },
    format: ['esm'],
    dts: true,
    splitting: true,
    minify: true,
    target: 'es2019',
    external: ['react'],
    banner: { js: "'use client';" },
  },
  // Servidor (firmado) y su versión para Next.js (Server Components, Server Actions…): sin 'use client'.
  {
    entry: { server: 'src/server.ts', 'next-server': 'src/next-server.ts' },
    format: ['esm'],
    dts: true,
    splitting: true,
    minify: true,
    target: 'es2020',
    external: ['next'],
  },
  // <script> para cualquier web: expone window.EasyCart.
  {
    entry: { easycart: 'src/index.ts' },
    format: ['iife'],
    globalName: 'EasyCart',
    minify: true,
    target: 'es2019',
    outExtension: () => ({ js: '.global.js' }),
  },
]);
