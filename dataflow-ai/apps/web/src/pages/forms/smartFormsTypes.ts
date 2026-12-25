export type SmartFormFieldType =
  | 'TEXT'
  | 'LONG_TEXT'
  | 'INTEGER'
  | 'DECIMAL'
  | 'CURRENCY_USD'
  | 'CURRENCY_KHR'
  | 'DATE'
  | 'TIME'
  | 'EMAIL'
  | 'PHONE'
  | 'DROPDOWN'
  | 'MULTISELECT'
  | 'RADIO'
  | 'CHECKBOX'
  | 'FILE'
  | 'IMAGE'
  | 'LOOKUP'
  | 'CALCULATED'
  | 'REPEATING_SECTION'
  | 'CONDITIONAL_SECTION';

export interface ConditionRule {
  fieldKey: string;
  operator: 'equals' | 'not_equals' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'is_empty' | 'not_empty' | 'in';
  value?: unknown;
}

export interface FormFieldDef {
  fieldKey: string;
  label: string;
  labelKm?: string;
  description?: string;
  fieldType: SmartFormFieldType;
  position: number;
  required?: boolean;
  defaultValue?: unknown;
  options?: { value: string; label: string; labelKm?: string }[];
  subFields?: FormFieldDef[];
  validation?: {
    min?: number;
    max?: number;
    minLength?: number;
    maxLength?: number;
    regex?: string;
    regexMessage?: string;
    unique?: boolean;
    dateMin?: string;
    dateMax?: string;
    maxFileMb?: number;
  };
  conditionalLogic?: {
    showIf?: ConditionRule[];
    requiredIf?: ConditionRule[];
  };
  calculationFormula?: string;
  lookupDatasetId?: string;
  lookupField?: string;
  isDimension?: boolean;
  isMeasure?: boolean;
}

export interface CrossFieldRule {
  id: string;
  name: string;
  leftField: string;
  operator: 'gt' | 'gte' | 'lt' | 'lte' | 'equals' | 'not_equals';
  rightField?: string;
  rightValue?: number | string;
  message: string;
}

export interface SmartFormDTO {
  id: string;
  slug: string;
  name: string;
  nameKm: string | null;
  description: string | null;
  descriptionKm: string | null;
  category: string;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  currentVersionId: string | null;
  settings: {
    approvalRequired?: boolean;
    allowDrafts?: boolean;
    allowPublicSubmit?: boolean;
    reportingEnabled?: boolean;
  };
  draftSchema: FormFieldDef[];
  draftRules: CrossFieldRule[];
  createdAt: string;
  updatedAt: string;
  pendingApprovals?: number;
  dashboardMapping?: { id: string; title: string; syncedRowCount: number; lastSyncedAt: string | null } | null;
  versions?: { id: string; version: number; schema: FormFieldDef[]; rules: CrossFieldRule[]; changelog: string | null; publishedAt: string }[];
  approvalSteps?: { id?: string; stepOrder: number; name: string; approverRole: string }[];
  permissions?: { id?: string; userId?: string | null; role: string; canCreate: boolean; canEdit: boolean; canSubmit: boolean; canApprove: boolean; canExport: boolean; canView: boolean }[];
  _count?: { submissions: number; versions?: number; approvalSteps?: number };
}

export const FIELD_PALETTE: { type: SmartFormFieldType; icon: string; label: string; labelKm: string; group: string }[] = [
  { type: 'TEXT', icon: 'short_text', label: 'Short Text', labelKm: 'អត្ថបទខ្លី', group: 'Basic' },
  { type: 'LONG_TEXT', icon: 'notes', label: 'Long Text', labelKm: 'អត្ថបទវែង', group: 'Basic' },
  { type: 'INTEGER', icon: 'pin', label: 'Integer', labelKm: 'ចំនួនគត់', group: 'Numbers' },
  { type: 'DECIMAL', icon: 'calculate', label: 'Decimal', labelKm: 'ទសភាគ', group: 'Numbers' },
  { type: 'CURRENCY_USD', icon: 'attach_money', label: 'Currency (USD)', labelKm: 'ប្រាក់ដុល្លារ ($)', group: 'Numbers' },
  { type: 'CURRENCY_KHR', icon: 'payments', label: 'Currency (KHR)', labelKm: 'ប្រាក់រៀល (៛)', group: 'Numbers' },
  { type: 'DATE', icon: 'calendar_today', label: 'Date', labelKm: 'កាលបរិច្ឆេទ', group: 'Date & Contact' },
  { type: 'TIME', icon: 'schedule', label: 'Time', labelKm: 'ម៉ោង', group: 'Date & Contact' },
  { type: 'EMAIL', icon: 'mail', label: 'Email', labelKm: 'អ៊ីមែល', group: 'Date & Contact' },
  { type: 'PHONE', icon: 'call', label: 'Phone', labelKm: 'ទូរស័ព្ទ', group: 'Date & Contact' },
  { type: 'DROPDOWN', icon: 'arrow_drop_down_circle', label: 'Dropdown', labelKm: 'បញ្ជីជ្រើសរើស', group: 'Choices' },
  { type: 'MULTISELECT', icon: 'checklist', label: 'Multiselect', labelKm: 'ជ្រើសរើសច្រើន', group: 'Choices' },
  { type: 'RADIO', icon: 'radio_button_checked', label: 'Radio Group', labelKm: 'ជម្រើសមួយ', group: 'Choices' },
  { type: 'CHECKBOX', icon: 'check_box', label: 'Checkbox', labelKm: 'ប្រអប់ធីក', group: 'Choices' },
  { type: 'FILE', icon: 'attach_file', label: 'File Upload', labelKm: 'ឯកសារភ្ជាប់', group: 'Advanced' },
  { type: 'IMAGE', icon: 'image', label: 'Image Upload', labelKm: 'រូបភាព', group: 'Advanced' },
  { type: 'LOOKUP', icon: 'database', label: 'Dataset Lookup', labelKm: 'ភ្ជាប់ទិន្នន័យ', group: 'Advanced' },
  { type: 'CALCULATED', icon: 'functions', label: 'Calculated Field', labelKm: 'គណនាស្វ័យប្រវត្តិ', group: 'Advanced' },
  { type: 'REPEATING_SECTION', icon: 'table_rows', label: 'Repeating Line Items', labelKm: 'បញ្ជីបន្ថែមជួរ', group: 'Advanced' },
  { type: 'CONDITIONAL_SECTION', icon: 'alt_route', label: 'Conditional Section', labelKm: 'ផ្នែកលក្ខខណ្ឌ', group: 'Advanced' },
];

export function evalClientCondition(rule: ConditionRule, values: Record<string, unknown>): boolean {
  const actual = values[rule.fieldKey];
  const empty = actual === undefined || actual === null || actual === '' || (Array.isArray(actual) && actual.length === 0);
  switch (rule.operator) {
    case 'is_empty':
      return empty;
    case 'not_empty':
      return !empty;
    case 'equals':
      return String(actual ?? '') === String(rule.value ?? '');
    case 'not_equals':
      return String(actual ?? '') !== String(rule.value ?? '');
    case 'gt':
      return Number(actual) > Number(rule.value);
    case 'gte':
      return Number(actual) >= Number(rule.value);
    case 'lt':
      return Number(actual) < Number(rule.value);
    case 'lte':
      return Number(actual) <= Number(rule.value);
    case 'contains':
      return String(actual ?? '').toLowerCase().includes(String(rule.value ?? '').toLowerCase());
    default:
      return true;
  }
}

export function evalClientFormula(formula: string, values: Record<string, unknown>): number | null {
  if (!formula?.trim()) return null;
  try {
    const resolved = formula.replace(/\b(SUM|COUNT)\(\s*([a-zA-Z_][a-zA-Z0-9_.]*)\s*\)/gi, (_m, fn: string, target: string) => {
      if (fn.toUpperCase() === 'COUNT') {
        const arr = values[target];
        return String(Array.isArray(arr) ? arr.length : 0);
      }
      const [sec, sub] = target.split('.');
      const arr = values[sec];
      if (!Array.isArray(arr) || !sub) return '0';
      return String(arr.reduce((a, r) => a + (Number((r as Record<string, unknown>)?.[sub] ?? 0) || 0), 0));
    });
    const tokens: { t: 'n' | 'o' | 'i'; v: string | number }[] = [];
    let i = 0;
    while (i < resolved.length) {
      const c = resolved[i];
      if (/\s/.test(c)) {
        i++;
      } else if (/[0-9.]/.test(c)) {
        let s = '';
        while (i < resolved.length && /[0-9.]/.test(resolved[i])) s += resolved[i++];
        tokens.push({ t: 'n', v: Number(s) });
      } else if ('+-*/()'.includes(c)) {
        tokens.push({ t: 'o', v: c });
        i++;
      } else if (/[a-zA-Z_]/.test(c)) {
        let s = '';
        while (i < resolved.length && /[a-zA-Z0-9_.]/.test(resolved[i])) s += resolved[i++];
        tokens.push({ t: 'i', v: s });
      } else return null;
    }
    let p = 0;
    const prim = (): number => {
      const tk = tokens[p];
      if (!tk) return 0;
      if (tk.t === 'o' && tk.v === '(') {
        p++;
        const v = expr();
        if (tokens[p]?.v === ')') p++;
        return v;
      }
      if (tk.t === 'o' && tk.v === '-') {
        p++;
        return -prim();
      }
      if (tk.t === 'n') {
        p++;
        return Number(tk.v);
      }
      if (tk.t === 'i') {
        p++;
        return Number(values[String(tk.v)] ?? 0) || 0;
      }
      return 0;
    };
    const term = (): number => {
      let l = prim();
      while (tokens[p]?.t === 'o' && (tokens[p].v === '*' || tokens[p].v === '/')) {
        const op = tokens[p++].v;
        const r = prim();
        l = op === '*' ? l * r : r === 0 ? 0 : l / r;
      }
      return l;
    };
    const expr = (): number => {
      let l = term();
      while (tokens[p]?.t === 'o' && (tokens[p].v === '+' || tokens[p].v === '-')) {
        const op = tokens[p++].v;
        const r = term();
        l = op === '+' ? l + r : l - r;
      }
      return l;
    };
    const out = expr();
    return Number.isFinite(out) ? Math.round(out * 100) / 100 : null;
  } catch {
    return null;
  }
}
