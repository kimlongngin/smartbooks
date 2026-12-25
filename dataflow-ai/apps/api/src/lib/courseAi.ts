import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config';
import { sanitizeRichText } from './richText';

/**
 * "Write with AI" for course descriptions (Short Courses).
 * Uses Claude when ANTHROPIC_API_KEY is set; otherwise a simple built-in template so the button always helps.
 */
export const COURSE_AI_MODEL = 'claude-opus-5-5';

export interface CourseBrief {
  title: string;
  category?: string | null;
  audience?: string | null;
  level?: string | null;
  duration?: string | null;
  outcomes?: string[];
  extra?: string | null;
  tone: 'friendly' | 'professional';
  language: 'en' | 'km' | 'both';
}

export interface CourseDescriptionResult {
  html: string | null;
  htmlKm: string | null;
  source: 'claude' | 'template';
  model: string | null;
}

const KM_MARKER = '===KHMER===';

const SYSTEM = `You write course descriptions for short-course and training-center websites in Cambodia.
Write for the people who might enrol: clear, warm, concrete. Avoid hype, invented facts, prices, dates, certificates or promises that the brief does not give.
Output simple HTML only, using just <p>, <h3>, <ul>, <li>, <strong> and <em>. No <html>, <body>, markdown, code fences or commentary.
Structure: one or two short opening paragraphs; an <h3> "What you will learn" (Khmer: "អ្វីដែលអ្នកនឹងរៀន") with a bullet list; an <h3> "Who this course is for" (Khmer: "វគ្គនេះសម្រាប់អ្នកណា") with a short list or paragraph; end with a one-sentence invitation to register. Keep it under about 220 words per language.
Khmer text must be natural Khmer as written in Cambodia, not a word-for-word translation; keep product names (Excel, Power BI, etc.) in English.`;

function briefText(b: CourseBrief) {
  const lines = [
    `Course title: ${b.title}`,
    b.category && `Category: ${b.category}`,
    b.audience && `Who it is for: ${b.audience}`,
    b.level && `Level: ${b.level}`,
    b.duration && `Length / schedule: ${b.duration}`,
    b.outcomes?.length && `Students will learn:\n${b.outcomes.map((o) => `- ${o}`).join('\n')}`,
    b.extra && `Other notes from the school: ${b.extra}`,
    `Tone: ${b.tone === 'friendly' ? 'friendly and encouraging' : 'professional and clear'}`,
  ];
  return lines.filter(Boolean).join('\n');
}

function instruction(b: CourseBrief) {
  if (b.language === 'en') return 'Write the description in English.';
  if (b.language === 'km') return 'Write the description in Khmer.';
  return `Write the description in English, then a line containing only ${KM_MARKER}, then the same description written naturally in Khmer.`;
}

const stripFences = (s: string) => s.replace(/^```(?:html)?\s*/i, '').replace(/```\s*$/i, '').trim();

export async function generateCourseDescription(b: CourseBrief): Promise<CourseDescriptionResult> {
  if (!config.anthropicApiKey) return templateDescription(b);

  const client = new Anthropic({ apiKey: config.anthropicApiKey });
  // Short marketing copy: low effort keeps it quick; the server-side fallback re-runs the request on
  // another model if this one declines (rare for this kind of text).
  const response = await client.beta.messages.create({
    model: COURSE_AI_MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low' },
    system: SYSTEM,
    messages: [{ role: 'user', content: `${briefText(b)}\n\n${instruction(b)}` }],
  });
  if (response.stop_reason === 'refusal') {
    throw new Error('The AI could not write this description. Please change the brief and try again.');
  }
  const text = response.content
    .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim();
  if (!text) throw new Error('The AI returned an empty description. Please try again.');

  let en: string | null = null;
  let km: string | null = null;
  if (b.language === 'both' && text.includes(KM_MARKER)) {
    const [a, c] = text.split(KM_MARKER);
    en = stripFences(a);
    km = stripFences(c);
  } else if (b.language === 'km') km = stripFences(text);
  else en = stripFences(text);
  return { html: sanitizeRichText(en), htmlKm: sanitizeRichText(km), source: 'claude', model: response.model };
}

/** No AI key on the server: a tidy starter built from the brief, for the school to edit. */
export function templateDescription(b: CourseBrief): CourseDescriptionResult {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const outcomes = (b.outcomes ?? []).filter(Boolean);
  const en = [
    `<p><strong>${esc(b.title)}</strong> is a ${b.level ? `${esc(b.level.toLowerCase())}-level ` : ''}practical course${b.duration ? ` (${esc(b.duration)})` : ''}${b.category ? ` in ${esc(b.category)}` : ''}.</p>`,
    outcomes.length ? `<h3>What you will learn</h3><ul>${outcomes.map((o) => `<li>${esc(o)}</li>`).join('')}</ul>` : '',
    b.audience ? `<h3>Who this course is for</h3><p>${esc(b.audience)}</p>` : '',
    b.extra ? `<p>${esc(b.extra)}</p>` : '',
    '<p>Seats are limited — register online today.</p>',
  ].join('');
  const km = [
    `<p><strong>${esc(b.title)}</strong> គឺជាវគ្គសិក្សាអនុវត្តជាក់ស្តែង${b.duration ? ` (${esc(b.duration)})` : ''}។</p>`,
    outcomes.length ? `<h3>អ្វីដែលអ្នកនឹងរៀន</h3><ul>${outcomes.map((o) => `<li>${esc(o)}</li>`).join('')}</ul>` : '',
    b.audience ? `<h3>វគ្គនេះសម្រាប់អ្នកណា</h3><p>${esc(b.audience)}</p>` : '',
    '<p>កៅអីមានកំណត់ — ចុះឈ្មោះតាមអនឡាញថ្ងៃនេះ។</p>',
  ].join('');
  return {
    html: b.language === 'km' ? null : sanitizeRichText(en),
    htmlKm: b.language === 'en' ? null : sanitizeRichText(km),
    source: 'template',
    model: null,
  };
}
