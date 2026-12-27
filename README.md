# Backend de Notika

## M04.01 · API local

Desde esta carpeta con Node 24 y pnpm 10.26.0:

- Instalar dependencias con `pnpm install --frozen-lockfile`.
- Ejecutar `pnpm dev` y abrir [la comprobación de salud](http://127.0.0.1:4000/api/v1/health). Detener con Ctrl+C antes de iniciar otra instancia.
- Compilar con `pnpm build` y ejecutar la versión compilada con `pnpm start`.
- Ejecutar `pnpm test` para compilar y probar los datos, la configuración y el servidor HTTP en un puerto temporal.

La ruta de salud solo comprueba el proceso local. En M04.02 el arranque local carga .env y valida el destino de desarrollo. GET /api/v1/health/ready comprueba Atlas con Mongoose y devuelve 200 o 503. Si falla la configuración, el servidor no arranca.

## Configuración de desarrollo

- Usar únicamente datos ficticios en `notika_dev`.
- Copiar `.env.example` a `.env` si aún no existe. Completar MONGODB_URI localmente con la URI SRV del clúster de desarrollo y credenciales del usuario de base de datos, nunca las de la cuenta de Atlas.
- Mantener la URI fuera de Git, los mensajes, Obsidian y ambos frontends. Configurar los secretos del despliegue por separado.
- Verificar la conexión con un ping autenticado antes de preparar colecciones. La conexión a datos requiere una URI válida.

## M03.08 · Comprobación local

Con Node 24, desde backend-notika, ejecutar `node --env-file=.env scripts/check-dev.mjs`. Para las pruebas ficticias usar `node scripts/check-dev.test.mjs`.

La comprobación exige APP_ENV=development, base y ruta notika_dev, usuario notika_api_dev, URI SRV del patrón de desarrollo y authSource=admin. No imprime secretos ni abre conexiones. Reconoce el patrón de nombre del servidor, sin acreditar su identidad. Antes de habilitar cargas o limpieza se deberá verificar el destino exacto, los permisos y la procedencia de los datos. Ver M04.05.

## M03.09 · Datos de prueba

Desde backend-notika ejecutar `node fixtures/build.test.mjs` para comprobar los casos en memoria. `node fixtures/build.mjs` emite JSON extendido por la salida estándar. Ambos funcionan sin .env, red ni dependencias externas.

Los archivos base.json e indexes.json son copias ficticias de referencia de M03.04 y M03.05. Mantenerlas sincronizadas si cambia el modelo. Los índices se comprueban en memoria. No importar el archivo completo como un solo documento. Los identificadores se repiten de forma intencionada entre ejecuciones para hacer reproducibles las pruebas. Los destinos de Sheets son simulados.



## M04.03 · Contrato HTTP

Con el servidor local activo, abrir [Swagger](http://127.0.0.1:4000/api/docs) o [OpenAPI JSON](http://127.0.0.1:4000/api/docs.json). Las consultas de salud no admiten parámetros. Las rutas futuras deben declarar DTO con decoradores de validación. Los errores generales devuelven statusCode, code y message. La respuesta 503 de disponibilidad conserva su formato original.

## M04.04 · Modelos y almacenamiento

### M04.04.1 · Organización por dominio

Los 23 esquemas se encuentran en `src/modules/<dominio>/schemas/*.schema.ts`. Cada archivo contiene los campos y las reglas de su documento. Por ejemplo, la nota actual se define en `grades/schemas/grade.schema.ts` y sus eventos en `grades/schemas/grade-history.schema.ts`.

En `src/database`, fields.ts contiene los campos reutilizables, define-schema.ts aplica opciones e índices comunes y models.ts registra los esquemas en la conexión de DatabaseService. Al añadir un esquema, importarlo en models.ts y ejecutar pnpm test. Los controladores y servicios de negocio se implementarán en sus entregas correspondientes.

Los 23 modelos se registran en la conexión compartida. El arranque no crea colecciones ni modifica índices. Las validaciones se aplican a documentos Mongoose. Las operaciones directas del controlador MongoDB las omiten. Validar permisos, referencias y escala de la actividad en los servicios antes de escribir.

Tras compilar, node scripts/prepare-dev.mjs prepara exclusivamente la base vacía de desarrollo. Comprueba la configuración y el rol, crea colecciones ausentes y verifica índices únicos sin eliminar índices ni documentos. Ya se ejecutó en notika_dev. No se usa para cargar datos. Los 10 índices de consulta se evaluaron con datos sintéticos y se retiraron tras la medición.


## M04.05 · Lote sintético local

Desde backend-notika con Node 24 y .env de desarrollo:

- `pnpm db:seed` valida el lote, lo inserta en una transacción y verifica su contenido. Una segunda ejecución no duplica registros.
- `pnpm db:reset` muestra destino y cantidad. Pulsa Enter para cancelar o escribe `LIMPIAR notika_dev` para retirar solo el lote intacto. Requiere terminal interactiva.
- Se comprueban el host fijado, la cuenta, el rol y el catálogo antes de escribir. La marca fixtureBatch se añade tras la validación de Mongoose. Si cambian datos, identificadores o la definición de los ejemplos, ambas operaciones se detienen ante diferencias. Revisa el lote antes de modificar los ejemplos.
- El ensayo de limpieza se realizó en memoria y en una transacción revertida en desarrollo. Los datos ficticios están cargados. Las credenciales de las cuentas de prueba se prepararán en M04.06.

## M04.06 · Cuentas de desarrollo

- Con el lote de desarrollo presente, ejecutar `pnpm test:auth:dev` para probar la autenticación en una transacción revertida. Las claves aleatorias de esa prueba se descartan.
- Para usar Swagger manualmente, `pnpm auth:demo` activa una sola vez las dos cuentas web ficticias desde una terminal interactiva. Guarda en privado las claves que muestra. No se escriben en archivos ni se imprimen en los registros de la API. La activación modifica el lote y, por protección, db:seed y db:reset rechazarán después ese lote alterado. No se ejecuta automáticamente.
- En Swagger usa POST web/login con demo-admin. Swagger envía la cookie web automáticamente. Retira cualquier Bearer previo. Usa PUT students/{studentCode}/password para asignar una contraseña de 15 a 128 caracteres a EST-000101. Usa POST mobile/login con identityNumber DEMO-A. Cambia el token en Authorize para consultar GET me o ejecutar POST logout. No compartas claves ni capturas de las respuestas de login.
- La sesión web de 8 horas se sustituye al iniciar nuevamente. La app estudiantil requiere una sola membresía activa. Las cuentas web usan users.systemRole (owner o assistant) sin exigir institución. El acceso de assistant no concede permisos académicos globales. La limitación de solicitudes es local al proceso. Los accesos de producción, la recuperación del propietario y la conexión de los clientes siguen pendientes.

## M04.07 · Permisos y auditoría

En Swagger consultar el grupo Permisos y auditoría. POST /api/v1/access/check comprueba la acción sin ejecutarla. Los servicios futuros deben comprobar el permiso del actor sobre el recurso real en cada petición. Solo owner puede consultar GET /api/v1/access/audit y sustituir las delegaciones por clase mediante PUT /api/v1/access/classes/{classId}/grants/{membershipId}. Una lista vacía revoca el permiso.

Ejecutar pnpm test para las pruebas locales y pnpm test:access:dev para probar la política con identidades ficticias y transacción revertida en el lote inicial de Atlas. pnpm test:auth:dev comprueba la autenticación por separado.

## M04.07.1 · Sesiones

En Postman usa No Auth para web y X-Notika-Client con valor web en cada escritura. El origen local aceptado usa 127.0.0.1 en los puertos 3000 y 4000. Swagger incluye la cabecera. En navegador usar credentials: include. La cookie solo omite Secure en desarrollo local.

El acceso móvil dura 15 minutos. POST /api/v1/auth/mobile/refresh recibe refreshToken y sustituye ambos tokens sin ampliar los 30 días. Nunca enviar el token de renovación en Authorization. El cierre de sesión revoca ambos tokens.

## M04.10 · Revisión integral

Con el lote ficticio instalado en `notika_dev`, ejecutar `pnpm test:review:dev`. Compila, ejecuta las pruebas locales y después comprueba autenticación, delegación, calificaciones y el recorrido HTTP en transacciones revertidas de Atlas. Para repetir solo el último ensayo usar `pnpm test:http:dev`. No se necesita reiniciar, limpiar ni volver a sembrar la base. Ejecutar los ensayos de desarrollo en serie y sin editar las mismas cuentas durante la prueba.

El ensayo HTTP inicia NestJS en un puerto local temporal, comprueba las tres identidades, renueva el acceso móvil, consulta el contexto y las notas propias, deniega una matrícula ajena y cierra las sesiones. Verifica la restauración de las cuentas y la clase. No usa credenciales de Classroom ni envía avisos.

Para probar manualmente `GET /api/v1/grades`, obtener `classEnrollmentId` de `GET /api/v1/academic/context` con la misma sesión estudiantil. El parámetro `periodId` es opcional. Consultar [Swagger](http://127.0.0.1:4000/api/docs) con la API local activa.

## Retirar la demostración antes del alta

Detener las escrituras y conservar un respaldo si se necesitan los datos. Desde backend-notika, revisar `pnpm db:clear-demo --preview`. Para retirar el lote modificado y los eventos de sus cuentas, ejecutar `pnpm db:clear-demo`. Confirmar con la frase y el total que muestre la terminal. Enter cancela. El comando conserva colecciones e índices, exige el destino de desarrollo y bloquea datos ajenos o cambios en la vista previa. No borra el archivo local de credenciales de prueba.

Al verificar cero documentos, ejecutar `pnpm admin:create` sin sembrar datos. Conservar las credenciales propias de forma privada. Las pruebas que requieren el lote de demostración deberán ejecutarse en un entorno separado.

## M04.11 · Primer administrador

En una terminal local de `backend-notika`, ejecutar `pnpm admin:create` con el entorno autorizado de `notika_dev`. Se puede usar sin arrancar la API. Introducir nombres, apellido paterno, apellido materno, carnet de identidad (CI), celular, correo, usuario y dos veces la contraseña de 15 a 128 caracteres. El CI es obligatorio y único entre las cuentas. Se guarda como texto en identityNumber y admite complemento separado por guion. El acceso web sigue usando usuario y contraseña. El apellido materno, el celular y el correo son opcionales. El nombre visible se forma con los nombres y apellidos. El celular admite de 7 a 15 dígitos y un signo + inicial opcional. Los datos de contacto no se incluyen en la respuesta de sesión. La contraseña no se muestra mientras se escribe. Ctrl+C cancela la captura.

El script comprueba si existe un propietario, incluso inactivo, y se detiene si lo encuentra. Valida la confirmación y el usuario disponible. Antes de insertar crea los índices de usuarios que falten, incluido el índice único parcial de propietario. Guarda el hash con el mismo mecanismo de la API. El propietario nace activo con tema del sistema y sin membresías ni institución. Iniciar sesión en el panel con el usuario elegido.

El comando no limpia registros ni crea asistentes. Para comenzar con datos propios, conservar las colecciones e índices y omitir db:seed y auth:demo. Los ensayos de integración que requieren el lote ficticio deben mantenerse separados de los datos propios. El comando se limita al entorno de desarrollo actual.

## M05.01 · Instituciones

POST y GET en `/api/v1/institutions`, GET y PUT en `/api/v1/institutions/{id}`. Ver Swagger para los campos y las revisiones. La primera escritura prepara el índice único parcial de SIE. La prueba `pnpm test:institutions:dev` usa una identidad simulada, crea el índice si falta y revierte las fichas y eventos de prueba sin necesitar las cuentas de demostración.

## M05.02.2 · Gestiones

Consultar en Swagger las rutas years y current-period por institución. Ejecutar `pnpm test:periods:dev` para comprobar el calendario con identidad simulada y dos instituciones temporales. Prepara los índices de periods y revierte la transacción de prueba. No requiere cargar el lote de demostración.
