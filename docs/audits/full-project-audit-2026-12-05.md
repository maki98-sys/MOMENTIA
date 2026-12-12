# Auditoría integral actual de MOMENTIA

**Fecha de corte:** 2026-12-05 (UTC)  
**Rama:** `main`  
**HEAD auditado:** `3505f34caf77c409f22541f88c71e5120271bc94`  
**Alcance:** repositorio completo: producto, arquitectura, datos, API, worker multimedia, aplicación móvil, PWA de invitados, sincronización, LAN, seguridad, infraestructura, pagos, CI, documentación y deuda de integración.  
**Método:** inspección del árbol y archivos de `main`, lectura de contratos y pantallas principales, inventario de pruebas, revisión de PRs abiertas y lectura de ejecuciones CI asociadas al HEAD.  
**Límites:** no se ejecutaron dispositivos físicos, proyecto Firebase real, proveedor S3/R2 productivo, Redis productivo, despliegue, DAST/pentest, cuentas de tiendas ni pruebas con usuarios externos. Los resultados que dependen de estos elementos se marcan como pendientes, no como aprobados.

> **Este informe sustituye como fuente de estado actual a los porcentajes e inventarios anteriores.** Los informes fechados previos se conservan como historial, pero no se reutilizan sus porcentajes como estado de hoy.

---

## 1. Dictamen ejecutivo

MOMENTIA no es un proyecto vacío ni una maqueta: tiene una API NestJS modular, esquema PostgreSQL extenso, worker multimedia con integración FFmpeg y adaptadores de almacenamiento, app móvil Expo/React Native, PWA para invitados, cola offline persistente y un protocolo LAN autenticado. También dispone de pruebas backend y de infraestructura automatizada.

El bloqueo dominante es la **integración funcional completa del producto**: que una persona pueda crear o unirse a un espacio, capturar o seleccionar una foto, subirla de forma segura, esperar procesamiento, verla en un álbum/timeline, compartir cambios con otros miembros y conservar un comportamiento correcto al perder la conexión. En paralelo faltan la experiencia completa del diario de pareja, reproducción musical real, sincronización LAN con confirmación durable y la preparación de producción.

### Conclusiones principales

1. **Backend:** base considerable y con pruebas amplias. La ejecución API aprobada más reciente disponible en un head con el mismo código fuente de API (run `47479569372`) aprobó 73 suites/823 tests unitarios y 26 suites/167 E2E; además completó typecheck, build, contenedor y pruebas del worker. El HEAD `3505f34` solo añadió documentación sobre ese código. Una repetición en el head de documentación más reciente estaba en ejecución al corte de este addendum. Esto acredita los recorridos automatizados cubiertos, no todos los requisitos de producto.
2. **Datos:** existen 70 migraciones SQL, desde `0001` hasta `0139` (numeración no continua). El workflow API actual aplicó migraciones, pero el workflow especializado de base de datos —idempotencia, integridad, query plans, carga, backup/restore, SQLite y concurrencia— no aparece ejecutado sobre el HEAD actual al corte.
3. **Móvil:** hay 17 rutas/pantallas principales y módulos de almacenamiento local. CI valida compatibilidad Expo, TypeScript, política de rutas, carga por partes y ocho suites LAN. No existen pruebas UI/E2E móviles completas ni builds firmadas Android/iOS en el repositorio.
4. **Multimedia:** la carga móvil reanudable ya está en `main`: fragmentos de 4 MiB, SHA-256 incremental, upload ID persistido y reconciliación con partes recibidas por API. Falta validar en teléfonos reales interrupciones, reinicios y memoria; también falta cerrar el flujo de extremo a extremo hasta álbum/feed.
5. **PWA:** tiene invitaciones, autenticación de invitado, álbum autorizado y carga multipart de imágenes con hashing incremental y reanudación al volver a seleccionar el mismo archivo. No restaura automáticamente el file handle tras reiniciar el navegador y no sustituye la app completa.
6. **Offline/LAN:** la cola SQLite, pull de cambios, orquestador foreground y transporte LAN cifrado están implementados en buena parte. El orquestador depende de que la app esté activa; LAN aún no confirma al emisor que el paquete se haya importado durablemente y no alimenta todavía la caché canónica autorizada.
7. **Parejas:** existe backend para invitaciones/diario y autorización; la pantalla móvil solo lista espacios COUPLE. El editor/lector y el ciclo criptográfico de claves no están listos. No habilitar escritura real.
8. **Social Audio:** hay API de sesiones, cola, votos y presencia WebSocket, más UI de coordinación. No hay SDK/reproductor autorizado ni sincronización de reproducción en dispositivos.
9. **Seguridad:** la configuración productiva ahora falla si falta proveedor de identidad, TLS de PostgreSQL o almacenamiento S3. Esto es hardening de configuración; no reemplaza revisión completa de autorización, pentest, DAST, revisión criptográfica ni validación operativa.
10. **Lanzamiento:** no hay evidencia de entorno productivo, CI/CD de publicación, builds firmadas, tiendas, backups programados probados ni proveedores reales configurados.

**Dictamen:** proyecto en desarrollo técnico avanzado por componentes, pero no listo para beta pública ni producción. No se asigna un porcentaje global nuevo en esta auditoría: el antiguo 35.18% queda obsoleto y no es defendible como medición actual sin una matriz de requisitos ponderados.

---

## 2. Inventario verificable del repositorio

| Área | Inventario en el HEAD auditado |
|---|---:|
| Archivos rastreados (todos los tipos) | 506 |
| Archivos de migración SQL | 70 |
| Código fuente API en `services/api/src` | 173 archivos |
| Suites unitarias API | 73 |
| Suites E2E API | 26 |
| Archivos bajo `apps/mobile` | 82 |
| Tests móviles | 10 |
| Archivos PWA invitado | 17 |
| Suites PWA | 3 |
| Workflows GitHub Actions | 5 |
| Dominios API principales | 20 |

Los 20 dominios API observados son: albums, audio, auth, billing, couple-invitations, couple-journal, events, health, invitations, media, memberships, moderation, notifications, observability, privacy, profile, social, spaces, sync y timeline.

La app móvil tiene rutas para inicio/feed, perfil, captura, composición, eventos, invitaciones, espacios, círculos, parejas, audio, login, registro y recuperación. Tener una ruta no implica que toda la funcionalidad esté integrada.

---

## 3. Evidencia CI del corte actual

### Ejecuciones asociadas al HEAD `3505f34`

| Workflow | Run | Resultado | Evidencia |
|---|---:|---|---|
| API Check | `47479569372` | Aprobado en head documental equivalente a nivel de código API (`3b1730f`); repetición en `e47cdc8` en curso al actualizar este informe | 73 suites / 823 tests unitarios; 26 suites / 167 E2E; migraciones; typecheck; build; Docker; worker + FFmpeg |
| API Coverage | `47478949651` | Aprobado en commit `228743c`; el código API no cambió en los commits documentales posteriores | Statements 77.71%, branches 70.34%, functions 86.31%, lines 82.61% |
| Mobile Check | `47479359633` | Aprobado en el HEAD exacto `3505f34`; PR #286 también pasó en su head y tras merge | Expo compatibility, TypeScript, route-policy, multipart, selección múltiple, LAN crypto/framing/TCP/handshake/auth/transfer/inbox/import |

Los porcentajes de cobertura son de la API, no del producto ni de la app móvil.

### Cobertura que todavía no demuestra CI

- La workflow `database-check` especializada no fue observada en ejecución sobre el HEAD auditado. Debe ejecutarse para validar idempotencia, ledger, constraints, seeds, query plans, smoke de 10k filas, backup/restore, SQLite y concurrencia.
- La PWA tiene tres suites y checks aprobados en las entregas #279/#280; se debe repetir su suite al tocar PWA, no por rutina si no cambió.
- No hay Detox/Maestro/Appium ni E2E UI nativo que pruebe los flujos reales en Android/iOS.
- No hay build Android/iOS firmado ni instalación automatizada en CI.

---

## 4. Arquitectura, contratos y estructura

### Estado observado
- App móvil: Expo, React Native, TypeScript, Expo Router.
- Web invitado: PWA TypeScript independiente.
- Backend: NestJS, Node.js 22+, PostgreSQL y WebSockets.
- Worker multimedia separado: Node.js, Sharp, FFmpeg y almacenamiento local/S3.
- Datos locales móviles: SQLite; tokens en Expo SecureStore.
- Storage multimedia: adaptadores local/S3; la API conserva metadatos y claves de objetos, no debería exponer rutas físicas.
- Redis está contemplado en el stack para coordinación de tiempo real/escala horizontal, pero no es requisito para ejecución local simple y no está configurado en producción.

### Hallazgos
- El repositorio no tiene un `package.json` raíz ni workspace monorepo central. Los paquetes se instalan y verifican por área. Es viable, pero el onboarding y la orquestación de comandos pueden ser inconsistentes.
- No se encontró `apps/mobile/android`, `apps/mobile/ios`, `eas.json` ni configuración Fastlane/tiendas en el árbol actual. El modelo Expo managed puede generar proyectos nativos, pero el proceso de build y firma aún no está preparado/documentado de forma ejecutable.
- La documentación raíz mantenía afirmaciones obsoletas sobre PWA, autenticación y offline; esta auditoría incluye la corrección documental.
- No hay matriz de trazabilidad de requisitos que conecte requisito → código → pruebas → aceptación → entorno. Esto impide calcular un porcentaje global fiable.

### Trabajo necesario
1. Mantener contratos API/versionado alineados entre API, app y PWA.
2. Definir comandos de desarrollo y CI por paquete, con versiones de Node y dependencias fijadas.
3. Añadir matriz de trazabilidad y responsables/criterios de aceptación.
4. Definir política de compatibilidad de esquema SQLite y actualizaciones de app.

---

## 5. Base de datos y persistencia

### Evidencia
- PostgreSQL es el almacenamiento relacional principal.
- Hay 70 migraciones; los nombres no forman una secuencia numérica simple y el último archivo ordenado es `0139_event_invitations.sql`.
- Existen scripts de migración, constraints, seeds, query plans, smoke test de timeline, backup/restore, verificación de SQLite y prueba concurrente de membresía COUPLE.
- SQLite móvil contiene cola de operaciones, borradores multimedia, caché/snapshots y datos de importación LAN separados.

### Evaluación
La base relacional tiene cobertura de dominios amplia y CI API aplica migraciones en una base PostgreSQL 16 limpia. Falta una ejecución reciente del workflow especializado sobre el HEAD de este corte, además de validación de volumen, recuperación y operación real.

### Brechas
- README de database afirmaba que el runner aplicaba 0001–0066 y citaba un run/commit antiguo; se corrige en este trabajo.
- Verificar la migración completa en DB workflow, incluida idempotencia y backup/restore.
- Definir política de cifrado/retención y protección de datos locales en SQLite.
- Ejecutar pruebas de carga representativas, no solo smoke sintético.
- Probar restauración de backups en un entorno separado y medir RPO/RTO.
- Verificar que borrado, exportación, revocación y tombstones se reflejen en snapshots/caché local.

**Estado:** esquema y persistencia implementados ampliamente; hardening operacional y validación actual pendiente.

---

## 6. Backend API

### Dominios encontrados
- **Auth:** identidad Firebase/OIDC, dispositivos, sesiones, refresh/revocación.
- **Profile/social:** perfil, relaciones, feed, posts, comentarios, reacciones, visibilidad y moderación.
- **Spaces/memberships/invitations/events:** espacios, roles, solicitudes, invitaciones, RSVP y eventos.
- **Albums/timeline/media:** álbumes, items, timeline, uploads, assets, autorización y estado de procesamiento.
- **Couple:** invitaciones, consentimiento, diario y sobres de claves.
- **Audio:** sesiones, host, participantes, queue, votes y realtime presence.
- **Sync:** operaciones offline, snapshots, cursors y cambios autorizados.
- **Privacy/moderation:** bloqueo, reportes, restricciones y flujos de privacidad.
- **Billing/notifications/observability/health:** bases de cuotas, billing, push, métricas y health checks.

### Evaluación
La ejecución actual confirma que las suites API y E2E existentes pasan en el corte. Los 823 tests unitarios y 167 E2E son evidencia sólida para los casos cubiertos; no prueban que todos los casos de producto, abuso, concurrencia o integraciones externas estén cubiertos.

### Brechas transversales
1. Mapear cada endpoint a rol, recurso, membresía, audiencia y estado de cuenta.
2. E2E multiusuario para bloqueos, revocaciones, permisos de álbum, visibilidad y caché.
3. Pruebas de idempotencia, reintentos, límites, rate-limit y errores de proveedor.
4. Validar transacciones y condiciones de carrera en operaciones de membresía y autorización.
5. Confirmar paginación/cursors y consistencia de snapshots tras cambios de permisos.
6. Alinear documentación de endpoints con DTOs y respuestas reales.

**Estado:** backend ampliamente implementado y con CI aprobada; integración de cliente y cobertura funcional restante por cerrar.

---

## 7. Worker multimedia

### Evidencia
- Worker separado con TypeScript, Sharp, FFmpeg y adaptadores de almacenamiento.
- CI instala FFmpeg y ejecuta pruebas de integración del worker.
- API media maneja upload, multipart, asset status, autorización, cuarentena y procesamiento.

### Brechas
- Despliegue del worker, escalado, concurrencia y colas reales no están demostrados en producción.
- Debe probarse reintento de jobs, poison messages, limpieza de temporales, idempotencia y recuperación tras crash.
- Reconciliar objetos huérfanos si el proceso cae entre escritura S3 y commit DB.
- Definir límites por usuario/espacio, tipos permitidos, antivirus/decodificación y protección contra archivos malformados.
- Confirmar lifecycle de objetos, retención y borrado definitivo.

**Estado:** integración automatizada local/CI aprobada; operación productiva pendiente.

---

## 8. App móvil

### Implementado en código
- Expo Router y navegación de las experiencias principales.
- Pantallas de autenticación y cliente Firebase Identity Toolkit REST; sesión MOMENTIA y SecureStore.
- Guard de rutas privadas.
- Feed social con caché y acciones conectadas a API.
- Listado de espacios, eventos, invitaciones, QR y pantallas de álbum/espacio.
- Círculos con listado/descubrimiento/solicitudes y almacenamiento LAN separado.
- Parejas: lista de espacios COUPLE, no diario de contenido completo.
- Audio: coordinación de sesiones, cola, votos, participantes y socket presence.
- Captura desde cámara/galería a borrador local.
- Carga móvil multipart reanudable de 4 MiB con hash incremental y reconciliación remota.
- Cola SQLite, pull/snapshot y orquestador de sincronización foreground.
- Transporte LAN cifrado, framing, TCP, handshake autenticado, bundle inbox e importación a almacén LAN separado.

### Brechas
1. No hay pruebas UI/E2E nativas que recorran pantallas con dos cuentas.
2. No hay builds instalables firmadas ni validación en hardware.
3. Configuración Firebase real y prueba de correo verificado/refresh/revocación pendiente.
4. Revisar estados de carga y UX de error/reintento/procesamiento/ready.
5. Conectar de extremo a extremo captura → upload → ready → post/album → feed/timeline.
6. Completar diario de pareja con modelo criptográfico aprobado.
7. Implementar reproducción de Social Audio; hoy la UI coordina sesiones y no reproduce música.
8. Añadir pruebas de accesibilidad, tamaños de pantalla, permisos, background/foreground y consumo de memoria.
9. Revisar limpieza de temporales y borradores locales después de publicación, cancelación y logout.

**Estado:** frontend real en desarrollo, no completo ni validado en dispositivos.

---

## 9. PWA de invitados

### Implementado
- Invitaciones y enlaces de acceso.
- Autenticación invitado con Firebase y sesión MOMENTIA.
- Lista de álbumes permitidos y autorización.
- Carga múltiple de imágenes, multipart, hash SHA-256 incremental, retries y polling de procesamiento.
- Recuperación parcial: si el usuario vuelve a seleccionar el mismo archivo, compara nombre/tamaño/checksum y omite partes remotas coincidentes.

### Límites
- Tras cerrar/reiniciar el navegador no recupera automáticamente el file handle; el invitado debe volver a seleccionar el archivo.
- No es una app social completa ni implementa todas las experiencias.
- Alcance limitado a imágenes y acciones definidas por la PWA; no reemplaza administración completa del evento ni edición/moderación de contenido.
- Falta validar CSP, dominio, service worker/cache, navegadores reales, cámara y permisos en dispositivos de invitados.

**Estado:** flujo de invitado funcional en alcance acotado; falta validación real de navegadores y despliegue.

---

## 10. Auditoría funcional por experiencia

### 10.1 Feed social
**Estado:** parcialmente integrado.  
**Base existente:** feed móvil, perfiles, publicaciones, comentarios/reacciones/seguimiento y endpoints de privacidad/moderación.  
**Pendiente:** E2E de dos cuentas para seguir/aceptar, publicar, reaccionar, comentar, bloquear y comprobar que el contenido desaparece/revoca; UI de estados vacíos, offline, rate-limit, error y paginación; validar audiencia en API y caché.  
**Aceptación:** servidor impone autorización; UI y caché no exponen publicaciones tras bloqueo/revocación; paginación y reconexión no duplican ni pierden items.

### 10.2 Eventos y álbumes
**Estado:** parcialmente integrado.  
**Base existente:** crear espacios, invitaciones, QR/enlace, membresías, RSVP, pantalla de espacio, álbumes, upload y procesamiento de medios.  
**Pendiente:** flujo completo usuario A crea evento → B acepta → B captura/sube → worker procesa → asset ready → álbum/timeline actualiza → A lo ve; permisos por rol, expiración/revocación de invitación y revocación de membresía con caché.  
**Aceptación:** solo miembros autorizados pueden ver/añadir medios; medios no listos no se publican; cambios llegan al segundo dispositivo.

### 10.3 Parejas y diario
**Estado:** backend parcial; frontend de diario no implementado.  
**Base existente:** invitaciones, consentimiento, endpoints de diario cifrado y key envelopes; tipos de operaciones offline reservados.  
**Pendiente crítico:** identidad criptográfica por dispositivo, intercambio autenticado, claves independientes, cifrado/descifrado local, rotación, revocación, recuperación sin puerta trasera, UI, adjuntos y E2E entre dos usuarios/dispositivos.  
**Aceptación:** servidor nunca recibe texto plano; solo miembros autorizados descifran; revocación y recuperación siguen un modelo revisado. No habilitar diario hasta revisión criptográfica independiente.

### 10.4 Círculos privados
**Estado:** parcial.  
**Base existente:** espacios CIRCLE, descubrimiento, solicitudes de unión, miembros/roles, caché y bundles LAN.  
**Pendiente:** flujo de creación/invitación/aprobación/expulsión, permisos exactos por rol, álbumes, revocación de acceso y actualización de caché en dos dispositivos.  
**Aceptación:** un miembro revocado no puede acceder por API ni por snapshots autorizados antiguos; la importación LAN no altera la caché canónica del servidor.

### 10.5 Social Audio
**Estado:** coordinación de sesión, no reproducción sincronizada.  
**Base existente:** sesiones, cola, votos, host, participantes, estado de playback y WebSocket presence.  
**Pendiente:** elegir proveedor con API/SDK y derechos permitidos; implementar reproductor, control de sesión, sincronización de reloj/posición, drift correction, reconexión, cambio de host, estados de buffering y pruebas físicas.  
**Aceptación:** dos o más dispositivos reproducen una fuente autorizada con deriva acotada y UX de desconexión. No usar scraping ni fuentes no autorizadas.

---

## 11. Offline y sincronización por Internet

### Base existente
- Cola SQLite con identificadores de operación, dependencias, batches, idempotencia, reintentos/backoff y estados.
- Pull de cambios por cursor y snapshots autorizados.
- Orquestador escucha AppState y cambios de red; solo drena la cola con app activa y sesión presente.
- Borradores multimedia locales con upload ID y reanudación multipart.

### Brechas
1. No hay evidencia de background sync fiable con app suspendida/cerrada. Diseñar con límites de Android/iOS (BGTaskScheduler/WorkManager/Expo TaskManager) y no prometer ejecución garantizada.
2. Añadir matriz de conflictos por entidad: post, reacción, comentario, membresía, RSVP, invitación, álbum, diario.
3. Validar reinicio forzado, pérdida de red durante cada fase, token expirado, logout y revocación.
4. Evitar que operaciones dependientes queden bloqueadas indefinidamente; añadir inspección y recuperación de cola.
5. Verificar tombstones, snapshots, cursores, duplicados e idempotencia tras restaurar backup.
6. Conectar feedback de estado a UX para que el usuario distinga local, en cola, procesando, sincronizado y error.

**Estado:** base offline-first real; no certificada como sincronización background completa.

---

## 12. LAN / transferencia local

### Base existente
- Descubrimiento local, QR/handshake, autenticación, canal cifrado, framing, TCP, chunks y límites.
- Transferencia de bundles para EVENT/CIRCLE/ALBUM, verificación SHA-256, inbox durable e importación idempotente a tablas separadas.
- Los bundles importados no escriben directamente en las tablas/caché canónica autorizada.

### Brechas críticas
1. El emisor transmite manifest/chunks y retorna después de encolar/enviar; no existe ACK de importación durable de extremo a extremo.
2. Falta reanudación por transferencia y reconocimiento de chunks tras desconexión.
3. Falta UX completa de descubrimiento, selección de dispositivo, autorización, progreso, cancelación y resultado.
4. Falta política de conflicto/merge para datos LAN y reconciliación posterior con servidor.
5. Límite de paquete de 8 MiB y tipos de datos soportados limitan el uso para multimedia grande; las fotos requieren ruta de transferencia dedicada o integración con borradores/media pipeline.
6. No hay pruebas físicas entre dos teléfonos en Wi-Fi local sin Internet, incluyendo aislamiento de cliente/router y permisos de SO.

**Estado:** protocolo y almacenamiento local implementados; producto LAN no completo.

---

## 13. Seguridad, privacidad y abuso

### Controles presentes
- Firebase/OIDC validation, sesiones MOMENTIA, refresh/revocación y registro de dispositivo.
- Rutas móviles privadas protegidas.
- Tokens en SecureStore.
- Helmet, CORS cerrado por defecto, guards de API, JWKS issuer/audience.
- Autorización de media y signed URLs cortas.
- Moderación, bloqueos, privacidad, borrado y cifrado de tokens push.
- En producción se exige proveedor de identidad, `DATABASE_SSL=true`, `MEDIA_STORAGE_PROVIDER=s3` y tokens de worker; si se configura endpoint S3 en producción, debe usar HTTPS.

### Pendientes
- Threat model formal actualizado y revisión de cada endpoint por objeto/rol/estado.
- DAST, pentest, dependency/SBOM scan y gestión de vulnerabilidades.
- Rate limiting y protección de abuso en login, invitaciones, upload, comments, audio y endpoints costosos.
- CSP, cabeceras y hosting seguro de PWA.
- Cifrado local/backup y gestión de claves por dispositivo.
- Revisión criptográfica del diario de pareja.
- Seguridad de secretos, rotación, backups, logs sin PII/tokens y alertas.
- Verificar que producción no use filesystem efímero, DB sin TLS ni proveedor de identidad incompleto.
- Revisar cumplimiento de privacidad, consentimiento, borrado/exportación, política de menores y términos con asesoría legal.

**Estado:** controles técnicos importantes y validación de configuración; no es certificación de seguridad.

---

## 14. Infraestructura, operación y lanzamiento

### Estado observado
- Workflows CI para API, cobertura, DB, móvil y PWA.
- API Docker build en CI.
- Worker build/test en CI.
- No se observa despliegue productivo ni release pipeline de tiendas.
- No hay `eas.json`, builds firmadas, Fastlane ni directorios nativos Android/iOS versionados en el corte.
- No se acredita Firebase real, S3/R2 real, Redis gestionado, push en producción, DNS, TLS, backups programados ni alertas conectadas.

### Pendiente
1. Elegir y crear entornos dev/staging/prod con secretos separados.
2. Firebase Auth, dominios autorizados y reglas/config; probar flujo de verificación.
3. PostgreSQL administrado con TLS, backups y restauración probada.
4. S3/R2 privado, lifecycle, IAM mínimo, CORS controlado, cifrado y limpieza.
5. Redis si el despliegue requiere varias instancias/coordinación de sockets.
6. Despliegue API + worker, health checks, autoscaling, límites, logs y alertas.
7. EAS build profiles, firma Android/iOS, TestFlight/Play internal testing y política de release.
8. Dominio, CSP, PWA manifest/service worker, monitoreo de errores y analytics respetuosos de privacidad.
9. Runbooks de incidentes, rollback, migraciones, backup/restore y respuesta a abuso.

**Estado:** no listo para producción ni publicación.

---

## 15. Billing, monetización y cumplimiento comercial

### Base existente
Hay un dominio billing en backend y conceptos de entitlement/cuotas. Esto no acredita integración de cobro, facturación ni cumplimiento de tiendas.

### Pendiente
- Definir tiers, cuotas, límites de almacenamiento, retención, costo por GB/egress/processing y política de abuso.
- Decidir compras digitales para funciones/almacenamiento dentro de apps conforme a reglas de Apple/Google en los mercados de distribución.
- Validar PayPhone u otros medios para compras web/servicios permitidos, fiscalidad ecuatoriana, RUC/RIMPE, facturación y conciliación.
- Implementar estados de compra, webhook firmado, idempotencia, reembolsos, cancelación, expiración y restore purchases.
- No publicar precios hasta modelar costo real de almacenamiento, transferencia y procesamiento.

**Estado:** backend parcial; pagos y operación comercial pendientes.

---

## 16. Documentación y deuda documental detectada

- Root `README.md` afirmaba que PWA, offline y autenticación UI seguían pendientes; ya no representa el estado real.
- `database/README.md` afirmaba 0001–0066 y citaba un run/commit antiguo; ya no representa las 70 migraciones actuales.
- `PROJECT-STATUS.md` conserva porcentajes ponderados anteriores (35.18%) que no tienen trazabilidad suficiente. Se debe marcar explícitamente como histórico y dejar de usarlo para reportar avance actual.
- Los README por paquete deben describir comandos y limitaciones reales, no prometer funcionalidades no validadas.
- Mantener decisiones pendientes, contratos y runbooks alineados con código y proveedores aprobados.

---

## 17. Pull requests abiertas al corte

| PR | Tema | Evaluación al corte | Acción segura |
|---|---|---|---|
| #119 | Firebase SDK client/session | Divergida: 6 commits exclusivos y 167 commits de main no incorporados; añade dependencia Firebase y una segunda vía de sesión frente al cliente REST actual. | No fusionar. Comparar diseño; integrar solo cambios necesarios tras pruebas y resolver duplicidad de autenticación. |
| #218 | Integridad de staging S3 | Divergida: 3 commits exclusivos, 69 commits de main no incorporados. El archivo de implementación `services/media-worker/src/storage.ts` ya es idéntico al de main (mismo blob SHA); las protecciones de staging/SHA ya están integradas. La diferencia restante incluye cambios de tests y debe revisarse, no duplicarse. | No fusionar código duplicado. Comparar y portar solo cobertura de tests que falte; luego cerrar la PR si no queda delta útil. |
| #117 | Runbook worker | Divergida: 1 commit exclusivo y 168 commits de main no incorporados. | Extraer solo documentación aún vigente o cerrar si duplicada. |
| #120 | Auditoría comercial/operaciones | Divergida: 2 commits exclusivos y 167 commits de main no incorporados. | Revisar el contenido y portar decisiones vigentes a la auditoría actual. |
| #1, #10, #38 | PRs sociales antiguas | Base histórica distinta de main. | No integrar sin comparar: el código actual ya tiene dominios social y E2E. |

Las cifras ahead/behind provienen de comparar cada head con `main` en este corte; no significan que todos los commits sean independientes o útiles. No se debe fusionar ninguna de estas PRs a ciegas.

---

## 18. Plan de cierre ordenado para evitar repetir trabajo

Cada bloque se trabaja una sola vez con: requisito → inspección de código existente → implementación mínima → tests nuevos o reutilizados → CI → PR → aceptación. No se reescribe una función ya presente si el hueco es de integración.

### Bloque A — Cierre del recorrido foto/evento (prioridad máxima)
1. Mapear API real y UI actual para evento, membresía, álbum, upload, asset status y timeline.
2. Añadir E2E API que cubra evento/álbum + carga + ready + autorización de segundo miembro donde falte.
3. Conectar UI móvil para que un miembro pueda seleccionar y adjuntar solo assets `ready` al álbum autorizado.
4. Añadir estados de procesamiento y errores; no duplicar upload client.
5. Validar permisos con dos usuarios, revocación y caché.
6. Probar en Android/iOS cuando exista Development Build.

### Bloque B — Feed y círculos
1. Reusar endpoints y caché actuales.
2. Completar estados de follow/private/block y ciclo de círculo.
3. Añadir pruebas UI/E2E multiusuario y revocación.

### Bloque C — Offline/Internet y LAN
1. Especificar conflictos por tipo de operación.
2. Añadir recuperación de cola y observabilidad.
3. Implementar ACK durable de LAN, reanudación y merge controlado.
4. Añadir pruebas de reinicio/red y pruebas físicas.

### Bloque D — Parejas
1. ADR de modelo criptográfico.
2. Implementación cliente y rotación/revocación.
3. Revisión criptográfica independiente.
4. UI y E2E solo después de aprobar el modelo.

### Bloque E — Social Audio
1. Seleccionar proveedor autorizado y verificar condiciones/licencias.
2. Implementar reproductor y sincronización.
3. Probar drift, buffering, host handoff y reconexión.

### Bloque F — Seguridad/producción/lanzamiento
1. Ejecutar DB full workflow.
2. Completar threat model, DAST y pentest.
3. Configurar staging, proveedores, Redis si aplica, backups y alertas.
4. Firmar builds, beta cerrada, correcciones y release.
5. Billing y cumplimiento antes de cobrar.

---

## 19. Reglas de aceptación y medición desde este corte

No se publicará un porcentaje global hasta que cada requisito tenga:
- ID estable y descripción verificable;
- peso acordado;
- estado: no iniciado / en desarrollo / implementado en main / test automatizado / validado en dispositivo / validado en staging / producción;
- referencia a archivo, PR, suite y resultado;
- dependencia externa y responsable cuando aplique.

Solo los requisitos con criterios de aceptación cumplidos reciben crédito completo. Implementación sin test, test sin integración y configuración sin entorno real se contabilizan por separado.

**Línea base nueva:** auditoría completa del HEAD `3505f34`. El 35.18% histórico queda retirado como cifra de avance actual. La próxima cifra se calculará desde la matriz, no desde memoria, número de archivos o líneas de código.


---

## 20. Addendum de trabajo posterior al corte

La línea base estática anterior conserva el HEAD `3505f34caf77c409f22541f88c71e5120271bc94`. Después de ese corte se registran estas validaciones y entregas sin alterar retroactivamente el inventario:

### Documentación y baseline — PR #285
- Se creó este informe integral y se corrigieron README raíz y de base de datos.
- Se marcó el 35.18% anterior como histórico/no vigente.
- El workflow especializado `database-check` pasó en el head documental `6ea9107f2084e3d0be39cf77d7aa0614216d06c2`, verificando migraciones, idempotencia, ledger, constraints, seeds, query plans, smoke de 10k, backup/restore, SQLite y concurrencia.
- La comprobación API para ese mismo head estaba en ejecución al momento de este addendum; no se marca aprobada hasta que GitHub publique el resultado final.

### Captura múltiple móvil — PR #286
- Integrada en `main` mediante squash: `ff0fa31a9973cfd6104b9af12ec4963c6b09c4a5`.
- La galería ahora permite seleccionar hasta 20 imágenes por operación; la cámara conserva captura individual.
- Cada imagen se guarda secuencialmente como borrador local. Si una falla, las demás que ya se guardaron permanecen disponibles.
- Se añadieron pruebas de selección limitada y CI móvil aprobó en el head exacto de la PR.
- La validación de la interfaz de selección en dispositivos Android/iOS reales sigue pendiente.

### Siguiente ejecución
La primera implementación de producto posterior a la auditoría amplía captura por lotes, pero no cierra por sí sola el recorrido de álbum colaborativo. El siguiente bloque sigue siendo integración multiusuario y validación física de captura → multipart → ready → álbum → segundo miembro.


---

## 21. Addendum de estado del repositorio después de la auditoría

La auditoría estática conserva su corte original en `3505f34`. El estado posterior de `main` queda actualizado con estas entregas:

### PR #285 — baseline y documentación actual
- Integrada en `main`: `6df9a82d34e3b62a86e1f1560d3197d6001ecbe6`.
- La auditoría integral se convierte en el documento de referencia; README raíz y database README ya no presentan PWA/offline ni migraciones como pendientes/antiguas.
- Se retiró el 35.18% como porcentaje vigente.
- CI del head de PR `cb675b6`: API Check, Database Check y Mobile Check aprobados. La suite especializada de DB verificó migraciones, idempotencia, ledger, constraints, seeds, query plans, smoke de 10k, backup/restore, SQLite y concurrencia. API Check completó 73 suites/823 tests unitarios, 26 suites/167 E2E, build, Docker y worker/FFmpeg.

### PR #286 — selección múltiple de fotografías
- Integrada en `main`: `ff0fa31a9973cfd6104b9af12ec4963c6b09c4a5`.
- Galería móvil permite seleccionar hasta 20 imágenes por lote; cámara sigue individual.
- Guardado local secuencial con conservación de los borradores guardados si falla una imagen.
- Tests de selección y Mobile Check aprobaron; el flujo de galería aún requiere prueba física Android/iOS.

### PR #287 — captura conectada desde álbum
- Integrada en `main`: `109d8a70266aefab259d8564f57e8b28918fa78d`.
- El álbum permite abrir directamente la pantalla de captura.
- Al volver, se actualiza el selector de medios aprobados, manteniendo el filtro de estado `ready`.
- Mobile Check pasó tanto en PR como después del merge.
- Esto conecta captura → borrador → carga ya existente → selector de medios aprobados → añadir al álbum. No sustituye pruebas físicas ni E2E multiusuario.

### Limpieza de trabajo duplicado
- PR #218 se cerró como redundante después de verificar que `services/media-worker/src/storage.ts` ya tenía el mismo blob SHA en `main`; el test restante no aportaba cobertura funcional nueva. No se volvió a integrar ni a reconstruir ese código.

### HEAD de main al preparar este addendum
`6df9a82d34e3b62a86e1f1560d3197d6001ecbe6`.

**Siguiente bloque de implementación:** pruebas E2E y de dispositivos del recorrido de evento con dos miembros; cubrir pérdida de red, reintento, asset en cuarentena/ready, inserción al álbum, actualización del segundo miembro y revocación de acceso. Después se prioriza el ciclo de sincronización/offline y LAN.


### PR #289 — ciclo de vida de medios en álbum compartido
- Integrada en `main`; prueba E2E de API verifica que un asset en cuarentena no puede añadirse ni aparecer en el álbum, que sí puede publicarse al quedar `ready` y con moderación limpia, y que un miembro retirado pierde el acceso.
- Evidencia automatizada de permisos y estado del asset; no representa todavía una prueba de dispositivos ni de red intermitente.

### PR #291 — procesamiento real del worker y álbum compartido
- Integrada en `main`: `8477752a554ebbec4d7a0e342fd9d8695231f930`.
- Añade un E2E que recibe el archivo y ejecuta la secuencia de trabajos `inspect`, `virus_scan`, `image_variants` y `finalize`.
- Verifica en base de datos `status=ready` y `moderation_scan_status=clean`, sin actualizar esos estados manualmente en la prueba.
- El propietario publica el medio en un álbum privado de evento; el segundo miembro activo ve el elemento y puede acceder al contenido original.
- `api-check` y `api-coverage` pasaron para el PR. Las ejecuciones post-merge en `main` estaban en curso al registrar este addendum.
- Alcance: recorrido automatizado de backend/worker y autorización multiusuario. Sigue pendiente integrar el flujo de captura/borrador del móvil en un E2E de extremo a extremo y probar dos dispositivos físicos.

**Próximo bloque:** cubrir la interrupción y reanudación multipart con reconciliación de partes, enlazándola con el procesamiento y publicación ya probados. Después, cubrir reinicio/conflictos de la cola offline y ACK/reanudación LAN. No marcar como completadas las pruebas de dispositivo ni las configuraciones de proveedores hasta ejecutarlas.


---

## 22. Addendum de ejecución — 2026-12-12

**HEAD de referencia para esta actualización:** `28e6c4d8693aa130a3e80a5c5c491baada8ce728` (merge de PR #304).  
**Alcance:** cambios confirmados en `main` y evidencia CI disponible. Este addendum no sustituye una nueva inspección completa de todos los módulos ni una prueba física.

### PR #295–#302 — transferencia LAN durable y reanudable

- **#295:** contrato de recibo durable con `transferId`, alcance, tamaño, SHA-256 y estados `STORED/DUPLICATE`. Contrato probado; por sí solo no conectaba el ACK al transporte.
- **#296:** cableado del endpoint durable a las sesiones TCP autenticadas, ACK tras persistencia SQLite, control de backpressure y serialización de recepción asíncrona.
- **#297:** tablas locales para sesiones y fragmentos reanudables, con identidad de transferencia/alcance y persistencia idempotente.
- **#298:** protocolo de control versionado para solicitud de reanudación, mapa de fragmentos recibidos/faltantes, retransmisión de fragmentos y finalización.
- **#299:** ensamblaje de fragmentos, verificación de longitud y SHA-256 global, y transición condicional a `STAGED`.
- **#300:** refuerzo del aislamiento por alcance; la persistencia exige que transferencia y scope coincidan.
- **#301:** el emisor conserva en SQLite la copia completa de los fragmentos antes de transmitir.
- **#302:** el receptor persiste manifiesto y fragmentos recibidos; permite reintentos idempotentes de una transferencia ya `STAGED` cuando se pierde el recibo.
- **Límite común:** estas entregas incorporan pruebas con una base de datos simulada compatible con la interfaz SQLite. No acreditan todavía SQLite real bajo reinicio, dos dispositivos físicos, conectividad LAN real ni importación/merge de datos canónicos en la experiencia de usuario.

### PR #303 — puerta de aceptación MVP

- Añadió `docs/mvp-release-gate.md`, que define el alcance de una beta controlada y criterios de aceptación.
- Es una definición de alcance y criterios, no evidencia de que el MVP ya esté listo ni desplegado.

### PR #305 — corrección de shell cache PWA

- Integrada en `main`; commit posterior observado: `a11eaa26299f0fc8ad8a88a60669662594e59f87`.
- El service worker ahora precarga `config.js` y `src/sha256.js`, además de los módulos principales; se añadió una prueba que recorre imports JS locales y verifica su presencia en la shell cache.
- Guest Web Check pasó en PR y tras el merge. Esto corrige un hueco de disponibilidad offline del shell, no certifica todas las funciones PWA sin conexión.

### PR #304 — reanudación LAN conectada al endpoint durable

- Integrada en `main` por squash merge: commit `28e6c4d8693aa130a3e80a5c5c491baada8ce728`.
- Head validado: `0bc815482fbc72577c23efaa82ea631790abf104`.
- Ambos workflows de la PR (`48939334644` y `48939330701`) terminaron `success`; el job móvil completó typecheck y las pruebas de políticas de rutas, selección múltiple, carga reanudable, cola offline, criptografía LAN, framing/TCP, handshake, autorización, recibos, persistencia reanudable, control de reanudación, inbox e importación.
- El emisor solicita el estado remoto, retransmite solo los índices faltantes y envía la finalización. El receptor comprueba el manifiesto, ensambla/verifica el contenido, persiste el bundle, marca `STAGED` y confirma `STORED` o `DUPLICATE`.
- Se añadieron pruebas de desconexión parcial/retransmisión selectiva y recuperación de recibo perdido.
- **Validación posterior al merge:** el workflow `mobile-check` `48968923089` para el commit merge terminó `success`; el job móvil y todos sus pasos finalizaron correctamente.
- **Límites:** pruebas automatizadas con `MemoryDatabase`, no SQLite real ni dos teléfonos físicos. La API del endpoint ya expone reanudación, pero sigue pendiente comprobar su integración con una UX completa de descubrimiento, progreso, cancelación y recuperación al reiniciar la app.

### Estado y medición

- No se recalcula ni aumenta el porcentaje global por la suma de PRs pequeñas. La cifra vigente continúa **sin publicar** hasta construir una matriz trazable por requisito, peso, estado de implementación, pruebas y validación física/staging.
- No se declara terminada la función LAN en términos de producto: se ha integrado el protocolo durable y la lógica de reanudación automatizada; la validación en SQLite real, Android/iOS físicos, red local real, UX e importación segura sigue pendiente.
- No se cambia el alcance de la beta MVP: el recorrido prioritario continúa siendo evento → invitación/membresía → captura/subida → procesamiento → álbum compartido → acceso autorizado del segundo miembro. Parejas avanzado, Social Audio con proveedor autorizado, LAN física completa y monetización pueden seguir fuera del primer gate si bloquean la beta.
- Próxima ejecución prioritaria: comprobar el workflow post-merge de #304; después, probar el almacenamiento reanudable contra SQLite real y enlazar el recorrido de evento/fotos del frontend móvil con los contratos API y estados de medios ya existentes. No duplicar la lógica de upload multipart ni los E2E de worker ya presentes.


## 23. Corrección de fechas en creación de eventos — 2026-12-12

- La pantalla móvil `apps/mobile/app/space-create.tsx` ahora usa `validateEventDateRange` antes de encolar la creación del evento.
- Helper puro: `apps/mobile/src/storage/event-dates.ts`. Acepta `YYYY-MM-DD HH:mm` en hora local del dispositivo, valida la existencia real del día/hora, rechaza el rollover silencioso de `Date`, mantiene las fechas opcionales y exige que la finalización sea posterior al inicio. Permite eventos históricos desde 1900.
- Pruebas: `apps/mobile/src/storage/event-dates.test.ts`; incluye fechas válidas, año bisiesto, calendario imposible, formato/hora inválidos, fechas opcionales, rango invertido y evento histórico.
- El workflow `mobile-check` incorpora `test:event-dates`.
- Commits que quedaron en `main`: `0fff5eea860fc03107c736b6976eba1b13dd125c` y `74c15a6aa61c933d9343c742fea07f51e934b27b`.
- CI post-commit `48969194840`: `success`; instalación, compatibilidad Expo, typecheck y todos los tests móviles terminaron correctamente.
- La PR #306 se cerró sin merge porque los commits ya estaban en `main`; su rama quedó detrás y no debía fusionarse otra vez. La conversación de cierre quedó registrada en la PR.
- Este cambio mejora la validación del formulario; no altera el contrato de API ni demuestra todavía pruebas visuales en dispositivos físicos.


## 24. Integración de validación estricta de fechas — 2026-12-12

### PR #307 — backend
- Cambió las comparaciones de rangos en `SpacesService` y `SyncService` para exigir estrictamente `endsAt > startsAt`.
- Incluye creación directa, actualización de evento y operación offline `space.create`.
- Añade regresiones para finalización igual al inicio.
- CI de PR: API Check y API Coverage pasaron. Commit merge `ae54297e6192b436ddf88ce1193a4e626ddc6469`.
- API Coverage post-merge pasó; API Check post-merge estaba ejecutándose al documentar.

### PR #308 — formulario móvil y pipeline
- Conecta `apps/mobile/app/space-create.tsx` al helper `validateEventDateRange` y elimina el parser permisivo local.
- Añade `test:event-dates` al package móvil y el paso `Event date and timezone validation tests` al workflow `mobile-check`.
- Los siete tests de fecha/hora, typecheck y el resto de la suite móvil en CI de PR terminaron success.
- Commit merge `62483b79040f8c6b4d5faede4a3172dca073e8a3`.
- Workflow post-merge `48971744926` terminó `success`.

### Resultado funcional
La misma regla de rango se aplica ahora en el cliente, API directa y sync offline. El helper móvil también rechaza fechas inexistentes, horas fuera de rango y rollover silencioso de calendario, y conserva fechas opcionales y eventos históricos. No se afirma validación física Android/iOS.


## 25. Frescura de invitaciones y lista de eventos — PR #309 (en validación)
- `EventInvitationInbox` vuelve a consultar la bandeja cuando la pestaña recupera el foco.
- Al aceptar una invitación, espera el pull autorizado y notifica al contenedor de Eventos para que recargue la sección `spaces` desde SQLite.
- `CachedSpacesScreen` recibe una clave de refresco opcional para volver a sincronizar y materializar la lista tras un cambio de membresía.
- La rama también garantiza que un error transitorio del pull posterior a la aceptación no convierta una aceptación ya confirmada en un mensaje de fallo; se solicita refresco padre.
- CI móvil de PR pendiente al documentar; no se considera integrado.


## 26. Frescura de invitaciones y espacios — PR #309 integrada
- `EventInvitationInbox` usa `useFocusEffect` para recargar invitaciones al volver a Eventos.
- Tras aceptar una invitación, se ejecuta el pull de cambios y se notifica al contenedor, que refresca la lista local de espacios; si el pull falla temporalmente, la aceptación ya confirmada no se comunica como fallida y el contenedor intenta refrescar igualmente.
- `CachedSpacesScreen` admite una clave de refresco opcional para releer el snapshot autorizado de `spaces`.
- CI de PR `48971975048` y post-merge `48972044258`: ambos `success`. Merge commit `b089f705d06064ca773d6cf21ef25a502a1ad060`.


## 27. Reanudación LAN con SQLite real — PR #310 integrada (2026-12-12)

- PR #310: [test(mobile): validate LAN resume against real SQLite](https://github.com/maki98-sys/MOMENTIA/pull/310), integrada por squash en `main`.
- Commit merge: `d9554dc334cf97c94bb12dbb2010738a9ffdfb8f`.
- Se añade `apps/mobile/src/storage/lan-transfer-resume.sqlite.test.mjs`, con SQLite nativo de Node 22 y archivo temporal en disco. Se ejecuta el código productivo `lan-transfer-resume.ts` contra un adaptador compatible con la interfaz Expo SQLite.
- Prueba de reinicio: persiste el primer fragmento, cierra la base, vuelve a abrir el mismo archivo y verifica `receivedIndexes=[0]`, `missingIndexes=[1]`; luego retransmite el faltante, reensambla el paquete, verifica SHA-256 y lo pasa a `STAGED`.
- Casos adicionales: escritura idempotente, conflicto de contenido, aislamiento por scope, rechazo de metadatos incompatibles y rechazo de staging prematuro o fragmentos con longitud inválida.
- Workflow CI de PR `48977150376` y `48977160216`: ambos `success`. Workflow post-merge `48977293169`: `success`; typecheck y todas las suites del workflow móvil terminaron correctamente.
- **Qué queda demostrado:** las consultas SQL, constraints, transacciones, persistencia a disco y recuperación de fragmentos funcionan bajo el motor SQLite real de Node.
- **Qué no queda demostrado:** compatibilidad completa con el driver nativo `expo-sqlite` dentro de Android/iOS; reinicio real de la app en dispositivos; dos teléfonos conectados por LAN; pérdida de Wi-Fi/ACK en hardware; ni experiencia de usuario de progreso/cancelación/reintento.
- Por tanto, se reduce el riesgo de la capa de persistencia, pero LAN no se considera validada como función de producto. El siguiente gate sigue siendo Expo SQLite en dispositivos físicos y el flujo integrado de eventos/fotos. No se aumenta el porcentaje global con esta PR aislada.
