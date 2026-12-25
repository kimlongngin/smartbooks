import { config } from '../config';
import {
  sanitizeBlueprint,
  sanitizeIdent,
  schemaBlueprintOutputSchema,
  type ColumnSpec,
  type DenormalizedViewSpec,
  type SchemaBlueprintOutput,
  type TableSpec,
} from './schemaGenerator';

export type RequestedProvider = 'auto' | 'gemini' | 'claude' | 'deterministic';
export type ResolvedProvider = 'gemini' | 'claude' | 'deterministic';

export interface DocumentAnalysisInput {
  sourceName: string;
  tableNameHint: string;
  columns?: { name: string; type: string; sampleValues?: unknown[] }[];
  sampleRows?: Record<string, unknown>[];
  rawText?: string;
  requestedProvider?: RequestedProvider;
}

export function getAiProvidersStatus() {
  const geminiConfigured = Boolean(config.geminiApiKey && config.geminiApiKey.trim().length > 10);
  const claudeConfigured = Boolean(config.anthropicApiKey && config.anthropicApiKey.trim().length > 10);
  let defaultProvider: ResolvedProvider = 'deterministic';
  if (config.aiProvider === 'gemini' && geminiConfigured) defaultProvider = 'gemini';
  else if (config.aiProvider === 'claude' && claudeConfigured) defaultProvider = 'claude';
  else if (config.aiProvider === 'auto') {
    if (geminiConfigured) defaultProvider = 'gemini';
    else if (claudeConfigured) defaultProvider = 'claude';
  }
  return {
    defaultProvider,
    gemini: { configured: geminiConfigured, model: config.geminiModel },
    claude: { configured: claudeConfigured, model: config.anthropicModel },
    deterministic: { configured: true, model: '3nf-dependency-inferer-v2' },
  };
}

function buildPrompt(input: DocumentAnalysisInput): string {
  const payload = {
    sourceName: input.sourceName,
    suggestedFactTable: sanitizeIdent(input.tableNameHint, 'records'),
    columns: input.columns?.slice(0, 60) ?? [],
    sampleRows: input.sampleRows?.slice(0, 20) ?? [],
    documentExcerpt: input.rawText ? input.rawText.slice(0, 12000) : undefined,
  };
  return [
    'You are a Principal PostgreSQL Database Architect specializing in Third Normal Form (3NF) and selective analytical denormalization.',
    'Analyze the uploaded Excel/CSV/document data below and design:',
    '1. A clean **3NF normalized relational schema**:',
    '   - Extract repeating categorical/entity columns (e.g. region, state, city, retailer, category, brand, warehouse, department) into separate `layer: "dimension"` tables with surrogate `id` PK and `naturalKey` column.',
    '   - Eliminate transitive dependencies (e.g. `city` references `state_id`, `state` references `region_id`; `product` references `category_id`).',
    '   - Place transactional/event measures, dates, and foreign keys to leaf dimensions on the `layer: "fact"` table.',
    '2. A **Selective Denormalization Layer** (`denormalizedViews`):',
    '   - Always include a flattened reporting `VIEW` (`purpose: "detail_flat"`) joining the 3NF fact table with its dimensions for easy BI/API reads.',
    '   - When numeric measures and dimensions/dates exist, also include a pre-aggregated `MATERIALIZED_VIEW` (`purpose: "monthly_summary"` or `"dimension_summary"`) for high-speed analytical dashboards.',
    '',
    'Return ONLY valid JSON matching this exact structure (no markdown fences, no commentary):',
    '{',
    '  "summary": "2-3 sentence summary explaining the 3NF decomposition and selective denormalization choices",',
    '  "domain": "Business domain (e.g. Sales, Inventory, HR, Finance, CRM)",',
    '  "normalForm": "3NF + Selective Denormalization",',
    '  "tables": [',
    '    {',
    '      "name": "snake_case_table",',
    '      "layer": "dimension|fact",',
    '      "naturalKey": "column_name_for_dimension_or_null",',
    '      "description": "What this table stores",',
    '      "rationale": "Why this table is normalized in 3NF",',
    '      "columns": [',
    '        { "name": "snake_case_col", "sourceField": "exact original header or null", "pgType": "TEXT|INTEGER|BIGINT|NUMERIC(18,4)|BOOLEAN|DATE|TIMESTAMPTZ|UUID|JSONB", "nullable": true, "primaryKey": false, "unique": false, "description": "Column meaning", "references": { "table": "parent_table", "column": "id" } }',
    '      ],',
    '      "indexes": [["col_a"]]',
    '    }',
    '  ],',
    '  "denormalizedViews": [',
    '    { "name": "v_fact_detail", "kind": "VIEW", "purpose": "detail_flat", "description": "Flattened reporting view", "rationale": "Avoids repeated multi-table joins in BI & APIs" },',
    '    { "name": "mv_fact_monthly_summary", "kind": "MATERIALIZED_VIEW", "purpose": "monthly_summary", "description": "Pre-aggregated monthly KPIs", "rationale": "Accelerates dashboard aggregation queries", "groupBy": ["region"], "measures": ["total_sales"], "dateColumn": "invoice_date" }',
    '  ],',
    '  "recommendations": ["Actionable 3NF, indexing, or denormalization recommendation"]',
    '}',
    'Rules:',
    '- Use snake_case ASCII identifiers only. Keep `sourceField` matching the exact input column header so data can be automatically loaded into 3NF tables.',
    '- Only use standard PostgreSQL types: TEXT, INTEGER, BIGINT, NUMERIC(18,4), BOOLEAN, DATE, TIMESTAMPTZ, UUID, JSONB.',
    '',
    'DOCUMENT / DATASET INPUT:',
    JSON.stringify(payload, null, 2),
  ].join('\n');
}

function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('AI response did not contain a JSON object');
  return JSON.parse(candidate.slice(start, end + 1));
}

async function callGemini(prompt: string): Promise<{ output: SchemaBlueprintOutput; model: string }> {
  const model = config.geminiModel || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 240)}`);
  }
  const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  const parsed = schemaBlueprintOutputSchema.parse(extractJsonObject(text));
  return { output: sanitizeBlueprint(parsed), model };
}

async function callClaude(prompt: string): Promise<{ output: SchemaBlueprintOutput; model: string }> {
  const model = config.anthropicModel || 'claude-sonnet-4-20250514';
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.anthropicApiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 4096,
      temperature: 0.2,
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Claude API error (${res.status}): ${errText.slice(0, 240)}`);
  }
  const data = (await res.json()) as { content?: { type: string; text?: string }[] };
  const text = data.content?.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('') ?? '';
  const parsed = schemaBlueprintOutputSchema.parse(extractJsonObject(text));
  return { output: sanitizeBlueprint(parsed), model };
}

function inferPgTypeFromValue(val: unknown): string {
  if (typeof val === 'boolean') return 'BOOLEAN';
  if (typeof val === 'number') return Number.isInteger(val) ? 'INTEGER' : 'NUMERIC(18,4)';
  if (typeof val === 'string') {
    const s = val.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return 'DATE';
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return 'TIMESTAMPTZ';
    if (/^-?\d+$/.test(s)) return 'INTEGER';
    if (/^-?\d+\.\d+$/.test(s)) return 'NUMERIC(18,4)';
  }
  if (val && typeof val === 'object') return 'JSONB';
  return 'TEXT';
}

function inferredTypeToPg(t: string): string {
  switch (t) {
    case 'integer':
      return 'INTEGER';
    case 'decimal':
      return 'NUMERIC(18,4)';
    case 'boolean':
      return 'BOOLEAN';
    case 'date':
      return 'DATE';
    default:
      return 'TEXT';
  }
}

/**
 * Deterministic 3NF + Selective Denormalization analyzer:
 *  1. Profiles repeating text columns as 3NF dimension candidates.
 *  2. Detects functional dependencies (A -> B, e.g. city -> state -> region) across sample rows to eliminate transitive dependencies (true 3NF).
 *  3. Places leaf dimension FKs, measures, dates, and high-cardinality attributes on the 3NF fact table.
 *  4. Adds selective denormalized reporting layer: a flattened detail VIEW + pre-aggregated summary MATERIALIZED VIEW.
 */
function analyzeDeterministically(input: DocumentAnalysisInput): SchemaBlueprintOutput {
  const factName = sanitizeIdent(input.tableNameHint, 'fact_records');
  const rawCols: { sourceField: string; cleanName: string; pgType: string }[] = [];

  if (input.columns && input.columns.length > 0) {
    for (const c of input.columns) {
      rawCols.push({ sourceField: c.name, cleanName: sanitizeIdent(c.name, 'field'), pgType: inferredTypeToPg(c.type) });
    }
  } else if (input.sampleRows && input.sampleRows.length > 0) {
    const keys = [...new Set(input.sampleRows.flatMap((r) => Object.keys(r)))];
    for (const k of keys) {
      const firstNonNull = input.sampleRows.find((r) => r[k] !== null && r[k] !== undefined && r[k] !== '')?.[k];
      rawCols.push({ sourceField: k, cleanName: sanitizeIdent(k, 'field'), pgType: inferPgTypeFromValue(firstNonNull) });
    }
  } else {
    return sanitizeBlueprint({
      summary: `Deterministic schema generated for unstructured document "${input.sourceName}". Configure GEMINI_API_KEY or ANTHROPIC_API_KEY in .env for LLM entity extraction.`,
      domain: 'Unstructured Document',
      normalForm: '1NF Document Store',
      tables: [
        {
          name: factName,
          layer: 'fact',
          description: `Extracted document content for ${input.sourceName}`,
          columns: [
            { name: 'title', sourceField: 'title', pgType: 'TEXT', nullable: false, primaryKey: false, unique: false, description: 'Document title', references: null },
            { name: 'content', sourceField: 'content', pgType: 'TEXT', nullable: true, primaryKey: false, unique: false, description: 'Extracted text', references: null },
            { name: 'metadata', sourceField: 'metadata', pgType: 'JSONB', nullable: true, primaryKey: false, unique: false, description: 'Document metadata', references: null },
          ],
          indexes: [],
        },
      ],
      denormalizedViews: [],
      recommendations: ['Configure GEMINI_API_KEY or ANTHROPIC_API_KEY to extract entities from unstructured text/PDF files into 3NF tables.'],
    });
  }

  const rows = input.sampleRows ?? [];
  const rowCount = rows.length;

  // Step 1: Identify 3NF dimension candidates (repeating categorical TEXT columns)
  interface DimCandidate {
    sourceField: string;
    cleanName: string;
    tableName: string;
    distinctCount: number;
    values: (string | null)[];
  }
  const dimCandidates: DimCandidate[] = [];
  if (rowCount >= 4) {
    for (const c of rawCols) {
      if (c.pgType !== 'TEXT') continue;
      if (/(^id$|_id$|uuid|email|phone|notes|description|comment|url|sku|code$)/i.test(c.cleanName)) continue;
      const vals = rows.map((r) => {
        const v = r[c.sourceField];
        return v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim();
      });
      const nonNull = vals.filter((v): v is string => v !== null);
      const distinct = new Set(nonNull).size;
      const ratio = nonNull.length ? distinct / nonNull.length : 1;
      // Repeating categorical attribute: at least 2 distinct values and repeats across rows (<= 45% unique)
      if (distinct >= 2 && distinct <= Math.max(60, Math.floor(nonNull.length * 0.45)) && ratio <= 0.45) {
        dimCandidates.push({
          sourceField: c.sourceField,
          cleanName: c.cleanName,
          tableName: sanitizeIdent(`dim_${c.cleanName}`),
          distinctCount: distinct,
          values: vals,
        });
      }
    }
  }

  // Step 2: Detect functional dependencies (A -> B) to eliminate transitive dependencies (3NF)
  // A determines B if every non-null value of A always maps to the same single value of B, and distinct(A) > distinct(B).
  const parentOf = new Map<string, DimCandidate>(); // child.cleanName -> direct parent DimCandidate
  const determines = (child: DimCandidate, parent: DimCandidate): boolean => {
    if (child.distinctCount <= parent.distinctCount) return false;
    const map = new Map<string, string>();
    let pairs = 0;
    for (let i = 0; i < rowCount; i++) {
      const cv = child.values[i];
      const pv = parent.values[i];
      if (!cv || !pv) continue;
      pairs++;
      const prev = map.get(cv);
      if (prev !== undefined && prev !== pv) return false;
      map.set(cv, pv);
    }
    return pairs >= child.distinctCount;
  };

  for (const child of dimCandidates) {
    // Pick the most specific (highest distinctCount) parent that child functionally determines
    const parents = dimCandidates.filter((p) => p.cleanName !== child.cleanName && determines(child, p)).sort((a, b) => b.distinctCount - a.distinctCount);
    if (parents.length > 0) {
      parentOf.set(child.cleanName, parents[0]);
    }
  }

  const isParentDim = new Set([...parentOf.values()].map((p) => p.cleanName));
  const dimByClean = new Map(dimCandidates.map((d) => [d.cleanName, d]));

  // Step 3: Build 3NF dimension tables
  const tables: TableSpec[] = [];
  for (const dim of dimCandidates) {
    const parent = parentOf.get(dim.cleanName);
    const cols: ColumnSpec[] = [
      { name: 'id', sourceField: null, pgType: 'BIGINT', nullable: false, primaryKey: true, unique: true, description: `Surrogate key for ${dim.cleanName}`, references: null },
    ];
    if (parent) {
      cols.push({
        name: `${parent.cleanName}_id`,
        sourceField: null,
        pgType: 'BIGINT',
        nullable: false,
        primaryKey: false,
        unique: false,
        description: `3NF foreign key to ${parent.tableName} (removes transitive dependency ${dim.cleanName} → ${parent.cleanName})`,
        references: { table: parent.tableName, column: 'id' },
      });
    }
    cols.push({
      name: `${dim.cleanName}_name`,
      sourceField: dim.sourceField,
      pgType: 'TEXT',
      nullable: false,
      primaryKey: false,
      unique: !parent,
      description: `Unique ${dim.cleanName} label extracted from "${dim.sourceField}"`,
      references: null,
    });
    tables.push({
      name: dim.tableName,
      layer: 'dimension',
      naturalKey: `${dim.cleanName}_name`,
      description: `3NF lookup dimension for ${dim.sourceField} (${dim.distinctCount} distinct values observed)`,
      rationale: parent
        ? `Normalized to 3NF: "${dim.cleanName}" functionally determines "${parent.cleanName}", so "${parent.cleanName}_id" is stored here rather than duplicated on the fact table.`
        : `Normalized to 3NF: eliminates repeating text values for "${dim.sourceField}" across fact rows.`,
      columns: cols,
      indexes: parent ? [[`${parent.cleanName}_id`]] : [],
    });
  }

  // Step 4: Build 3NF fact table (leaf dimension FKs + measures + dates + high-cardinality attributes)
  const factCols: ColumnSpec[] = [];
  const factIndexes: string[][] = [];
  const measures: string[] = [];
  let dateCol: string | null = null;

  for (const c of rawCols) {
    const dim = dimByClean.get(c.cleanName);
    if (dim) {
      // Skip transitive parent dimensions on the fact table (reachable via child dimension FK — true 3NF!)
      if (isParentDim.has(dim.cleanName)) continue;
      const fkName = `${dim.cleanName}_id`;
      factCols.push({
        name: fkName,
        sourceField: c.sourceField,
        pgType: 'BIGINT',
        nullable: true,
        primaryKey: false,
        unique: false,
        description: `Foreign key to ${dim.tableName}`,
        references: { table: dim.tableName, column: 'id' },
      });
      factIndexes.push([fkName]);
    } else {
      factCols.push({
        name: c.cleanName,
        sourceField: c.sourceField,
        pgType: c.pgType,
        nullable: true,
        primaryKey: false,
        unique: false,
        description: `Source column "${c.sourceField}"`,
        references: null,
      });
      if (c.pgType === 'DATE' || c.pgType === 'TIMESTAMPTZ') {
        if (!dateCol) dateCol = c.cleanName;
        factIndexes.push([c.cleanName]);
      } else if (c.pgType === 'INTEGER' || c.pgType === 'NUMERIC(18,4)' || c.pgType === 'DOUBLE PRECISION') {
        if (!/(^id$|_id$)/i.test(c.cleanName)) measures.push(c.cleanName);
      }
    }
  }

  tables.push({
    name: factName,
    layer: 'fact',
    naturalKey: null,
    description: `Core 3NF fact table for ${input.sourceName}`,
    rationale: dimCandidates.length
      ? `Stores atomic measures, dates, and foreign keys to ${dimCandidates.length - isParentDim.size} leaf dimension table(s); transitive attributes are resolved via dimension hierarchies.`
      : `Stores atomic records from ${input.sourceName}.`,
    columns: factCols,
    indexes: factIndexes.slice(0, 6),
  });

  // Step 5: Selective Denormalization Layer (flattened detail VIEW + pre-aggregated summary MATERIALIZED VIEW)
  const denormalizedViews: DenormalizedViewSpec[] = [];
  if (dimCandidates.length > 0) {
    denormalizedViews.push({
      name: sanitizeIdent(`v_${factName}_detail`),
      kind: 'VIEW',
      purpose: 'detail_flat',
      description: `Denormalized flat reporting view joining ${factName} with all ${dimCandidates.length} 3NF dimension tables`,
      rationale: 'Provides zero-join flat access for BI dashboards, Excel exports, and external REST API consumers while preserving 3NF integrity underneath.',
      groupBy: [],
      measures: [],
      dateColumn: null,
    });
  }
  if (measures.length > 0 && (dimCandidates.length > 0 || dateCol)) {
    const topDims = dimCandidates
      .slice()
      .sort((a, b) => a.distinctCount - b.distinctCount)
      .slice(0, 2)
      .map((d) => d.cleanName);
    denormalizedViews.push({
      name: sanitizeIdent(dateCol ? `mv_${factName}_monthly_summary` : `mv_${factName}_summary`),
      kind: 'MATERIALIZED_VIEW',
      purpose: dateCol ? 'monthly_summary' : 'dimension_summary',
      description: `Selectively denormalized materialized aggregate of ${measures.slice(0, 4).join(', ')} grouped by ${[dateCol ? 'month' : null, ...topDims].filter(Boolean).join(', ')}`,
      rationale: 'Pre-aggregates high-volume fact rows into a denormalized materialized view for sub-millisecond dashboard KPIs and reporting APIs.',
      groupBy: topDims,
      measures: measures.slice(0, 5),
      dateColumn: dateCol,
    });
  }

  const transitiveNotes = [...parentOf.entries()].map(([ch, p]) => `${ch} → ${p.cleanName}`);
  return sanitizeBlueprint({
    summary: `Analyzed "${input.sourceName}" into ${dimCandidates.length} 3NF dimension table(s) and 1 fact table ("${factName}")${transitiveNotes.length ? ` (resolved transitive dependencies: ${transitiveNotes.join(', ')})` : ''}, plus ${denormalizedViews.length} selectively denormalized reporting view(s) for fast analytics and REST API access.`,
    domain: 'Normalized Business Data',
    normalForm: dimCandidates.length > 0 ? '3NF + Selective Denormalization' : '2NF/3NF Flat Table + Summary',
    tables,
    denormalizedViews,
    recommendations: [
      dimCandidates.length > 0
        ? `3NF normalization extracted ${dimCandidates.length} repeating dimension(s) to prevent update anomalies and reduce storage duplication.`
        : 'All text columns had high cardinality; keeping them on the primary table avoids unnecessary joins.',
      ...(transitiveNotes.length ? [`Eliminated transitive dependencies (${transitiveNotes.join(', ')}) by linking child dimensions to parent dimensions.`] : []),
      ...(denormalizedViews.length ? [`Selective denormalization added ${denormalizedViews.map((v) => `${v.name} (${v.kind})`).join(', ')} for fast BI & REST API reads.`] : []),
    ],
  });
}

export async function analyzeDocumentForSchema(input: DocumentAnalysisInput): Promise<{
  provider: ResolvedProvider;
  model: string | null;
  blueprint: SchemaBlueprintOutput;
  fallbackReason?: string;
}> {
  const status = getAiProvidersStatus();
  const req = input.requestedProvider ?? 'auto';
  const prompt = buildPrompt(input);

  const tryGemini = req === 'gemini' || (req === 'auto' && status.gemini.configured);
  const tryClaude = req === 'claude' || (req === 'auto' && !status.gemini.configured && status.claude.configured);

  if (req === 'gemini' && !status.gemini.configured) {
    return {
      provider: 'deterministic',
      model: status.deterministic.model,
      blueprint: analyzeDeterministically(input),
      fallbackReason: 'GEMINI_API_KEY is not configured on the server; used deterministic 3NF + selective denormalization engine.',
    };
  }
  if (req === 'claude' && !status.claude.configured) {
    return {
      provider: 'deterministic',
      model: status.deterministic.model,
      blueprint: analyzeDeterministically(input),
      fallbackReason: 'ANTHROPIC_API_KEY is not configured on the server; used deterministic 3NF + selective denormalization engine.',
    };
  }

  if (tryGemini) {
    try {
      const r = await callGemini(prompt);
      return { provider: 'gemini', model: r.model, blueprint: r.output };
    } catch (e) {
      return {
        provider: 'deterministic',
        model: status.deterministic.model,
        blueprint: analyzeDeterministically(input),
        fallbackReason: `Gemini API call failed (${(e as Error).message}); fell back to deterministic 3NF + selective denormalization engine.`,
      };
    }
  }

  if (tryClaude) {
    try {
      const r = await callClaude(prompt);
      return { provider: 'claude', model: r.model, blueprint: r.output };
    } catch (e) {
      return {
        provider: 'deterministic',
        model: status.deterministic.model,
        blueprint: analyzeDeterministically(input),
        fallbackReason: `Claude API call failed (${(e as Error).message}); fell back to deterministic 3NF + selective denormalization engine.`,
      };
    }
  }

  return {
    provider: 'deterministic',
    model: status.deterministic.model,
    blueprint: analyzeDeterministically(input),
  };
}
