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
