# Etapa 8 — Auditoría comercial y operaciones

Fecha de auditoría: 2026-11-30  
Base auditada: `5b32456920596ddd5a52bdbae318b24902fe3a0a`

## Objetivo

Completar la capacidad comercial y operativa de MOMENTIA sin fijar proveedores, precios finales, ni infraestructura de producción que el propietario todavía no haya elegido. La implementación debe poder desarrollarse y probarse sin contratar servicios de pago.

## Inventario existente verificado en el repositorio

### Comercial y almacenamiento

- `BillingService.listPlans()`: devuelve planes públicos desde `subscription_plans`.
- `BillingService.getEntitlements()`: resuelve plan, estado de suscripción, cuota, consumo y bytes restantes.
- `BillingService.listMySubscriptions()`: historial de suscripciones del usuario.
- La migración `0012_billing_storage_entitlements.sql` inserta `free`, `plus` y `family`, con precios de referencia 0, USD 4.99 y USD 9.99 mensuales, cuotas y capacidades.
- La API no presenta checkout, compra, cancelación iniciada por el usuario, ni portal de facturación.
- No existe un adaptador de proveedor que verifique la firma de webhooks entrantes. `ingestVerifiedEvent()` documenta que recibe eventos ya verificados; no debe exponerse directamente a Internet como si validara firmas.
- El sistema de webhooks ya cuenta con idempotencia por proveedor/evento, procesamiento en lotes, reintentos, orden temporal, recuperación de leases, dead-letter y reintento manual interno.

### Operaciones y moderación

- Moderación cuenta con reportes de usuarios, cola de revisión, acciones permitidas y auditoría.
- La autorización de moderador usa `MOMENTIA_MODERATOR_USER_IDS`; la asignación y rotación operativa de esta lista aún necesita procedimiento seguro.
- Health checks existentes: `/health/live` y `/health/ready`; readiness verifica PostgreSQL, no toda la cadena de dependencias.
- Variables de entorno validan tokens de trabajadores y configuración de almacenamiento, Firebase/OIDC, Redis y claves de cifrado.
- Hay endpoints internos para workers; el repositorio no demuestra que estén programados en un scheduler de producción.
- No se encontró evidencia de un panel de operaciones, métricas/alertas centralizadas, despliegue productivo, rotación de secretos ni backups/restauración ensayados.

## Matriz de trabajo medible

La etapa se divide en 12 bloques. Un bloque solo se marca completo cuando el código está en `main`, sus pruebas aplicables pasan y el resultado está documentado.

| # | Bloque | Estado inicial |
|---:|---|---|
| 1 | Catálogo de planes y lectura de entitlements | Parcial: upload limita originales; falta contabilizar/reservar derivados al procesar multimedia |
| 2 | Historial de suscripciones del usuario | Implementado; requiere flujo UI |
| 3 | Motor de webhooks: idempotencia, reintentos, orden y dead-letter | Implementado; falta adaptador de proveedor |
| 4 | Moderación: reportes, cola, acciones y auditoría | Implementado; falta operación administrativa completa |
| 5 | Modelo comercial definitivo, moneda, límites y política de almacenamiento | Pendiente de decisión de producto |
| 6 | Adaptador de pago y verificación criptográfica de webhooks | Pendiente |
| 7 | Compra/checkout y gestión de suscripción para Android/iOS | Pendiente; debe respetar políticas de las tiendas |
| 8 | Portal/UX de plan, consumo, renovación y cancelación | Pendiente |
| 9 | Operaciones administrativas para planes, suscripciones y conciliación | Pendiente |
| 10 | Observabilidad: métricas, logs estructurados, alertas y trazabilidad | Pendiente |
| 11 | Scheduler de workers, despliegue, secretos y rotación | Pendiente de seleccionar proveedor |
| 12 | Backups, restauración probada, retención, privacidad y respuesta a incidentes | Pendiente |

**Línea base provisional: 3/12 bloques (25%).** Se cuentan solo tres capacidades de backend con cobertura funcional verificable: historial de suscripciones, motor de webhooks interno y moderación. El catálogo/entitlements existe, pero la aplicación de cuota no está completa: `MediaService.createUpload()` suma originales y derivados existentes al aceptar un original, pero `MediaProcessingService` registra variantes sin reservar ni comprobar el espacio adicional que consumen. Por tanto, el uso real puede superar la cuota al crear variantes. No hay facturación real ni entorno listo para producción.

## Hallazgo técnico prioritario: cuota de almacenamiento

La creación de uploads toma un advisory lock por usuario y valida cuota y tamaño máximo contra los bytes de originales y variantes ya registrados. Sin embargo, al insertar las variantes procesadas, el servicio de procesamiento no vuelve a verificar ni reserva el consumo adicional. El primer bloque de esta etapa será cerrar esa brecha sin permitir que el procesamiento de un archivo deje la cuenta por encima de su cuota; las pruebas deben cubrir carreras, reintentos/idempotencia y límites de cuota.

## Secuencia de ejecución

1. Consolidar contratos de planes y entitlements, validando cuotas y límites en el backend.
2. Definir el modelo comercial con precios configurables y sin publicar precios nuevos por decisión técnica.
3. Implementar una interfaz de proveedor de pagos y un adaptador verificable; mantener los secretos fuera del cliente.
4. Integrar compra/restauración/cancelación en la app conforme a las reglas de Google Play y App Store. No asumir que un enlace de pago externo es válido para compras digitales.
5. Crear operaciones administrativas auditables y de mínimo privilegio.
6. Añadir observabilidad y procedimientos de soporte.
7. Configurar workers solo después de conocer el proveedor de despliegue/scheduler y sus secretos.
8. Ensayar backups, restauración y respuesta a incidentes antes de producción.

## Decisiones que se dejan para el final de la etapa

- Proveedor de pagos definitivo y sus credenciales.
- Precios comerciales finales, promociones, impuestos y disponibilidad por país.
- Proveedor de despliegue/scheduler, dominios y secretos de producción.
- Alta de usuarios moderadores reales y credenciales operativas.
- Activación productiva de webhooks y compras.

Estas decisiones no impiden desarrollar interfaces, contratos, pruebas ni adaptadores simulados. Sí impiden afirmar que Momentia puede cobrar, emitir recibos, sincronizar suscripciones con una tienda o ejecutar workers en producción.

## Criterios de cierre de etapa

- Las cuotas y límites se aplican en cada ruta de carga y operación relevante, no solo se muestran.
- Los eventos de pago se aceptan únicamente después de validar firma, timestamp, proveedor e identidad del evento.
- Repeticiones y eventos fuera de orden no duplican ni revierten una suscripción válida.
- Compras y restauraciones son verificables; la API no confía en un precio o entitlement enviado por el cliente.
- Acciones administrativas tienen autorización de mínimo privilegio y auditoría.
- Workers tienen programación, recuperación, alertas y runbooks probados.
- Backups y restauración han sido ensayados.
- Las pruebas aplicables pasan sobre el commit exacto integrado en `main`.

## Riesgos y límites actuales

- No hay checkout ni proveedor de pago activo; los precios sembrados son referencias de base de datos, no una oferta publicada.
- No hay configuración de producción confirmada. No se inventarán URLs, credenciales, project IDs ni secretos.
- Los planes deben revisarse antes del lanzamiento: la base actual define 2 GiB gratis, 100 GiB Plus y 500 GiB Familia, que pueden resultar costosos si se almacenan originales y derivados sin políticas de retención.
- La implementación de compra debe distinguir suscripciones digitales dentro de las tiendas de otros cobros permitidos, y revisar las políticas vigentes para cada país/plataforma.
