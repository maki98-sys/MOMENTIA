# MOMENTIA Mobile

Aplicación nativa Android/iOS basada en Expo, React Native y TypeScript.

## Primer arranque

1. Instalar Node.js 22 o superior y las herramientas Android/iOS correspondientes.
2. Desde esta carpeta ejecutar `npm install`.
3. Definir `EXPO_PUBLIC_API_URL` apuntando a la API (por ejemplo `http://10.0.2.2:3000/api/v1` para Android Emulator).
4. Para push, configurar `EXPO_PUBLIC_EAS_PROJECT_ID` con el UUID real del proyecto EAS; no usar un valor ficticio.
5. Ejecutar `npm run start`; para cámara, SQLite, SecureStore y notificaciones push se recomienda un Development Build.

## Base inicial implementada

- Navegación Expo Router.
- Cliente HTTP con Bearer token opcional y errores tipados.
- Almacenamiento seguro de token y clave estable del dispositivo mediante Expo SecureStore.
- Adaptador de registro push Expo para Android/iOS: permisos bajo consentimiento, canal Android, token Expo cifrado en API, sincronización de rotación, heartbeat y revocación del dispositivo.
- Transporte Socket.IO de Social Audio con autenticación Bearer, reconexión automática, reingreso a sesión, heartbeat de presencia y eventos de snapshot/cola/participantes/reproducción; no implementa reproducción musical ni proveedor de catálogo.
- La función `registerPushDevice()` debe invocarse después de autenticar al usuario y cuando este active las notificaciones; `subscribeToPushTokenRotation()` debe mantenerse mientras la sesión esté activa. Antes de cerrar sesión, ejecutar `revokePushDevice()` mientras el Bearer token siga disponible.
- SQLite local con tablas iniciales para operaciones pendientes y entidades cacheadas.
- Pantalla de arranque con comprobación de API y base local.

## Autenticación

Firebase Authentication fue seleccionado como proveedor principal. La verificación de tokens Firebase ya puede configurarse en la API mediante `FIREBASE_PROJECT_ID`, pero el cliente móvil aún no incorpora el SDK ni la pantalla de inicio de sesión. Para habilitar el flujo real será necesario crear el proyecto Firebase y registrar las aplicaciones Android/iOS; no se deben inventar ni subir credenciales de producción.

## Aún pendiente

Autenticación UI/Firebase completa y conexión del adaptador push al flujo real de inicio/cierre de sesión, navegación por experiencias, cámara y flujo de carga, cola de sincronización/reintentos, conflictos, presentación de notificaciones, audio nativo, pruebas móviles y builds firmadas. El registro push queda implementado como módulo reutilizable, pero no se activa automáticamente hasta que exista el flujo de autenticación UI. La tabla local no implica que la sincronización offline esté implementada todavía.
