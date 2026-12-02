# MOMENTIA Mobile

Aplicación nativa Android/iOS basada en Expo, React Native y TypeScript.

## Primer arranque

1. Instalar Node.js 22 o superior y las herramientas Android/iOS correspondientes.
2. Desde esta carpeta ejecutar `npm install`.
3. Definir `EXPO_PUBLIC_API_URL` apuntando a la API (por ejemplo `http://10.0.2.2:3000/api/v1` para Android Emulator).
4. Para Firebase, configurar `EXPO_PUBLIC_FIREBASE_API_KEY`, `EXPO_PUBLIC_FIREBASE_PROJECT_ID`, `EXPO_PUBLIC_FIREBASE_APP_ID` y `EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` con la configuración pública de las apps registradas. `EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN` es opcional para el cliente nativo.
5. Para push, configurar `EXPO_PUBLIC_EAS_PROJECT_ID` con el UUID real del proyecto EAS; no usar un valor ficticio.
6. Ejecutar `npm run start`; para cámara, SQLite, SecureStore y notificaciones push se recomienda un Development Build.

## Base inicial implementada

- Navegación Expo Router.
- Cliente HTTP con Bearer token opcional y errores tipados.
- Almacenamiento seguro de tokens de acceso y renovación de MOMENTIA, además de la clave estable del dispositivo, mediante Expo SecureStore.
- Cliente Firebase Authentication con persistencia React Native respaldada por AsyncStorage; la inicialización es diferida y exige configuración real antes de utilizarse.
- Intercambio de Firebase ID token por una sesión propia MOMENTIA mediante `POST /auth/sessions`; renovación de sesión y cierre de sesión/revocación mediante la API existente.
- Adaptador de registro push Expo para Android/iOS: permisos bajo consentimiento, canal Android, token Expo cifrado en API, sincronización de rotación, heartbeat y revocación del dispositivo.
- Transporte Socket.IO de Social Audio con autenticación Bearer, reconexión automática, reingreso a sesión, heartbeat de presencia y eventos de snapshot/cola/participantes/reproducción; no implementa reproducción musical ni proveedor de catálogo.
- SQLite local con tablas iniciales para operaciones pendientes y entidades cacheadas.
- Pantalla de arranque con comprobación de API y base local.

## Autenticación

Firebase Authentication fue seleccionado como proveedor principal. El cliente inicializa Firebase de forma diferida para no bloquear la app cuando todavía no se ha configurado el proyecto. El flujo de sesión intercambia el Firebase ID token por tokens propios de MOMENTIA; los tokens MOMENTIA se guardan en SecureStore y no se mezclan con las credenciales de Firebase.

Este módulo no elige por su cuenta métodos de acceso (correo, Google, Apple, teléfono), no crea usuarios sin verificación de email y no incorpora credenciales reales. La pantalla de acceso, la selección de métodos, el alta/verificación de cuentas y la prueba contra un proyecto Firebase real siguen pendientes.

## Aún pendiente

Pantalla y navegación de autenticación, elección explícita de métodos de inicio de sesión, verificación de correo/recuperación, conexión del adaptador push al flujo real de inicio/cierre de sesión, registro del proyecto Firebase y apps Android/iOS, navegación por experiencias, cámara y flujo de carga, cola de sincronización/reintentos, conflictos, presentación de notificaciones, audio nativo, pruebas móviles y builds firmadas. La tabla local no implica que la sincronización offline esté implementada todavía.
