# pmblood

Instalador de dependencias de npm escrito en [Blood](https://github.com/anomalyco/blood). Lee `package-lock.json`, descarga en paralelo, comprueba cada paquete y enlaza `node_modules` desde un almacén común, así que cada versión ocupa disco una sola vez.

Es experimental: Blood aún no es estable.

## Uso

Necesita Linux (x64 o arm64) y `curl` 7.75 o posterior. `lock`, `add`, `remove` y `update` necesitan además npm, que elige las versiones; pmblood hace el resto.

```sh
blood build pmblood.main -o pmblood    # compilar, con Blood 0.0.26

pmblood install          # instala lo que dice package-lock.json
pmblood install --prod   # sin dependencias de desarrollo
pmblood add react        # añade y instala
pmblood run build        # script de package.json
pmblood audit            # vulnerabilidades conocidas
pmblood help             # todos los comandos
```

El almacén está en `~/.pmblood/store`; `PMBLOOD_STORE` lo cambia de sitio.

## Seguridad

- **Nunca ejecuta scripts de instalación.** Avisa de qué paquetes los tienen; si te fías de uno y lo necesita: `npm rebuild NOMBRE`.
- **Solo descarga de `registry.npmjs.org`** y exige que cada URL sea la del paquete que dice ser. `--allow-host` permite otro servidor.
- **Exige SHA-512** y lo comprueba antes de guardar o enlazar nada.
- **`package.json` y `package-lock.json` deben coincidir.**
- **Espera de 24 horas:** `lock`, `add`, `remove` y `update` ignoran versiones recién publicadas, salvo con `--now`.
- **Rechaza tarballs** con rutas o enlaces hacia fuera de su carpeta, de más de 1 GiB, o de más de 2 GiB descomprimidos.
- **Todo o nada:** si algo falla, el `node_modules` anterior sigue igual.
- `pmblood verify` busca archivos del almacén que hayan cambiado. Encuentra accidentes, no a un atacante que ya pueda escribir en tu carpeta personal.

El TLS lo hace `curl`, porque el de Blood no está auditado. El SHA-512 sí es el de Blood.

## Qué no hace todavía

- Elegir versiones sin npm.
- Dependencias de git o de carpetas, lockfiles v1, paquetes sin SHA-512.
- Registros privados con contraseña o token.
- Dependencias anidadas dentro de un workspace.
- Windows. macOS no se ha probado.

Los archivos de `node_modules` son enlaces duros al almacén: si editas uno, cambia en todos los proyectos que lo usan. `pmblood verify` lo detecta.

## Desarrollo

```sh
blood check && blood test && blood lint
```

| Archivo | Qué hace |
|---|---|
| `main.blood` | Comandos y opciones |
| `lock.blood` | Lee y comprueba el lockfile |
| `install.blood` | Orden de la instalación y cambio de `node_modules` |
| `store.blood` | Descarga, comprueba, descomprime y enlaza |
| `run.blood`, `audit.blood`, `upkeep.blood` | `run` y `exec`; `audit`; `verify` y `prune` |
| `posix.blood` | Llamadas al sistema |
