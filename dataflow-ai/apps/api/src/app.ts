import express, { Router } from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import pinoHttp from 'pino-http';
import { config } from './config';
import { logger, errorHandler, businessPool, getRedis, ah, getCompanyName } from './lib/core';
import { loadSession, csrfProtection, requireAuth, requireRole } from './middleware/auth';
import { requireModuleGuard, assertModuleEntitlement, COMMERCE_STOCK_PATHS } from './lib/entitlements';
import { documentsAccessGuard } from './routes/documentStudio';
import { requireBusinessSeat } from './middleware/company';
import { authRouter } from './routes/auth';
import { uploadsRouter } from './routes/uploads';
import { datasetsRouter } from './routes/datasets';
import { etlRouter } from './routes/etl';
import { dashboardsRouter } from './routes/dashboards';
import { meRouter } from './routes/me';
import { notificationsRouter } from './routes/notifications';
import { companiesRouter, invitationsRouter, publicCompaniesRouter } from './routes/companies';
import { publicPlansRouter, billingWebhookRouter, subscriptionsRouter, adminSubscriptionsRouter } from './routes/subscriptions';
import { bakongPaymentsRouter, adminBakongPaymentsRouter } from './routes/bakongPayments';
import { smartFormsRouter, adminSmartFormsRouter } from './routes/smartForms';
import { taxComplianceRouter } from './routes/taxCompliance';
import { documentStudioRouter } from './routes/documentStudio';
import { documentSharesRouter, publicDocumentSharesRouter } from './routes/documentShares';
import { commerceRouter, publicCommerceRouter } from './routes/commerce';
import { publicWebUrl } from './lib/payLinks';
import { tablesRouter } from './routes/tables';
import { quotationsRouter } from './routes/quotations';
import { stockRouter } from './routes/stock';
import { salesInboxRouter, publicPayRouter } from './routes/salesInbox';
import { publicWebChatRouter } from './routes/webChat';
import { aiSalesAgentRouter } from './routes/aiSalesAgent';
import { aiVideoFlowRouter, aiVideoFlowMediaRouter } from './routes/aiVideoFlow';
import { mobileRouter } from './routes/mobile';
import { webAssistantRouter } from './routes/webAssistant';
import { mobileMoneyRouter, mobileReceiptsRouter } from './routes/mobileMoney';
import { mobileHrRouter, mobileStockRouter } from './routes/mobileOps';
import { crmRouter } from './routes/crm';
import { customerToolsRouter } from './routes/customerTools';
import { meetingsRouter } from './routes/meetings';
import { educationRouter, publicEducationRouter } from './routes/education';
import { accountingRouter } from './routes/accounting';
import { bankingRouter } from './routes/banking';
import { procurementRouter } from './routes/procurement';
import { aiKnowledgeRouter } from './routes/aiKnowledge';
import { publicAutobooksChatRouter } from './routes/publicAutobooksChat';
import { listsRouter } from './routes/lists';
import { reportsRouter } from './routes/reports';
import { monthEndRouter } from './routes/monthEnd';
import { socialChannelsRouter } from './routes/socialChannels';
import { payrollRouter } from './routes/payroll';
import { integrationsRouter } from './routes/integrations';
import { companySettingsRouter, publicCompanyAssetsRouter } from './routes/companySettings';
import { hrOrgRouter } from './routes/hrOrg';
import { attendanceRouter } from './routes/attendance';
import { employeePortalRouter, employeePublicRouter } from './routes/employeePortal';
import { dashboardWorkspaceRouter } from './routes/dashboardWorkspace';
import { aiStudioRouter } from './routes/aiStudio';
import { publicDataApiRouter } from './routes/publicDataApi';
import { publicDashboardsRouter } from './routes/publicDashboards';
import { metaWebhookRouter } from './routes/metaWebhook';
import { adminCoreRouter } from './routes/admin/core';
import { adminSchemaRouter } from './routes/admin/schema';
import { adminBuilderRouter } from './routes/admin/builder';
import { adminCatalogRouter } from './routes/admin/catalog';
import { openapi } from './openapi';

// Prisma BigInt -> JSON number (all values here are well below 2^53)
(BigInt.prototype as unknown as { toJSON: () => number }).toJSON = function () {
  return Number(this);
};

export function createApp() {
  const app = express();
  app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' } }));
  app.use(
    pinoHttp({
      logger,
      autoLogging: { ignore: (req) => req.url === '/api/v1/health' },
      serializers: {
        req(req) {
          // Redact raw public document share tokens from server access logs
          const rawUrl = typeof req.url === 'string' ? req.url : '';
          const safeUrl = rawUrl.replace(/(\/public\/documents\/)[^/?#]+/i, '$1[REDACTED]');
          return { id: req.id, method: req.method, url: safeUrl };
        },
      },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
    }),
  );
  // CORS only for explicitly allowed origins (the SPA is normally served same-origin via proxy)
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && config.webOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-CSRF-Token, X-Company-Id, X-API-Key, X-Device-Code, X-Device-Secret, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as unknown as { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    }),
  );
  app.use(cookieParser());

  const v1 = Router();
  v1.get(
    '/health',
    ah(async (_req, res) => {
      const t0 = Date.now();
      const db = await businessPool.query('SELECT 1').then(() => Date.now() - t0, () => null);
      const t1 = Date.now();
      const redis = await getRedis().ping().then(() => Date.now() - t1, () => null);
      const ok = db !== null && redis !== null;
      res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', db: db !== null, redis: redis !== null, dbLatencyMs: db, redisLatencyMs: redis });
    }),
  );
  v1.get(
    '/branding',
    ah(async (_req, res) => {
      res.json({ companyName: await getCompanyName(), productName: 'AutoBooks' });
    }),
  );
  v1.get('/openapi.json', (_req, res) => res.json(openapi));

  v1.use('/public/data', publicDataApiRouter);
  v1.use('/public/dashboards', publicDashboardsRouter);
  v1.use('/public/commerce', publicCommerceRouter);
  v1.use('/public/pay', publicPayRouter);
  v1.use('/public/chat', publicWebChatRouter);
  v1.use('/public/documents', publicDocumentSharesRouter);
  v1.use('/public/education', publicEducationRouter);
  v1.use('/public/company-assets', publicCompanyAssetsRouter);
  v1.use('/public/companies', publicCompaniesRouter);
  v1.use('/public/plans', publicPlansRouter);
  v1.use('/public/ess', employeePublicRouter);
  v1.use('/billing/webhooks', billingWebhookRouter);
  v1.use('/public/meta', metaWebhookRouter);

  v1.use(loadSession, csrfProtection);
  v1.use('/auth', authRouter);
  v1.use('/mobile/money/receipts', requireAuth, mobileReceiptsRouter);
  v1.use('/mobile/money', requireAuth, requireModuleGuard('accounting_finance'), mobileMoneyRouter);
  // Scan and photo lookups only read, so people who can see products may use them without sell rights.
  v1.use('/mobile/stock-ops', requireAuth, requireModuleGuard('sales_commerce', { readOnlyPosts: [/^\/scan$/, /^\/photo$/] }), mobileStockRouter);
  v1.use('/mobile/hr', requireAuth, requireModuleGuard('payroll_hr'), mobileHrRouter);
  v1.use('/mobile', mobileRouter);
  v1.use('/assistant', webAssistantRouter);
  v1.use('/me', meRouter);
  v1.use('/notifications', notificationsRouter);
  v1.use('/companies', companiesRouter);
  v1.use('/invitations', invitationsRouter);
  // Employee portal seats may read their own entitlements (to draw the portal menu) but not billing.
  const essAllowsEntitlementsOnly: express.RequestHandler = (req, res, next) =>
    req.method === 'GET' && req.path === '/entitlements' ? next() : requireBusinessSeat(req, res, next);
  v1.use('/subscriptions', essAllowsEntitlementsOnly, subscriptionsRouter);
  v1.use('/subscription', essAllowsEntitlementsOnly, subscriptionsRouter);
  v1.use('/payments/bakong', requireBusinessSeat, bakongPaymentsRouter);
  v1.use('/forms', requireAuth, requireModuleGuard('smart_forms'), smartFormsRouter);
  v1.use('/tax', requireAuth, requireModuleGuard('accounting_finance'), taxComplianceRouter);
  v1.use('/documents', requireAuth, documentsAccessGuard, documentStudioRouter);
  v1.use('/document-shares', documentSharesRouter);
  // Sub-module guards run first: Social Commerce is sold separately from (and on top of) Sales & Commerce.
  v1.use('/commerce/social', requireAuth, requireModuleGuard('social_commerce'));
  // Scan lookup is a read-only POST (sales.scan = module READ); it never changes stock or sales.
  v1.use('/commerce', requireAuth, requireModuleGuard('sales_commerce', { readOnlyPosts: [/^\/scan\/lookup$/, /^\/order-alerts\/seen$/], stockPaths: COMMERCE_STOCK_PATHS, sellOrStockPaths: [/^\/media\/upload$/] }), commerceRouter, stockRouter, socialChannelsRouter, tablesRouter, quotationsRouter, customerToolsRouter);
  v1.use('/sales/ai', requireAuth, requireModuleGuard('sales_commerce'), aiSalesAgentRouter);
  v1.use('/sales/video-flow/media', aiVideoFlowMediaRouter);
  v1.use('/sales/video-flow', requireAuth, requireModuleGuard('sales_commerce'), aiVideoFlowRouter);
  v1.use('/sales', requireAuth, requireModuleGuard('sales_commerce'), salesInboxRouter);
  v1.use('/crm', requireAuth, requireModuleGuard('crm'), crmRouter);
  v1.use('/meetings', requireAuth, requireModuleGuard('meetings'), meetingsRouter);
  v1.use('/education', requireAuth, requireModuleGuard('education'), educationRouter);
  v1.use('/accounting', requireAuth, requireModuleGuard('accounting_finance'), accountingRouter, monthEndRouter);
  v1.use('/banking', requireAuth, requireModuleGuard('accounting_finance'), bankingRouter);
  v1.use('/lists', requireAuth, listsRouter);
  v1.use('/reports', requireAuth, reportsRouter);
  v1.use('/procurement', requireAuth, procurementRouter);
  v1.use('/knowledge', aiKnowledgeRouter);
  v1.use('/public', publicAutobooksChatRouter);
  v1.use('/payroll', requireAuth, requireModuleGuard('payroll_hr'), payrollRouter);
  v1.use('/integrations', requireBusinessSeat, integrationsRouter); // per-path module checks inside
  v1.use('/company-settings', requireBusinessSeat, companySettingsRouter);
  v1.use('/hr-org', requireAuth, requireModuleGuard('payroll_hr'), hrOrgRouter);
  v1.use('/attendance', requireAuth, requireModuleGuard('payroll_hr'), attendanceRouter);
  v1.use('/ess', employeePortalRouter);
  v1.use('/bi-workspace', requireAuth, requireModuleGuard('bi_analytics'), dashboardWorkspaceRouter);
  v1.use('/ai-studio', requireAuth, requireModuleGuard('ai_services'), aiStudioRouter);
  v1.use('/uploads/merge', requireAuth, requireModuleGuard('advanced_etl'));
  // Module guards also refuse Employee Self-Service seats (they work only through /ess).
  // BI data pipeline: uploads → ETL → datasets → dashboards all belong to the BI module.
  v1.use('/uploads', requireAuth, requireModuleGuard('bi_analytics'), uploadsRouter);
  // AI Studio picks a dataset to analyse: a person given AI Studio (but not BI) may read the dataset list,
  // as long as the company's plan includes BI (the fallback covers the member's permission, not the subscription).
  const datasetsGuard: express.RequestHandler = (req, res, next) =>
    requireModuleGuard('bi_analytics')(req, res, (biErr?: unknown) => {
      if (!biErr || !(req.method === 'GET' && req.path === '/')) return next(biErr);
      requireModuleGuard('ai_services')(req, res, (aiErr?: unknown) => {
        if (aiErr) return next(biErr);
        assertModuleEntitlement(req.company!.id, 'bi_analytics', 'READ').then(() => next(), () => next(biErr));
      });
    });
  v1.use('/datasets', requireAuth, datasetsGuard, datasetsRouter);
  v1.use('/etl', requireAuth, requireModuleGuard('bi_analytics'), etlRouter);
  v1.use('/dashboards', requireAuth, requireModuleGuard('bi_analytics', { readOnlyPosts: [/^\/[^/]+\/(query|records)$/] }), dashboardsRouter);
  const admin = Router();
  admin.use(requireRole('ADMIN'));
  admin.use('/subscriptions', adminSubscriptionsRouter);
  admin.use('/payments/bakong', adminBakongPaymentsRouter);
  admin.use('/forms', adminSmartFormsRouter);
  admin.use(adminCoreRouter, adminSchemaRouter, adminBuilderRouter, adminCatalogRouter);
  v1.use('/admin', admin);
  v1.use((_req, res) => res.status(404).json({ error: 'Not found' }));

  app.use('/api/v1', v1);
  // Customer pages live in the web app. A QR code or link printed with the API's address (e.g. :4000/table/…)
  // used to end in "Cannot GET"; send the visitor to the same page in the web app instead.
  app.get(/^\/(table|chat|p|pay|checkin|share|course|course-pay|verify|company|attendance-station)\//, (req, res, next) => {
    const target = publicWebUrl(req.hostname);
    // Never bounce to ourselves (the web app and API share one address in some deployments).
    if (target === `${req.protocol}://${req.get('host')}`) return next();
    res.redirect(302, `${target}${req.originalUrl}`);
  });
  app.use(errorHandler);
  return app;
}
