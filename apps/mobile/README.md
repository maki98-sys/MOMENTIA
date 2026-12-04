# MOMENTIA Mobile

Aplicación nativa Android/iOS basada en Expo, React Native y TypeScript.

## Primer arranque

1. Instalar Node.js 22 o superior y las herramientas Android/iOS correspondientes.
2. Desde esta carpeta ejecutar `npm install`.
3. Copiar `.env.example` a `.env` y definir `EXPO_PUBLIC_API_URL`.
4. Configurar `EXPO_PUBLIC_FIREBASE_API_KEY` con la Web API key del proyecto Firebase de MOMENTIA.
5. Para push, configurar `EXPO_PUBLIC_EAS_PROJECT_ID` con el UUID real del proyecto EAS; no usar un valor ficticio.
6. Ejecutar `npm run start`; para cámara, SQLite, SecureStore y notificaciones push se recomienda un Development Build.

## Autenticación móvil

- Firebase Authentication utiliza Identity Toolkit REST para registro, inicio de sesión y recuperación de contraseña.
- El registro solicita verificación del correo. El backend solo provisiona cuentas con correo verificado.
- Tras iniciar sesión, la app registra el dispositivo mediante el token Firebase y solicita una sesión propia de MOMENTIA.
- Los tokens de acceso y renovación de MOMENTIA se guardan con Expo SecureStore.
- El cliente API renueva la sesión una sola vez ante un 401 y reintenta la solicitud original.
- Cerrar sesión revoca la sesión actual en el backend antes de borrar los tokens locales.

La API debe tener `FIREBASE_PROJECT_ID` configurado con el mismo proyecto Firebase. No se deben guardar contraseñas, claves privadas ni credenciales administrativas en la app móvil.

## Base inicial implementada

- Navegación Expo Router.
- Tokens compartidos de diseño y navegación.
- Pantallas de acceso, registro y recuperación de contraseña.
- Cliente HTTP con Bearer token y errores tipados.
- Almacenamiento seguro de tokens y clave estable del dispositivo.
- SQLite local con tablas iniciales para operaciones pendientes y entidades cacheadas.
- Pantalla de arranque con comprobación de API y base local.
- Registro push Expo como módulo reutilizable; su activación requiere consentimiento y configuración EAS.

## Pendiente

Validación del proyecto Firebase real y sus dominios/APIs, enlace de cuentas existentes, pruebas físicas Android/iOS, cierre de sesión desde ajustes, navegación protegida en todas las rutas, feed/eventos conectados a datos reales, cámara/carga multimedia y sincronización offline completa. La presencia de una pantalla no implica que el flujo esté validado en dispositivos reales.
