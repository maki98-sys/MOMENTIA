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

## Estrategia segura de ramas

- Mantener la rama de trabajo como fuente de verdad para el desarrollo actual.
- No hacer merge directo de `main` sobre ella ni de ella sobre `main` hasta revisar el diff completo, los conflictos y el resultado de CI.
- No hacer force-push ni mover referencias de ramas.
- Cuando el backend esté auditado, preparar una integración controlada hacia una rama nueva basada en el `main` actualizado, o un PR que permita revisar el conjunto exacto de cambios. La selección final debe preservar los cambios únicos de ambos lados.

## Verificación pendiente

Los cambios de esta auditoría deben pasar los workflows de API y cobertura. Este informe no declara aprobada la integración ni afirma que las ramas estén fusionadas.
