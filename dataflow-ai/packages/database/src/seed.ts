import argon2 from 'argon2';
import { getPrisma } from './index.js';
import { BUILTIN_TEMPLATES } from '@dataflow/dashboard-engine';
import { ETL_STAGES, STAGE_LABELS, STAGE_WEIGHTS } from '@dataflow/shared';

const prisma = getPrisma();

async function main() {
  const [userRole, adminRole] = await Promise.all([
    prisma.role.upsert({ where: { name: 'USER' }, update: {}, create: { name: 'USER', description: 'Business user: upload, analyze, run ETL, view own dashboards' } }),
    prisma.role.upsert({ where: { name: 'ADMIN' }, update: {}, create: { name: 'ADMIN', description: 'Administrator: full workspace administration' } }),
  ]);

  const accounts = [
    { email: process.env.SEED_ADMIN_EMAIL ?? 'admin@dataflow.local', password: process.env.SEED_ADMIN_PASSWORD ?? 'Admin#12345', name: 'Workspace Admin', title: 'Platform Administrator', roleId: adminRole.id },
    { email: process.env.SEED_USER_EMAIL ?? 'user@dataflow.local', password: process.env.SEED_USER_PASSWORD ?? 'User#12345', name: 'Demo Analyst', title: 'Business Analyst', roleId: userRole.id },
  ];
  for (const a of accounts) {
    const existing = await prisma.user.findUnique({ where: { email: a.email } });
    if (!existing) {
      await prisma.user.create({
        data: { email: a.email, name: a.name, title: a.title, roleId: a.roleId, passwordHash: await argon2.hash(a.password, { type: argon2.argon2id }) },
      });
      console.log(`[seed] created ${a.email}`);
    }
  }

  await prisma.pipelineDefinition.upsert({
    where: { key: 'excel_to_postgres' },
    update: {},
    create: {
      key: 'excel_to_postgres',
      name: 'Excel → PostgreSQL → Dashboard',
      description: 'Upload, extract to staging, profile & validate, transform, load (3NF or generic storage), generate dashboard.',
      stages: ETL_STAGES.map((s, i) => ({ key: s, label: STAGE_LABELS[s], position: i, weight: STAGE_WEIGHTS[s] })),
    },
  });

  const admin = await prisma.user.findUniqueOrThrow({ where: { email: accounts[0].email } });
  for (const t of BUILTIN_TEMPLATES) {
    const existing = await prisma.dashboardTemplate.findUnique({ where: { key: t.key } });
    if (existing) continue;
    const tpl = await prisma.dashboardTemplate.create({
      data: { key: t.key, name: t.name, description: t.description, category: t.category, status: 'PUBLISHED' },
    });
    const v = await prisma.dashboardTemplateVersion.create({
      data: { templateId: tpl.id, version: 1, status: 'PUBLISHED', definition: t.definition as object, changelog: 'Initial built-in version', createdById: admin.id, publishedAt: new Date() },
    });
    await prisma.dashboardTemplate.update({ where: { id: tpl.id }, data: { currentVersionId: v.id } });
    console.log(`[seed] template ${t.key} v1`);
  }

  const settings: { key: string; value: unknown; description: string }[] = [
    { key: 'company.name', value: process.env.COMPANY_NAME ?? 'Nexora', description: 'Company / workspace name shown in the application and on exported reports' },
    { key: 'uploads.max_file_mb', value: Number(process.env.MAX_UPLOAD_MB ?? 50), description: 'Maximum upload size in MB (cannot exceed MAX_UPLOAD_MB env hard limit)' },
    { key: 'auth.allow_registration', value: true, description: 'Allow self-service registration of USER accounts' },
    { key: 'etl.max_attempts', value: 1, description: 'Automatic BullMQ attempts per ETL job (manual retry is always available)' },
    { key: 'etl.quarantine_retention_days', value: 30, description: 'How long quarantined rows are retained' },
    { key: 'dashboards.auto_publish', value: true, description: 'Publish auto-generated dashboards immediately after a successful ETL commit' },
  ];
  for (const s of settings) {
    await prisma.systemSetting.upsert({ where: { key: s.key }, update: {}, create: { key: s.key, value: s.value as object, description: s.description } });
  }

  // Ensure seeded accounts have a complete default company workspace ("Nexora")
  const demoUser = await prisma.user.findUnique({ where: { email: accounts[1].email } });
  if (demoUser) {
    const brandName = process.env.COMPANY_NAME ?? 'Nexora';
    const slug = brandName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'nexora';
    const nexoraProfile = {
      name: `${brandName} Co., Ltd.`,
      displayName: brandName,
      description:
        'Nexora is an SME business analytics, trading, and enterprise data platform empowering multi-branch operations with automated ETL, 3NF PostgreSQL warehousing, and executive BI dashboards.',
      industry: 'Technology & SaaS',
      companyType: 'Private Limited (LLC / Co., Ltd.)',
      registrationNumber: 'MOC-KH-2026-008412',
      taxIdentifier: 'K001-902608412',
      email: 'nginkimlong@gmail.com',
      phone: '+855 93 524 860',
      website: 'https://nexora.com.kh',
      address: 'Building 18, Norodom Boulevard, Sangkat Tonle Bassac',
      city: 'Phnom Penh',
      province: 'Phnom Penh',
      postalCode: '120101',
      country: 'Cambodia',
      baseCurrency: 'USD',
      timezone: 'Asia/Phnom_Penh',
      dateFormat: 'DD/MM/YYYY',
      numberFormat: 'en-US',
      fiscalYearStart: '01-01',
      preferredLanguage: 'en',
      status: 'ACTIVE' as const,
    };
    const company = await prisma.company.upsert({
      where: { slug },
      update: nexoraProfile,
      create: {
        ...nexoraProfile,
        slug,
        createdById: demoUser.id,
      },
    });
    const defaultCompanyId = company.id;
    await prisma.companyMember.upsert({
      where: { companyId_userId: { companyId: company.id, userId: demoUser.id } },
      update: { role: 'OWNER', status: 'ACTIVE' },
      create: { companyId: company.id, userId: demoUser.id, role: 'OWNER', status: 'ACTIVE' },
    });
    await prisma.userPreference.upsert({
      where: { userId: demoUser.id },
      update: { lastCompanyId: company.id },
      create: { userId: demoUser.id, lastCompanyId: company.id },
    });
    await prisma.companyMember.upsert({
      where: { companyId_userId: { companyId: defaultCompanyId, userId: admin.id } },
      update: { role: 'ADMIN', status: 'ACTIVE' },
      create: { companyId: defaultCompanyId, userId: admin.id, role: 'ADMIN', status: 'ACTIVE' },
    });
    await prisma.userPreference.upsert({
      where: { userId: admin.id },
      update: { lastCompanyId: defaultCompanyId },
      create: { userId: admin.id, lastCompanyId: defaultCompanyId },
    });
    console.log(`[seed] default company ${company.displayName ?? company.name} (${company.id})`);
  }

  // Seed configurable SaaS Subscription Plans (4 offerings: Free Trial, Starter $9, SME Growth $29, Enterprise Custom)
  const plans = [
    {
      code: 'free_trial',
      name: 'Free Trial',
      nameKm: 'សាកល្បងឥតគិតថ្លៃ ៣០ ថ្ងៃ',
      description: '30-day full Growth experience with trial quotas — no credit card required.',
      descriptionKm: 'សាកល្បងមុខងារ SME Growth រយៈពេល ៣០ ថ្ងៃដោយឥតគិតថ្លៃ — មិនត្រូវការកាតធនាគារ។',
      monthlyPriceCents: 0,
      annualPriceCents: 0,
      isCustomPrice: false,
      trialDays: 30,
      sortOrder: 1,
      entitlements: {
        maxWorkspaces: 2,
        maxMembers: 5,
        maxUploadsPerMonth: 25,
        maxFileSizeMb: 25,
        maxStorageMb: 250,
        maxDashboards: 10,
        maxAiRequestsPerMonth: 20,
        maxEtlRunsPerMonth: 30,
        scheduledRefreshes: true,
        apiConnections: true,
        exportFormats: ['csv', 'xlsx', 'pdf'],
        customDashboardEditing: true,
        advancedRbac: true,
      },
    },
    {
      code: 'starter',
      name: 'Starter',
      nameKm: 'កញ្ចប់ចាប់ផ្តើម (Starter)',
      description: 'Essential SME analytics for founders and small teams turning Excel into dashboards.',
      descriptionKm: 'សម្រាប់ម្ចាស់អាជីវកម្មថ្មី និងក្រុមការងារខ្នាតតូចដែលបំប្លែង Excel ទៅជាផ្ទាំងរបាយការណ៍។',
      monthlyPriceCents: 900,
      annualPriceCents: 9000,
      isCustomPrice: false,
      trialDays: 0,
      sortOrder: 2,
      entitlements: {
        maxWorkspaces: 2,
        maxMembers: 3,
        maxUploadsPerMonth: 50,
        maxFileSizeMb: 25,
        maxStorageMb: 500,
        maxDashboards: 15,
        maxAiRequestsPerMonth: 15,
        maxEtlRunsPerMonth: 60,
        scheduledRefreshes: false,
        apiConnections: false,
        exportFormats: ['csv', 'xlsx'],
        customDashboardEditing: false,
        advancedRbac: false,
      },
    },
    {
      code: 'sme_growth',
      name: 'SME Growth',
      nameKm: 'កញ្ចប់អាជីវកម្ម (SME Growth)',
      description: 'Multi-company workspaces, custom report templates, AI 3NF schemas, and live REST APIs.',
      descriptionKm: 'គ្រប់គ្រងក្រុមហ៊ុនច្រើន គំរូរបាយការណ៍ផ្ទាល់ខ្លួន AI 3NF និងភ្ជាប់ REST API។',
      monthlyPriceCents: 2900,
      annualPriceCents: 29000,
      isCustomPrice: false,
      trialDays: 0,
      sortOrder: 3,
      entitlements: {
        maxWorkspaces: 10,
        maxMembers: 20,
        maxUploadsPerMonth: 300,
        maxFileSizeMb: 50,
        maxStorageMb: 5120,
        maxDashboards: 100,
        maxAiRequestsPerMonth: 200,
        maxEtlRunsPerMonth: 500,
        scheduledRefreshes: true,
        apiConnections: true,
        exportFormats: ['csv', 'xlsx', 'pdf'],
        customDashboardEditing: true,
        advancedRbac: true,
      },
    },
    {
      code: 'enterprise',
      name: 'Enterprise',
      nameKm: 'កញ្ចប់សហគ្រាស (Enterprise)',
      description: 'Custom limits, dedicated PostgreSQL isolation, ERP/POS connectors, and priority support.',
      descriptionKm: 'ដែនកំណត់តាមតម្រូវការ មូលដ្ឋានទិន្នន័យដាច់ដោយឡែក និងជំនួយបច្ចេកទេសផ្ទាល់។',
      monthlyPriceCents: 0,
      annualPriceCents: 0,
      isCustomPrice: true,
      trialDays: 0,
      sortOrder: 4,
      entitlements: {
        maxWorkspaces: -1,
        maxMembers: -1,
        maxUploadsPerMonth: -1,
        maxFileSizeMb: 100,
        maxStorageMb: -1,
        maxDashboards: -1,
        maxAiRequestsPerMonth: -1,
        maxEtlRunsPerMonth: -1,
        scheduledRefreshes: true,
        apiConnections: true,
        exportFormats: ['csv', 'xlsx', 'pdf'],
        customDashboardEditing: true,
        advancedRbac: true,
      },
    },
  ];

  const planMap = new Map<string, string>();
  for (const p of plans) {
    const upserted = await prisma.subscriptionPlan.upsert({
      where: { code: p.code },
      update: {
        name: p.name,
        nameKm: p.nameKm,
        description: p.description,
        descriptionKm: p.descriptionKm,
        monthlyPriceCents: p.monthlyPriceCents,
        annualPriceCents: p.annualPriceCents,
        isCustomPrice: p.isCustomPrice,
        trialDays: p.trialDays,
        sortOrder: p.sortOrder,
        entitlements: p.entitlements as object,
      },
      create: {
        ...p,
        entitlements: p.entitlements as object,
      },
    });
    planMap.set(p.code, upserted.id);
  }
  console.log(`[seed] ${plans.length} subscription plans ready`);

  // Attach a 30-day Free Trial to any existing company without a subscription
  const freeTrialPlanId = planMap.get('free_trial')!;
  const unsubscribed = await prisma.company.findMany({ where: { subscription: null }, select: { id: true } });
  const now = new Date();
  const trialEnd = new Date(now.getTime() + 30 * 86400_000);
  for (const c of unsubscribed) {
    await prisma.workspaceSubscription.create({
      data: {
        companyId: c.id,
        planId: freeTrialPlanId,
        status: 'TRIALING',
        billingCycle: 'MONTHLY',
        trialStartsAt: now,
        trialEndsAt: trialEnd,
        trialUsed: true,
        currentPeriodStart: now,
        currentPeriodEnd: trialEnd,
      },
    });
  }
  if (unsubscribed.length) console.log(`[seed] attached 30d trial to ${unsubscribed.length} existing company(s)`);

  console.log('[seed] done');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
