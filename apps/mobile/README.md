# MOMENTIA Mobile

Aplicación nativa Android/iOS basada en Expo, React Native y TypeScript.

## Primer arranque

1. Instalar Node.js 22 o superior y las herramientas Android/iOS correspondientes.
2. Desde esta carpeta ejecutar `npm install`.
3. Copiar `.env.example` a `.env` y definir `EXPO_PUBLIC_API_URL`.
4. Configurar `EXPO_PUBLIC_FIREBASE_API_KEY` con la Web API key del proyecto Firebase de MOMENTIA.
5. Para push, configurar `EXPO_PUBLIC_EAS_PROJECT_ID` con el UUID real del proyecto EAS; no usar un valor ficticio.
6. Ejecutar `npm run start`; para cámara, SQLite, SecureStore y notificaciones push se recomienda un Development Build.

## Generar APK de prueba Android

El repositorio incluye el workflow manual **Android Debug APK** en GitHub Actions (`.github/workflows/android-debug-apk.yml`). Genera un APK debug instalable como artefacto de CI; no requiere EAS ni una keystore de publicación.

Antes de ejecutarlo, el propietario debe:
1. Añadir el secreto de repositorio `MOMENTIA_FIREBASE_API_KEY` con la Web API key pública del proyecto Firebase.
2. Tener una API de staging accesible desde el teléfono mediante HTTPS.
3. Abrir GitHub → Actions → Android Debug APK → Run workflow e introducir la URL pública completa de la API, incluido `/api/v1`. La URL no puede ser localhost ni una IP local.
4. Descargar el artefacto `momentia-android-debug-...` generado por la ejecución.

El workflow falla de forma explícita si falta la API key Firebase o si la URL no usa HTTPS. El APK de debug sirve para pruebas internas; no es un APK firmado para publicación en Google Play. La generación no despliega backend ni crea el proyecto Firebase.

## Autenticación móvil

- Firebase Authentication utiliza Identity Toolkit REST para registro, inicio de sesión y recuperación de contraseña.
- El registro solicita verificación del correo. El backend solo provisiona cuentas con correo verificado.
- Tras iniciar sesión, la app registra el dispositivo mediante el token Firebase y solicita una sesión propia de MOMENTIA.
- Los tokens de acceso y renovación de MOMENTIA se guardan con Expo SecureStore.
- El cliente API renueva la sesión una sola vez ante un 401 y reintenta la solicitud original.
- Cerrar sesión revoca la sesión actual en el backend antes de borrar los tokens locales.
- La pantalla de perfil permite editar datos, privacidad y cerrar sesión.
- La navegación privada está protegida por una política de rutas que comprueba la sesión antes de mostrar pantallas protegidas.

La API debe tener `FIREBASE_PROJECT_ID` configurado con el mismo proyecto Firebase. No se deben guardar contraseñas, claves privadas ni credenciales administrativas en la app móvil.

## Captura y carga multimedia

- La cámara guarda una fotografía; la galería permite seleccionar hasta 20 imágenes en una sola operación. Cada archivo se copia primero al almacenamiento privado local como borrador.
- El guardado de un lote es secuencial: si una selección falla, los borradores que ya se guardaron no se pierden.
- El cliente calcula SHA-256 de forma incremental y transmite el archivo en fragmentos de 4 MiB.
- Reutiliza el contrato multipart de la API, que admite partes de hasta 8 MiB y archivos de hasta 200 MiB sujetos a cuotas.
- Conserva el identificador de carga en SQLite y consulta al servidor qué partes ya recibió para reanudar sin duplicarlas.
- Cada parte se verifica con SHA-256; el servidor ensambla y verifica el archivo completo.
- Una carga completada permanece en cuarentena/procesamiento; solo un asset con estado `ready` puede adjuntarse a una publicación o álbum.

El CI valida TypeScript, planificación/reconciliación de fragmentos, selección de imágenes, recuperación offline, persistencia SQLite y protocolos LAN. Las pruebas físicas de cámara/galería, reinicio de la app, memoria, SQLite nativo Expo y dos dispositivos Android/iOS se registran aparte y no bloquean el avance de código automatizable.

## Base implementada

- Navegación Expo Router, tokens compartidos de diseño y pantallas de acceso/registro/recuperación.
- Cliente HTTP con Bearer token, renovación de sesión y errores tipados.
- Almacenamiento seguro de tokens y clave estable del dispositivo.
- SQLite local con operaciones pendientes, borradores multimedia y entidades cacheadas.
- Pantalla de arranque con comprobación de API y base local.
- Perfil editable, privacidad y cierre de sesión.
- Feed, eventos, círculos y Social Audio con integración parcial a API; la presencia de una pantalla no implica que el recorrido completo esté validado.
- Registro push Expo como módulo reutilizable; su activación requiere consentimiento y configuración EAS.

## Pendiente

Configuración del proyecto Firebase real y sus dominios/APIs, API de staging y servicios productivos, pruebas físicas Android/iOS, E2E completos de feed/eventos/álbumes/círculos, diario de pareja cifrado, reproducción real de Social Audio, sincronización en background según las restricciones de cada SO y pruebas integrales de permisos/revocación. La presencia de una pantalla no implica que el flujo esté validado en dispositivos reales.
