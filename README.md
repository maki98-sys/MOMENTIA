# MOMENTIA

MOMENTIA es una plataforma móvil y web para capturar, organizar, compartir y revivir recuerdos mediante experiencias sociales, privadas y colaborativas.

## Experiencias del producto

1. **Social:** perfiles, publicaciones, feed, seguidores/conexiones, reacciones y comentarios.
2. **Eventos y grupos:** álbumes colaborativos, invitaciones por QR/enlace, RSVP y galería cronológica.
3. **Parejas:** espacio privado y diario fotográfico cifrado; la UI completa y el ciclo de claves aún están pendientes.
4. **Círculos privados:** espacios cerrados para familia y amistades, con miembros, roles, álbumes y permisos.
5. **Social Audio:** sesiones, cola, votos y presencia en tiempo real están implementados parcialmente; la reproducción sincronizada real requiere proveedor y reproductor autorizados.

## Arquitectura actual

- Android/iOS: Expo, React Native y TypeScript.
- Invitados de eventos: PWA TypeScript.
- Backend: NestJS sobre Node.js 22+.
- Datos: PostgreSQL; SQLite en móvil para cola/caché local.
- Multimedia: API + worker separado con FFmpeg/Sharp y adaptadores local/S3.
- Tiempo real: WebSockets; Redis disponible como integración para escenarios multi-instancia.
- Push: base de notificaciones y Expo Push; activación productiva requiere configuración externa.

## Estado real del desarrollo

El repositorio ya contiene una API modular con pruebas unitarias y E2E, una app móvil con pantallas y persistencia offline, una PWA de invitados y protocolos LAN autenticados. La carga móvil de fotografías usa multipart reanudable con fragmentos de 4 MiB y hash incremental.

**El producto no está listo para producción ni para publicación.** Persisten integraciones móviles de extremo a extremo, validación física Android/iOS, diario de pareja, reproducción real de Social Audio, ACK/reanudación LAN, configuración productiva, hardening externo y procesos de lanzamiento.

La fuente actual de estado es [la auditoría integral del 2026-12-05](docs/audits/full-project-audit-2026-12-05.md). Los informes anteriores se conservan como historial y no deben utilizarse para inferir el porcentaje actual.

## MVP y criterios de entrega

- [Puerta de aceptación del MVP](docs/mvp-release-gate.md): alcance de la primera beta controlada, recorridos críticos, criterios verificables y funciones aplazadas.

## Documentación

- [Visión y alcance](docs/00-vision-y-alcance.md)
- [Requisitos funcionales](docs/01-requisitos-funcionales.md)
- [Arquitectura técnica](docs/02-arquitectura-tecnica.md)
- [Modelo de dominio y datos](docs/03-modelo-dominio-y-datos.md)
- [API y tiempo real](docs/04-api-y-tiempo-real.md)
- [Offline, sincronización y multimedia](docs/05-offline-sync-y-multimedia.md)
- [Seguridad y privacidad](docs/06-seguridad-y-privacidad.md)
- [Social Audio](docs/07-social-audio.md)
- [Carga y transferencia multimedia](docs/08-media-upload-transfer.md)
- [Roadmap y calidad](docs/08-roadmap-y-calidad.md)
- [Decisiones pendientes](docs/09-decisiones-pendientes.md)
- [Auditoría integral base](docs/audits/full-project-audit-2026-12-05.md)
- [Addendum técnico 12-12-2026](docs/audits/addendum-2026-12-12-pr311-313.md)
- [Control maestro actualizado](PROJECT-STATUS.md)
- [Generación de APK Android debug](apps/mobile/README.md#generar-apk-de-prueba-android)

## Desarrollo local

- API: `cd services/api && npm install && npm run start:dev`.
- Worker: `cd services/media-worker && npm install && npm run dev`.
- Móvil: `cd apps/mobile && npm install && npm run start`.
- PWA invitado: `cd apps/guest-web && npm test && npm run check`.
- Migraciones PostgreSQL: `DATABASE_URL="postgres://..." bash database/scripts/migrate.sh`.

Requisitos y variables por paquete se documentan en sus README. No guardar secretos en el repositorio ni compartirlos por chat.
