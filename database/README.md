# Database — MOMENTIA

PostgreSQL 15+ es el almacén relacional principal. Los originales multimedia y sus derivados se guardan en almacenamiento privado de objetos; PostgreSQL conserva metadatos y claves opacas de objetos.

## Aplicación local

Requiere PostgreSQL 15+, `psql` y un rol de desarrollo con permisos de esquema.

```bash
DATABASE_URL="postgres://..." bash database/scripts/migrate.sh
```

El runner descubre los archivos SQL de `database/migrations`, los aplica en orden de nombre, consulta `schema_migrations`, omite versiones ya aplicadas y se detiene ante el primer error. Cada migración es transaccional y registra su versión después de aplicar el DDL. Nunca edites una migración ya aplicada en un entorno compartido; agrega una migración nueva.

## Inventario actual del corte 2026-12-05

- **70 archivos SQL** en `database/migrations`.
- La numeración es histórica y no continua: empieza en `0001_initial_schema.sql` y el archivo de mayor numeración al corte es `0139_event_invitations.sql`.
- No uses el número 0139 como cantidad de migraciones. El workflow compara el ledger contra el número real de archivos SQL.
- El esquema incluye cuentas/sesiones/dispositivos, espacios/membresías/invitaciones, eventos/RSVP, álbumes/timeline/media, social, sync, pareja, notificaciones, moderación, privacidad y billing.

Ver [SCHEMA.md](SCHEMA.md) para el inventario relacional, invariantes y límites de implementación.

## Invariantes transaccionales

1. Crear un espacio COUPLE, su subtipo y exactamente dos membresías activas en una transacción.
2. Un espacio COUPLE activo debe tener exactamente dos miembros activos al commit. Cerrar el espacio antes de procesar una salida que reduzca el número de miembros.
3. Crear la fila de subtipo que coincida con el tipo declarado en la misma transacción.
4. Almacenar hashes de invitaciones y refresh tokens, nunca secretos reutilizables.
5. Autorizar el acceso a media antes de emitir URLs firmadas de corta duración.
6. Usar `timestamptz` para instantes y conservar la zona IANA separada para intención de calendario.

## Verificación automatizada

El workflow `.github/workflows/database-check.yml` valida en PostgreSQL 16:

- aplicación de todas las migraciones en una base limpia;
- segunda ejecución idempotente;
- igualdad entre archivos de migración y ledger;
- constraints e integridad;
- seeds de desarrollo;
- planes de consultas representativas;
- smoke test de timeline con 10.000 filas;
- backup y restore de PostgreSQL;
- esquema SQLite local;
- invariante concurrente de membresía COUPLE.

El workflow `api-check` también aplica migraciones y ejecuta E2E sobre PostgreSQL, pero no reemplaza la suite especializada de base de datos. En el corte 2026-12-05 no se observó una ejecución `database-check` asociada al HEAD actual; ejecutar esa workflow antes de declarar validada la base de datos en este corte.

Pasar CI acredita las verificaciones enumeradas, no todas las consultas, reglas de autorización, retención ni el comportamiento de producción.

## Reglas de operación

- PostgreSQL productivo debe usar TLS y backups con restauración probada.
- Nunca guardar contenido multimedia original en columnas PostgreSQL.
- La retención, exportación y eliminación deben ejecutarse en coordinación con objetos y cachés.
- Las migraciones ya aplicadas son inmutables en entornos compartidos.
- SQLite móvil necesita política de versionado, cifrado, limpieza y recuperación de datos locales.
