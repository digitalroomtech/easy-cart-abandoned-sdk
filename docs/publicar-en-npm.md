# Publicar el SDK en npm con GitHub Actions

`@digitalroom.tech/easycart-sdk` lo publica GitHub Actions (`.github/workflows/publish.yml`) cada vez que se sube un tag `vX.Y.Z`. Para publicar usa un token de npm guardado en el secreto `NPM_TOKEN` del repositorio.

Esta guía explica cómo preparar todo una sola vez y cómo publicar cada versión.

---

## 0. Requisito: acceso a la organización `digitalroom.tech` en npm

El token solo puede publicar donde su dueño tiene permiso. Antes de generarlo, el usuario que lo cree debe ser **Owner** (o **Admin**) de la organización `digitalroom.tech` en npm.

1. Entra a [npmjs.com](https://www.npmjs.com/) con la cuenta **`digitalroom`**, que es la owner de la organización.
2. Ve a tu avatar → **Organizations** → **digitalroom.tech** → **Members**.
3. **Invite Members** → escribe el usuario (por ejemplo `luiseu`) → rol **Owner** → **Invite**.
4. Inicia sesión con el usuario invitado y acepta la invitación desde el correo o en **Organizations** → *Invitations*.

Para comprobar el acceso, en la terminal ya con sesión iniciada en npm:

```bash
npm org ls digitalroom.tech
```

El usuario debe aparecer como `owner` o `admin`.

> La otra opción es crear el token directamente con la cuenta `digitalroom`.

---

## 1. Generar el token en npm

1. Entra a [npmjs.com](https://www.npmjs.com/) con el usuario que va a publicar.
2. Ve a tu avatar (arriba a la derecha) → **Access Tokens**.
3. **Generate New Token** → **Granular Access Token**.
4. Llena el formulario:

   | Campo | Valor |
   | --- | --- |
   | **Token name** | `github-actions-easycart-sdk` |
   | **Description** | `Publica @digitalroom.tech/easycart-sdk desde GitHub Actions` |
   | **Bypass two-factor authentication (2FA)** | ✅ Marcado. Sin esto npm pide el código de 2FA y GitHub no puede darlo. |
   | **Allowed IP ranges** | Vacío. Los servidores de GitHub cambian de IP. |
   | **Expiration** | La más larga que permita npm. |
   | **Packages and scopes → Permissions** | **Read and write** |
   | **Packages and scopes → Select packages** | **Only select packages and scopes** → **`@digitalroom.tech`**. Antes de la primera publicación el paquete no existe; por eso se elige el scope. |
   | **Organizations → Permissions** | **No access**. No necesita administrar la organización. |

5. **Generate token**.
6. **Copia el token en ese momento.** npm lo muestra una sola vez.

> No pegues el token en chats, correos, issues ni archivos del repositorio. Solo va en el secreto de GitHub (paso 2).

---

## 2. Guardar el token en GitHub

1. Abre el repositorio **github.com/digitalroomtech/easy-cart-abandoned-sdk**.
2. Ve a **Settings** → **Secrets and variables** → **Actions**.
3. Haz clic en **New repository secret** y llena:
   - **Name:** `NPM_TOKEN`
   - **Secret:** el token que copiaste.
4. Haz clic en **Add secret**.

---

## 3. Publicar una versión

El tag debe coincidir con la versión de `package.json`. Si no coincide, el workflow falla sin publicar.

**Primera publicación (la versión que ya está en `package.json`, `0.2.0`):**

```bash
git tag v0.2.0
git push origin v0.2.0
```

**Versiones siguientes:**

```bash
npm version patch          # 0.2.0 → 0.2.1   (minor: 0.3.0 · major: 1.0.0)
git push --follow-tags     # sube el commit y el tag; GitHub publica
```

Al subir el tag, el workflow:

1. comprueba que el tag coincida con la versión de `package.json`;
2. instala dependencias (`npm ci`);
3. corre typecheck, tests y build (`prepublishOnly`);
4. publica en npm con *provenance*, que muestra que se construyó en este repositorio y en qué commit.

El avance se ve en la pestaña **Actions** del repositorio. Cuando termina, la versión aparece en <https://www.npmjs.com/package/@digitalroom.tech/easycart-sdk>.

---

## 4. Mantenimiento del token

- **Caduca.** Anota la fecha de expiración. Antes de que venza, genera uno nuevo (paso 1) y reemplaza el valor del secreto `NPM_TOKEN` (paso 2, botón **Update**).
- **Si se filtra o hay dudas,** revócalo en npmjs.com → **Access Tokens** → el token → **Delete**, y crea uno nuevo.
- **Si quien creó el token deja la organización,** el token deja de servir: genera otro con un usuario que siga siendo owner.

---

## Errores comunes

| Error en Actions | Causa | Solución |
| --- | --- | --- |
| `El tag vX.Y.Z no coincide con package.json` | Se creó el tag a mano con otra versión. | Borra el tag (`git push --delete origin vX.Y.Z` y `git tag -d vX.Y.Z`) y usa `npm version`. |
| `ENEEDAUTH` / `401 Unauthorized` | Falta el secreto `NPM_TOKEN` o el token caducó. | Revisa el secreto en GitHub; genera un token nuevo si venció. |
| `EOTP` | El token no tiene **Bypass 2FA**. | Genera otro token con esa casilla marcada. |
| `403 Forbidden` / `404 Not Found` al publicar | El dueño del token no puede publicar en `@digitalroom.tech`. | Revisa el paso 0. El token debe tener escritura sobre `@digitalroom.tech`. |
| `403 … cannot publish over the previously published versions` | Esa versión ya está en npm. | Sube la versión con `npm version patch` y vuelve a empujar. |
