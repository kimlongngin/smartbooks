/**
 * Safe, audited backfill migration for legacy single-tenant records.
 *
 * Policy:
 *  - NEVER blindly assigns all legacy records to the first company.
 *  - Groups legacy records (where company_id IS NULL) strictly by confirmed owner_id.
 *  - For each distinct owner with legacy records who does not yet have a company, creates a
 *    dedicated company for that owner (using the configured default name "Nexora" for the
 *    seeded demo analyst / admin if available, otherwise "<User Name> Workspace") and assigns
 *    that user as OWNER.
 *  - Backfills company_id across app.uploaded_files, app.datasets, app.etl_jobs, app.dashboards,
 *    app.catalog_assets, and business tables (sales.stage_sales, sales.sale, ds.stage_rows,
 *    ds.dataset_rows) via confirmed dataset ownership.
 *  - Rebuilds sales.monthly_sales_agg and records an audit_logs entry for every company created
 *    or backfilled.
 *
 * Idempotent: safe to re-run at any time.
 */
import { createBusinessPool, getPrisma } from './index.js';

const prisma = getPrisma();

function toSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'company'
  );
}

async function uniqueSlug(base: string): Promise<string> {
  const clean = toSlug(base);
  const exists = await prisma.company.findUnique({ where: { slug: clean }, select: { id: true } });
  if (!exists) return clean;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${clean}-${i}`;
    if (!(await prisma.company.findUnique({ where: { slug: candidate }, select: { id: true } }))) {
      return candidate;
    }
  }
  return `${clean}-${Date.now().toString(36)}`;
}

async function ensureDefaultCompanyForUser(user: { id: string; email: string; name: string }, preferBrandName: string | null) {
  const existing = await prisma.companyMember.findFirst({
    where: { userId: user.id, status: 'ACTIVE', company: { status: 'ACTIVE' } },
    orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }],
    include: { company: true },
  });
  if (existing) return { company: existing.company, created: false };

  let name = `${user.name} Workspace`;
  if (preferBrandName) {
    const taken = await prisma.company.findFirst({ where: { name: preferBrandName }, select: { id: true } });
    if (!taken) name = preferBrandName;
  }
  const slug = await uniqueSlug(name);
  const company = await prisma.company.create({
    data: {
      name,
      displayName: name,
      slug,
      description: 'Migrated workspace created during multi-company backfill.',
      baseCurrency: 'USD',
      timezone: 'Asia/Phnom_Penh',
      dateFormat: 'YYYY-MM-DD',
      numberFormat: 'en-US',
      fiscalYearStart: '01-01',
      preferredLanguage: 'en',
      status: 'ACTIVE',
      createdById: user.id,
      members: {
        create: { userId: user.id, role: 'OWNER', status: 'ACTIVE' },
      },
    },
  });
  await prisma.userPreference.upsert({
    where: { userId: user.id },
    update: {},
    create: { userId: user.id, lastCompanyId: company.id },
  });
  return { company, created: true };
}

async function main() {
  const defaultBrandSetting = await prisma.systemSetting.findUnique({ where: { key: 'company.name' } });
  const defaultBrandName = typeof defaultBrandSetting?.value === 'string' && defaultBrandSetting.value.trim() ? defaultBrandSetting.value.trim() : 'Nexora';

  // 1. Collect all distinct owner IDs that have legacy records with companyId = null
  const [fOwners, dOwners, jOwners, dashOwners] = await Promise.all([
    prisma.uploadedFile.findMany({ where: { companyId: null }, distinct: ['ownerId'], select: { ownerId: true } }),
    prisma.dataset.findMany({ where: { companyId: null }, distinct: ['ownerId'], select: { ownerId: true } }),
    prisma.etlJob.findMany({ where: { companyId: null }, distinct: ['ownerId'], select: { ownerId: true } }),
    prisma.dashboard.findMany({ where: { companyId: null }, distinct: ['ownerId'], select: { ownerId: true } }),
  ]);

  const ownerIds = new Set<string>([
    ...fOwners.map((x) => x.ownerId),
    ...dOwners.map((x) => x.ownerId),
    ...jOwners.map((x) => x.ownerId),
    ...dashOwners.map((x) => x.ownerId),
  ]);

  // Also ensure seeded accounts have a default company if they have none
  const seededEmails = [process.env.SEED_USER_EMAIL ?? 'user@dataflow.local', process.env.SEED_ADMIN_EMAIL ?? 'admin@dataflow.local'];
  const seededUsers = await prisma.user.findMany({ where: { email: { in: seededEmails } }, select: { id: true, email: true, name: true } });
  for (const u of seededUsers) ownerIds.add(u.id);

  // Ensure Nexora exists and seeded user + admin are members if they have no company yet
  const userSeed = seededUsers.find((u) => u.email === seededEmails[0]);
  const adminSeed = seededUsers.find((u) => u.email === seededEmails[1]);
  if (userSeed) {
    const { company: nexora, created } = await ensureDefaultCompanyForUser(userSeed, defaultBrandName);
    if (created) {
      console.log(`[backfill] created default company "${nexora.name}" (${nexora.id}) for ${userSeed.email}`);
    }
    if (adminSeed) {
      const adminMember = await prisma.companyMember.findUnique({ where: { companyId_userId: { companyId: nexora.id, userId: adminSeed.id } } });
      if (!adminMember) {
        await prisma.companyMember.create({ data: { companyId: nexora.id, userId: adminSeed.id, role: 'ADMIN', status: 'ACTIVE' } });
        await prisma.userPreference.upsert({
          where: { userId: adminSeed.id },
          update: {},
          create: { userId: adminSeed.id, lastCompanyId: nexora.id },
        });
      }
    }
  }

  let totalFiles = 0;
  let totalDatasets = 0;
  let totalJobs = 0;
  let totalDashboards = 0;
  let totalAssets = 0;

  for (const uid of ownerIds) {
    const user = await prisma.user.findUnique({ where: { id: uid }, select: { id: true, email: true, name: true } });
    if (!user) continue;
    const { company, created } = await ensureDefaultCompanyForUser(user, user.email === seededEmails[0] ? defaultBrandName : null);

    const [fRes, dRes, jRes, dashRes, catRes] = await prisma.$transaction([
      prisma.uploadedFile.updateMany({ where: { ownerId: uid, companyId: null }, data: { companyId: company.id } }),
      prisma.dataset.updateMany({ where: { ownerId: uid, companyId: null }, data: { companyId: company.id } }),
      prisma.etlJob.updateMany({ where: { ownerId: uid, companyId: null }, data: { companyId: company.id } }),
      prisma.dashboard.updateMany({ where: { ownerId: uid, companyId: null }, data: { companyId: company.id } }),
      prisma.catalogAsset.updateMany({ where: { ownerId: uid, companyId: null }, data: { companyId: company.id } }),
    ]);

    totalFiles += fRes.count;
    totalDatasets += dRes.count;
    totalJobs += jRes.count;
    totalDashboards += dashRes.count;
    totalAssets += catRes.count;

    const changed = created || fRes.count + dRes.count + jRes.count + dashRes.count + catRes.count > 0;
    if (changed) {
      await prisma.auditLog.create({
        data: {
          actorId: null,
          companyId: company.id,
          action: 'migration.company_backfill',
          entityType: 'company',
          entityId: company.id,
          details: {
            ownerId: uid,
            ownerEmail: user.email,
            companyCreated: created,
            migrated: {
              uploadedFiles: fRes.count,
              datasets: dRes.count,
              etlJobs: jRes.count,
              dashboards: dashRes.count,
              catalogAssets: catRes.count,
            },
          },
        },
      });
    }
  }

  // 2. Backfill business tables (sales.* and ds.*) strictly from confirmed app.datasets.company_id
  const pool = createBusinessPool(1);
  const client = await pool.connect();
  try {
    const r1 = await client.query(`
      UPDATE sales.stage_sales s
      SET company_id = d.company_id
      FROM app.datasets d
      WHERE s.dataset_id = d.id AND s.company_id IS NULL AND d.company_id IS NOT NULL
    `);
    const r2 = await client.query(`
      UPDATE sales.sale s
      SET company_id = d.company_id
      FROM app.datasets d
      WHERE s.dataset_id = d.id AND s.company_id IS NULL AND d.company_id IS NOT NULL
    `);
    const r3 = await client.query(`
      UPDATE ds.stage_rows s
      SET company_id = d.company_id
      FROM app.datasets d
      WHERE s.dataset_id = d.id AND s.company_id IS NULL AND d.company_id IS NOT NULL
    `);
    const r4 = await client.query(`
      UPDATE ds.dataset_rows s
      SET company_id = d.company_id
      FROM app.datasets d
      WHERE s.dataset_id = d.id AND s.company_id IS NULL AND d.company_id IS NOT NULL
    `);
    await client.query(`SELECT sales.rebuild_monthly_sales(NULL)`);
    console.log(
      `[backfill] app: files=${totalFiles}, datasets=${totalDatasets}, jobs=${totalJobs}, dashboards=${totalDashboards}, assets=${totalAssets} | business: stage_sales=${r1.rowCount}, sale=${r2.rowCount}, ds_stage=${r3.rowCount}, ds_rows=${r4.rowCount}`,
    );
  } finally {
    client.release();
    await pool.end();
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
