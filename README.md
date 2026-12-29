# pmblood

Gestor de dependencias para proyectos de npm, escrito en [Blood](https://github.com/anomalyco/blood). Prepara cada paquete una sola vez en un almacén común, junto a sus dependencias, y `node_modules` es solo un puñado de enlaces: instalar un proyecto cuyos paquetes ya están ahí tarda milisegundos y no ocupa espacio.

Es experimental: Blood aún no es estable.

## Uso

Necesita Linux (x64 o arm64) y `curl` 7.75 o posterior. `lock`, `add`, `remove` y `update` necesitan además npm, que elige las versiones; pmblood hace el resto.

```sh
blood build pmblood.main -o pmblood    # compilar, con Blood 0.0.26

pmblood install          # instala lo que dice pmblood.lock
pmblood install --prod   # sin dependencias de desarrollo
pmblood add react        # añade y instala
pmblood run build        # script de package.json
pmblood rebuild esbuild  # ejecuta los scripts de instalación de un paquete
pmblood audit            # vulnerabilidades conocidas
pmblood help             # todos los comandos
```

En un proyecto de npm basta con `pmblood install`: si no hay `pmblood.lock`, lo crea con las versiones exactas de `package-lock.json`. Guarda los dos en git, porque npm necesita el suyo para `lock`, `add`, `remove` y `update`. Si cambias las dependencias con npm, ejecuta después `pmblood import`.

El almacén está en `~/.pmblood/store`; `PMBLOOD_STORE` lo cambia de sitio.

## Cómo es `node_modules`

- **Cada paquete ve solo lo que declara**, como en pnpm. Si tu código usa un paquete que no está en tu `package.json`, y con npm funcionaba de casualidad, aquí falla: añádelo.
- **Los paquetes están fuera del proyecto.** Si borras el almacén, los proyectos dejan de funcionar hasta el siguiente `pmblood install`.
- **`--local`** los pone dentro, en `node_modules/.packages`. Hace falta para copiar `node_modules` a otro sitio, como una imagen de Docker, y es más lento: ver la tabla de abajo.
- **Se activa solo** si el proyecto pide `next` 15 o posterior, `react-native`, `expo` o `metro`, que no admiten archivos de fuera. `--shared` lo evita, por ejemplo para compilar Next con webpack.
- **Los proyectos comparten archivos.** Si editas uno dentro de `node_modules`, cambia para todos; `pmblood verify` lo detecta. Lo mismo pasa con las herramientas que escriben dentro de un paquete, como Prisma si no le das una carpeta de salida: usa `--local`.

Probado con webpack, Vite, Next, Jest, ESLint, Babel, Tailwind, TypeScript, Prettier y Metro.

## Rendimiento

Proyecto de 613 paquetes ([bench/project](bench/project)), mediana de 15 instalaciones (9 desde cero, 3 con npm):

| | pmblood 0.1.0 | Bun 1.5.0 | pnpm 12.31.0 | npm 10.9.9 |
|---|---|---|---|---|
| Con caché | 8 ms | 79 ms | 251 ms | 8.817 ms |
| Con caché y almacén global | 8 ms | 42 ms | 139 ms | no tiene |
| Con caché y `--local` | 88 ms | – | – | – |
| Sin cambios | 2 ms | 10 ms | 45 ms | 8.790 ms |
| Desde cero | 759 ms | 755 ms | 2.305 ms | 10.630 ms |
| CPU desde cero | 2.120 ms | 1.977 ms | 5.895 ms | 14.734 ms |
| Memoria desde cero | 47 MiB | 76 MiB | 487 MiB | 444 MiB |
| Memoria con caché | 3 MiB | 16 MiB | 143 MiB | 828 MiB |
| Disco | 480 MiB | 621 MiB | 541 MiB | 765 MiB |

- **Con caché** está la diferencia. Bun y pnpm también tienen un almacén global como el de pmblood, pero viene desactivado: `BUN_INSTALL_GLOBAL_STORE=1` con `--linker isolated`, y `enableGlobalVirtualStore`.
- **Desde cero** manda la red: pmblood y Bun empatan, y pmblood gasta algo más de CPU.
- **Con `--local`**, que Next 15 y React Native necesitan, pmblood va como Bun, no más rápido.
- **Disco:** parte del ahorro viene de no instalar los binarios para musl, que no sirven en un sistema con glibc.

Todos sin scripts de instalación. De una medición a otra hay diferencias: Bun con almacén global ha dado entre 29 y 42 ms.

Son datos de una sola máquina: Linux x64 de 4 núcleos, el 29 de diciembre de 2026. Para medir en la tuya, con Python 3.9 o posterior:

```sh
python3 bench/measure.py --rounds 15
```

## Seguridad

- **Nunca ejecuta scripts de instalación.** Avisa de qué paquetes los tienen; si te fías de uno y lo necesita: `pmblood rebuild NOMBRE`.
- **Solo descarga de `registry.npmjs.org`** y exige que cada URL sea exactamente la del paquete y la versión que dice ser. `--allow-host` permite otro servidor.
- **Exige SHA-512** y lo comprueba antes de guardar o enlazar nada.
- **Editar solo el lockfile no cuela nada.** Lo que da a tu proyecto tiene que cumplir tu `package.json`, y lo que da a cada paquete, el `package.json` que ese paquete trae en su tarball. Sí puede elegir una versión antigua que aún cumpla el rango: para eso está `pmblood audit`.
- **Un repositorio no puede traer su propio `node_modules`:** pmblood solo da por bueno el que hizo en esta máquina.
- **Un proyecto no puede alterar los paquetes de otro:** el nombre de cada paquete en el almacén sale de su contenido y del de todo lo que usa, y pmblood lo calcula siempre, sin fiarse del lockfile.
- **Espera de 24 horas:** `lock`, `add`, `remove` y `update` ignoran versiones recién publicadas, salvo con `--now`.
- **Rechaza tarballs** con rutas o enlaces hacia fuera de su carpeta, de más de 1 GiB, o de más de 2 GiB descomprimidos.
- **Todo o nada:** si se corta la conexión, pide otra vez lo que falta, y si aun así algo falla, el `node_modules` anterior sigue igual.
- `pmblood verify` busca archivos del almacén que hayan cambiado. Encuentra accidentes, no a un atacante que ya pueda escribir en tu carpeta personal.

El TLS lo hace `curl`, porque el de Blood no está auditado. El SHA-512 sí es el de Blood.

## Qué no hace todavía

- Elegir versiones sin npm.
- Paquetes de npm que dependen de una carpeta de tu propio repositorio.
- Dependencias de git o de carpetas, lockfiles v1, paquetes sin SHA-512.
- Registros privados con contraseña o token.
- Windows. macOS no se ha probado.

## Desarrollo

```sh
blood check && blood test && blood lint
tests/compare-with-npm.sh   # cada paquete encuentra las mismas versiones y archivos que con npm
tests/shared-store.sh       # daña, borra y mueve cosas, y comprueba que se recupera
tests/broken-network.sh     # instala con descargas que se cortan
node tests/hostile.js       # tarballs, lockfiles y repositorios maliciosos
```

GitHub ejecuta todo esto en cada cambio.

| Archivo | Qué hace |
|---|---|
| `main.blood` | Comandos y opciones |
| `lock.blood` | Lee, escribe y comprueba `pmblood.lock` |
| `npm.blood` | Convierte `package-lock.json` |
| `semver.blood`, `spec.blood` | Versiones y rangos, con las reglas de npm; qué puede pedir un `package.json` |
| `graph.blood` | Elige los paquetes de esta máquina y les da nombre en el almacén |
| `install.blood` | Orden de la instalación y cambio de `node_modules` |
| `store.blood` | Descarga, comprueba, descomprime y prepara los paquetes |
| `run.blood`, `audit.blood`, `upkeep.blood` | `run`, `exec` y `rebuild`; `audit`; `verify` y `prune` |
| `posix.blood` | Llamadas al sistema |

## Licencia

[MIT](LICENSE). Proyecto independiente, sin relación con npm ni con los autores de Blood.
