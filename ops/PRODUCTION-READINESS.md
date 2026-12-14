# MOMENTIA — preparación de producción

Este documento separa configuración reproducible de secretos y acciones que requieren cuentas del propietario. No guardar secretos reales en el repositorio, archivos .env versionados, capturas ni logs.

## Arquitectura objetivo

- API NestJS detrás de HTTPS y un proxy/load balancer.
- PostgreSQL administrado con TLS, backups automáticos, restauración probada y migraciones ejecutadas una sola vez por despliegue.
- Almacenamiento de medios S3-compatible privado; acceso a objetos mediante URLs firmadas y políticas de mínimo privilegio.
- Una sola modalidad de identidad: Firebase Project ID o el triplete OIDC (issuer, audience, JWKS URI).
- Redis solo si se despliegan varias instancias de API y se necesita distribuir eventos de Social Audio; no es requisito para una única instancia.
- Firebase/EAS para notificaciones solo cuando se hayan creado y autorizado los proyectos correspondientes.

## Variables API

La plantilla completa está en services/api/.env.example. Producción exige:
- NODE_ENV=production, DATABASE_SSL=true y DATABASE_URL con TLS.
- FIREBASE_PROJECT_ID o el conjunto OIDC completo; no ambos.
- Tokens independientes de 32+ caracteres para cada worker.
- MOMENTIA_SESSION_SECRET independiente y aleatorio (32+ caracteres).
- PUSH_TOKEN_ENCRYPTION_KEY: exactamente 32 bytes codificados en Base64.
- MEDIA_STORAGE_PROVIDER=s3 y credenciales S3; nunca almacenamiento local efímero en producción.
- CORS_ORIGINS limitado a los dominios reales.
- METRICS_BEARER_TOKEN y endpoint OTEL HTTPS cuando se habilite observabilidad.

## Variables móvil

La plantilla está en apps/mobile/.env.example. Configurar URL HTTPS de API, Firebase client key restringida y EAS project UUID si se activan builds/notificaciones EAS. Las variables EXPO_PUBLIC_* son visibles en el binario; no poner secretos privados en ellas.

## Secuencia de puesta en producción

1. Crear proyectos y cuentas de Firebase/OIDC, EAS, PostgreSQL, almacenamiento S3 y observabilidad.
2. Crear secretos independientes en el gestor de secretos del proveedor de despliegue; no copiarlos a Git.
3. Crear bucket privado, cifrado en reposo, lifecycle/retención y permisos mínimos para el rol de API.
4. Configurar PostgreSQL TLS, pool, backups y restauración de prueba.
5. Configurar DNS, TLS, proxy, límites de tamaño/tiempo, health checks y CORS.
6. Desplegar API, ejecutar migraciones, verificar health/readiness y comprobar workers.
7. Configurar variables públicas móviles y generar builds firmados Android/iOS.
8. Validar autenticación, subida/descarga privada, push, revocación de sesión, backups y recuperación.
9. Habilitar métricas/alertas y revisar logs para garantizar que no registren tokens, contenido privado ni claves criptográficas.

## No automatizar ni inventar

Los dominios, credenciales, certificados, cuentas, identificadores de proyectos, claves de firma y datos de facturación deben provenir del propietario. No se deben crear valores ficticios para aparentar un despliegue. No ejecutar despliegue de producción hasta validar esos valores.

## Criterios de salida

- API desplegada con HTTPS y configuración validada.
- Migraciones aplicadas y restauración de backup demostrada.
- Medios almacenados en bucket privado.
- Login y refresh token funcionando en builds release.
- Push probado con dispositivos autorizados.
- Observabilidad sin secretos ni datos privados.
- Android/iOS release builds firmados y revisados.
