# Etapa 1 — Mapa de integración y dependencias de MOMENTIA

**Fecha de corte:** 2026-11-29  
**Repositorio:** `maki98-sys/MOMENTIA`  
**Rama auditada:** `main`  
**Commit auditado:** `b401d505002e97b6fcf4efec66e4a4a29ac62946`  
**Propósito:** establecer el mapa de lo existente, las conexiones, los vacíos, los riesgos y el orden de cierre antes de implementar la Etapa 2.

## 1. Resultado ejecutivo

La revisión del árbol completo de `main` encontró **313 archivos**, **68 migraciones PostgreSQL**, una aplicación móvil Expo/React Native y **12 suites E2E PostgreSQL**. La API registra 18 módulos de dominio en `AppModule`, además de configuración, persistencia y health.

El backend tiene una base funcional considerable y numerosas pruebas de autorización, concurrencia, privacidad y ciclo de vida. El problema principal no es que todo esté aislado: existe integración interna entre varias áreas, pero **no hay todavía recorridos completos de producto que conecten backend, móvil, almacenamiento local y sincronización**. Algunas pantallas móviles son marcadores de posición, y la PWA, LAN y publicación no están implementadas.

El inventario de esta etapa queda cerrado como mapa de trabajo. Los problemas técnicos encontrados se convierten en tareas de las etapas siguientes; no se marcan como resueltos por haber sido documentados.

## 2. Evidencia de repositorio y CI

| Elemento | Evidencia en el commit auditado |
|---|---|
| Árbol del repositorio | 313 archivos; árbol completo, no truncado |
| API | NestJS, TypeScript, prefijo global `/api/v1` |
| Módulos de dominio | 18 registrados en `AppModule` |
| Base de datos | 68 migraciones SQL numeradas |
| Persistencia local | SQLite inicial en app y esquema local versionado |
| E2E | 12 archivos de suites PostgreSQL |
| App móvil | Expo SDK 54 / React Native 0.81 / TypeScript |
| CI del commit | Checks `api` y `coverage` completados con éxito |
| Alcance de esos checks | API, migraciones en el pipeline API, unitarias, E2E PostgreSQL, build y worker; cobertura |
| No ejecutado por este commit | Workflow específico móvil y workflow separado de base de datos, porque el cambio de este commit no modificó esas rutas |

La aprobación de esos dos checks no equivale a certificar la app Android/iOS ni el modo offline.

## 3. Mapa de dominios y dependencias

| Dominio | Código existente | Depende principalmente de | Estado de integración observado |
|---|---|---|---|
| Identidad y sesiones | OIDC, verificación de tokens, identidades, sesiones, dispositivos y retención | PostgreSQL; proveedor OIDC externo | Backend implementado; UI móvil de autenticación pendiente |
| Perfiles | Perfil privado/público y preferencias | Identidad, privacidad, multimedia para avatar | API registrada; pantalla móvil conectada no demostrada |
| Espacios y membresías | EVENT/COUPLE/CIRCLE, roles, estados, solicitudes de ingreso | Identidad, PostgreSQL, invitaciones | Base compartida para varias experiencias |
| Invitaciones | Crear, listar, revocar, previsualizar y aceptar | Espacios, membresías, identidad | API existente; QR/deep links y flujo invitado móvil/web pendientes |
| Eventos y RSVP | Detalles de evento, ciclo de vida y respuestas | Espacios, membresías, invitaciones | Backend parcial; recorrido móvil completo no conectado |
| Álbumes | Álbumes por espacio, elementos y reglas de acceso | Espacios, membresías, multimedia | Integración de dominio presente; UI de álbum móvil pendiente |
| Multimedia | Uploads, partes reanudables, finalización, assets, variantes, almacenamiento local/S3, procesamiento y limpieza | Identidad, PostgreSQL, object storage, worker | Backend con pruebas de ciclo de vida; flujo móvil no termina en álbum/timeline |
| Timeline | Lecturas y entradas cronológicas | Espacios, posts, álbumes, multimedia, permisos | API existente; consumidor móvil funcional pendiente |
| Social | Relaciones, seguidores, bloqueos, posts, comentarios, reacciones y feed | Identidad, perfiles, permisos, timeline y moderación | API y autorización parcial; pantallas de feed y publicación móvil pendientes |
| Parejas | Invitaciones específicas, consentimiento mutuo y diario privado | Identidad, espacios COUPLE, membresías, privacidad | Backend parcial; experiencia móvil completa pendiente |
| Círculos | Reutiliza espacios CIRCLE, membresías, roles, invitaciones y álbumes | Identidad, espacios, membresías, multimedia | Modelo/API reutilizable; pantalla móvil sigue siendo placeholder |
| Sincronización | Push de operaciones, pull, snapshots, checkpoints, cursores y filtros de visibilidad | PostgreSQL, triggers de migraciones, identidad, permisos, cliente local | Backend desarrollado y E2E de autorización; motor móvil completo no conectado |
| Notificaciones | Bandeja, preferencias, worker y entrega | Eventos de dominio, dispositivos/tokens push, proveedor push | Backend parcial; entrega externa y UI móvil por completar |
| Social Audio | Sesiones, participantes, heartbeat, cola, votos, playback, gateway y worker | Espacios, membresías, Redis, WebSocket y proveedor musical autorizado | Backend avanzado; SDK/reproducción móvil y proveedor aún pendientes |
| Moderación | Reportes, casos y acciones de moderación | Identidad, posts, comentarios, espacios y auditoría | API presente; herramientas administrativas y flujo operativo incompletos |
| Billing y cuotas | Planes, entitlements, webhooks, worker y eventos de pago | Identidad, almacenamiento, proveedor de pago | Backend parcial; proveedor, checkout y experiencia de planes no cerrados |
| Privacidad | Exportación, solicitud/cancelación de borrado, worker y purga | Identidad, multimedia, storage, sesiones, audio y notificaciones | Ciclo backend con E2E; políticas externas/operativas por cerrar |
| Health y base de datos | Health, pool PostgreSQL, configuración y apagado ordenado | Configuración/secretos y PostgreSQL | Base técnica presente; despliegue y observabilidad de producción pendientes |

## 4. Grafo de dependencias funcionales

Las flechas indican dependencias de producto que deben probarse de extremo a extremo; no significan que exista una llamada directa entre servicios en cada caso.

```text
IDENTIDAD / SESIONES
       |
       v
PERFILES ---- RELACIONES / BLOQUEOS
       |                 |
       v                 v
ESPACIOS (EVENT / COUPLE / CIRCLE) <---- MODERACIÓN
       |
       +----> MEMBRESÍAS / ROLES / SOLICITUDES
       |                    |
       v                    v
INVITACIONES / RSVP ---- PERMISOS DE CONTENIDO
       |                    |
       +----------+---------+
                  |
                  v
             ÁLBUMES
                  |
                  v
CAPTURA LOCAL -> UPLOADS -> STORAGE -> WORKER -> ASSETS READY
                  |                           |
                  +---------------------------+
                                              v
                                      TIMELINE / FEED
                                              |
                                              v
                                  NOTIFICACIONES / SYNC
                                              |
                                              v
                                      CLIENTE MÓVIL

PAREJAS: identidad -> invitación/consentimiento -> espacio COUPLE
         -> membresía doble -> diario privado -> sync autorizado

SOCIAL: identidad/perfil -> relaciones/bloqueos -> posts/comentarios/
        reacciones -> feed/timeline -> moderación -> sync/notificaciones

SOCIAL AUDIO: espacio/membresía -> sesión -> Redis/WebSocket/worker
              -> cliente móvil y proveedor musical autorizado

PRIVACIDAD: identidad -> exportación/borrado -> sesiones/dispositivos
            -> audio/notificaciones/media/storage -> purga

BILLING: identidad -> plan/cuotas/entitlements -> proveedor/webhook
         -> límites de almacenamiento y operaciones
```

## 5. Conexiones compartidas que deben cerrarse una sola vez

| Conexión transversal | Áreas que desbloquea | Trabajo requerido |
|---|---|---|
| Identidad + sesión + estado de cuenta | Todos los dominios privados | Confirmar contrato móvil, refresh, revocación, cuenta suspendida y estados de error |
| Espacio + membresía + rol + bloqueo | Eventos, círculos, parejas, álbumes, audio, timeline | Unificar pruebas de permisos y revocación inmediata; evitar reglas divergentes |
| Upload + storage + worker + estado READY | Captura, álbumes, timeline, feed y sync | Completar el recorrido desde bytes hasta asset procesado y visible |
| Eventos de dominio + outbox/notificaciones | Invitaciones, membresías, comentarios, RSVP y audio | Verificar productores, persistencia, workers, reintentos y preferencias |
| Triggers/cursor + snapshot/pull + cliente local | Feed, timeline, espacios, perfiles, álbumes y privacidad | Conectar la cola local con el contrato de sync y resolver conflictos/revocaciones |
| Bloqueos/visibilidad + lectura/snapshot | Social, perfiles, timeline, sync, parejas y media | Validar la misma regla en REST, snapshots y contenido almacenado |
| Borrado + colas de limpieza | Cuenta, media, audio, notificaciones y storage | Mantener purga idempotente, reintentable y sin objetos huérfanos |

## 6. Mapa de cliente móvil

Archivos de la app identificados:
- Expo Router y navegación por pestañas.
- Cliente HTTP tipado y token store con SecureStore.
- SQLite con `sync_operations`, `media_drafts` y `cached_entities`.
- Captura/selección de imagen y persistencia local.
- Sincronización manual de borradores multimedia mediante la API.

Estado real observado:
- Las pantallas de eventos, audio, círculos y pareja usan el componente genérico `ExperienceScreen` y describen funciones pendientes de conectar.
- La pantalla de captura guarda una foto local y permite iniciar sincronización manual.
- El flujo móvil de medios no asocia todavía la carga con un evento/álbum y no demuestra el recorrido completo hasta timeline/feed.
- La tabla `sync_operations` existe, pero no se encontró un motor completo de operaciones offline que procese dependencias, backoff, conflictos, revocaciones y reanudación al reiniciar.
- La sincronización de borradores es secuencial/manual; no equivale a sincronización automática en background.
- No se encontraron pruebas UI E2E de Android/iOS ni builds firmadas en el inventario.
- No hay directorio de PWA de invitados en el árbol auditado.
- No hay implementación LAN/local peer-to-peer identificada.

## 7. Inventario de validación existente

Las 12 suites E2E identificadas cubren:
1. Ciclo de identidad OIDC y vinculación de identidades.
2. Rotación, revocación y reutilización de refresh tokens.
3. Autorización de invitaciones y membresías.
4. RSVP de eventos y visibilidad de agregados/detalles.
5. Listado de membresías con bloqueos/espacios cerrados.
6. Privacidad de assets multimedia entre cuentas.
7. Carga multimedia por partes, checksum, expiración y limpieza.
8. Autorización del diario de pareja.
9. Posts, comentarios, bloqueos y detalle social.
10. Autorización de sesiones Social Audio.
11. Exportación y borrado de cuenta.
12. Snapshots de sincronización, paginación y revocación de acceso.

Los títulos revisados suman aproximadamente 70 escenarios E2E en esos archivos. Además existen pruebas unitarias de servicios/controladores y checks de cobertura.

**Vacío principal:** las suites son valiosas pero están organizadas por capacidades y no sustituyen un escenario integrado que cree usuarios, espacio, invitación, membresía, carga, procesamiento, álbum/timeline y lectura autorizada desde una segunda cuenta. Tampoco prueban el cliente móvil, modo avión, LAN, PWA o publicación.

## 8. Ramas y PR pendientes de reconciliación

En el momento de la auditoría hay tres PR abiertos (#1, #10 y #38) con base `docs/arquitectura-y-alcance-v1`, no `main`. También existen ramas feature/audit/fix históricas.

Decisión:
- No hacer merge directo de esas ramas a `main`.
- Comparar cada rama contra el commit actual de `main`.
- Revisar archivos y commits exclusivos, conservar cambios útiles y evitar reemplazar implementaciones más nuevas.
- Integrar selectivamente solo después de comprobar duplicados, conflictos, tests y finalidad.
- El PR #80 ya fue integrado en el commit auditado y sus checks API/cobertura están verdes.

La auditoría de integración histórica documentada en `docs/merge-audit-main-2026-11-29.md` registra la revisión de los 11 commits y la preservación del historial. Ese antecedente no reemplaza la comparación de los PR abiertos actuales.

## 9. Riesgos, vacíos y decisiones que pasan a las siguientes etapas

| ID | Hallazgo | Etapa de resolución |
|---|---|---|
| R1 | Flujos backend no están unidos en un recorrido funcional de evento a foto compartida | Etapas 2–4 |
| R2 | App móvil aún contiene pantallas placeholder y no consume las experiencias principales | Etapa 7 |
| R3 | Sync móvil no implementa cola completa, reintentos, backoff, conflictos ni reconciliación robusta | Etapa 7 |
| R4 | Captura/upload móvil no demuestra asociación a espacio, álbum y timeline | Etapas 3 y 7 |
| R5 | PWA invitado ausente | Etapa 7 |
| R6 | LAN/peer-to-peer ausente | Etapa 7 |
| R7 | Social Audio móvil/proveedor autorizado incompleto | Etapas 6–7 |
| R8 | Billing, checkout, cuotas y proveedor no están cerrados como producto | Etapa 8 |
| R9 | Administración y operación de moderación no tienen panel completo | Etapa 8 |
| R10 | Despliegue, monitoreo, publicación, builds firmadas y pruebas de dispositivo pendientes | Etapas 8–9 |
| R11 | PRs abiertos apuntan a rama base distinta de main y requieren reconciliación | Etapas 2–8, según cambios |
| R12 | Porcentajes anteriores no comparten una única matriz verificable; el 27% del archivo y el 48% mencionado anteriormente no se deben promediar | Recalcular tras matriz de requisitos y entregables |

## 10. Ruta de cierre por etapas

La secuencia queda fijada así:

1. **Mapa completo y dependencias:** inventario, grafo, conexiones, vacíos, ramas y plan de ejecución. Esta etapa.
2. **Cimientos compartidos:** identidad, perfiles, espacios, membresías, roles, invitaciones y permisos.
3. **Motor multimedia completo:** captura, cargas, almacenamiento, procesamiento, variantes, álbum y timeline.
4. **Experiencias colaborativas:** eventos, RSVP, círculos, parejas, invitaciones y privacidad.
5. **Experiencia social:** relaciones, posts, feed, comentarios, reacciones y moderación.
6. **Procesos y tiempo real:** workers, notificaciones, WebSockets, presencia y Social Audio.
7. **Móvil, offline y LAN/PWA:** recorridos conectados, persistencia, sync, conflictos, pruebas sin red, invitados y conexión local.
8. **Comercial y operación:** billing, cuotas, administración, seguridad operacional, backups y despliegue.
9. **Validación integral:** pruebas unitarias, integración, contrato, E2E, seguridad, carga, Android/iOS, offline y regresión.

### Criterio para declarar terminada cada etapa

Una etapa solo pasa al 100% cuando:
- Cada entregable de su alcance tiene implementación o decisión cerrada.
- Las dependencias de entrada y salida están identificadas.
- No quedan bloqueos ocultos dentro de su alcance.
- Los cambios tienen pruebas apropiadas y CI verde.
- La evidencia y el estado se actualizan en el control maestro.
- Las tareas externas (credenciales, proveedor, dispositivo, revisión legal) están claramente preparadas y no se presentan como terminadas si requieren una acción externa.

## 11. Cierre de Etapa 1

**Estado: 100% — mapa e inventario de Etapa 1 completados.**

Este 100% se refiere exclusivamente a la entrega de análisis y planificación de esta etapa: repositorio, dominios, dependencias, cliente móvil, suites E2E, CI, ramas y vacíos identificados. No significa que los problemas listados ya estén corregidos ni que el proyecto global esté terminado.

**Siguiente etapa autorizada por el plan:** Etapa 2 — cerrar los cimientos compartidos en un recorrido transversal, empezando por identidad/sesiones y siguiendo con espacios, membresías, invitaciones y permisos.
