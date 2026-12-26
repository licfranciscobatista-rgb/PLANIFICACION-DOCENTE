/**
 * Se carga antes de cada archivo de pruebas (`npm test`). Render ejecuta la suite al publicar, con
 * las variables de producción a la vista: ninguna prueba debe verlas, ni la base real ni la clave que
 * firma las actas. Tampoco la marca de Render, porque allí la demo está prohibida y varias la usan.
 */
export const PRODUCTION_VARIABLES = [
  'DATABASE_URL',
  'MIGRATION_DATABASE_URL',
  'RENDER',
  'RENDER_SERVICE_ID',
  'APP_URL',
  'ADMIN_USER_IDS',
  'ADMIN_EMAILS',
  'NEON_AUTH_BASE_URL',
  'NEON_AUTH_COOKIE_SECRET',
  'COURSE_ARCHIVE_SIGNING_KEY',
  'COURSE_RETENTION_DAYS',
  'DEMO_MODE',
  'DEMO_TODAY',
] as const;
for (const name of PRODUCTION_VARIABLES) delete process.env[name];
