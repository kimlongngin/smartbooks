import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { Icon } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { toast } from '@/stores';
import type { FormFieldDef, SmartFormDTO } from './smartFormsTypes';

interface AiDraft {
  name: string;
  nameKm: string;
  description: string;
  category: string;
  approvalRequired: boolean;
  approvalSteps: { stepOrder: number; name: string; approverRole: 'REVIEWER' | 'WORKSPACE_ADMIN' }[];
  fields: FormFieldDef[];
  rules: any[];
  reportingSpec: {
    dimensions: { key: string; label: string }[];
    measures: { key: string; label: string }[];
    kpis: { key: string; label: string }[];
    charts: { id: string; type: string; title: string }[];
  };
  provider: string;
}

const STARTER_PROMPTS = [
  'Create a daily sales form with date, customer, product, quantity, unit price, discount, and payment method.',
  'Create an SME expense claim form with date, department, category, vendor, amount in USD, and receipt image.',
  'Create a daily operations checklist with date, branch, status, value, and notes.',
];

export default function SmartFormCreatePage() {
  const nav = useNavigate();
  const [mode, setMode] = useState<'ai' | 'manual'>('ai');
  const [prompt, setPrompt] = useState(STARTER_PROMPTS[0]);
  const [aiDraft, setAiDraft] = useState<AiDraft | null>(null);

  const [name, setName] = useState('');
  const [nameKm, setNameKm] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('Sales');
  const [approvalRequired, setApprovalRequired] = useState(false);

  const aiMut = useMutation({
    mutationFn: () => api<{ draft: AiDraft; requiresUserReview: boolean }>('/forms/ai-generate', { method: 'POST', body: { prompt } }),
    onSuccess: (res) => {
      setAiDraft(res.draft);
      toast.success(`AI suggested ${res.draft.fields.length} fields — review before saving`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createMut = useMutation({
    mutationFn: (payload: Record<string, unknown>) => api<{ form: SmartFormDTO }>('/forms', { method: 'POST', body: payload }),
    onSuccess: (res) => {
      toast.success('Form draft created — customize fields in Builder');
      nav(`/app/forms/${res.form.id}/builder`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const handleSaveAiDraft = () => {
    if (!aiDraft) return;
    createMut.mutate({
      name: aiDraft.name,
      nameKm: aiDraft.nameKm,
      description: aiDraft.description,
      category: aiDraft.category,
      settings: { approvalRequired: aiDraft.approvalRequired, allowDrafts: true, reportingEnabled: true },
      fields: aiDraft.fields,
      rules: aiDraft.rules,
      approvalSteps: aiDraft.approvalSteps,
    });
  };

  const handleManualCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return toast.error('Form name is required');
    createMut.mutate({
      name: name.trim(),
      nameKm: nameKm.trim() || null,
      description: description.trim() || null,
      category,
      settings: { approvalRequired, allowDrafts: true, reportingEnabled: true },
      fields: [],
      approvalSteps: approvalRequired ? [{ stepOrder: 1, name: 'Manager Approval', approverRole: 'REVIEWER' }] : [],
    });
  };

  return (
    <UserShell breadcrumb="Create Smart Form">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-space-lg py-space-xl">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link to="/app/forms" className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/20 hover:bg-primary hover:text-white">
              <Icon name="arrow_back" className="text-[18px]" />
            </Link>
            <div>
              <h1 className="text-xl font-bold text-on-surface">Create Smart Form</h1>
              <p className="text-xs text-outline">Generate with AI Assistant or start from a blank no-code canvas</p>
            </div>
          </div>
          <div className="inline-flex rounded-full bg-surface-container-lowest p-1 shadow-sm ring-1 ring-outline-variant/20">
            <button type="button" onClick={() => setMode('ai')} className={cx('inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-bold', mode === 'ai' ? 'bg-primary text-white' : 'text-on-surface-variant')}>
              <Icon name="auto_awesome" className="text-[15px]" /> AI Assistant
            </button>
            <button type="button" onClick={() => setMode('manual')} className={cx('inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-bold', mode === 'manual' ? 'bg-primary text-white' : 'text-on-surface-variant')}>
              <Icon name="edit_square" className="text-[15px]" /> Blank Form
            </button>
          </div>
        </div>

        {mode === 'ai' ? (
          <div className="space-y-5">
            <div className="rounded-3xl bg-surface-container-lowest p-6 shadow-sm ring-1 ring-outline-variant/15">
              <label className="text-sm font-bold text-on-surface">Describe your business form &amp; reporting goal</label>
              <textarea
                rows={3}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="e.g. Create a daily sales form with date, customer, product, quantity, unit price, discount, and payment method."
                className="mt-2 w-full rounded-2xl bg-surface-container-low p-4 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
              <div className="mt-3 flex flex-wrap gap-2">
                {STARTER_PROMPTS.map((sp, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setPrompt(sp)}
                    className="rounded-full bg-surface-container-low px-3 py-1 text-[11px] font-semibold text-on-surface-variant hover:bg-primary-fixed hover:text-primary"
                  >
                    {idx === 0 ? 'Daily Sales' : idx === 1 ? 'Expense Claim' : 'Operations Checklist'}
                  </button>
                ))}
              </div>
              <div className="mt-4 flex justify-end">
                <button
                  type="button"
                  disabled={aiMut.isPending || prompt.trim().length < 5}
                  onClick={() => aiMut.mutate()}
                  className="inline-flex h-10 items-center gap-2 rounded-full bg-primary px-6 text-xs font-bold text-white shadow-sm hover:bg-primary-container disabled:opacity-50"
                >
                  <Icon name="auto_awesome" className="text-[17px]" />
                  {aiMut.isPending ? 'Generating Schema…' : 'Generate Form Blueprint'}
                </button>
              </div>
            </div>

            {aiDraft && (
              <div className="space-y-4 rounded-3xl border border-primary/25 bg-surface-container-lowest p-6 shadow-md">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold text-amber-800">
                      Review Required Before Publishing · {aiDraft.provider}
                    </span>
                    <h2 className="mt-1.5 text-lg font-bold text-on-surface">
                      {aiDraft.name} <span className="text-sm font-normal text-outline">({aiDraft.nameKm})</span>
                    </h2>
                    <p className="text-xs text-outline">{aiDraft.description}</p>
                  </div>
                  <button
                    type="button"
                    disabled={createMut.isPending}
                    onClick={handleSaveAiDraft}
                    className="inline-flex h-10 items-center gap-1.5 rounded-full bg-emerald-600 px-5 text-xs font-bold text-white hover:bg-emerald-700"
                  >
                    <Icon name="check" className="text-[17px]" />
                    {createMut.isPending ? 'Saving…' : 'Accept & Open Builder'}
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="rounded-2xl bg-surface-container-low p-4">
                    <div className="text-xs font-bold uppercase text-outline">Suggested Fields ({aiDraft.fields.length})</div>
                    <ul className="mt-2 space-y-1.5 text-xs">
                      {aiDraft.fields.map((f) => (
                        <li key={f.fieldKey} className="flex items-center justify-between rounded-xl bg-surface-container-lowest px-3 py-1.5">
                          <span className="font-semibold text-on-surface">
                            {f.label} {f.required && <span className="text-error">*</span>}
                          </span>
                          <span className="font-code-mono text-[10px] text-primary">
                            {f.fieldType}
                            {f.calculationFormula ? ` = ${f.calculationFormula}` : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="space-y-3 rounded-2xl bg-surface-container-low p-4">
                    <div>
                      <div className="text-xs font-bold uppercase text-outline">Auto-Detected Analytics</div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {aiDraft.reportingSpec.kpis.map((k) => (
                          <span key={k.key} className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-[11px] font-bold text-indigo-800">
                            KPI: {k.label}
                          </span>
                        ))}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {aiDraft.reportingSpec.charts.map((c) => (
                          <span key={c.id} className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                            {c.type}: {c.title}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs font-bold uppercase text-outline">Approval Workflow</div>
                      <p className="mt-1 text-xs text-on-surface">
                        {aiDraft.approvalRequired ? `Enabled (${aiDraft.approvalSteps.map((s) => s.name).join(' → ')})` : 'Direct submission (no approval gate)'}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          <form onSubmit={handleManualCreate} className="space-y-4 rounded-3xl bg-surface-container-lowest p-6 shadow-sm ring-1 ring-outline-variant/15">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className="text-xs font-bold">Form Name (English) *</label>
                <input value={name} onChange={(e) => setName(e.target.value)} required placeholder="e.g. Daily Sales Record" className="mt-1 h-10 w-full rounded-xl bg-surface-container-low px-3.5 text-sm" />
              </div>
              <div>
                <label className="text-xs font-bold">Form Name (Khmer / ខ្មែរ)</label>
                <input value={nameKm} onChange={(e) => setNameKm(e.target.value)} placeholder="កំណត់ត្រាលក់ប្រចាំថ្ងៃ" className="mt-1 h-10 w-full rounded-xl bg-surface-container-low px-3.5 text-sm font-khmer" />
              </div>
            </div>
            <div>
              <label className="text-xs font-bold">Description</label>
              <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} className="mt-1 w-full rounded-xl bg-surface-container-low p-3 text-sm" />
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className="text-xs font-bold">Category</label>
                <select value={category} onChange={(e) => setCategory(e.target.value)} className="mt-1 h-10 w-full rounded-xl bg-surface-container-low px-3 text-sm">
                  {['Sales', 'Finance', 'Inventory', 'HR & Payroll', 'Operations', 'Customer Service', 'General'].map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
              <label className="mt-5 flex items-center gap-2.5 text-xs font-semibold">
                <input type="checkbox" checked={approvalRequired} onChange={(e) => setApprovalRequired(e.target.checked)} className="h-4 w-4 rounded" />
                Require reviewer approval before ETL &amp; Dashboard refresh
              </label>
            </div>
            <div className="flex justify-end pt-2">
              <button type="submit" disabled={createMut.isPending} className="inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-6 text-xs font-bold text-white hover:bg-primary-container">
                <Icon name="arrow_forward" className="text-[16px]" />
                {createMut.isPending ? 'Creating…' : 'Create & Open Builder'}
              </button>
            </div>
          </form>
        )}
      </div>
    </UserShell>
  );
}
