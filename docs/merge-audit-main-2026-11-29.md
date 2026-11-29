# Auditoría de integración de los 11 commits de `main`

**Fecha:** 2026-11-29  
**Repositorio:** `maki98-sys/MOMENTIA`  
**Rama preservada:** `docs/arquitectura-y-alcance-v1`  
**Base común comprobada:** `204994118fb02e605485312067ea3ae464c64c17`

## Resultado

No se recomienda fusionar las ramas mediante un merge directo todavía. Las historias parten del commit inicial y son divergentes: `main` contiene 11 commits exclusivos y la rama de trabajo contiene cientos de commits exclusivos. La comparación de archivos muestra que, en los módulos que se solapan, la rama de trabajo suele contener una implementación más extensa y con validaciones adicionales. Por eso se integraron las diferencias útiles de forma selectiva, sin reemplazar archivos completos ni retroceder el código más avanzado.

## Revisión commit por commit

| SHA corto | Cambio de `main` | Decisión de integración |
|---|---|---|
| `a38cf563` | Pruebas de expiración de participantes de Social Audio | La lógica de expiración ya existía en la rama de trabajo; se añadieron pruebas para timeout inválido y expiración transaccional. |
| `efefa413` | Documentación de reconexión y presencia de Social Audio | La rama ya tenía gateway, heartbeat, cleanup y Redis. Se actualizó la documentación para reflejar el comportamiento real y sus dependencias móviles. |
| `826a6360` | Control maestro de estado | No se copió: el archivo de `main` era una instantánea antigua y menos completa. Se preservó el control maestro de la rama de trabajo. |
| `593ab098` | Documentación de captura local móvil | Se integró la explicación de captura/caché local, aclarando que guardar localmente no significa que el medio esté subido o sincronizado. |
| `0ad97eb8` | Registro del módulo de procesamiento multimedia | Ya estaba resuelto en la rama, que además registra proveedores de almacenamiento local/S3 y almacenamiento enrutado. |
| `f394451b` | Cola durable de eliminación de objetos | Ya estaba implementada de forma más completa en la rama: leases, ownership del worker, backoff, límites de reintentos y dead-letter. |
| `a1a0b1b8` | Endpoints internos del worker multimedia | Ya estaban presentes en la rama con validación estricta de campos, límites y autenticación; también incluye limpieza de uploads expirados. |
| `cffd1768` | Gateway Social Audio/adapter Redis y logging | La rama ya tenía una versión más robusta: errores registrados, Redis obligatorio en producción y limpieza de sockets inactivos. Se conservó esa versión. |
| `d3cf0fd7` | Fingerprints canónicos para operaciones offline | La implementación de sincronización de la rama ya contiene canonicalización y hash del payload. No se reemplazó el servicio. |
| `5e4c4a16` | Pruebas de autorización del resumen RSVP | La prueba sigue presente en la rama de trabajo y se conserva. |
| `50a02c05` | Reversión de la prueba RSVP en `main` | No se trasladó la reversión: se verificó que la rama conserva la prueba útil de autorización. |

## Cambios aplicados durante esta auditoría

1. Añadidas dos pruebas de `AudioService.cleanupStaleParticipants`: timeout fuera de rango sin abrir transacción y expiración que devuelve las sesiones afectadas.
2. Actualizada la documentación de Social Audio con heartbeat, reingreso después de reconexión, snapshots versionados, expiración, expulsión de sockets inactivos y requisitos de Redis en producción.
3. Añadida a la documentación móvil la captura local persistente y la distinción entre borrador local y carga sincronizada.

## Integración de historial realizada

Después de revisar los 11 commits y portar las diferencias necesarias, se creó el commit de fusión:

- **Merge commit:** `1dbac5dd1f52e99ce44e968e3950ceb385b8c07e`
- **Primer padre:** rama de trabajo `c86b930599e1c6c14354d27c8f6fe5310f395711`
- **Segundo padre:** `main` `50a02c05e22bdded65e73c6cb7418174bc4168e5`
- **Árbol conservado:** `8b988069a9d352850e16dad75431d11854f0a4b9` (el árbol validado por CI).

La fusión se registró únicamente en `docs/arquitectura-y-alcance-v1`; no se modificó `main`, no hubo force-push y no se reemplazó el árbol de trabajo. La comparación posterior confirma `ahead=797`, `behind=0`: la rama de trabajo ya contiene la historia de `main` como ancestro y conserva sus propios cambios.

## Verificación de CI del árbol fusionado

En el commit de código `c86b930599e1c6c14354d27c8f6fe5310f395711`, cuyo árbol es idéntico al del merge commit, terminaron correctamente:

- Migraciones de base de datos.
- Typecheck.
- 457 pruebas unitarias.
- Pruebas E2E PostgreSQL.
- Build de API y contenedor de producción.
- Dependencias y pruebas de adaptadores de almacenamiento del media worker.
- Cobertura: 60 suites, 457 pruebas; 68.02% líneas globales y 74.88% líneas de `SyncService`.

Esto valida el árbol de código integrado en la rama de trabajo. No significa que `main` haya recibido el backend ni que el producto esté listo para producción. La integración hacia `main` queda para un PR revisable cuando concluya la auditoría global del backend.
