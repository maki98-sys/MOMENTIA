# 09. Decisiones pendientes y ADR

Este documento evita convertir supuestos en compromisos. Cerrar decisiones mediante prototipos, pruebas, comparación de proveedores o revisión legal.

## Decisiones pendientes
| ID | Tema | Validación requerida |
|---|---|---|
| DEC-001 | Autenticación | Auth propio vs proveedor; métodos disponibles por país |
| DEC-002 | PostgreSQL | Proveedor, región, backups, alta disponibilidad y costo |
| DEC-003 | Object storage | R2 vs S3/alternativas; egress, lifecycle, región y límites |
| DEC-004 | Redis/workers | Servicio, tamaño, retención y dead-letter |
| DEC-005 | Email | Entregabilidad, dominio y costos |
| DEC-006 | Pagos | País, moneda, comisiones, recurrencia y políticas de tiendas |
| DEC-007 | Música | Catálogo licenciado o proveedor con API/SDK compatible |
| DEC-008 | Edad mínima | Política de menores y obligaciones por mercado |
| DEC-009 | Retención | Cuotas, plazos, borrado y exportación |
| DEC-010 | PWA | Alcance de invitado, auth y límites de navegador |
| DEC-011 | Cifrado local | Datos que requieren cifrado y gestión de claves |
| DEC-012 | Analítica | Métricas, consentimiento, retención y proveedor |
| DEC-013 | Diario de pareja E2EE | Identidad criptográfica por dispositivo, intercambio autenticado, recuperación, rotación y revocación de claves |

## ADR-001 — Monolito modular inicial
**Estado:** propuesto. NestJS modular y workers por proceso; no microservicios prematuros. Revisar cuando métricas de carga, despliegue o autonomía lo justifiquen.

## ADR-002 — PostgreSQL como fuente de verdad
**Estado:** propuesto. Relaciones, permisos, metadatos y estados duraderos en PostgreSQL. Redis se reserva para caché, colas y estado efímero.

## ADR-003 — Multimedia fuera de la base de datos
**Estado:** propuesto. Bytes en object storage privado; metadatos y referencias en PostgreSQL.

## ADR-004 — Offline-first
**Estado:** propuesto. Cola local persistente y reconciliación con servidor. Sincronización remota requiere conectividad; background depende del SO.

## ADR-005 — Social Audio sujeto a licencias
**Estado:** bloqueado para playback comercial hasta seleccionar fuente. Diseñar sincronización desacoplada del proveedor, pero no extraer ni redistribuir catálogos protegidos. Comparar derechos, SDK, países, número de oyentes y uso comercial.

## ADR-006 — Puerta de seguridad para el diario privado de pareja
**Estado:** bloqueado para habilitar escritura/lectura desde el móvil hasta completar y revisar el ciclo de vida de claves.

### Contexto actual
El backend almacena ciphertext y nonce, y admite sobres de clave por usuario y versión. Exige que ambos miembros activos tengan un sobre de la misma versión antes de aceptar entradas. Esto no implementa por sí solo el intercambio de claves: el servicio no puede demostrar que el sobre fue creado para la identidad criptográfica correcta ni que el otro dispositivo recibió la misma clave de diario.

Las primitivas de handshake LAN son específicas de una conexión local y de un secreto QR de un solo uso. **No deben reutilizarse como protocolo de intercambio de claves del diario.** El contenido del diario nunca debe enviarse en texto claro al servidor.

### Requisitos antes de habilitar el diario
1. Identidad criptográfica por dispositivo, con claves privadas generadas en el dispositivo y protegidas por Keychain/Keystore. El servidor solo registra claves públicas y metadatos necesarios.
2. Intercambio de claves autenticado y vinculado a usuario, dispositivo, espacio, destinatario, versión de protocolo y versión de clave. Definir cómo se verifica que las claves públicas pertenecen a la pareja correcta; contemplar verificación de huella/código de seguridad fuera de banda.
3. Clave aleatoria de diario de 256 bits por versión. Cifrado autenticado con nonces únicos y AAD que vincule al menos espacio, autor, versión y tipo de contenido. No reutilizar nonces con una misma clave.
4. Sobres de clave por usuario/dispositivo. El servidor no debe poder descifrar ni sustituir silenciosamente un sobre; las operaciones deben ser idempotentes e inmutables por versión.
5. Recuperación explícita y segura: definir qué pasa al perder un dispositivo o reinstalar la app. No introducir una clave maestra del servidor ni recuperación silenciosa que debilite el cifrado.
6. Rotación al revocar un dispositivo o cambiar la membresía. Definir qué ocurre con entradas históricas, sobres antiguos y dispositivos temporalmente desconectados.
7. Pruebas de interoperabilidad Android/iOS, vectores criptográficos conocidos, manipulación de sobres, repetición, sustitución de claves, pérdida de dispositivo y recuperación. Revisión independiente del protocolo antes de producción.

### Alcance permitido mientras está bloqueado
- Mantener las rutas backend de ciphertext y los controles de autorización existentes.
- Trabajar en especificación, pruebas de contrato y UX informativa sin mostrar ni aceptar texto de diario.
- No presentar el espacio de pareja como un diario E2EE ya operativo.
- No aumentar el porcentaje de finalización del diario por la mera existencia de endpoints o columnas cifradas.

### Criterio de salida
Aprobar un protocolo versionado y sus vectores de prueba; implementar gestión de identidad y sobres en backend/móvil; superar pruebas automatizadas y revisión de seguridad; probar flujos Android/iOS de creación, sincronización, revocación y recuperación. Solo entonces habilitar el editor y lector del diario.

## Proceso para cerrar ADR
Registrar contexto, alternativas, criterios, consecuencias, riesgos, responsable y fecha. Una decisión aprobada actualiza los documentos afectados.
