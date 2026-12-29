# pmblood

Gestor de dependencias para proyectos de npm, escrito en [Blood](https://github.com/anomalyco/blood). Añade, actualiza, instala y audita paquetes: lee `package-lock.json`, descarga en paralelo, comprueba cada paquete y enlaza `node_modules` desde un almacén común, así que cada versión ocupa disco una sola vez.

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

## Rendimiento

Proyecto de 630 paquetes ([bench/project](bench/project)), mediana de 15 instalaciones (3 con npm):

| | pmblood 0.1.0 | Bun 1.5.0 | pnpm 12.31.0 | npm 10.9.9 |
|---|---|---|---|---|
| Desde cero | 674 ms | 694 ms | 1.901 ms | 10.964 ms |
| Con caché | 60 ms | 68 ms | 236 ms | 8.284 ms |
| Sin cambios | 2 ms | 10 ms | 43 ms | 8.445 ms |
| CPU desde cero | 1.783 ms | 1.658 ms | 5.170 ms | 15.295 ms |
| Memoria desde cero | 44 MiB | 60 MiB | 420 MiB | 426 MiB |
| Memoria con caché | 5 MiB | 11 MiB | 140 MiB | 799 MiB |
| Disco | 469 MiB | 621 MiB | 536 MiB | 765 MiB |

Desde cero manda la red: la diferencia con Bun es menor que la que hay entre una medición y otra, y pmblood gasta algo más de CPU. pnpm va con sus opciones de fábrica; con su almacén global (`enableGlobalVirtualStore`) es más rápido con caché. Los cuatro sin scripts de instalación. Parte del ahorro de disco viene de no instalar los binarios para musl, que no sirven en un sistema con glibc.

Son datos de una sola máquina: Linux x64 de 4 núcleos, el 29 de diciembre de 2026. Para medir en la tuya, con Python 3.9 o posterior:

```sh
python3 bench/measure.py --rounds 15
```

## Seguridad

- **Nunca ejecuta scripts de instalación.** Avisa de qué paquetes los tienen; si te fías de uno y lo necesita: `npm rebuild NOMBRE`.
- **Solo descarga de `registry.npmjs.org`** y exige que cada URL sea la del paquete que dice ser. `--allow-host` permite otro servidor.
- **Exige SHA-512** y lo comprueba antes de guardar o enlazar nada.
- **`package.json` y `package-lock.json` deben coincidir.**
- **Espera de 24 horas:** `lock`, `add`, `remove` y `update` ignoran versiones recién publicadas, salvo con `--now`.
- **Rechaza tarballs** con rutas o enlaces hacia fuera de su carpeta, de más de 1 GiB, o de más de 2 GiB descomprimidos.
- **Todo o nada:** si se corta la conexión, pide otra vez lo que falta, y si aun así algo falla, el `node_modules` anterior sigue igual.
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
tests/compare-with-npm.sh   # instala bench/project con pmblood y con npm, y compara cada archivo
tests/broken-network.sh     # instala con descargas que se cortan
```

GitHub ejecuta todo esto en cada cambio.

| Archivo | Qué hace |
|---|---|
| `main.blood` | Comandos y opciones |
| `lock.blood` | Lee y comprueba el lockfile |
| `install.blood` | Orden de la instalación y cambio de `node_modules` |
| `store.blood` | Descarga, comprueba, descomprime y enlaza |
| `run.blood`, `audit.blood`, `upkeep.blood` | `run` y `exec`; `audit`; `verify` y `prune` |
| `posix.blood` | Llamadas al sistema |

## Licencia

[MIT](LICENSE). Proyecto independiente, sin relación con npm ni con los autores de Blood.
