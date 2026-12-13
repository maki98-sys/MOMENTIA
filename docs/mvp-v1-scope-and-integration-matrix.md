# Momentia — alcance de MVP v1 y matriz de integración

Fecha de corte: 2026-12-13  
Rama de trabajo: `mvp/v1-end-to-end-release`

## Objetivo de v1

Entregar una primera versión móvil Android publicable como MVP, con un recorrido principal coherente, seguro y verificable. El criterio de cierre es una experiencia completa de usuario, no la existencia aislada de pantallas, endpoints, servicios o pruebas unitarias.

Este documento fija el alcance para evitar que nuevas ideas amplíen indefinidamente la primera publicación. No garantiza la aprobación de Google Play: antes del envío se debe completar la revisión vigente de políticas, ficha, privacidad, seguridad y requisitos técnicos.

## Incluido en el MVP

1. **Cuenta y sesión:** registro/inicio de sesión, persistencia segura, recuperación/expiración de sesión, cierre de sesión y rutas protegidas.
2. **Perfil básico:** identidad visible mínima necesaria para reconocer participantes.
3. **Eventos/espacios:** crear, listar, abrir y consultar miembros y permisos.
4. **Invitaciones:** crear/compartir invitación, abrir enlace/QR, aceptar o rechazar y reflejar membresía en ambos lados.
5. **Captura y selección:** tomar o seleccionar fotos, revisar antes de publicar y conservar el destino elegido.
6. **Carga resiliente:** carga multipart, progreso/errores, reintento y recuperación tras cierre/reinicio o pérdida de red.
7. **Procesamiento y publicación:** validación, moderación/escaneo, variantes, estado final y asociación automática al álbum solo cuando el recurso esté listo.
8. **Álbum compartido:** listar, abrir, paginar, ver fotos, refrescar y respetar permisos; los participantes autorizados deben observar el mismo resultado.
9. **PWA de invitado:** solo la participación invitada y la carga/consulta que ya soporte el producto, sin prometer que sea la aplicación social completa.
10. **Privacidad y control:** permisos por rol, revocación, manejo de errores, eliminación/cancelación de contenido según las capacidades ya implementadas.
11. **Conectividad básica:** funcionamiento online y cola local para recuperar cargas/acciones admitidas al volver la conexión.

## Fuera de alcance de v1 (reservado para v2)

- Diario de pareja completo con cifrado extremo a extremo, intercambio/rotación/recuperación de claves y adjuntos privados.
- Reproducción musical sincronizada real de Social Audio y acuerdos/licencias de proveedor.
- Experiencia social completa de feed (recomendaciones, moderación avanzada, todas las interacciones y descubrimiento).
- Círculos familiares con todas las variantes avanzadas de roles, automatizaciones y experiencias.
- Modo LAN como promesa comercial de transferencia universal; se conserva el código existente, pero no bloquea v1 salvo que una dependencia crítica del MVP lo requiera.
- Monetización, suscripciones y ampliaciones de almacenamiento.
- Funciones de crecimiento, analítica avanzada, personalización y mejoras no necesarias para el flujo principal.

Las pantallas de estas áreas no deben aparentar estar terminadas si su función se difiere: se ocultan, deshabilitan o etiquetan de forma coherente en la navegación de v1.

## Matriz de integración y evidencia exigida

| ID | Recorrido | Evidencia para marcar CERRADO |
|---|---|---|
| MVP-01 | Instalar/abrir → registrar/iniciar sesión → sesión persistente | Prueba de integración autenticada; sesión expirada y logout comprobados; navegación protegida. |
| MVP-02 | Usuario A crea evento → aparece en su lista → abre detalle | UI móvil usa API real; persistencia comprobada en backend/DB. |
| MVP-03 | A invita a B → B abre enlace/QR → acepta → ambos ven membresía | Prueba de dos identidades; token de invitación de un solo uso/expiración y permisos comprobados. |
| MVP-04 | B captura/selecciona foto → conserva evento/álbum destino | Navegación y borrador persistido; destino correcto después de reabrir la app. |
| MVP-05 | Foto → multipart → worker → escaneo/variantes → ready | Prueba integrada con almacenamiento y worker; estados de error/reintento y no publicación prematura. |
| MVP-06 | ready → asociación automática al álbum → A y B ven la foto | Asociación idempotente y prueba de lectura desde ambas cuentas; permisos y paginación comprobados. |
| MVP-07 | Pérdida de red/reinicio → reintento → una sola publicación | Prueba de recuperación, idempotencia y ausencia de duplicados. |
| MVP-08 | Revocar miembro/invitación → acceso bloqueado | Prueba backend y refresco/invalidez de caché en cliente. |
| MVP-09 | Invitado web → invitación → álbum/carga permitida | Pruebas de navegador y API con permisos; límites de la PWA descritos con claridad. |
| MVP-10 | Release Android | Build firmado reproducible, configuración de producción, revisión de permisos, privacidad, Data safety, ficha y pruebas requeridas por Play Console. |

## Reglas de estado

- **Implementado:** existe código para la pieza.
- **Conectado:** cliente, API, base de datos y servicios intercambian datos en el contrato esperado.
- **Integrado:** el recorrido completo pasa pruebas automatizadas de extremo a extremo.
- **Validado en dispositivo:** el flujo se comprobó en un Android físico o emulador compatible.
- **Listo para publicar:** además de lo anterior, build de release, configuración y requisitos de distribución revisados.

No se asignará un porcentaje global hasta inventariar los recorridos incluidos y aplicar estos estados con evidencia. Los pasos de prueba física del usuario se separan de la deuda de implementación; no se cuentan como código pendiente.

## Orden de ejecución

1. Auditar contratos reales de cliente/API/DB/worker y corregir incompatibilidades del flujo MVP-02 a MVP-08 en paquetes paralelos.
2. Conectar navegación y estados visibles de las pantallas del MVP con dichos contratos; eliminar rutas muertas y acciones simuladas.
3. Añadir pruebas integradas del recorrido de dos usuarios y de recuperación offline.
4. Completar el recorrido de invitado PWA y la revisión de privacidad/permisos.
5. Preparar build Android de release y checklist de publicación. La validación en dispositivos y cualquier secreto/cuenta de producción que solo controle el propietario se identifican como tareas externas, no como código completado.

## Fuera de la métrica

No cuentan como avance: cantidad de commits/PR, líneas añadidas, documentación sin integración ni ejecuciones aisladas que no demuestren un recorrido. No se considera listo para Play Store solo por pasar CI.
