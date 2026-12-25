/**
 * OpenAPI 3.1 description of the AutoBooks REST API (served at /api/v1/openapi.json).
 */
const ok = (description: string) => ({ description, content: { 'application/json': { schema: { type: 'object' } } } });
const idParam = (name = 'id') => ({ name, in: 'path', required: true, schema: { type: 'string', format: 'uuid' } });
const body = (schema: object) => ({ required: true, content: { 'application/json': { schema } } });
const pageParams = [
  { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 } },
  { name: 'pageSize', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
];
const filters = {
  type: 'object',
  properties: {
    dateFrom: { type: 'string', format: 'date' },
    dateTo: { type: 'string', format: 'date' },
    categories: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } },
  },
};

type Op = { tags: string[]; summary: string; description?: string; parameters?: object[]; requestBody?: object; responses?: object; security?: object[] };
const op = (tags: string[], summary: string, extra: Partial<Op> = {}): Op => ({ tags, summary, responses: { 200: ok('OK'), 401: { description: 'Not authenticated' }, 403: { description: 'Forbidden' } }, ...extra });

export const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'AutoBooks API',
    version: '1.0.0',
    description:
      'Excel → PostgreSQL ETL and automatic dashboard platform. Authentication uses an HttpOnly session cookie (df_session). ' +
      'State-changing requests require the X-CSRF-Token header (value of the df_csrf cookie / returned by login) and an allowed Origin. ' +
      'Dataset, job and dashboard access is enforced server-side by ownership, explicit dashboard permissions, or the ADMIN role.',
  },
  servers: [{ url: '/api/v1' }],
  components: {
    securitySchemes: {
      session: { type: 'apiKey', in: 'cookie', name: 'df_session' },
      csrf: { type: 'apiKey', in: 'header', name: 'X-CSRF-Token' },
    },
  },
  security: [{ session: [], csrf: [] }],
  paths: {
    '/branding': { get: op(['System'], 'Company / product name for the UI (public)', { security: [] }) },
    '/health': { get: op(['System'], 'Liveness/readiness (database and Redis reachability)', { security: [] }) },
    '/auth/register': { post: op(['Auth'], 'Register a USER account', { security: [], requestBody: body({ type: 'object', required: ['email', 'name', 'password'], properties: { email: { type: 'string' }, name: { type: 'string' }, password: { type: 'string', minLength: 10 } } }) }) },
    '/auth/login': { post: op(['Auth'], 'Log in (sets session + CSRF cookies)', { security: [], requestBody: body({ type: 'object', required: ['email', 'password'], properties: { email: { type: 'string' }, password: { type: 'string' } } }) }) },
    '/auth/logout': { post: op(['Auth'], 'Log out') },
    '/auth/me': { get: op(['Auth'], 'Current user and CSRF token') },
    '/me/overview': { get: op(['User'], 'Home screen KPIs, recent uploads and dashboards (caller-scoped)') },
    '/uploads/limits': { get: op(['Uploads'], 'Configured upload limits') },
    '/uploads': {
      post: op(['Uploads'], 'Upload XLSX/XLS/CSV (multipart field "file"); validates signature, discovers sheets and header rows', {
        requestBody: { required: true, content: { 'multipart/form-data': { schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } } } },
        responses: { 201: ok('Uploaded'), 413: { description: 'Too large' }, 415: { description: 'Unsupported type' }, 422: { description: 'Invalid content' } },
      }),
      get: op(['Uploads'], 'Upload history (own; admins may pass scope=all)', { parameters: [...pageParams, { name: 'status', in: 'query', schema: { type: 'string' } }, { name: 'scope', in: 'query', schema: { enum: ['mine', 'all'] } }] }),
    },
    '/uploads/{id}': { get: op(['Uploads'], 'Upload detail', { parameters: [idParam()] }), delete: op(['Uploads'], 'Delete an unused upload', { parameters: [idParam()] }) },
    '/uploads/{id}/sheets/{sheet}/preview': {
      get: op(['Uploads'], 'Sheet preview: headers, first rows, inferred types', {
        parameters: [idParam(), { name: 'sheet', in: 'path', required: true, schema: { type: 'string' } }, { name: 'headerRow', in: 'query', schema: { type: 'integer' } }, { name: 'limit', in: 'query', schema: { type: 'integer', maximum: 200 } }],
      }),
    },
    '/datasets': {
      post: op(['Datasets'], 'Create dataset from a sheet; runs deterministic profiling and suggests transformation rules', {
        requestBody: body({ type: 'object', required: ['fileId', 'sheetName'], properties: { fileId: { type: 'string', format: 'uuid' }, sheetName: { type: 'string' }, headerRow: { type: 'integer' }, name: { type: 'string' } } }),
      }),
      get: op(['Datasets'], 'List datasets', { parameters: pageParams }),
    },
    '/datasets/{id}': { get: op(['Datasets'], 'Dataset detail with columns, quality findings, rules, jobs', { parameters: [idParam()] }) },
    '/datasets/{id}/preview': { get: op(['Datasets', 'Transformations'], 'Before/after transformation preview with exact affected/quarantined counts', { parameters: [idParam(), { name: 'rules', in: 'query', schema: { enum: ['accepted', 'accepted_and_suggested'] } }] }) },
    '/datasets/{id}/rules': { post: op(['Transformations'], 'Add a user rule (validated params)', { parameters: [idParam()] }) },
    '/datasets/{id}/rules/{ruleId}': { patch: op(['Transformations'], 'Accept/reject or edit a rule', { parameters: [idParam(), idParam('ruleId')] }), delete: op(['Transformations'], 'Delete a user rule', { parameters: [idParam(), idParam('ruleId')] }) },
    '/datasets/{id}/rules/accept-all': { post: op(['Transformations'], 'Accept all suggestions (sensitive ones only with includeSensitive=true)', { parameters: [idParam()] }) },
    '/datasets/{id}/etl': { post: op(['ETL'], 'Start ETL (BullMQ job); idempotent with idempotencyKey', { parameters: [idParam()], responses: { 202: ok('Queued'), 409: { description: 'Job already active' } } }) },
    '/datasets/{id}/export': {
      get: op(['Datasets'], 'Export the committed (curated) dataset rows as CSV or Excel (owner/admin; formula-injection safe)', {
        parameters: [idParam(), { name: 'format', in: 'query', schema: { enum: ['csv', 'xlsx'] } }],
      }),
    },
    '/datasets/{id}/quarantine': { get: op(['ETL'], 'Quarantined rows of the latest job', { parameters: [idParam(), ...pageParams] }) },
    '/etl/jobs': { get: op(['ETL'], 'List jobs (own; admins scope=all)', { parameters: pageParams }) },
    '/etl/jobs/{id}': { get: op(['ETL'], 'Job with persisted step state and history', { parameters: [idParam()] }) },
    '/etl/jobs/{id}/logs': { get: op(['ETL'], 'Structured job logs (incremental with ?after=<logId>)', { parameters: [idParam()] }) },
    '/etl/jobs/{id}/rejected': { get: op(['ETL'], 'Rejected/quarantined records', { parameters: [idParam(), ...pageParams] }) },
    '/etl/jobs/{id}/retry': { post: op(['ETL'], 'Re-run a finished job (new attempt; idempotent load)', { parameters: [idParam()] }) },
    '/etl/jobs/{id}/cancel': { post: op(['ETL'], 'Cancel (queued: immediate; running: before load commit only)', { parameters: [idParam()] }) },
    '/dashboards': { get: op(['Dashboards'], 'Own and shared dashboards', { parameters: pageParams }) },
    '/dashboards/{id}': { get: op(['Dashboards'], 'Dashboard metadata, widgets, filters', { parameters: [idParam()] }) },
    '/dashboards/{id}/query': { post: op(['Dashboards'], 'Execute widget queries (server-side PostgreSQL aggregation)', { parameters: [idParam()], requestBody: body({ type: 'object', properties: { filters, widgetKeys: { type: 'array', items: { type: 'string' } } } }) }) },
    '/dashboards/{id}/filter-options': { get: op(['Dashboards'], 'Distinct values for filters + date bounds', { parameters: [idParam()] }) },
    '/dashboards/{id}/records': { post: op(['Dashboards'], 'Paginated detail records', { parameters: [idParam()], requestBody: body({ type: 'object', properties: { filters, page: { type: 'integer' }, pageSize: { type: 'integer' }, sort: { type: 'string' }, dir: { enum: ['asc', 'desc'] } } }) }) },
    '/dashboards/{id}/export': {
      get: op(['Dashboards'], 'Export CSV / XLSX / PDF data, or the portable dashboard definition (json)', {
        parameters: [idParam(), { name: 'format', in: 'query', schema: { enum: ['csv', 'xlsx', 'pdf', 'json'] } }, { name: 'filters', in: 'query', schema: { type: 'string', description: 'JSON or base64url JSON' } }],
      }),
    },
    '/dashboards/{id}/permissions': { get: op(['Dashboards'], 'List shares', { parameters: [idParam()] }), post: op(['Dashboards'], 'Share with a user (owner/admin)', { parameters: [idParam()] }) },
    '/admin/overview': { get: op(['Admin'], 'Real counts, job outcomes, queue backlog, worker heartbeats, recent errors') },
    '/admin/health': { get: op(['Admin'], 'Database / Redis latency, worker heartbeats, queue counts') },
    '/admin/users': { get: op(['Admin: Users'], 'Search/paginate users'), post: op(['Admin: Users'], 'Create user') },
    '/admin/users/{id}': { patch: op(['Admin: Users'], 'Change role / activate / deactivate (audited)', { parameters: [idParam()] }) },
    '/admin/users/{id}/audit': { get: op(['Admin: Users'], 'Audit trail for a user', { parameters: [idParam()] }) },
    '/admin/pipeline': { get: op(['Admin: ETL'], 'Pipeline definition and per-stage statistics (30 days)') },
    '/admin/schema': { get: op(['Admin: Schema'], 'Read-only PostgreSQL metadata (tables, columns, keys, indexes, dependencies)', { parameters: [{ name: 'schemas', in: 'query', schema: { type: 'string' } }] }) },
    '/admin/schema/snapshots': { get: op(['Admin: Schema'], 'List snapshots'), post: op(['Admin: Schema'], 'Capture metadata snapshot') },
    '/admin/schema/snapshots/compare': { get: op(['Admin: Schema'], 'Compare snapshot vs snapshot or live') },
    '/admin/migrations': { get: op(['Admin: Migrations'], 'List proposals'), post: op(['Admin: Migrations'], 'Create + statically analyze a migration (never executed)') },
    '/admin/migrations/{id}': { get: op(['Admin: Migrations'], 'Proposal with dependency checks', { parameters: [idParam()] }) },
    '/admin/migrations/{id}/analyze': { post: op(['Admin: Migrations'], 'Re-run impact analysis', { parameters: [idParam()] }) },
    '/admin/migrations/{id}/review': { post: op(['Admin: Migrations'], 'Approve / reject (audited; execution not available)', { parameters: [idParam()] }) },
    '/admin/migrations/{id}/export.sql': { get: op(['Admin: Migrations'], 'Download proposal SQL', { parameters: [idParam()] }) },
    '/admin/materialized-views': { get: op(['Admin: Materialized Views'], 'List materialized views') },
    '/admin/materialized-views/{name}': { get: op(['Admin: Materialized Views'], 'Current DDL, indexes, dependencies', { parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }] }) },
    '/admin/materialized-views/{name}/diff': { post: op(['Admin: Materialized Views'], 'DDL diff, dependency checks, read-only EXPLAIN dry run', { parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }] }) },
    '/admin/templates': { get: op(['Admin: Templates'], 'Templates with versions'), post: op(['Admin: Templates'], 'Create template') },
    '/admin/templates/{id}': { get: op(['Admin: Templates'], 'Template detail', { parameters: [idParam()] }), patch: op(['Admin: Templates'], 'Update template metadata/status', { parameters: [idParam()] }) },
    '/admin/templates/{id}/versions': { post: op(['Admin: Templates'], 'Create draft version (validated definition)', { parameters: [idParam()] }) },
    '/admin/templates/{id}/versions/{versionId}/publish': { post: op(['Admin: Templates'], 'Publish version', { parameters: [idParam(), idParam('versionId')] }) },
    '/admin/dashboards': { get: op(['Admin: Builder'], 'All dashboards') },
    '/admin/dashboards/{id}': { get: op(['Admin: Builder'], 'Builder detail + available fields', { parameters: [idParam()] }), put: op(['Admin: Builder'], 'Save draft (widgets, layout, filters, bindings)', { parameters: [idParam()] }) },
    '/admin/dashboards/{id}/publish': { post: op(['Admin: Builder'], 'Publish dashboard', { parameters: [idParam()] }) },
    '/admin/dashboards/{id}/preview-widget': { post: op(['Admin: Builder'], 'Run an unsaved widget definition', { parameters: [idParam()] }) },
    '/admin/widget-patches': { get: op(['Admin: Widget Patches'], 'All widgets with binding validation status') },
    '/admin/widget-patches/{widgetId}': { get: op(['Admin: Widget Patches'], 'Binding, broken refs, generated SQL preview', { parameters: [idParam('widgetId')] }) },
    '/admin/widget-patches/{widgetId}/validate': { post: op(['Admin: Widget Patches'], 'Validate proposed mapping against the read-only reader role', { parameters: [idParam('widgetId')] }) },
    '/admin/widget-patches/{widgetId}/apply': { post: op(['Admin: Widget Patches'], 'Apply validated mapping with explicit confirmation (metadata only)', { parameters: [idParam('widgetId')] }) },
    '/admin/catalog/assets': { get: op(['Admin: Catalog'], 'Catalog assets') },
    '/admin/catalog/assets/{id}': { get: op(['Admin: Catalog'], 'Asset with columns and edges', { parameters: [idParam()] }) },
    '/admin/catalog/lineage': { get: op(['Admin: Catalog'], 'Lineage graph from recorded metadata') },
    '/admin/settings': { get: op(['Admin: Settings'], 'Settings + non-secret environment info') },
    '/admin/settings/{key}': { patch: op(['Admin: Settings'], 'Update a whitelisted setting (validated, audited)', { parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }] }) },
    '/admin/logs': { get: op(['Admin: Logs'], 'Structured ETL / audit logs', { parameters: [{ name: 'source', in: 'query', schema: { enum: ['etl', 'audit'] } }, ...pageParams] }) },
  },
};
