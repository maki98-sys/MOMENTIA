# Stage 6 — Runbook de procesos y tiempo real

Este documento define cómo operar los procesos internos que ya expone la API. **No instala un scheduler ni activa tareas automáticamente**: el entorno de despliegue debe programar las llamadas HTTP, inyectar secretos y supervisar sus resultados. No se debe asumir un proveedor de hosting.

## Requisitos antes de activar workers

- Ejecutar la API con HTTPS en producción.
- Configurar cada secreto como valor aleatorio independiente de al menos 32 caracteres por frontera de autorización. El diseño actual comparte `NOTIFICATION_WORKER_TOKEN` entre recordatorios, push dispatch y recuperación; `EVENTS_WORKER_TOKEN` y `AUDIO_WORKER_TOKEN` son fronteras separadas. No reutilizar secretos entre esas fronteras.
- Inyectar secretos desde el gestor de secretos del entorno; nunca guardarlos en el repositorio, en la app móvil ni en URLs.
- Enviar el secreto mediante el header `x-worker-token`.
- Restringir el acceso de red a las rutas `/internal/*` cuando la plataforma lo permita.
- Configurar alertas para errores HTTP, ejecuciones omitidas y acumulación de tareas pendientes.
- Los intervalos de esta guía son recomendaciones operativas iniciales, no una garantía de SLA. Ajustarlos con métricas reales y capacidad de la base de datos.

## Calendario recomendado

| Proceso | Ruta del controlador | Frecuencia inicial | Propósito |
|---|---|---:|---|
| Encolar recordatorios de eventos | `POST /internal/events/queue-reminders` | Cada 15 min | Genera recordatorios de 24 h y 1 h dentro de ventanas de ±30 min; la clave de deduplicación evita duplicados. |
| Enviar push pendientes | `POST /internal/notifications/push/dispatch` | Cada 1 min | Procesa hasta 50 entregas por ejecución; puede enviarse `{"limit":50}`. |
| Recuperar leases de push vencidos | `POST /internal/notifications/push/recover-stale` | Cada 3 min | Recupera entregas que quedaron en `processing`; valor inicial 180 s. |
| Archivar eventos terminados | `POST /internal/events/archive-ended` | Cada 1 h | Archiva eventos cuyo fin pasó hace 24 h; procesa lotes de hasta 100. |
| Limpiar participantes de Audio obsoletos | `POST /internal/audio/cleanup-stale-participants` | Cada 1 min como respaldo | Limpieza externa opcional; el gateway también ejecuta limpieza local cada 15 s. |

Todas las rutas anteriores están bajo el prefijo global de API configurado por la aplicación. Confirmar el prefijo real del despliegue antes de configurar el scheduler.

## Secretos por proceso

| Proceso | Variable |
|---|---|
| Push dispatch y recuperación | `NOTIFICATION_WORKER_TOKEN` |
| Recordatorios de eventos | `NOTIFICATION_WORKER_TOKEN` (compartido con push por diseño actual) |
| Archivo de eventos | `EVENTS_WORKER_TOKEN` |
| Limpieza de presencia Audio | `AUDIO_WORKER_TOKEN` |
| Broadcast Audio multi-instancia | `AUDIO_REDIS_URL` (conexión, no token HTTP) |

El gateway Social Audio exige Redis en producción. Sin `AUDIO_REDIS_URL`, la aplicación falla al inicializar en producción; en desarrollo se permite modo de instancia única.

## Ejemplos de petición

Usar el dominio HTTPS privado de la API y cargar el secreto desde el almacén seguro del scheduler. No imprimir el secreto en logs.

```sh
curl --fail-with-body --silent --show-error \
  -X POST "$API_BASE_URL/api/v1/internal/events/queue-reminders" \
  -H "x-worker-token: $NOTIFICATION_WORKER_TOKEN"
```

```sh
curl --fail-with-body --silent --show-error \
  -X POST "$API_BASE_URL/api/v1/internal/notifications/push/dispatch" \
  -H "x-worker-token: $NOTIFICATION_WORKER_TOKEN" \
  -H "content-type: application/json" \
  --data '{"limit":50}'
```

El prefijo `/api/v1` del ejemplo debe cotejarse con la configuración efectiva del despliegue. No añadir secretos a query strings ni registrar headers de autorización.

## Supervisión y recuperación

- Registrar hora, duración, código HTTP y contadores devueltos por cada ejecución; redactar headers y datos personales.
- Alertar si el scheduler deja de ejecutar una tarea durante dos intervalos consecutivos.
- Para push, vigilar entregas `failed`, `cancelled`, reintentos y el volumen de `notification_outbox`. El endpoint de recuperación solo recupera leases; no reemplaza el despacho.
- Para recordatorios, verificar la diferencia entre recordatorios encolados y entregas push. Un resultado `queued: 0` puede ser normal si no hay eventos dentro de las ventanas.
- Para eventos, revisar el número archivado y errores de transacción. El proceso es idempotente respecto al estado `active`.
- Para Audio, vigilar desconexiones, participantes expirados y errores Redis. La limpieza HTTP es respaldo; no reemplaza heartbeat ni reconexión del cliente.
- Si un worker falla, corregir la causa y permitir que el siguiente ciclo reintente. No lanzar ejecuciones concurrentes masivas ni aumentar límites sin revisar la carga de PostgreSQL.

## Límites actuales conocidos

- La app móvil ya dispone de un adaptador de registro/rotación/revocación de tokens push; falta conectarlo al flujo real de autenticación y cierre de sesión y construir la experiencia/centro de notificaciones.
- La app móvil Audio todavía no integra reproducción, heartbeat ni reconexión; la API/gateway no equivalen a una experiencia móvil terminada.
- La programación real de estos endpoints depende del despliegue y sigue pendiente de configurar y probar en el entorno elegido.
- Las frecuencias son valores iniciales recomendados; validar el comportamiento con pruebas de carga, métricas y eventos reales antes de producción.
