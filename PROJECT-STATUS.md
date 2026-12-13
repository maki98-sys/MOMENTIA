# MOMENTIA — Control maestro de desarrollo

**Versión:** 1.1  
**Repositorio:** `maki98-sys/MOMENTIA`  
**Rama de referencia:** `main`  
**Última actualización de estado:** 2026-12-13. Evidencias recientes de PR #373, #376 y documentación #375/#377 integradas. HEAD de referencia actual: `60d21f28e397de1ad10a8335cd488f31cdc332ad`. PR #333 cierra la revocación durante transferencias multimedia activas; PR #334 limita concurrencia para proteger el pool PostgreSQL. CI post-merge API y cobertura de ambas PR completado con `success` (API #334 run `48998171029`; coverage #334 run `48998171087`). Auditoría adicional de RSVP, álbumes, privacidad, social y sesiones documentada en el addendum. Workflow Android Debug APK preparado, pendiente de URL HTTPS de staging y secreto Firebase. El último valor provisional comunicado es 46.5%; no equivale a una nueva medición ponderada. La matriz trazable sigue pendiente.


> **Aviso de vigencia — 2026-12-13:** las tablas de fases, porcentajes y módulos que siguen son cortes históricos, no el estado actualizado de cada entrega. Los addenda `docs/audits/addendum-2026-12-12-pr314-322.md` y `docs/audits/addendum-2026-12-12-pr337-341.md` registran cambios posteriores y sus workflows. No reportar el 35.18%, 37% ni otros porcentajes antiguos como avance vigente. La próxima medición global se calculará desde una matriz trazable de requisitos, código y CI. Las pruebas físicas, APK y descargas se registrarán aparte como aceptación de dispositivo; no se descontarán del porcentaje de trabajo de código que puede completarse antes.

> Este archivo es la fuente única del avance. Los porcentajes se actualizan solo cuando existe código, pruebas y evidencia verificable. Documentar una función no significa que esté programada.

## 1. Reglas de ejecución

- El objetivo es entregar la aplicación completa, no solo especificaciones.
- El trabajo se ejecuta por fases y módulos, con commits pequeños y comprobables.
- Orden de ejecución vigente: base de datos → backend → frontend → offline/sincronización → integración y calidad. Los contratos se diseñan temprano; la persistencia PostgreSQL se establece antes de construir servicios que dependan de ella.
- Ninguna fase se marca completa por haber creado archivos: requiere implementación, pruebas y criterios de aceptación.
- No se fusiona a `main` sin revisión de cambios y comprobaciones.
- No se inventa avance. Los porcentajes se basan en tareas aceptadas, no en estimaciones optimistas.
- El trabajo que requiera credenciales, secretos, cuentas de proveedores, dispositivos físicos, publicación o aprobación legal se identifica como dependencia externa; se prepara todo lo que pueda hacerse sin esas acciones.

## 2. Distribución global de avance

Los pesos globales suman 100%. El porcentaje se recalculó el 2026-11-18 con evidencia de código y CI, y es una estimación ponderada conservadora: una fase parcial no equivale a producto listo para usuarios.

| Fase | Peso global | Avance estimado al 2026-12-05 | Aporte global |
|---|---:|---:|---:|
| 0. Arquitectura y especificación | 8% | 45% | 3.60% |
| 1. Modelo y diseño de datos | 8% | 90% | 7.20% |
| 2. Backend | 22% | 48% | 10.56% |
| 3. Frontend móvil y web | 20% | 27% | 5.40% |
| 4. Offline y sincronización | 14% | 20% | 2.80% |
| 5. Integración end-to-end | 10% | 25% | 2.50% |
| 6. Calidad y seguridad | 12% | 25% | 3.00% |
| 7. Lanzamiento | 6% | 2% | 0.12% |
| **Total global ponderado** | **100%** | | **35.18% ≈ 35%** |

**Cómo interpretar el 35.18%:** representa una estimación ponderada del trabajo técnico aceptado o presente en `main`, no una aplicación terminada ni un porcentaje de funcionalidades disponibles al público. La actualización incorpora la PWA invitada, la carga reanudable y de memoria acotada, avances de LAN y protección de rutas. El frontend aún no tiene los recorridos integrales de las experiencias principales; el motor offline, la integración móvil y el lanzamiento siguen siendo los mayores vacíos. Los criterios y límites están detallados en `docs/audits/project-audit-2026-12-05.md`.

**Criterio:** el avance de cada fase se estima a partir de entregables presentes, cobertura funcional y evidencia de pruebas. Los módulos documentados, pendientes de proveedor o sin prueba se mantienen parciales o en cero. La cifra se recalculará cuando nuevas entregas pasen CI.

La documentación fundacional inicial ya está escrita en `docs/`; se considera un borrador de partida, no una fase aceptada ni código terminado. Se revisará y ampliará durante la Fase 0.

## 3. Módulos y pesos internos

Los pesos de esta tabla se usan para distribuir el avance dentro de cada fase; no se suman nuevamente al porcentaje global.

### Fase 0 — Arquitectura (8% global)
- Visión, alcance y requisitos: 20% de la fase.
- Arquitectura de software y estructura de repositorio: 20%.
- Contratos API y eventos: 20%.
- Seguridad, privacidad y amenazas: 15%.
- ADR y decisiones de proveedores: 10%.
- Plan de pruebas y criterios de aceptación: 15%.

### Fase 1 — Datos (8% global)

**Avance verificado actual: 90% de la fase (7.2% del proyecto).** Desglose ponderado y conservador:
- Modelo relacional y restricciones: 95% (esquema base, tablas operativas y reglas principales implementadas; falta revisión final de cobertura).
- Migraciones y seeds: 95% (siete migraciones aplicadas en el último intento; runner idempotente; verificación del ledger se está corrigiendo para contar archivos de migración dinámicamente).
- Índices, consultas y paginación: 85% (índices y consultas representativas con EXPLAIN verificados; smoke test sintético de 10.000 entradas y consulta latest-50 completado; falta carga representativa prolongada y ajuste fino).
- Persistencia local SQLite: 85% (esquema y smoke tests pasan; falta política de cifrado/versionado y uso desde la app).
- Retención, exportación y borrado: 70% (tablas y estados de solicitud implementados; los plazos se mantienen desactivados hasta aprobación legal y la ejecución corresponde al backend).
- Pruebas de integridad y migración: 90% (CI PostgreSQL 16 previo pasó integridad, concurrencia, SQLite, seeds, EXPLAIN, backup/restore y smoke test; la última migración 0007 ya se aplicó, pero el chequeo de ledger falló por expectativa fija de seis y se actualizó el workflow para calcular el número de archivos; nueva ejecución pendiente).

- Modelo relacional y restricciones: 25%.
- Migraciones y seeds: 20%.
- Índices, consultas y paginación: 15%.
- Persistencia local y esquema SQLite: 15%.
- Retención, exportación y borrado: 10%.
- Pruebas de integridad y migración: 15%.

### Fase 2 — Backend (22% global)
- Base NestJS, configuración y observabilidad: 8%.
- Identidad, autenticación y sesiones: 12%.
- Usuarios y perfiles: 5%.
- Espacios, membresías, roles e invitaciones: 12%.
- Eventos, álbumes y parejas/círculos: 10%.
- Multimedia, cargas y procesamiento: 12%.
- Social: publicaciones, feed, comentarios y reacciones: 10%.
- Timeline y consultas: 5%.
- Notificaciones: 5%.
- Social Audio y coordinación de sesiones: 8%.
- Moderación, reportes y administración: 5%.
- Billing/cuotas y webhooks: 3%.
- API docs, pruebas y hardening backend: 5%.

### Fase 3 — Frontend (20% global)
- Base de app, navegación, tema y componentes: 10%.
- Registro, login y recuperación: 8%.
- Perfil y ajustes: 5%.
- Inicio/feed social: 10%.
- Crear/capturar/seleccionar fotos: 10%.
- Eventos, invitaciones y álbumes: 12%.
- Parejas y diario privado: 8%.
- Círculos privados: 6%.
- Timeline, galería y visor: 8%.
- Social Audio: 7%.
- Notificaciones y preferencias: 4%.
- PWA para invitados: 5%.
- Accesibilidad, estados, errores y UI responsive: 7%.

### Fase 4 — Offline (14% global)
- Base local y almacenamiento seguro: 15%.
- Cola persistente de operaciones: 20%.
- Cola de cargas multimedia y reanudación: 20%.
- Reintentos, backoff y gestión de conectividad: 10%.
- Resolución de conflictos y permisos revocados: 15%.
- Sincronización incremental y cursores: 10%.
- Caché, limpieza y pruebas modo avión: 10%.

### Fase 5 — Integración (10% global)
- App ↔ API y contratos: 20%.
- API ↔ PostgreSQL/Redis: 20%.
- API ↔ object storage y workers: 15%.
- WebSockets y presencia: 10%.
- Push y enlaces profundos/QR: 10%.
- Integración Social Audio con proveedor autorizado: 10%.
- Pagos/email y otros proveedores elegidos: 5%.
- Pruebas end-to-end en entornos integrados: 10%.

### Fase 6 — Calidad y seguridad (12% global)
- Pruebas unitarias/integración/contrato: 20%.
- E2E y pruebas en Android/iOS: 15%.
- Autorización, BOLA/IDOR y sesiones: 15%.
- Seguridad multimedia y privacidad/EXIF: 10%.
- Rendimiento, carga y consumo de datos/batería: 10%.
- Accesibilidad y compatibilidad: 10%.
- Logs, métricas, alertas y monitoreo: 8%.
- Backups, restauración y respuesta a incidentes: 7%.
- Revisión legal y políticas de publicación: 5%.

### Fase 7 — Lanzamiento (6% global)
- Entornos y despliegue backend: 20%.
- Builds firmados Android/iOS: 20%.
- Beta, pruebas de aceptación y correcciones: 20%.
- Fichas de tienda, privacidad y publicación: 15%.
- Monitoreo, soporte y rollback: 15%.
- Documentación operativa y entrega: 10%.

## 4. Estado de módulos de producto

| Módulo | Estado de implementación | Avance |
|---|---|---:|
| Cuenta, identidad y perfiles | API parcial: OIDC, perfil y cuenta | En verificación |
| Espacios, roles e invitaciones QR/enlace | API parcial: espacios, membresías e invitaciones | En verificación |
| Eventos y álbumes colaborativos | API parcial: álbumes y elementos; falta experiencia móvil | En verificación |
| Parejas y diario privado | API parcial: diario cifrado; falta flujo de consentimiento y cliente | En verificación |
| Círculos privados | API existente mediante espacios, membresías, invitaciones, álbumes y timeline; pruebas adicionales de roles incorporadas | En verificación |
| Red social, feed e interacciones | API parcial: publicaciones, comentarios, reacciones y feed | En verificación |
| Cámara, galería, EXIF y multimedia | API parcial: carga y procesamiento; falta captura móvil | En verificación |
| Timeline y recuerdos | API parcial: consultas y escritura de timeline | En verificación |
| Offline y sincronización | Esquema SQLite y outbox; falta motor móvil | Pendiente |
| Social Audio | API inicial de sesiones, participantes, cola, votación y control host; CI API #44238927772 verde; nueva verificación tras ajuste de índice parcial pendiente; faltan WebSocket, heartbeat, SDK/proveedor autorizado y app móvil | En verificación |
| Notificaciones | API de bandeja, lectura individual/masiva y paginación; ejecución API #44238927772 pasó typecheck, unit tests, build y Docker; CI posterior tras ajuste sigue pendiente | En verificación |
| PWA de invitados | Implementada en alcance de invitaciones, álbumes autorizados y subida multipart; quedan limitaciones de sesión reanudable tras reinicio, vídeo y herramientas de miembro | Parcial; no equivale a app móvil completa |
| Moderación y administración | Esquema de datos; falta API y flujos | Pendiente |
| Monetización y cuotas | Esquema de datos; faltan billing core y proveedores | Pendiente |

## 5. Estructura de carpetas objetivo

La estructura se ajustará al contenido real del repositorio antes de crearla; no se sobrescribirán archivos existentes sin inspección.

```text
MOMENTIA/
├── apps/
│   ├── mobile/                 # React Native / Expo
│   └── guest-web/              # PWA para invitados
├── services/
│   └── api/                    # NestJS
├── packages/
│   ├── contracts/              # DTO, esquemas y tipos compartidos
│   ├── config/                 # configuración compartida
│   └── ui/                     # componentes reutilizables si aplica
├── database/
│   ├── migrations/
│   ├── seeds/
│   └── local/                  # esquema SQLite y evolución local
├── infra/
│   ├── docker/
│   ├── ci/
│   └── deploy/
├── docs/
│   ├── architecture/
│   ├── api/
│   ├── database/
│   ├── security/
│   ├── modules/
│   └── operations/
├── tests/
│   ├── e2e/
│   ├── contract/
│   └── performance/
├── .github/
│   └── workflows/
└── PROJECT-STATUS.md
```

## 6. Criterio de avance

Una tarea se contabiliza como terminada únicamente si:
1. El código está en la rama de trabajo y tiene commit.
2. Compila o ejecuta en el entorno definido.
3. Tiene pruebas pertinentes y pasan.
4. Los permisos y errores están cubiertos.
5. La documentación y criterios de aceptación están actualizados.
6. Existe evidencia reproducible (log CI, prueba, captura o instrucciones verificadas).

**Fórmula:** avance de fase = suma de pesos internos de tareas aceptadas.  
**Avance global = suma de (peso global de fase × avance de fase).**

## 7. Registro de entregas

| Fecha | Entrega | Commit/PR | Pruebas | Estado |
|---|---|---|---|---|
| 2026-11-17 | Documentación fundacional v1 creada en rama de documentación | Ver historial de rama | No aplica a implementación | Borrador documental |
| 2026-11-17 | Base PostgreSQL y SQLite, tres migraciones, restricciones, seeds, consultas y respaldo/restauración | GitHub Actions run #32: success | PostgreSQL 16, SQLite, integridad, concurrencia, EXPLAIN y restore | Verificado |
| 2026-11-17 | Runner de migraciones con ledger e idempotencia | GitHub Actions run #28: success | Aplicación inicial y segunda ejecución sin duplicar cambios | Verificado |
| 2026-11-17 | Inventario de 41 tablas servidor y 10 tablas locales | database/SCHEMA.md | Revisión del esquema y límites de responsabilidad | Documentado |
| 2026-11-17 | Casos negativos de subtipo incompatible y álbum en CIRCLE | GitHub Actions run #32: success | Las dos restricciones rechazan los registros inválidos | Verificado |
| 2026-11-17 | Prueba sintética de 10.000 entradas de cronología y consulta indexada | GitHub Actions run #35: success | Conteo 10.000, índice `timeline_entries_space_time_idx`, consulta latest-50 en 0.023 ms; transacción revertida | Verificado |
| 2026-11-17 | Auditoría automática de columnas SQLite para evitar secretos de autenticación | GitHub Actions run #36: success | Rechaza columnas con nombres token/secret/password/credential/authorization | Verificado |\n| 2026-11-18 | Bootstrap NestJS aceptado: migraciones, typecheck, unit tests, build y Docker | GitHub Actions run #7, commit `d33dfa4` | Todos los pasos completados correctamente | Verificado |\n| 2026-11-18 | ADR-001: estrategia de identidad y autenticación propuesta, pendiente de decisión | `docs/architecture/ADR-001-identity-and-authentication.md` | Revisión de tablas users/auth_identities/auth_sessions y límites de seguridad | Propuesta; no implementada |

## 8. Cierre de Fase 1 y siguiente ejecución

La Fase 1 permanece abierta hasta completar:
1. Revisión final de cobertura de relaciones y restricciones de todas las entidades.
2. Prueba sintética de 10.000 entradas de cronología y consulta latest-50: completada en run #35; el índice esperado fue utilizado. La prueba es un smoke test de carga, no sustituye pruebas de estrés/concurrencia a escala de producción.
3. Revisión de los límites de privacidad y de las operaciones de exportación/eliminación que implementará el backend; los plazos de retención siguen desactivados hasta aprobación legal por mercado.
4. Auditoría automática de columnas SQLite contra nombres de secretos: completada en run #36. El cifrado de archivos locales y la custodia real de credenciales en Keychain/Keystore se implementarán y probarán en las fases móvil/offline.

La Fase 1 sigue en revisión final. El bootstrap del backend ya se ejecutó en paralelo como base técnica y fue aceptado por CI. La siguiente ejecución backend será definir la estrategia de identidad/autenticación y después implementar dominios con autorización comprobable. No se implementará lógica que dependa de una política de retención no aprobada.

**No declarar la aplicación creada hasta tener una versión ejecutable y comprobada en dispositivos/emuladores.**


## 9. Inicio de implementación del backend

**Estado: base técnica creada y aceptada por CI en el HEAD de la rama de trabajo.**

Entregables añadidos:
- Servicio NestJS modular en `services/api`, con TypeScript y configuración validada mediante Joi.
- Pool PostgreSQL administrado por el ciclo de vida de NestJS.
- Endpoints `GET /api/v1/health/live` y `GET /api/v1/health/ready`; readiness ejecuta `SELECT 1` y devuelve 503 si PostgreSQL no responde.
- Seguridad HTTP inicial con Helmet, CORS denegado por defecto y ValidationPipe global.
- Pruebas unitarias de validación de entorno.
- Dockerfile multi-stage con ejecución como usuario no root.
- Workflow `.github/workflows/api-check.yml` que aplica migraciones, instala dependencias, ejecuta typecheck, pruebas, build y build de imagen Docker.

Límites deliberados de esta entrega:
- No se exponen todavía rutas de cuenta, perfiles ni espacios.
- No se ha elegido proveedor de identidad ni se inventará almacenamiento de contraseñas: el esquema actual no contiene hash de contraseña y la decisión de autenticación debe preceder a su implementación.
- No se han activado retención, borrado automático ni políticas de conservación.
- Observabilidad avanzada, trazas, métricas y alertas quedan pendientes.

La aceptación del bootstrap quedó verificada en GitHub Actions run #7 (commit `d33dfa44732f0e44cea3d66ebd9c7ff8ad666c50`): migraciones PostgreSQL, instalación, typecheck, pruebas unitarias, build y build de imagen Docker finalizaron correctamente. Se contabiliza únicamente el 8% de la Fase 2 correspondiente al bootstrap; no se contabilizan aún módulos funcionales. La decisión de proveedor/protocolo de identidad está documentada en ADR-001 y sigue pendiente de aprobación.


## 2026-11-18 — OIDC foundation (in progress)
- User approved managed OIDC as the identity strategy; concrete provider remains unselected.
- Added provider-neutral issuer/audience/JWKS configuration, HTTPS-only OIDC endpoints, JOSE JWT verification with RS256/ES256 allowlist, bearer guard and principal contract.
- Added configuration tests and bearer-guard unit tests; AuthModule is registered but guard is not global and no private product routes are exposed.
- Added implementation boundary and integration sequence in `services/api/src/auth/README.md`.
- CI run #44210416238 was queued at the time of this update; do not count this work as accepted until CI is green. Account mapping, MOMENTIA sessions, refresh rotation, revocation and resource authorization remain unimplemented.


## 10. Actualización de implementación — 2026-11-18

Esta sección corrige el inventario inicial de módulos del apartado 4, que quedó desactualizado cuando avanzó la implementación backend.

### Estado comprobado en la rama de trabajo
- Repositorio: `maki98-sys/MOMENTIA`.
- Rama: `docs/arquitectura-y-alcance-v1`.
- La rama `main` no contiene todavía este desarrollo; no fusionar automáticamente.
- La estructura contiene `services/api`, `database` y `docs`; no existe aún `apps/mobile`, `apps/guest-web` ni `packages`.
- El backend incluye módulos NestJS para health, auth, profile, spaces, invitations, memberships, social, timeline, albums, media y couple-journal.
- La base de datos contiene seis migraciones PostgreSQL y un esquema SQLite local de 10 tablas.
- La API usa guard OIDC y resolución de identidad; la decisión final del proveedor de identidad sigue pendiente.
- El módulo couple-journal almacena ciphertext y nonce, no texto plano; la gestión de claves y cifrado del lado cliente siguen pendientes.
- El módulo de notificaciones incluye bandeja por usuario, filtro de no leídas, marcar una/todas como leídas y cursor estable por fecha + UUID. La API fue incluida en los workflows de backend; el CI de la rama se sigue verificando tras los últimos commits.
- CI API #44238927772 terminó correctamente: migraciones, typecheck, unit tests, build y Docker. La ejecución de base de datos #44238922792 falló únicamente en el conteo fijo del ledger (esperaba 6, había 7); el workflow se corrigió para comparar contra el número de archivos de migración. La nueva ejecución #44239290972 está pendiente.

### Siguiente orden de trabajo
1. Cerrar CI del módulo de notificaciones y corregir cualquier fallo.
2. Actualizar y auditar contratos/autorización de los dominios existentes.
3. Implementar backend de eventos/círculos y Social Audio con pruebas de permisos.
4. Definir e implementar sincronización y notificaciones push.
5. Crear la aplicación React Native/Expo Android+iOS y conectar contratos reales.
6. Implementar SQLite cifrado, outbox, reintentos y sincronización incremental en el cliente.
7. Construir PWA de invitados y completar pruebas end-to-end.

No se asigna un nuevo porcentaje global hasta recalcular las tareas ponderadas y aceptar las pruebas de esta entrega.


### Actualización adicional — círculos y control de membresías
- Se verificaron las rutas existentes para crear y consultar círculos, administrar miembros, invitar, aceptar invitaciones, álbumes y cronología.
- Se documentó el contrato en `docs/06-circles-and-memberships.md`.
- Se añadieron pruebas unitarias para acceso de miembros, jerarquía de roles, prevención de autoexpulsión y restricciones del propietario.
- La nueva suite se encuentra pendiente de CI. La transferencia de propiedad, solicitudes de ingreso/aprobación, moderación y cliente móvil siguen pendientes.


### Actualización — Social Audio y CI de migraciones (2026-11-18)
- Se creó y registró `AudioModule`: creación/consulta de sesiones, entrada/salida, cola de pistas por referencia externa, votaciones y control de reproducción exclusivo del anfitrión.
- Se añadió `audio.service.spec.ts` con validación de identificadores/proveedores, control de anfitrión y votos inválidos.
- Se añadió migración `0007_audio_participant_uniqueness.sql` con índice único parcial para participantes sin dispositivo.
- El CI API #44238927772 terminó correctamente (migraciones, typecheck, pruebas unitarias, build y Docker). Después se ajustó el target de conflicto SQL para usar el índice parcial; el workflow API #44239313944 está pendiente de resultado.
- El CI de base de datos #44238922792 falló porque el workflow esperaba exactamente seis migraciones aunque ya existían siete. Se corrigió el chequeo para calcular el total desde los archivos SQL; #44239290972 está pendiente.
- La documentación del contrato y límites está en `docs/07-social-audio-api.md`.
- Social Audio aún no transmite música ni sincroniza audio real entre teléfonos: faltan WebSocket, heartbeat, cliente móvil y SDK/proveedor con derechos de reproducción.


## 2026-11-18 — Actualización de verificación y presencia Social Audio

- CI de base de datos #44239437698: **success** en commit `4a089cbc718d30f4be7253aae2b17d365ea00d68`. Pasaron migraciones, idempotencia, ledger, integridad, seeds, planes de consulta, smoke test de 10.000 entradas, backup/restore, SQLite y concurrencia COUPLE.
- CI API #44239437933: **success** en el mismo commit. Pasaron migraciones, typecheck, unit tests, build y contenedor Docker de producción.
- Se corrigió el test de backup/restore para comparar el ledger con el número real de archivos SQL, en lugar de fijarlo a seis.
- Social Audio: agregado `POST /audio-sessions/:sessionId/heartbeat`. Solo renueva presencia cuando la sesión está activa, el participante no ha salido y la membresía del espacio sigue activa. No incrementa la versión de playback.
- Se añadieron pruebas unitarias de heartbeat válido y participación inactiva.
- CI API #44239760139 está **in_progress** para el commit `9cec1022e5f1aada7060133fb854271f6c125eea`; todavía no se contabiliza como aprobado.
- La presencia sigue siendo REST. WebSockets, reconexión automática, timeout/limpieza de participantes y sincronización real entre clientes siguen pendientes. La API no transporta audio ni inicia reproducción musical en dispositivos.

## 2026-11-18 — Social Audio realtime gateway

- API CI #44239760139 aprobó el heartbeat REST y sus pruebas: **success** (commit `9cec1022e5f1aada7060133fb854271f6c125eea`).
- Se añadieron dependencias NestJS WebSockets / Socket.IO al manifiesto de API.
- Se creó namespace `/audio` con transporte WebSocket y autenticación OIDC en el handshake.
- Eventos de sesión: unirse, salir, heartbeat, snapshot y errores. El gateway verifica la membresía antes de unir un socket a una sala.
- Los cambios de playback, cola, votos y participantes hechos por REST publican snapshots a los sockets conectados.
- CI de esta implementación todavía debe ejecutarse y aprobarse.
- Límite: difusión en memoria para una instancia. Redis adapter, limpieza de presencia al desconectar/expirar, cliente móvil y SDK de música siguen pendientes.

- Primera validación del gateway detectó un error de tipado en el snapshot (`server_version`); se amplió el tipo de retorno de `withQueue` y se corrigió la importación de interfaces de ciclo de vida NestJS.
- Las ejecuciones intermedias fueron canceladas por los nuevos commits (concurrency `cancel-in-progress`). La validación más reciente #44240792982 está en cola; no se declara aprobada todavía.

## 2026-11-18 — Primera base de aplicación móvil

- Creada `apps/mobile` con React Native, Expo SDK 54, TypeScript y Expo Router.
- Añadida pantalla inicial que comprueba la API `/health` y la inicialización de SQLite.
- Añadido cliente HTTP centralizado con Bearer token y errores tipados.
- Añadido almacenamiento de token con Expo SecureStore.
- SQLite crea tablas locales para operaciones pendientes y entidades cacheadas. El motor de sincronización aún no está implementado.
- Añadidos permisos/configuración inicial para cámara y galería; todavía no existe el flujo de captura/carga.
- Añadido workflow `.github/workflows/mobile-check.yml` para comprobar compatibilidad Expo y TypeScript.
- No se han ejecutado builds nativos ni pruebas en emuladores/dispositivos.
- CI API: typecheck pasa en el último run observado; la suite estaba ejecutándose. La ejecución anterior falló al cargar `jose` ESM en Jest; el test del gateway fue aislado mediante mocks y la nueva validación está pendiente.

- CI API #44240945920: **success**; migraciones, typecheck, pruebas unitarias y build de imagen Docker completados. La suite de pruebas pasó tras aislar el módulo ESM `jose` en el test del gateway.
- CI móvil inicial #44241083574 detectó que React Native 0.81.4 debía ser 0.81.5 para Expo SDK 54. Se corrigió la versión; nueva ejecución pendiente.
- Añadidas cinco rutas de navegación para Social, Eventos, Parejas, Círculos y Social Audio, con estados iniciales explícitos y sin simular funciones aún no conectadas.

- CI móvil #44241266400: **success**. Expo install compatibility check y TypeScript typecheck completados correctamente tras alinear React Native a 0.81.5.
- La verificación CI confirma instalación de dependencias y tipos; no equivale a un build nativo Android/iOS ni a pruebas en dispositivos.

## 2026-11-18 — Captura local de fotografías

- Añadida ruta `/capture` con solicitud de permisos y acceso a cámara/galería.
- Las imágenes seleccionadas se copian al almacenamiento persistente privado de la app y se registran en SQLite como `LOCAL_ONLY`.
- La pantalla muestra los borradores locales y no afirma que estén subidos.
- El backend de medios todavía no transfiere bytes a object storage; faltan endpoint/adaptador de almacenamiento, confirmación y flujo de sincronización.
- El CI móvil anterior #44241266400 pasó (Expo dependency check y TypeScript) antes de incorporar el flujo de captura; los cambios de captura requieren una nueva validación.

- El primer CI del flujo de captura (#44241552011) detectó una llave sobrante en la pantalla Social; se corrigió en `f21730ae024455bc73db12c75280a4b8e69ff4cd`. El nuevo CI #44241647278 está en ejecución.


## 2026-11-18 — Verificación móvil y transferencia inicial de medios

- CI móvil #44241647278: **success** en commit `f21730ae024455bc73db12c75280a4b8e69ff4cd`. Pasaron instalación, compatibilidad de dependencias Expo y TypeScript tras corregir el error sintáctico de la pantalla Social.
- La aplicación móvil conserva capturas de cámara/galería en almacenamiento privado local y SQLite. No hay sincronización automática todavía.
- Se añadió `PUT /api/v1/media/uploads/:uploadId/content`, autenticado por OIDC, para recibir bytes de un upload previamente creado.
- La transferencia valida ownership, UUID, estado, límite de 50 MiB, tamaño declarado y SHA-256. Los archivos se escriben atómicamente en el adaptador local configurado por `MEDIA_STORAGE_DIR` (por defecto `/var/lib/momentia/media`); la base de datos marca el asset como `quarantined`, no como listo para publicación.
- Se añadieron pruebas negativas de identificador, ownership/no existencia y discrepancia de tamaño.
- **Pendiente de CI:** API #44244678460 se inició para el primer cambio de transferencia; los cambios posteriores de pruebas dispararon una nueva ejecución. No declarar esta transferencia aceptada hasta que el último CI API termine en verde.
- Límites de esta entrega: el controlador todavía almacena el cuerpo en memoria hasta 50 MiB; el adaptador local es para desarrollo/una instancia y no almacenamiento compartido de producción; faltan detección MIME real, escaneo, procesamiento de variantes, limpieza de archivos huérfanos, adaptador S3-compatible y conexión del cliente móvil al flujo de upload.


## 2026-11-18 — Conexión móvil de la carga de fotografías (primera versión)

- CI móvil #44293237038: **success** en commit `f107343db020e5a19b1d0fa394fa6d365c9c94f6`. Pasaron instalación, verificación Expo y TypeScript.
- La app móvil calcula SHA-256 a partir del archivo local, crea la carga con clave idempotente y transfiere los bytes al endpoint autenticado mediante PUT binario.
- SQLite incorpora migración compatible para guardar identificador remoto y último error.
- La pantalla de captura ofrece sincronización manual y muestra los estados local, enviado/en cuarentena y error.
- CI API #44244715376: **success** para el endpoint de transferencia y su validación.
- La sincronización aún no es automática ni reanudable en segundo plano; el cliente lee el archivo completo para calcular el hash; no se ha probado en dispositivos físicos ni en redes intermitentes. El servidor mantiene el archivo en cuarentena y no genera variantes ni URL pública.
- La cifra global ponderada se recalculó a **26.84% (≈27%)** con los pesos de las ocho fases. Es un indicador de avance técnico, no de disponibilidad del producto.


## 2026-11-21 — Actualización verificada de CI, cobertura y auditoría de sincronización

**Rama:** `fix/migration-0036-duplicate-index`  
**Commit evaluado:** `302cf32c241481dd7a64e26c5eacf8b1d64105f9`  
**PR #2:** cambios aún sin merge.

### Evidencia CI

- API: run [44958766152](https://github.com/maki98-sys/MOMENTIA/actions/runs/44958766152) — success.
- Cobertura: run [44958766130](https://github.com/maki98-sys/MOMENTIA/actions/runs/44958766130) — success.
- Base de datos: run [44958766064](https://github.com/maki98-sys/MOMENTIA/actions/runs/44958766064) — success.
- Pruebas API: 21 suites aprobadas, 143 pruebas aprobadas (143/143). Incluye `sync-payload.validator.spec.ts`.
- Base de datos: migraciones e idempotencia aprobadas; backup/restore smoke test: 61/61 migraciones y 65 tablas; SQLite schema smoke test y auditoría de columnas de secretos aprobados; prueba concurrente de membresía COUPLE aprobada.
- Cobertura Jest global: statements 21.48%, branches 20.05%, functions 21.35%, lines 22.92%.

### Entrega de validación de payload sync

- Commit `302cf32c241481dd7a64e26c5eacf8b1d64105f9`.
- Añadidas pruebas de envelope válido/inválido, campos adicionales, lotes 1–50, números no finitos, valores no JSON, tamaño de cadenas, arrays, cantidad de claves, claves de contaminación de prototipo, profundidad y tamaño total.
- Las pruebas se ejecutaron en CI y pasaron.
- Esto mejora la validación de entrada; no certifica la autorización, persistencia, orden, reintentos ni sincronización completa del cliente.

### Hallazgo histórico de seguridad — snapshots de sincronización

**Estado del hallazgo original:** identificado el 21 de noviembre y parcialmente corregido en la actualización del 22 de noviembre que aparece más abajo. El texto siguiente describe el riesgo original; no debe interpretarse como descripción del código actual.

La inspección estática de `SyncService.snapshot()` identificó un riesgo que requiere resolver antes de certificar snapshots paginados como seguros: al crear el snapshot, se materializa información autorizada y se persiste en `sync_snapshot_sessions.data`. Las páginas posteriores recuperan ese contenido congelado por `snapshotId` y `user_id`, sin volver a evaluar todos los permisos de origen. Si después de crear el snapshot se revoca una membresía o cambia una relación/bloqueo/visibilidad, el contenido materializado podría seguir disponible hasta la expiración de la sesión (30 minutos).

- Estado: hallazgo de revisión estática, no explotación demostrada.
- Severidad propuesta: alta por posible exposición de contenido privado tras revocación.
- No se declara resuelto ni se contabiliza como seguridad aceptada.
- Corrección requerida: invalidación fiable de snapshots ante cualquier cambio de autorización relevante o revalidación por sección/registro en cada página. Añadir pruebas de integración PostgreSQL para revocación de membresía, bloqueo, unfollow y cambio de visibilidad entre páginas.
- También probar liberación, expiración, límite de sesiones, paginación y aislamiento entre usuarios.

### Porcentajes

No se modifica el avance global ni el avance ponderado de backend en esta actualización. El control de fase del 18 de noviembre necesita una revisión completa por tareas y aceptación de módulos; el CI de esta entrega solo acredita los pasos descritos arriba. La cobertura de código no se debe interpretar como porcentaje de implementación.



---

## Auditoría backend y base de datos — actualización 2026-11-22

**Alcance de esta actualización:** base de datos, backend, seguridad, migraciones y pruebas. **Frontend excluido deliberadamente** porque todavía no ha comenzado.

### Cambios y verificaciones

- Migraciones corregidas o añadidas: `0036`, `0039`, `0056`, `0061`–`0066`.
- Última verificación de base de datos completada: workflow `44970052087`, commit `995d91f`, resultado **success**. Aplicación de migraciones, repetición/idempotencia, ledger, integridad, smoke test de timeline, backup/restore, SQLite y prueba de membresía COUPLE.
- Última cobertura completada disponible: workflow `44970052062`, commit `995d91f`; **169/169 pruebas unitarias, 24 suites**.
- Cobertura en ese corte: statements **30,29%**, branches **28,33%**, functions **29,24%**, lines **32,26%**. La siguiente ejecución está en curso tras añadir más pruebas y correcciones; estos valores no se presentan como resultado del head actual.
- Se añadieron pruebas PostgreSQL para revocación entre páginas, unfollow, bloqueo, cambio de audiencia, autor suspendido, timeline archivado, cursor, redacción de payloads de pull, expiración, liberación, aislamiento por usuario y límite de sesiones. También se añadió una prueba de serialización de revocación de membresía; su CI está pendiente.
- PR #2 permanece abierto y sin fusionar.

### Correcciones de seguridad y backend realizadas

- Las páginas de snapshot vuelven a consultar los datos con permisos actuales; la sesión ya no conserva una copia JSONB de contenido antiguo.
- El pull incremental entrega metadatos y `payload: null`; el cliente debe refrescar mediante snapshot para no reproducir contenido que pudo perder autorización.
- Se introdujeron bloqueos transaccionales compartidos/exclusivos para coordinar lecturas autorizadas y mutaciones de permisos, incluyendo perfil, membresías, relaciones, bloqueos, espacios, publicaciones, comentarios, álbumes y multimedia.
- Se reforzó Social Audio: cuenta activa, participación persistida al entrar/salir, revocación y expiración de sockets.
- Se reforzaron moderación, exportación de privacidad, notificaciones, registro de dispositivos y manejo de conexiones PostgreSQL.
- El registro de dispositivos ahora exige una clave UUID estable; transferir la instalación a otra cuenta revoca sesiones y entregas push pendientes.

### Pendientes que impiden certificar el backend como completo

1. Terminar la auditoría semántica de las 66 migraciones, dependencias, triggers, restricciones, índices y rutas de escritura; que todas apliquen en CI no sustituye esa revisión.
2. Esperar CI del head actual: TypeScript, pruebas unitarias, E2E PostgreSQL, build, contenedor y database-check.
3. Completar pruebas de concurrencia y autorización para todos los cambios relevantes, no solo membresías.
4. Revisar retención/limpieza de `sync_change_log`, recibos de operaciones sync, snapshots expirados y colas/outbox.
5. Implementar cancelación real de suscripciones externas antes de completar la eliminación de una cuenta; hoy falta el adaptador del proveedor.
6. Integrar proveedor de billing: endpoint/webhook real con verificación de firma, checkout, portal, cancelación y reconciliación.
7. Completar Social Audio con adaptadores y autenticación de proveedores musicales; el backend actual coordina sesiones/cola/estado, pero no implementa la reproducción licenciada en cada teléfono.
8. Completar entrega push con recibos del proveedor y soporte Web Push; actualmente los tokens push están limitados a iOS/Android.
9. Incorporar rate limiting distribuido para endpoints públicos y eventos WebSocket, además de controles de abuso.
10. Ampliar cobertura y pruebas de integración de privacidad, procesamiento multimedia, billing, parejas, eventos, notificaciones y autorización cruzada.
11. Completar la revisión de producción: observabilidad, alertas, rotación de claves, recuperación, almacenamiento de objetos y pruebas de restauración de medios.

**No se asigna porcentaje global de backend** hasta cerrar el inventario de módulos y definir ponderaciones verificables. La cobertura de tests se informa por separado. No se inicia frontend ni se fusiona el PR #2 en esta fase.


---

## Continuación de auditoría backend y base de datos — 2026-11-22 (01:36 UTC)

**Alcance:** backend, PostgreSQL, seguridad, migraciones y pruebas. Frontend sigue fuera de alcance.

### Evidencia de CI en el head `c50bf8f96163d8028b11ad279e458e1d6803b11d`

| Workflow | Run | Resultado |
|---|---:|---|
| API Check | `44971987081` | **success** |
| API Coverage | `44971987083` | **success** |
| Database Check | `44971987104` | **success** |

API Check: TypeScript aprobado, **171/171 pruebas unitarias**, **16/16 pruebas E2E PostgreSQL**, build y contenedor de producción aprobados.

Cobertura del mismo corte: statements **26.55%**, branches **23.45%**, functions **27.19%**, lines **28.65%**. La cobertura es una métrica de pruebas, no un porcentaje de implementación.

Database Check: aplicó las 66 migraciones, repitió el migrador, verificó ledger e integridad, ejecutó query plans, timeline sintético de 10.000 filas, backup/restore, esquema SQLite y prueba de concurrencia COUPLE. Todos los pasos pasaron.

### Correcciones incorporadas después del último informe

- Migraciones `0064` y `0065`: bloqueos transaccionales para ordenar lecturas de snapshots frente a cambios de autorización, incluyendo visibilidad de perfiles.
- Migración `0066`: columna e índice de identidad de instalación con DDL `IF NOT EXISTS`.
- Snapshots: límite de dos sesiones corregido; cursor inicial cero aceptado con secuencia global; expiración E2E respeta la restricción temporal.
- Membresías: orden del bloqueo antes de row locks y parámetros UUID/texto de auditoría tipados correctamente.
- Social: unfollow, respuesta de solicitudes y unblock coordinados con mutaciones de autorización.
- Parejas: lecturas/escrituras de diario coordinadas con revocación de membresía.
- Eventos: resumen y mutaciones RSVP coordinados con autorización; cuentas suspendidas excluidas; parámetros de auditoría tipados.
- Perfil: cambio de visibilidad dentro de transacción con bloqueo exclusivo.
- Invitaciones, moderación, espacios y privacidad: parámetros de metadata JSONB tipados para evitar errores PostgreSQL en ejecución.

### Seguridad de snapshots

La mitigación principal de la carrera concurrente está implementada y ha pasado CI. El snapshot mantiene un bloqueo compartido; los triggers de autorización toman el bloqueo exclusivo antes de cambios relevantes. Las continuaciones reconstruyen el contenido con permisos actuales. No se reutiliza el payload JSONB congelado anterior.

Issue #3 permanece **abierta** deliberadamente. Faltan pruebas específicas de revocación de acceso a álbumes y parejas, prueba concurrente de visibilidad de perfil y revisión de todos los caminos de escritura de autorización. El bloqueo global es una solución conservadora de corrección; falta medir su contención y granularizarlo antes de certificar escalabilidad alta.

### Pendientes de backend y calidad

1. Terminar la auditoría semántica de servicios y controladores aún no revisados integralmente.
2. Añadir pruebas para billing webhook (actualmente sin cobertura propia suficiente) y decidir/integrar proveedor real: firma, endpoint de ingreso, checkout, portal, cancelación y reconciliación. El worker interno no equivale a una integración completa.
3. Ampliar pruebas de procesamiento multimedia, sesiones/tokens, álbumes, eventos, notificaciones, privacidad, parejas y permisos cruzados.
4. Completar los casos restantes de la issue #3 y medir contención/concurrencia del bloqueo global.
5. Auditar retención/limpieza de change log, recibos sync, snapshots expirados, colas y outbox.
6. Completar revisión de producción: rate limiting distribuido, límites WebSocket, observabilidad/alertas, rotación de secretos, recuperación y almacenamiento de objetos.
7. Ejecutar una auditoría final de regresión sobre el head final después de las próximas correcciones.

**Estado:** CI de este corte completamente verde; base de datos y conjunto actual de pruebas aprobados. Backend todavía no certificado al 100%. No se asigna porcentaje global sin inventario ponderado verificable. PR #2 sigue abierto y no fusionado.


---

## Continuación de auditoría — verificación de snapshots y billing — 2026-11-22 (01:44 UTC)

**Head verificado:** `832047aadfe4a1697b1de3c5a0be6b9153082ff2`

| Workflow | Run | Resultado |
|---|---:|---|
| API Check | `44972599693` | **success** |
| API Coverage | `44972599728` | **success** |
| Database Check | `44972599743` | **success** |

- Unit tests: **180/180**, 25 suites.
- PostgreSQL E2E de snapshots: **19/19**.
- TypeScript, build y contenedor de producción: aprobados.
- Database migrations, repetición/idempotencia, ledger, integridad, planes de consulta, timeline 10k, backup/restore, SQLite y concurrencia COUPLE: aprobados.
- Cobertura global: statements **28.53%**, branches **26.13%**, functions **28.70%**, lines **30.50%**.
- `billing-webhook.service.ts`: 80.18% statements y 94.11% lines.

### Casos nuevos de seguridad aprobados

- Revalidación de álbum después de revocar membresía del espacio.
- Revalidación de diario COUPLE después de archivar el espacio. La base de datos exige exactamente dos miembros activos en espacios COUPLE, por lo que la revocación de acceso se modela mediante archivo, no dejando un espacio COUPLE con un único miembro.
- Bloqueo concurrente de cambio de visibilidad de perfil.
- El resto de pruebas de snapshots cubre membership, unfollow, block, cambio de audiencia, autor suspendido, timeline archivado, orden de bloqueos, cursor inicial, payload histórico sin datos, release, expiry, aislamiento y límite de sesiones.

**Issue #3 cerrada** tras pasar estos criterios y CI. El bloqueo global es correcto según las pruebas, pero la medición de contención y su futura granularización siguen siendo una tarea de escalabilidad.

### Siguiente bloque de auditoría

1. Auditoría y pruebas de `MediaProcessingService`: leases, retries, escaneo, variantes, finalize, cleanup y cola de eliminación de objetos.
2. Revisar y reforzar consultas de listado de álbumes para mantener la autorización estable durante lecturas concurrentes; impedir crear o añadir elementos en espacios archivados.
3. Aumentar pruebas de `SessionTokenService`, privacidad, notificaciones, espacios, invitaciones y servicios de álbumes.
4. Completar la revisión de todos los servicios/controladores no auditados integralmente.
5. Resolver integraciones externas pendientes (proveedor de billing, proveedor musical, push/Web Push) cuando se definan proveedores y credenciales.
6. Ejecutar la auditoría de producción y regresión final después de las correcciones restantes.

No se declara terminado el backend completo ni se asigna porcentaje global de implementación. PR #2 sigue abierto y sin fusionar. Frontend continúa excluido.


---

## Auditoría de multimedia y álbumes — 2026-11-22 (01:50 UTC)

**Head verificado:** `83ee8d7fcda65a05d7f9ecfee5d18dd5677206ba`

| Workflow | Run | Resultado |
|---|---:|---|
| API Check | `44973122879` | **success** |
| API Coverage | `44973122813` | **success** |
| Database Check | `44973122856` | **success** |

- Unit tests: **194/194**, 26 suites.
- PostgreSQL snapshot E2E: **19/19**.
- TypeScript, build y contenedor de producción: aprobados.
- Database migrations, idempotencia, ledger, integridad, query plans, timeline 10k, backup/restore, SQLite y concurrencia COUPLE: aprobados.
- Cobertura: statements **31.22%**, branches **29.79%**, functions **31.62%**, lines **33.44%**.
- `MediaProcessingService`: 73.38% statements, 56.15% branches, 88.88% functions, 83.83% lines.
- `AlbumsService`: 65.09% statements, 61.62% branches, 85.71% functions, 70.51% lines.

### Cambios de multimedia

- Se añadió suite para claim SKIP LOCKED, virus scan, validación de variantes, finalize, retries, leases, cleanup y cola de eliminación de objetos.
- `releaseStaleLocks()` ahora adquiere el bloqueo global de autorización antes de bloquear filas de trabajos y medios, evitando inversión de orden con `complete()` y `cleanupExpiredUploads()`.
- Sigue pendiente revisar el worker externo real: el repositorio contiene el ciclo de jobs, pero el procesamiento físico de imágenes/video, antivirus y borrado en storage requiere workers/adaptadores desplegados y credenciales. No se certifica la ejecución real de proveedores externos por los tests unitarios.

### Cambios de álbumes

- `AlbumsService.list()` ahora mantiene un bloqueo compartido durante la lectura y la comprobación de membresía.
- Crear álbumes y añadir elementos exige que el espacio esté activo; no se permiten escrituras en espacios archivados.
- Se añadieron pruebas para listado vacío autorizado, usuario sin membresía y rechazo de escrituras en espacios archivados.

### Pendientes siguientes

1. Revisar `SessionTokenService`, renovación/revocación de sesiones, expiración, rotación y concurrencia.
2. Revisar `MediaProcessingService` frente a los workers reales; decidir el tratamiento explícito de escaneo antivirus `unavailable` y el job `inspect`.
3. Completar cobertura y revisión semántica de privacidad, notificaciones, invitaciones, espacios, social, parejas y eventos.
4. Revisar todos los controladores y límites de rate limiting; completar protección distribuida y límites WebSocket.
5. Integrar proveedor de billing, proveedor musical y push según proveedor/credenciales elegidos.
6. Medir contención del bloqueo global de autorización y decidir granularización.
7. Realizar auditoría final de producción, observabilidad, secretos, recuperación y storage externo.

Backend completo aún no certificado; no se asigna porcentaje global de implementación. Issue #3 está cerrada con regresión PostgreSQL aprobada. PR #2 permanece abierto y sin fusionar. Frontend sigue excluido.


---

## Auditoría de autenticación y dispositivos — 2026-11-22 (01:58 UTC)

**Head verificado:** `1636001b2c08576b7c59b19011206818652263cf`

| Workflow | Run | Resultado |
|---|---:|---|
| API Check | `44973673278` | **success** |
| API Coverage | `44973673283` | **success** |
| Database Check | `44973673276` | **success** |

- Unit tests: **206/206**, 27 suites.
- PostgreSQL snapshot E2E: 19/19 en el API Check.
- TypeScript, build y contenedor de producción: aprobados.
- Cobertura global: statements **32.94%**, branches **31.13%**, functions **33.73%**, lines **35.43%**.
- `SessionTokenService`: 92.94% statements, 72.72% branches, 100% functions, 97.33% lines.
- `DeviceSessionService`: 88.31% statements, 64.70% branches, 100% functions, 90.90% lines.

### Autenticación reforzada y pruebas

- Se añadió cobertura para creación de sesión solo con cuenta activa, rotación de refresh token, detección de reuse y revocación de la familia, expiración, validación JWT y limpieza.
- Se corrigió el tipo del parámetro nullable `deviceId` en el audit JSONB de creación de sesión.
- Se añadieron pruebas de heartbeat de dispositivo, listado de sesiones y auditoría de revocación.
- Se corrigieron los tipos PostgreSQL de `platform` y `revokedSessions` en metadata JSONB de dispositivos.
- Registro de dispositivo comprueba cuenta activa; el cambio de propietario de un device key revoca sesiones y cancela entregas push pendientes del propietario anterior.

### Pendiente de autenticación y privacidad

- Completar pruebas y auditoría de `PrivacyService`, especialmente exportación consistente, solicitud/cancelación de borrado, leases del worker, purga, reintentos y límites.
- Revisar la política de transferencia de `deviceKey` entre cuentas y el tratamiento de entregas push ya en curso al revocar un dispositivo o iniciar eliminación.
- Medir rotación/expiración de refresh tokens y comportamiento bajo concurrencia real.
- Revisar secretos, rate limiting y controles de workers.

No se declara terminado el backend completo. PR #2 sigue abierto y sin fusionar.


---

## 10. Auditoría de repositorio y plan combinado — 2026-12-05

**Head de `main` al corte:** `a5ed75e91dc7b78f4986cb1d12616d572a373290`  
**Importante:** la tabla ponderada de la sección 2 y el 27% corresponden al corte del 2026-11-18. No describen el estado actual y no deben reutilizarse como porcentaje vigente.

### Inventario comprobado en el árbol de `main`

Conteo de archivos versionados (no equivale a módulos terminados ni a cobertura funcional):

| Área | Archivos |
|---|---:|
| Repositorio completo | 418 |
| Aplicación móvil | 78 |
| API | 211 |
| Migraciones SQL | 70 |
| Pruebas unitarias de API (`.spec.ts`) | 73 |
| Pruebas E2E de API (`.e2e-spec.ts`) | 26 |
| Pruebas móviles (`.test.ts`) | 8 |
| Rutas/pantallas Expo Router (`.tsx`) | 17 |

### Estado funcional observado en el código de `main`

- **Aplicación móvil:** existen rutas para acceso/registro/recuperación, feed, audio, círculos, parejas, eventos, perfil, captura, composición, invitación, creación de espacios y álbumes.
- **Autenticación:** el código actual contiene pantalla de acceso y flujos Firebase por correo, verificación de email, recuperación, registro de dispositivo e intercambio de sesión MOMENTIA. La configuración real del proyecto Firebase y las pruebas con credenciales de entorno siguen siendo externas.
- **Eventos y comunidades:** existen módulos API de eventos, invitaciones, membresías, espacios y álbumes, además de pantallas móviles.
- **Offline:** existen SQLite, cola persistente de operaciones, sincronización de medios, pull por cursor, snapshot autorizado y orquestador. La existencia de estos componentes no certifica aún todos los escenarios de conflicto, revocación, modo avión y sincronización entre dispositivos.
- **Conexión local:** existen descubrimiento LAN, handshake autenticado, canal seguro, framing, transporte TCP, transferencia e importación de paquetes, con ocho suites móviles de prueba asociadas.
- **Diario privado:** existe API de diario cifrado y migraciones de sobres de claves. No se certifica E2EE de extremo a extremo ni su recuperación/rotación/revocación completa.
- **Social Audio:** existe coordinación de sesiones en API y pantalla móvil; faltan integración autorizada de catálogo/reproducción y pruebas en dispositivos reales.
- **PWA de invitados:** no aparece una aplicación `apps/guest-web` en el árbol actual; sigue pendiente.
- **Lanzamiento:** no se considera completado sin builds firmadas, pruebas de aceptación en Android/iOS, configuración de producción y publicación.

### Integraciones recientes y trabajo en curso

| PR | Estado en este corte | Resultado |
|---|---|---|
| #263 — limpieza de cargas de álbum abandonadas | Fusionado en `main` | Commit `a5ed75e`; evita que una carga obsoleta deje bloqueado el estado de álbum |
| #264 — integridad de staging S3 | Abierto; CI API en ejecución | Reaplica el endurecimiento de staging sobre el `main` actual; no fusionar hasta que CI termine |
| #265 — drenaje de colas offline grandes | Abierto; CI móvil en ejecución | Programa otra pasada si diez lotes consecutivos de 50 operaciones no vacían la cola |

Las ramas antiguas #218 (multimedia S3) y #119 (Firebase) estaban muy detrás de `main` en la auditoría. No se integran directamente. Los cambios de staging útiles se están trasladando a #264; el código actual de Firebase ya está presente en `main`, por lo que #119 requiere comparación de funcionalidad y no una fusión ciega.

### Ejecución combinada vigente

1. **Móvil + eventos:** corregir estados de carga, permisos, navegación y recorridos de usuario conjuntamente.
2. **Backend + datos:** revisar contratos, autorización, migraciones y pruebas E2E en una misma pasada.
3. **Multimedia + offline/LAN:** validar staging, integridad, reintentos, cola, transferencia local y recuperación.
4. **Funciones especiales:** cerrar brechas de diario privado, notificaciones y Social Audio sin inventar credenciales/proveedores.
5. **Calidad e integración:** ejecutar typecheck, pruebas unitarias, E2E, builds y auditoría de seguridad sobre los cambios integrados.

### Regla para los porcentajes a partir de este corte

No convertir cantidad de archivos, pantallas o pruebas en porcentaje de avance. Cada bloque se cuantificará cuando exista inventario ponderado de tareas aceptadas y evidencia reproducible. Los PR abiertos cuentan como trabajo en revisión, no como código integrado ni como porcentaje terminado. La configuración externa y las pruebas físicas se reportarán separadamente.


### Actualización de ejecución — 2026-12-05 (continuación)

**Head de `main`:** `265e19bc703f974529a5b59ad54af49fe7e4857a`

| PR | Estado | Cambio integrado |
|---|---|---|
| #267 | Fusionado | El worker S3 valida que el archivo de staging esté dentro de la raíz permitida, rechaza rutas con enlaces simbólicos, comprueba que sea un archivo regular, aplica el límite de tamaño y verifica SHA-256 antes de subir. |
| #268 | Fusionado | La sincronización móvil de medios selecciona borradores pendientes más antiguos primero, excluye los ya sincronizados, evita que reintentos futuros bloqueen otros archivos y procesa hasta 10 lotes de 50 por pasada. Si se completan los 500 espacios, el orquestador programa otra pasada. |

**Evidencia CI:**
- PR #267: dos jobs API completados correctamente; incluyen migraciones, typecheck, pruebas unitarias, E2E PostgreSQL, build, contenedor de producción y pruebas del worker multimedia/FFmpeg.
- PR #268: dos jobs móviles completados correctamente; incluyen compatibilidad Expo, typecheck y las ocho suites de pruebas LAN.

**PWA de invitados — dependencia confirmada:** el endpoint actual de canje de enlaces de evento exige una identidad autenticada y una cuenta activa. El rol `guest` limita permisos de membresía, pero no crea por sí solo una sesión anónima de navegador. Antes de implementar acceso web sin instalación se necesita diseñar y probar una sesión web de invitado de alcance limitado, con expiración, revocación y autorización por evento. No se debe exponer el contenido de álbumes mediante una ruta pública que solo valide el token del enlace.

**Porcentajes:** estos PRs aumentan la implementación integrada de multimedia y sincronización, pero no se publica un nuevo porcentaje global sin actualizar el inventario ponderado de aceptación. Los jobs CI comprueban código y suites concretas; no certifican el comportamiento en dispositivos físicos ni la configuración de proveedores externos.


## 10. Auditoría de actualización — 2026-12-05

La cifra de 26.84% (27%) y el inventario de esta sección fueron calculados el 2026-11-18 y quedan como referencia histórica, no como estado actual. La auditoría del 2026-12-05 los sustituye para seguimiento. Se incorpora como evidencia nueva en `main`:

- PR #279 integrada: reanudación de cargas interrumpidas al volver a seleccionar el mismo archivo y reconocer partes previamente recibidas.
- PR #280 integrada: cálculo SHA-256 incremental por fragmentos para reducir memoria durante la verificación de fotografías.
- PR #281 integrada: política central de rutas móviles y bloqueo visual de rutas privadas hasta validar el token; CI móvil pasó typecheck, pruebas de política de rutas y suites LAN.
- La PWA de invitados ya existe en `apps/guest-web`, con invitaciones, autenticación Firebase, listado de álbumes autorizados y subida multipart de imágenes; aún no es una app móvil completa ni conserva la sesión de carga al reiniciar el navegador.
- La app móvil tiene pantallas y módulos iniciales, pero Eventos, Pareja y Círculos no están demostrados como flujos de producto completos; la pantalla/feed y la subida móvil hasta álbum/timeline requieren integración.
- Las PR #119 (cliente Firebase móvil) y #218 (integridad S3) permanecen abiertas y no se contabilizan como integradas. #119 tiene además bloqueo de integración/dependencia; #218 está en conflicto con main.
- Las tareas de credenciales reales, pruebas físicas Android/iOS, proveedores externos, builds firmadas y publicación no se contabilizan como completadas.

El porcentaje actualizado es conservador y estimado por fase según el alcance y la evidencia observada; no debe interpretarse como porcentaje de pantallas, líneas de código ni funcionalidades disponibles. Para ver bloqueos, alcance y pruebas exactas, consultar el informe de auditoría fechado.


---

## Addendum de estado — 2026-12-05, posterior a auditoría

La estimación global histórica de **35.18%** se conserva como línea base direccional; no se recalcula con commits aislados ni con el número de archivos. La siguiente actualización global requiere una matriz de requisitos ponderados y evidencias por requisito.

Entregas posteriores integradas en `main`:
- **PR #282** — auditoría técnica de los apartados 4.2–4.6, 5.2, 6.1–6.2, 7, 8 y 10; validación fail-fast de producción para proveedor de identidad, TLS de PostgreSQL y almacenamiento durable S3; tests de configuración.
- **PR #283** — carga móvil multipart reanudable en fragmentos de 4 MiB, SHA-256 incremental, reconciliación de partes y ensamblado final en servidor.

Estado del trabajo:
- 5.2: implementación multipart móvil integrada y CI aprobado; faltan pruebas físicas Android/iOS.
- 7: hardening de configuración productiva integrado y CI aprobado; faltan pruebas externas/DAST/pentest y validación del entorno real.
- 4.2–4.6, 6.1–6.2 y 8: conservan los pendientes y criterios descritos en la auditoría técnica; no se declaran cerrados.
- No se han configurado credenciales reales, proveedores productivos, Redis, cuentas de tienda ni publicación.
- HEAD de referencia posterior a las PRs: `228743c79da8367edcde7fdc917426219c711358`.



## 22. Actualización de entregas — 2026-12-12

La auditoría base y el registro detallado de cambios se encuentran en [full-project-audit-2026-12-05.md](docs/audits/full-project-audit-2026-12-05.md), sección 22.

- PR #295–#302: contratos, persistencia de fragmentos, aislamiento por scope, ensamblaje/hash y ACK durable de transferencias LAN.
- PR #303: puerta de aceptación y alcance de beta MVP documentados; no equivale a MVP aceptado.
- PR #305: shell cache PWA ampliada para incluir los módulos importados; Guest Web Check pasó post-merge.
- PR #304: reanudación LAN integrada en main con commit `28e6c4d8693aa130a3e80a5c5c491baada8ce728`. Los dos workflows de PR y el workflow móvil post-merge `48968923089` terminaron success.
- Límite de validación: tests de LAN usan MemoryDatabase; SQLite real, dos dispositivos Android/iOS, red LAN real y UX completa continúan pendientes.
- No publicar porcentaje global hasta cerrar la matriz trazable por requisito. Los porcentajes antiguos de esta hoja son históricos.

**Siguiente bloque:** validar CI post-merge; luego SQLite real y recorrido integrado móvil de evento/captura/subida/ready/álbum/segundo miembro, sin reimplementar multipart ni worker.


### Corrección de fechas en eventos — 2026-12-12
- Validación estricta de fecha/hora local integrada en `main`; fechas imposibles como 31 de febrero ya no se normalizan silenciosamente.
- Añadidos 7 casos de prueba de fecha/rango y nuevo paso `test:event-dates` en `mobile-check`.
- CI `48969194840` completó con `success`.
- La PR #306 se cerró como redundante: el código ya estaba en main; no se fusionó dos veces.


### Integración de validación de fechas — 2026-12-12
- PR #307 integrada en main: backend API y sync offline rechazan `endsAt <= startsAt`; CI API Check y API Coverage de PR aprobaron. Commit merge: `ae54297e6192b436ddf88ce1193a4e626ddc6469`. La ejecución API Check post-merge aún estaba en curso al registrar esta nota; API Coverage post-merge pasó.
- PR #308 integrada en main: el formulario móvil usa `validateEventDateRange`, elimina el parser permisivo, y `mobile-check` ejecuta `test:event-dates`. Los siete casos específicos y toda la ejecución móvil de PR pasaron. Commit merge: `62483b79040f8c6b4d5faede4a3172dca073e8a3`.
- Validación posterior al merge de #308: workflow móvil `48971744926` terminó `success`.
- Alcance: la validación de calendario/hora y rangos es coherente entre formulario móvil, API directa y sync offline. No equivale a pruebas visuales en dispositivos físicos.


### Actualización de invitaciones de eventos — 2026-12-12
- PR #309 abierta: recarga la bandeja al recuperar foco y refresca la lista local de eventos después de aceptar una invitación.
- Se corrigió el manejo de fallo temporal del pull: la aceptación ya confirmada no se presenta como fallida; se notifica al padre para que reintente actualizar la lista autorizada.
- CI móvil de PR pendiente para HEAD `a6a8df1afa52a2116430e895168283f6c5dc2881`; no fusionar hasta que pase.


### PR #309 integrada — 2026-12-12
- Commit merge: `b089f705d06064ca773d6cf21ef25a502a1ad060`.
- La bandeja de invitaciones se recarga al recuperar foco; aceptar invitación notifica al listado de Eventos para refrescar la sección `spaces` desde el snapshot autorizado.
- CI móvil de PR `48971975048`: `success`. Workflow post-merge `48972044258` terminó `success`.


### Reanudación LAN verificada con SQLite real — PR #310 integrada (2026-12-12)
- PR #310 integrada en `main`: [test(mobile): validate LAN resume against real SQLite](https://github.com/maki98-sys/MOMENTIA/pull/310).
- Commit squash: `d9554dc334cf97c94bb12dbb2010738a9ffdfb8f`.
- Se añadió una prueba de integración con SQLite nativo de Node 22 y archivo temporal persistente. La prueba cierra la conexión y abre el mismo archivo para simular terminación/reinicio del proceso; confirma que se conserva el fragmento ya guardado y se retransmite solo el faltante.
- También se prueban idempotencia, aislamiento por scope, rechazo de contenido conflictivo y bloqueo de `STAGED` hasta completar todos los fragmentos.
- CI de PR: workflows `48977150376` y `48977160216`, ambos `success`. CI post-merge en `main`: `48977293169`, `success`; typecheck y los 24 pasos móviles finalizaron correctamente.
- **Límite explícito:** usa el motor SQLite real, pero a través del adaptador de test y Node.js. No sustituye la comprobación con `expo-sqlite` en runtime Android/iOS, ni las pruebas con dos teléfonos, Wi-Fi/LAN real, suspensión/cierre de app o UX de recuperación.
- No se modifica el porcentaje global por esta entrega aislada. La siguiente prioridad es validar el recorrido integrado de Eventos → invitación/membresía → captura → upload → worker → álbum → segundo miembro, y luego ejecutar pruebas físicas Android/iOS.

## 9. Addendum de ejecución — 2026-12-12 (PR #311–#318)

Este apartado prevalece sobre los estados históricos de módulos descritos en las secciones anteriores cuando exista una diferencia. No recalcula porcentajes de fase: las entregas recientes cierran requisitos puntuales, pero todavía falta una matriz de ponderación completa para estimar el efecto global sin doble contabilización.

| PR | Entrega | Evidencia | Estado al corte |
|---|---|---|---|
| #311 | Reintento manual de cargas multimedia sin esperar el backoff automático | CI móvil y commit en main | Integrada |
| #312 | Coordinación de reintentos manuales concurrentes; agrupa solicitudes en una pasada adicional | Tests específicos y CI móvil | Integrada |
| #313 | Limpieza de archivos locales si falla copia, metadatos o persistencia SQLite | Tres tests y CI móvil | Integrada |
| #314 | Invitación online/offline y comprobación de que el evento aparece en el snapshot autorizado del miembro | API Check + API Coverage verdes; E2E PostgreSQL, build, Docker y worker | Integrada |
| #315 | Actualización del addendum de auditoría | PR documental fusionada | Integrada |
| #316 | Recuperación de cola offline UPLOADING obsoleta con SQLite persistente y reapertura del archivo | Mobile Check verde; incluye typecheck y suites offline/LAN | Integrada |
| #317 | Auditoría actualizada con PR #314 y #316 | PR documental fusionada | Integrada |
| #318 | Persistencia de borradores multimedia comprobada con SQLite real: fallo de inserción limpia archivo, copia parcial se elimina y éxito conserva fila/archivo | Mobile Check #48984429068 verde | Integrada |

### Estado técnico actualizado

- **Multimedia móvil:** el borrador local tiene limpieza compensatoria si la copia o la escritura de su registro falla; reintento manual coordinado y cargas multipart reanudables están implementados. PR #318 añade una prueba de archivo/SQLite real, todavía pendiente de CI.
- **Invitaciones y eventos:** la aceptación directa y la aceptación por cola offline se comprueban contra el snapshot autorizado que consume la app móvil.
- **Cola offline:** se añadió recuperación probada con SQLite persistente para operaciones UPLOADING antiguas. Se conserva el mismo operation_id para idempotencia; filas recientes y QUEUED no se alteran.
- **LAN:** los contratos y el flujo de reanudación/retransmisión tienen pruebas automatizadas, incluida persistencia SQLite real en Node. Esto no demuestra equivalencia completa con Expo SQLite nativo ni interoperabilidad física entre dos móviles.
- **CI:** las pruebas automatizadas que pueden ejecutarse sin dispositivos forman parte del criterio de avance de código. Una prueba en teléfono, una descarga o la disponibilidad de APK son hitos separados de aceptación física/entrega.

### Regla de porcentaje a partir de este corte

1. El porcentaje de código se medirá por requisitos funcionales implementados e integrados en main, con pruebas automatizadas pertinentes y CI verde.
2. Las pruebas físicas Android/iOS, APK, descargas, cuentas de proveedores, despliegue y publicación se mostrarán como bloque separado de aceptación y lanzamiento.
3. No se suman PRs como puntos porcentuales automáticamente; cada cambio se asigna a un requisito ponderado y no puede contarse dos veces.
4. Mientras no exista esa matriz, se informa qué quedó integrado y qué está pendiente, pero no se inventa un porcentaje global actualizado.

### Actualización posterior — PR #318–#320

| PR | Entrega | Evidencia | Estado al corte |
|---|---|---|---|
| #318 | Pruebas con archivos y SQLite real para persistencia/limpieza de borradores multimedia | Mobile Check #48984429068: success, incluyó Expo compatibility, typecheck, SQLite real, offline y LAN | Integrada |
| #319 | Actualización del control maestro con el criterio separado de código vs aceptación física | PR documental fusionada | Integrada |
| #320 | Workflow manual para generar un APK Android debug instalable como artefacto CI; documentación de requisitos y pasos | Workflow incorporado; no ejecutado porque falta API de staging HTTPS y secreto MOMENTIA_FIREBASE_API_KEY | Integrada como automatización; APK todavía no generado |

El APK de debug no es un build de publicación. La ejecución requerirá una API de staging accesible desde el teléfono y la Firebase Web API key configurada como secreto de GitHub Actions. Las pruebas físicas se realizarán cuando el APK esté disponible y no se restan del avance de código automatizable.


---

## Estado consolidado — 2026-12-12 (PR #311–#324)

**HEAD de referencia:** `b9ecb6242de2e44d0425243519390fdb7696716a`.

- PR #311–#318: reintentos multimedia, coordinación de sincronización, limpieza de borradores, invitaciones/snapshot autorizado y persistencia SQLite probada con Node; ver addendum técnico de diciembre.
- PR #319: separa el avance de código de la aceptación física.
- PR #320–#321: workflow manual para APK Android debug integrado; no se ha generado APK porque faltan URL HTTPS de staging y secreto `MOMENTIA_FIREBASE_API_KEY`.
- PR #322: prueba E2E PostgreSQL de idempotencia de operaciones offline.
- PR #323: actualización documental del gate de MVP.
- PR #324: corrige los SHA de referencia del gate y del addendum, que todavía mostraban commits anteriores.
- La revisión del código de cola offline y de snapshot autorizado confirma que existen paginación por cursor, dependencias, recuperación de claims obsoletos y revalidación de permisos en snapshots; no se debe confundir esta evidencia automatizada con la aceptación en Expo SQLite nativo o dispositivos físicos.
- **Porcentaje global:** no publicado. Los porcentajes de las secciones históricas no se reutilizan. Se requiere construir la matriz ponderada por requisito antes de emitir una nueva cifra.
- **Separación de pendientes:** (1) código y pruebas automatizables; (2) configuración/despliegue externo; (3) aceptación en Android/iOS y beta.



## Actualización de evidencia — 2026-12-12 (PR #337–#341)

La matriz porcentual de las secciones históricas no se recalcula con esta actualización documental. El último valor provisional comunicado en el seguimiento fue 46.5% de código; no se considera una auditoría ponderada nueva ni debe elevarse por cambios puntuales. Las pruebas de dispositivo, APK/descargas y aceptación física siguen separadas del porcentaje de código.

- PR #337: PWA libera las URLs blob de medios privados y elimina los nodos de imagen al cerrar sesión/salir; Guest Web Check pasó.
- PR #338: recuperación de borradores multimedia tras reinicio. La consulta compartida vuelve a seleccionar borradores no sincronizados elegibles; la prueba usa archivo SQLite de Node 22 con cierre y reapertura. Mobile Check pasó. No prueba SQLite nativo de Expo ni ejecución en background.
- PR #339: valida el manifiesto de fragmentos remotos antes de omitir partes locales (índice, duplicados, tamaño y formato SHA-256). Mobile Check pasó.
- PR #340: E2E PostgreSQL valida que el manifiesto received_parts contiene índice/tamaño/checksum de una parte persistida y que solo el propietario puede consultar el upload. API Check, cobertura, PostgreSQL E2E, build, contenedor y pruebas del worker/FFmpeg pasaron antes del merge.
- PR #341: el almacenamiento de sesión notifica cambios después de guardar/renovar/limpiar tokens; el orquestador offline reacciona a esos cambios y evita reintentos mientras no haya sesión. Mobile Check pasó antes del merge y el post-merge run 49003228473 terminó con success.
- PR #340 merge commit: 0539199379d3958bc081167bb84db70bb5e1f03e.
- PR #341 merge commit: aa6da7722345d174ef5820750310e17b9db41798.

Límites que siguen abiertos: no hay evidencia de ejecución garantizada cuando Android/iOS suspenden o matan la app; Node SQLite no sustituye pruebas con Expo SQLite nativo; falta validación física Android/iOS y transferencia LAN entre dispositivos. No se debe afirmar que la recuperación completa en segundo plano está resuelta.


## Actualización de evidencia — 2026-12-12 (PR #343–#347)

La integración actual de la rama principal es `dd0b701225a83657d1393d4a5a03792830aaea56`. Esta actualización no recalcula el porcentaje global: el último valor provisional comunicado fue 46.5%, pendiente de una nueva matriz ponderada. Las pruebas físicas y la disponibilidad del APK siguen separadas del porcentaje de código.

- PR #343: identificadores de carga coherentes al crear y recuperar; API y cobertura pasaron.
- PR #344: PWA reutiliza cargas existentes y valida el manifiesto de partes; Guest Web Check post-merge pasó.
- PR #345: PWA compara tamaño y SHA-256 del archivo seleccionado con la carga recuperada; Guest Web Check post-merge pasó.
- PR #346: móvil distingue assets rechazados/eliminados y no los marca como sincronizados; Mobile Check pasó.
- PR #347: API expone el resultado de moderación; móvil solo marca `SYNCED` cuando el asset está `ready`; las fotos en procesamiento se reprograman y los rechazos/fallos terminales se excluyen de reintentos. Guest Web, Mobile, API y cobertura pasaron en el commit evaluado antes del merge.
- Merge commit #347: `d33ecef6c9a60eb3406af63b8c67b0265ceb0484`.

La prueba de recuperación terminal usa SQLite de Node con archivo real y reinicio simulado; no equivale a Expo SQLite nativo ni a pruebas físicas. Sigue pendiente aceptación Android/iOS, ejecución completa con dos cuentas reales, despliegue de staging y validación LAN física. Ver `docs/audits/addendum-2026-12-12-pr343-347.md` para el detalle.


## Actualización de evidencia — PR #349

PR #349 añade una prueba PostgreSQL E2E del rechazo de moderación: el asset queda en cuarentena con `moderation_scan_status='rejected'`, no se crean variantes ni publicación, el upload no pasa a completed, el propietario ve el veredicto y el contenido no se puede descargar. API Check y cobertura pasaron antes y después del merge; el post-merge API Check `49031596583` y cobertura `49031596570` terminaron en success. Merge commit: `dd0b701225a83657d1393d4a5a03792830aaea56`. Esta prueba simula el veredicto del scanner; no ejecuta un antivirus real ni sustituye pruebas físicas. Ver `docs/audits/addendum-2026-12-12-pr349.md`.


---

## Estado consolidado — 2026-12-13 (PR #373, #375, #376 y #377)

**HEAD de referencia:** `60d21f28e397de1ad10a8335cd488f31cdc332ad`.

- PR #373: recuperación persistente de asociación de borradores multimedia al álbum tras cerrar y reabrir SQLite; Mobile Check pasó. Merge commit `f12abee40e9137d31e3d6c184983a2d5fa48fc84`.
- PR #375: sincronización documental del MVP release gate.
- PR #376: E2E PostgreSQL de recorrido continuo: creación de evento, álbum inicial automático, invitación y canje de invitado, contribución de media propia y visibilidad en álbum y timeline. API Check run `49120556320` y API Coverage run `49120556317` pasaron en el head `296ff00a138535f0d212dabcfbd53cfca4888a20`. Merge commit `28455ed4d5208401951e77218bb42cde6f39105b`.
- PR #377: registra la evidencia anterior en `docs/mvp-release-gate.md`; merge commit `60d21f28e397de1ad10a8335cd488f31cdc332ad`.
- La PR #376 añade evidencia del lado del servicio/API con PostgreSQL, pero no demuestra por sí sola el recorrido real en dos cuentas ni la aceptación en Android/iOS.
- El release gate sigue separando código/CI de configuración Firebase y staging, despliegue operativo y aceptación física. La generación/instalación del APK y las pruebas en teléfonos no se descuentan del porcentaje de código.
- **Porcentaje global:** se conserva el último valor provisional comunicado de 46.5% como referencia de seguimiento; esta actualización documental no lo recalcula ni lo incrementa. La matriz ponderada trazable sigue pendiente para emitir una medición auditada nueva.
- **Siguiente prioridad técnica:** cerrar los huecos de integración móvil del recorrido evento → invitación → captura/carga → procesamiento → álbum, además de recuperación/revocación offline; no reabrir trabajo ya validado ni perseguir funcionalidades post-MVP.
