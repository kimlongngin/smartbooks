import { Router } from 'express';
import { aiLimitReply, useAiReply } from '../lib/planLimits';
import type { CompanyRole } from '@dataflow/shared';
import { ah, HttpError } from '../lib/core';
import { config } from '../config';
import { isLocalVoiceAsrAvailable, transcribeLocalAudio } from '../lib/localVoiceAsr';
import { searchKnowledge } from '../lib/ragService';
import { isAdmin, requireAuth } from '../middleware/auth';
import { resolveActiveCompany } from '../middleware/company';
import { resolveMobileAccess, type MobileAccess } from '../lib/mobileAccess';
import { assistantFacts, answerAssistant, type AssistantTurn } from '../lib/mobileAssistant';
import { assistantExtras } from '../lib/assistantBlocks';
import { companyKnowledgeFacts, entityLookupFacts } from '../lib/assistantKnowledge';
import { WEB_SUGGESTIONS, WEB_TOPICS, hrFacts, payablesFacts, toWebLinks, webExtras, type WebPersona } from '../lib/webAssistant';

/**
 * "Ask AI" on the web dashboard: owners/admins, HR officers, accountants, sellers and employees ask about
 * their own data in plain words (English or Khmer). Each person only gets the views their access allows;
 * the server picks the facts and tables, the local model only phrases the short answer.
 */
export const webAssistantRouter = Router();

const LABEL: Record<WebPersona, { en: string; km: string }> = {
  OWNER: { en: 'Whole business', km: 'អាជីវកម្មទាំងមូល' },
  HR: { en: 'HR & team', km: 'ធនធានមនុស្ស' },
  ACCOUNTANT: { en: 'Accounting & money', km: 'គណនេយ្យ' },
  SALES: { en: 'My sales', km: 'ការលក់របស់ខ្ញុំ' },
  EMPLOYEE: { en: 'My work', km: 'ការងាររបស់ខ្ញុំ' },
};

function webPersonas(access: MobileAccess) {
  const canHr = !access.essOnly && (access.isManager || Boolean(access.modules.payroll_hr?.canRead));
  const canFinance = !access.essOnly && (access.isManager || Boolean(access.modules.accounting_finance?.canRead));
  const list: WebPersona[] = [];
  if (access.personas.includes('OWNER')) list.push('OWNER');
  if (canHr && !access.isManager) list.push('HR');
  if (access.personas.includes('ACCOUNTANT') && !access.isManager) list.push('ACCOUNTANT');
  if (access.personas.includes('SALES') && !access.isManager) list.push('SALES');
  if (access.personas.includes('EMPLOYEE')) list.push('EMPLOYEE');
  return { list, canHr, canFinance };
}

async function loadAccess(req: Parameters<typeof resolveActiveCompany>[0]) {
  const company = await resolveActiveCompany(req, { required: true });
  const role = (company!.role ?? 'VIEWER') as CompanyRole;
  const access = await resolveMobileAccess({ companyId: company!.id, userId: req.user!.id, role, platformAdmin: isAdmin(req) });
  return { company: company!, access, ...webPersonas(access) };
}

webAssistantRouter.get(
  '/context',
  requireAuth,
  ah(async (req, res) => {
    const { list } = await loadAccess(req);
    res.json({
      personas: list.map((p) => ({ code: p, label: LABEL[p], suggestions: WEB_SUGGESTIONS[p] })),
      defaultPersona: list[0] ?? null,
    });
  }),
);

webAssistantRouter.post(
  '/transcribe',
  requireAuth,
  ah(async (req, res) => {
    const audioBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64.trim() : '';
    const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType.trim() : 'audio/webm';
    const rawHint = typeof req.body?.languageHint === 'string' ? req.body.languageHint.toLowerCase() : 'auto';
    const hint: 'auto' | 'km' | 'en' | 'zh' = rawHint.startsWith('km') ? 'km' : rawHint.startsWith('zh') ? 'zh' : rawHint.startsWith('en') ? 'en' : 'auto';
    if (!audioBase64) throw new HttpError(400, 'audioBase64 is required');

    // 1. Prefer local Khmer_Whisper_Final + Whisper-large-v3-turbo (100% offline, best Khmer accuracy)
    if (isLocalVoiceAsrAvailable()) {
      const out = await transcribeLocalAudio({ audioBase64, mimeType, hint });
      return res.json({ ...out, engine: hint === 'km' || out.language === 'km' ? 'khmer-whisper' : 'whisper-turbo' });
    }

    // 2. Fallback to Gemini multimodal ASR if GEMINI_API_KEY is configured
    if (!config.geminiApiKey) {
      throw new HttpError(503, 'Server ASR is not configured');
    }
    const prompt =
      hint === 'auto'
        ? 'Listen to this audio carefully. Detect whether the speaker is speaking Khmer, English, or Chinese (Mandarin), and transcribe the speech accurately in its original spoken language and script. Respond ONLY as strict JSON: {"language":"km"|"en"|"zh","text":"<exact transcript>"}.'
        : `Transcribe this audio accurately in ${hint}. Respond ONLY as strict JSON: {"language":"${hint}","text":"<exact transcript>"}.`;

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiModel || 'gemini-2.5-flash')}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`;
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              { text: prompt },
              { inlineData: { mimeType, data: audioBase64 } },
            ],
          },
        ],
        generationConfig: { temperature: 0, responseMimeType: 'application/json' },
      }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!r.ok) {
      throw new HttpError(502, `Transcription provider returned ${r.status}`);
    }
    const body = (await r.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const rawText = body.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    let parsed: { language?: string; text?: string } = {};
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = { text: rawText.trim() };
    }
    const text = (parsed.text ?? '').trim();
    const detected =
      parsed.language === 'km' || /[ក-៿]/.test(text)
        ? 'km'
        : parsed.language === 'zh' || /[\u4E00-\u9FFF]/.test(text)
          ? 'zh'
          : 'en';
    res.json({ text, language: detected });
  }),
);

webAssistantRouter.post(
  '/chat',
  requireAuth,
  ah(async (req, res) => {
    const u = req.user!;
    const { company, access, list, canHr, canFinance } = await loadAccess(req);
    const question = String(req.body?.message ?? '').trim().slice(0, 1000);
    if (!question) throw new HttpError(400, 'Message is required');
    const asked = typeof req.body?.persona === 'string' ? (req.body.persona.toUpperCase() as WebPersona) : null;
    // Only ever a view this person really holds.
    const persona = asked && list.includes(asked) ? asked : list[0];
    if (!persona) throw new HttpError(403, 'Your account has no access in this company yet. Ask your admin.');
    const km = /[ក-៿]/.test(question);

    const history: AssistantTurn[] = (Array.isArray(req.body?.history) ? req.body.history : [])
      .filter((t: unknown): t is { role: string; content: string } => Boolean(t) && typeof (t as { content?: unknown }).content === 'string')
      .map((t: { role: string; content: string }) => ({ role: t.role === 'assistant' ? ('assistant' as const) : ('user' as const), content: t.content }))
      .slice(-6);

    // Facts for the model
    const base = { companyId: company.id, userId: u.id, employeeId: access.employeeId };
    const facts: string[] =
      persona === 'HR'
        ? await hrFacts(company.id)
        : persona === 'OWNER'
          ? [...(await assistantFacts({ ...base, persona: 'OWNER' })), ...(await payablesFacts(company.id))]
          : persona === 'ACCOUNTANT'
            ? [...(await assistantFacts({ ...base, persona: 'ACCOUNTANT' })), ...(await payablesFacts(company.id))]
            : await assistantFacts({ ...base, persona });

    // Tables: HR and money views first, then the shared sales/stock/self-service tables
    const web = await webExtras({ persona, companyId: company.id, question, canHr, canFinance });
    let blocks = web.blocks;
    let extraFacts = web.facts;
    let followUps = web.followUps;
    let policyReply: string | null = null;
    if (!web.answered) {
      if (persona === 'HR') {
        if (WEB_TOPICS.money.test(question) || WEB_TOPICS.bills.test(question)) {
          policyReply = km
            ? 'តួលេខលក់ និងលុយដែលអតិថិជនជំពាក់ មិនមែនជាផ្នែកនៃការមើលរបស់ HR ទេ។'
            : 'Sales figures and money customers owe are not part of the HR view. Ask about attendance, leave, overtime, staff claims or payroll.';
        }
      } else {
        const shared = await assistantExtras({ persona, access, companyId: company.id, userId: u.id, employeeId: access.employeeId, question });
        blocks = [...blocks, ...shared.blocks];
        extraFacts = [...extraFacts, ...shared.facts];
        followUps = [...followUps, ...shared.followUps];
        policyReply = shared.policyReply;
      }
    }
    blocks = toWebLinks(blocks);
    followUps = [...new Set(followUps)].slice(0, 3);

    if (policyReply) {
      return res.json({ reply: policyReply, source: 'policy', persona, blocks: blocks.filter((b) => b.type !== 'notice'), followUps: [] });
    }
    const [knowledgeFacts, lookupFacts, ragHits] = await Promise.all([
      companyKnowledgeFacts({ companyId: company.id, persona, access, userId: u.id }),
      entityLookupFacts({ companyId: company.id, persona, access, question }),
      searchKnowledge({
        query: question,
        companyId: company.id,
        scopes: ['NEXORA_SYSTEM', 'GLOBAL_BUSINESS', 'COMPANY_INTERNAL'],
        topK: 3,
      }).catch(() => ({ hits: [] })),
    ]);
    const ragFacts = ragHits.hits
      .filter((h) => h.hybridScore >= 0.25)
      .map((h) => `Knowledge [${h.title}]: ${h.content.slice(0, 320)}`);
    if (!(await useAiReply(company.id))) {
      return res.json({ reply: aiLimitReply(km), source: 'policy', persona, blocks, followUps: [] });
    }
    const answer = await answerAssistant({
      persona: persona === 'HR' ? 'HR' : persona,
      surface: 'web',
      companyName: company.name,
      userName: u.name,
      question,
      history,
      facts: [...facts, ...knowledgeFacts, ...lookupFacts, ...ragFacts, ...extraFacts],
      hasBlocks: blocks.some((b) => b.type === 'table' || b.type === 'products'),
    });
    res.json({ ...answer, persona, blocks, followUps });
  }),
);
