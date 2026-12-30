# Cambios

## 0.1.0

Primera versión de pmblood, un gestor de dependencias para proyectos de npm escrito en Blood.

- Instala 613 paquetes en 8 ms con todo en caché. Bun tarda 79 ms, pnpm 251 ms y npm 8,8 s. [Cómo se ha medido](https://github.com/byneur/pmblood#rendimiento).
- Elige las versiones por su cuenta, con las reglas de npm, y no necesita npm.
- Guarda cada paquete una sola vez para todos tus proyectos.
- Nunca ejecuta scripts de instalación, y espera 24 horas antes de aceptar una versión recién publicada.

[Cómo instalarlo](https://github.com/byneur/pmblood#instalar-pmblood). Los ejecutables sirven para cualquier Linux x64 o arm64 con `curl` 7.75 o posterior.

Es experimental. Todavía no admite dependencias de git, registros con contraseña ni Windows, y no se ha probado en macOS.
