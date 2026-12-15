/** URL pública de EasyCart. Las plataformas no necesitan pasarla; `endpoint` solo sirve para apuntar a otro backend (pruebas locales). */
export const DEFAULT_ENDPOINT = 'https://ecb.digitalroom.tech';

export function resolveEndpoint(endpoint?: string): string {
  return (endpoint?.trim() || DEFAULT_ENDPOINT).replace(/\/+$/, '');
}
