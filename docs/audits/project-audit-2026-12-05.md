# Auditoría integral de MOMENTIA — 2026-12-05

**Repositorio:** `maki98-sys/MOMENTIA`  
**Rama auditada:** `main`  
**HEAD observado antes de integrar la PR #281:** `64cd4c0dae8a3676dadee31a92e2e4f97e07d731`  
**Integración efectuada durante esta auditoría:** PR #281, commit de merge squash `26bcafb16e6a6f250650a8385a7bca609521c0e4`.  
**Objetivo:** reemplazar la medición histórica del 2026-11-18 por una fotografía verificable del estado actual.

## 1. Resultado ejecutivo

- **Avance global ponderado estimado: 35.18% (≈35%).**
- La cifra anterior era 26.84% (≈27%) con corte del 2026-11-18. No se debe seguir usando como porcentaje actual.
- Se integraron dos mejoras de la PWA de invitados (#279 y #280) y, durante esta auditoría, la protección de rutas móviles (#281).
- CI de la PR #281 quedó verde: typecheck, política de rutas y todas las suites LAN del workflow móvil pasaron.
- El producto aún no está listo para lanzamiento. Los principales vacíos son recorridos móviles completos, sincronización offline automática y resistente, integración end-to-end, configuración real de proveedores, pruebas físicas y publicación.

El 35.18% es una estimación de avance técnico ponderado por fases, no porcentaje de pantallas ni de funcionalidades listas para usuarios. Se evita dar por terminado aquello que solo está en una rama abierta, requiere credenciales o carece de pruebas en dispositivos.

## 2. Cálculo actualizado

Se conservan los pesos globales de la metodología anterior para permitir comparación:

| Fase | Peso global | Avance estimado de fase | Contribución |
|---|---:|---:|---:|
| 0. Arquitectura y especificación | 8% | 45% | 3.60% |
| 1. Modelo y diseño de datos | 8% | 90% | 7.20% |
| 2. Backend | 22% | 48% | 10.56% |
| 3. Frontend móvil y web | 20% | 27% | 5.40% |
| 4. Offline y sincronización | 14% | 20% | 2.80% |
| 5. Integración end-to-end | 10% | 25% | 2.50% |
| 6. Calidad y seguridad | 12% | 25% | 3.00% |
| 7. Lanzamiento | 6% | 2% | 0.12% |
| **Total** | **100%** | | **35.18%** |

**Por qué cambió:** el inventario de noviembre no incluía los avances recientes en la PWA, las cargas reanudables, el hash incremental, ni la protección de rutas y suites LAN de móvil. El aumento no significa que todas las áreas hayan avanzado al mismo ritmo: el motor offline y la integración de producto siguen bajos.

## 3. Evidencia de entregas integradas

| Entrega | Evidencia | Qué resuelve | Qué NO demuestra |
|---|---|---|---|
| PR #279 | Integrada en main; commit `cdfa9eb3234bcb64f89cf2142bfeb9be99532dee`; Guest Web Check verde | Reutiliza cargas incompletas propias al volver a seleccionar un archivo coincidente y omite partes ya recibidas verificadas | No restaura automáticamente el selector de archivo tras reiniciar navegador; no conserva el handle |
| PR #280 | Integrada en main; commit `64cd4c0dae8a3676dadee31a92e2e4f97e07d731`; Guest Web Check verde | SHA-256 incremental en fragmentos, evitando cargar el archivo completo en memoria para el hash | No reduce el tamaño de la fotografía ni hace que la carga sea automática |
| PR #281 | Integrada en main durante esta auditoría; merge commit `26bcafb16e6a6f250650a8385a7bca609521c0e4`; Mobile Check verde en push y PR | Protege rutas privadas de la app móvil antes de renderizar contenido y añade tests de política | No sustituye autorización en API; no valida expiración/revocación completa ni navegación física en Android/iOS |
| API + cobertura | Runs #47471028347 y #47471028348 verdes en el commit main `44b5f8b4360c03b7c8b7ccd52cb67ca12ed1d3b9` | Verifican API y cobertura en ese commit | Son anteriores al HEAD actual; no se presentan como ejecución API del último commit |

## 4. Estado por área

### 4.1 Arquitectura y datos
- Hay documentación de arquitectura, roadmap, mapa de dependencias y modelo de datos.
- La base PostgreSQL y SQLite tiene migraciones, restricciones, índices y pruebas históricas.
- La medición de datos se conserva en 90%, pendiente de revisión final de cobertura, políticas de retención aprobadas y validación de cifrado/custodia local en dispositivos.
- La auditoría anterior registró 68 migraciones; el estado del repositorio ha seguido evolucionando. La cifra de migraciones no se usa por sí sola como porcentaje.

### 4.2 Backend
- API NestJS modular con dominios de identidad, espacios, invitaciones, eventos/álbumes, multimedia, social, timeline, sincronización, notificaciones, Social Audio, moderación, billing y privacidad.
- Hay pruebas unitarias y E2E PostgreSQL por dominio; se han observado ejecuciones API y coverage verdes en main antes de los últimos commits móviles/PWA.
- Falta demostrar un recorrido completo desde la app móvil hasta API, PostgreSQL, almacenamiento/worker y retorno al cliente.
- Cliente Firebase móvil y canje de sesión sigue en PR #119, no integrada.

### 4.3 Frontend móvil y PWA
- App Expo/React Native con navegación, pantallas de autenticación, cliente HTTP, SecureStore, SQLite inicial, captura y módulos de audio/eventos/pareja/círculos.
- La protección de rutas está ya integrada.
- La PWA de invitados está implementada en `apps/guest-web`: acepta invitaciones, autentica con Firebase, lista álbumes accesibles y sube imágenes multipart con checksums.
- La presencia de componentes/pantallas no equivale a flujos completos: las pantallas de eventos, pareja y círculos requieren integración real y validación de permisos; feed y publicación necesitan conectarse a API y medios.

### 4.4 Offline y LAN
- Existen piezas de persistencia local, almacenamiento de borradores, orquestación inicial y módulos de transporte LAN con cifrado, framing, handshake, transferencia y bandeja durable.
- El workflow móvil contiene suites de criptografía, framing, TCP, handshake autenticado, transferencia acotada, inbox durable e importación; pasaron en PR #281.
- No está terminado el motor de sincronización de producto que gestione automáticamente cola persistente, dependencias, reintentos/backoff, conflictos, revocaciones, reanudación tras cierre forzado y reconciliación entre varios dispositivos.
- No se declara el modo offline como terminado ni probado en teléfonos reales.

### 4.5 Calidad y seguridad
- CI separado para API, cobertura, móvil y PWA.
- La PR #281 pasó typecheck, tests de política de rutas y suites LAN.
- Faltan E2E integrales que conecten registro, invitación, evento, álbum, carga, procesamiento, feed/timeline y segundo usuario desde cliente móvil.
- Faltan pruebas físicas Android/iOS, modo avión y reconexión, accesibilidad, rendimiento/batería, pruebas de abuso y revisión operativa de seguridad.

### 4.6 Lanzamiento
- No hay evidencia suficiente de builds firmadas, beta pública, despliegue productivo completo, publicación en tiendas ni monitoreo operativo.
- Configuración real Firebase, EAS, almacenamiento/Redis/proveedores, dominios, secretos y políticas de tienda sigue siendo dependencia externa.
- Se reserva casi toda esta fase para el cierre final.

## 5. PR abiertas y riesgos de integración

| PR | Estado observado | Decisión |
|---|---|---|
| #281 Protección de rutas móviles | Integrada durante esta auditoría; CI verde | Contabilizada en main |
| #218 Integridad de staging S3 | Abierta; `mergeable_state=dirty`, conflicto con main | No integrar hasta resolver conflicto y revisar |
| #119 Cliente Firebase móvil | Abierta; CI falló anteriormente por incompatibilidad de `getReactNativePersistence` y falta de dependencia Firebase en el paquete móvil; al corte de auditoría no estaba integrada | Corregir dependencias/implementación, ejecutar CI y revisar antes de merge |
| #120 Auditoría comercial y operaciones | Abierta, documentación | Revisar si sigue vigente; no contar como código funcional |
| #117 Runbook de workers | Abierta, documentación | Reconciliar con main y aceptar solo si refleja operación actual |
| #38, #10 y #1 | Abiertas contra `docs/arquitectura-y-alcance-v1`, no contra main | No hacer merge directo; revisar cambios exclusivos y portar selectivamente si aún aportan valor |

No se fuerza integración de PR con conflictos o checks fallidos. Los documentos en ramas no se contabilizan como funcionalidad de main.

## 6. Trabajo pendiente para completar el producto

1. Cerrar identidad móvil y sesión Firebase ↔ MOMENTIA, incluyendo expiración, refresh, revocación, recuperación y estados de cuenta.
2. Conectar feed, perfil, eventos, álbumes, parejas y círculos a datos reales y permisos server-side.
3. Completar flujo de cámara/galería → carga → procesamiento → álbum/timeline.
4. Completar sincronización offline-first con cola durable, reintentos, conflictos, permisos revocados y pruebas tras reinicio/cierre forzado.
5. Completar integración Social Audio con cliente y proveedor musical autorizado; notificaciones push y deep links.
6. Completar moderación y herramientas administrativas; cuotas, planes y pagos.
7. Hacer pruebas E2E integrales, Android/iOS físicos, modo avión, reconexión, rendimiento, accesibilidad y seguridad.
8. Ejecutar configuración final de proveedores y secretos, builds firmadas, beta, revisión legal/tiendas, despliegue, monitoreo y soporte.

## 7. Trabajo que puede hacerse sin intervención del usuario

- Desarrollar y probar módulos que no requieran credenciales reales.
- Resolver PR #119 y #218 técnicamente, siempre con revisión y CI.
- Conectar pantallas móviles a endpoints existentes.
- Completar motor offline y pruebas simuladas de red.
- Crear pruebas E2E y revisar permisos, errores y estados vacíos.
- Preparar scripts, archivos de ejemplo y runbooks de configuración sin secretos reales.

## 8. Intervención externa que se reserva para el final

- Crear/confirmar proyecto Firebase y proporcionar configuración pública/servidor por canales seguros.
- Configurar EAS, dominios, CORS, push y credenciales de proveedores.
- Decidir y facilitar cuentas de almacenamiento/Redis/pagos/música según alcance y coste.
- Ejecutar pruebas físicas con dispositivos y aprobar comportamiento.
- Aportar cuentas de desarrollador, datos legales y aprobación de publicación en Google Play y App Store.

## 9. Conclusión

MOMENTIA ha avanzado respecto al corte del 18 de noviembre: el PWA de invitados y la ruta de cargas de fotografías son más sólidas; también hay una base LAN verificable y rutas móviles protegidas. Sin embargo, aún falta unir las capacidades en recorridos de usuario completos. El porcentaje de seguimiento actualizado es **35.18%**, con el mayor esfuerzo restante en frontend conectado, offline/sincronización, integración E2E y lanzamiento.

**Criterio de cierre:** no se marcará una fase al 100% por tener archivos o pantallas. Requiere flujo completo, autorización, pruebas automatizadas y manuales, evidencia reproducible y validación en plataformas requeridas.
