import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { config } from '../config';
import { logger } from './core';
import { PythonWorker } from './pythonWorker';

/**
 * English ↔ Khmer with the local NLLB-200 (the live meetings' translator), for the AI Sales Agent.
 *
 * Small local LLMs understand a sales chat well in English but write broken Khmer ("សូមប្តឹង" = "please sue").
 * NLLB writes clear Khmer. So for a Khmer customer the agent answers in English and the reply is translated here;
 * numbers are checked so a translation never changes a price.
 */

const SCRIPT = resolve(config.repoRoot, 'scripts', 'meeting', 'text_translate_worker.py');
const NLLB = join(config.meetings.modelsDir, 'NLLB-200-distilled-600M');

export const translationAvailable = () =>
  process.env.AI_AGENT_KHMER !== 'direct' && existsSync(SCRIPT) && existsSync(join(NLLB, 'model.safetensors')) && existsSync(config.meetings.python);

// NLLB-600M float32: ~2.4 GB; ~1.5-3 s a reply on an M2 GPU, 5 s to load.
const worker = new PythonWorker('translate', () => [SCRIPT, '--nllb', NLLB, '--device', config.meetings.device], {
  loadMs: 120_000,
  requestMs: 60_000,
  idleMs: 15 * 60_000,
});

async function translate(texts: string[], source: 'en' | 'km'): Promise<string[]> {
  const r = await worker.request({ texts, source });
  const out = Array.isArray(r.texts) ? (r.texts as unknown[]).map(String) : [];
  if (out.length !== texts.length) throw new Error('The translation came back incomplete');
  return out;
}

// Cambodian places NLLB misreads from Khmer ("សៀមរាប" came back as "Seoul"): given to it in Latin letters.
const PLACES_KM: [string, string][] = [
  ['ភ្នំពេញ', 'Phnom Penh'],
  ['សៀមរាប', 'Siem Reap'],
  ['បាត់ដំបង', 'Battambang'],
  ['ក្រុងព្រះសីហនុ', 'Sihanoukville'],
  ['ព្រះសីហនុ', 'Sihanoukville'],
  ['កំពត', 'Kampot'],
  ['កែប', 'Kep'],
  ['តាកែវ', 'Takeo'],
  ['កណ្ដាល', 'Kandal'],
  ['កណ្តាល', 'Kandal'],
  ['កំពង់ចាម', 'Kampong Cham'],
  ['កំពង់ស្ពឺ', 'Kampong Speu'],
  ['កំពង់ធំ', 'Kampong Thom'],
  ['កំពង់ឆ្នាំង', 'Kampong Chhnang'],
  ['ព្រៃវែង', 'Prey Veng'],
  ['ស្វាយរៀង', 'Svay Rieng'],
  ['ពោធិ៍សាត់', 'Pursat'],
  ['កោះកុង', 'Koh Kong'],
  ['ក្រចេះ', 'Kratie'],
  ['មណ្ឌលគិរី', 'Mondulkiri'],
  ['រតនគិរី', 'Ratanakiri'],
  ['ស្ទឹងត្រែង', 'Stung Treng'],
  ['ព្រះវិហារ', 'Preah Vihear'],
  ['បន្ទាយមានជ័យ', 'Banteay Meanchey'],
  ['ឧត្ដរមានជ័យ', 'Oddar Meanchey'],
  ['ប៉ៃលិន', 'Pailin'],
  ['ត្បូងឃ្មុំ', 'Tbong Khmum'],
];

/**
 * An English reading of a Khmer customer message, for the model to read next to the original. NLLB's Khmer → English
 * is weaker than the other way (about 5 in 8 right in tests), so it is only a hint. Null if not available.
 */
export async function englishGloss(khmer: string): Promise<string | null> {
  if (!translationAvailable() || !khmer.trim()) return null;
  try {
    let text = khmer.slice(0, 600);
    for (const [km, en] of PLACES_KM) text = text.split(km).join(` ${en} `);
    const [en] = await translate([text.replace(/\s+/g, ' ').trim()], 'km');
    return en?.trim() || null;
  } catch (err) {
    logger.warn({ err: (err as Error).message }, '[translate] khmer → english failed');
    return null;
  }
}

/** Short English sentences NLLB gets wrong on their own ("Sure!" → "ធម្មតា!" = "normal!"): said the shop's way. */
const FIXED_SENTENCES: [RegExp, string][] = [
  [/^(?:sure|of course|certainly|absolutely|okay|ok|great|no problem|yes)[!.,]*$/i, 'បានបង!'],
  [/^(?:hi|hello|hey)(?: there)?[!.,]*$/i, 'សួស្តីបង!'],
  [/^(?:thank you|thanks)(?: so much| very much| a lot)?[!.,]*$/i, 'អរគុណបង!'],
  [/^(?:sorry|i'?m sorry)[!.,]*$/i, 'សុំទោសបង។'],
  [/^(?:you'?re welcome)[!.,]*$/i, 'មិនអីទេបង!'],
];
/** A leading "Sure!", "Hi Tola,", "Thank you!" split from the sentence it starts, so it gets the fixed Khmer. */
const OPENER = /^((?:sure|of course|certainly|absolutely|okay|ok|great|no problem|yes|hi|hello|hey|thank you|thanks)(?: so much| very much)?)(?:\s+[A-Z][\p{L}'-]*)?\s*[!,.]\s+/iu;

/** A customer in a Cambodian shop chat is "បង"; NLLB writes "អ្នក" ("you", formal and distant). */
const ADDRESS: [RegExp, string][] = [
  [/(របស់|ឱ្យ|ឲ្យ|អោយ|ជូន|ជាមួយ|សម្រាប់|ទាក់ទង|ប្រាប់|សួរ|ជួយ|ផ្ញើទៅ|តើ)\s*អ្នក/g, '$1បង'],
  [/អ្នក(?=\s*(?:ចង់|អាច|ត្រូវការ|ចូលចិត្ត|មាន|បាន|នឹង|គួរ|ត្រូវ|វិញ|ដែរ|ទេ|ណា))/g, 'បង'],
  [/^អ្នក/g, 'បង'],
];

/**
 * Shop words NLLB-600M gets wrong, sometimes changing the meaning (tested): "discount" → "ការដីសម្បទាន" (land
 * concession), "order" → "បទបញ្ជា" (a command), "in stock" → "ក្នុងចម្ការ" (in the plantation), "out of stock" →
 * "វាបានចប់" (it ended), "delivery" → "ការផ្គត់ផ្គង់" (supply), "cash on delivery is not available" → "free delivery
 * is not available". Each is swapped for a code NLLB copies through untouched (like "KHQR"), then for the shop's
 * Khmer word. Longest phrases first.
 */
const TERMS: [RegExp, string, string][] = [
  [/\bcash on delivery\b|\bCOD\b/gi, 'QXCOD', 'ការបង់ប្រាក់ពេលទទួលទំនិញ'],
  [/\b(?:delivery|shipping) (?:fees?|charges?|costs?)\b/gi, 'QXDELIVFEE', 'ថ្លៃដឹកជញ្ជូន'],
  [/\bfree (?:delivery|shipping)\b/gi, 'QXFREEDELIV', 'ការដឹកជញ្ជូនឥតគិតថ្លៃ'],
  [/\b(?:delivery|shipping)\b/gi, 'QXDELIV', 'ការដឹកជញ្ជូន'],
  [/\bdeliver(?:ed)?\b|\bship(?:ped)?\b/gi, 'QXDELIVERV', 'ដឹកជូន'],
  [/\bpick(?:-| )?(?:it )?up(?: (?:at|from|in) (?:the |our )?(?:shop|store))?\b/gi, 'QXPICKUP', 'មកយកនៅហាង'],
  [/\b(?:out of stock|sold out)\b/gi, 'QXOOS', 'អស់ពីស្តុក'],
  [/\bleft in stock\b/gi, 'QXLEFT', 'នៅសល់ក្នុងស្តុក'],
  [/\b(?:available )?in stock\b/gi, 'QXINSTOCK', 'ក្នុងស្តុក'],
  [/\bdiscounts?\b/gi, 'QXDISC', 'ការបញ្ចុះតម្លៃ'],
  [/\b(?:proceed with|go ahead with|place|make) (?:an?|the|your|this) order\b/gi, 'QXORDER', 'បញ្ជាទិញ'],
  [/\b(?:your|the|an?|this|my|our|new) orders?\b/gi, 'QXORDERN', 'ការបញ្ជាទិញ'],
  [/\border(?:ed)?\b/gi, 'QXORDER', 'បញ្ជាទិញ'],
  [/\bfree\b/gi, 'QXFREE', 'ឥតគិតថ្លៃ'],
  [/\boffice work\b/gi, 'QXOFFICEWORK', 'ការងារការិយាល័យ'],
  [/\boffices?\b/gi, 'QXOFFICE', 'ការិយាល័យ'],
  [/\blighter\b/gi, 'QXLIGHTER', 'ស្រាលជាង'],
  [/\bcolleagues?\b/gi, 'QXSTAFF', 'បុគ្គលិក'],
  // Tested 2026-12-17: "stock transfers with approval" came back as "transfer profit by licence".
  [/\bstock transfers?\b/gi, 'QXTRANSFER', 'ការផ្ទេរស្តុក'],
  [/\b(?:approvals?|approved)\b/gi, 'QXAPPROVAL', 'ការអនុម័ត'],
  [/\bin[- ]transit\b/gi, 'QXTRANSIT', 'ទំនិញកំពុងដឹក'],
  [/\bbranch(?:es)?\b/gi, 'QXBRANCH', 'សាខា'],
  [/\bwarehouses?\b/gi, 'QXWAREHOUSE', 'ឃ្លាំង'],
  // After the "in stock" / "stock transfer" phrases: "stock" alone came back as "ភាគហ៊ុន" (company shares).
  [/\bstock\b/gi, 'QXSTOCK', 'ស្តុក'],
  [/\b(?:inquir(?:y|ies)|enquir(?:y|ies))\b/gi, 'QXINQUIRY', 'សំណួរ'],
  [/\b(?:table (?:booking|reservation)s?|reservations?)\b/gi, 'QXBOOKING', 'ការកក់តុ'],
];
/**
 * What NLLB actually sees: a meaningless code such as "QXBD". A readable code is not safe: "QXSTAFF" came back as
 * "បុគ្គលិក QXSFF", NLLB translating the English word inside it.
 */
const LETTERS = 'BCDFGHJKLMNPRSTVWZ';
const KEYS = [...new Set(TERMS.map(([, key]) => key))];
const OPAQUE = new Map(KEYS.map((key, i) => [key, `QX${LETTERS[Math.floor(i / LETTERS.length)]}${LETTERS[i % LETTERS.length]}`]));
const KEY_OF = new Map([...OPAQUE].map(([key, code]) => [code, key]));
const op = (key: string) => OPAQUE.get(key)!;
const lockTerms = (english: string) => TERMS.reduce((t, [re, key]) => t.replace(re, ` ${op(key)} `), english).replace(/\s{2,}/g, ' ').trim();
const codesIn = (text: string) => (text.match(/QX[A-Z]+/g) ?? []).sort().join(' ');
/** Puts the Khmer words in; null when NLLB lost or changed a code (then the sentence's meaning is not safe). */
function unlockTerms(khmer: string, locked: string): string | null {
  if (codesIn(khmer) !== codesIn(locked)) return null;
  const t = khmer
    // "វាជា QXOOS" (it is out-of-stock), "គឺជា QXFREE", "តម្លៃ QXDELIVFEE": the Khmer word already says it.
    .replace(new RegExp(`(?:គឺ)?ជា\\s*${op('QXINSTOCK')}`, 'g'), 'មានក្នុងស្តុក')
    .replace(new RegExp(`(?:គឺ)?ជា\\s*(${op('QXOOS')}|${op('QXFREE')}|${op('QXLIGHTER')})`, 'g'), '$1')
    .replace(new RegExp(`តម្លៃ\\s*(${op('QXDELIVFEE')})`, 'g'), '$1')
    .replace(new RegExp(`(?:បញ្ចូល\\S{0,6}\\s*)?ទៅក្នុង\\s*(${op('QXORDER')})`, 'g'), '$1')
    .replace(/QX[A-Z]+/g, (code) => TERMS.find(([, key]) => key === KEY_OF.get(code))?.[2] ?? code);
  // NLLB sometimes says a word twice around a code ("បុគ្គលិកបុគ្គលិក").
  return TERMS.reduce((acc, [, , km]) => acc.split(km + km).join(km).split(`${km} ${km}`).join(km), t);
}

const KM_DIGITS = /[០-៩]/g;
const amounts = (text: string) =>
  [...text.replace(KM_DIGITS, (d) => String(d.charCodeAt(0) - 0x17e0)).matchAll(/\d[\d,]*(?:\.\d+)?/g)]
    .map((m) => Number(m[0].replace(/,/g, '')))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b)
    .join(' ');

/** Khmer written like a person: no spaces between Khmer words, "បង" for the customer, "។" after a Khmer sentence. */
export function politeKhmer(text: string) {
  let t = text.replace(/([ក-៿᧠-᧿])\s+(?=[ក-៿᧠-᧿])/g, '$1');
  for (const [re, to] of ADDRESS) t = t.replace(re, to);
  return t
    .replace(/^អរគុណ(?=[!។\s]|$)/, 'អរគុណបង')
    .replace(/([ក-៿])\s*\.(?=\s|$)/g, '$1។')
    .replace(/\s+([?!។,])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
    // A Khmer sentence ends with "។" ("។" is itself in the Khmer block, so test the punctuation, not the letters).
    .replace(/(?<![។៕?!？！.:])$/, '។');
}

/**
 * The agent's English reply in Khmer. Each sentence is translated on its own; a sentence whose numbers came back
 * different (a price, a quantity) stays in English, so a translation never changes what the shop offered.
 * Null when translation is not available or failed: the caller then keeps its own way of answering.
 */
export async function khmerFromEnglish(english: string, keep: string[] = []): Promise<string | null> {
  if (!translationAvailable() || !english.trim()) return null;
  try {
    const lines = english.split('\n');
    const work: { line: number; text: string; fixed?: string }[] = [];
    lines.forEach((line, i) => {
      let rest = line.trim();
      for (let guard = 0; guard < 3; guard++) {
        const m = rest.match(OPENER);
        if (!m) break;
        work.push({ line: i, text: m[0], fixed: FIXED_SENTENCES.find(([re]) => re.test(`${m[1]}!`))?.[1] });
        rest = rest.slice(m[0].length);
      }
      for (const sentence of rest.split(/(?<=[.!?])\s+(?=[A-Z0-9"'$])/)) {
        if (!sentence.trim()) continue;
        work.push({ line: i, text: sentence.trim(), fixed: FIXED_SENTENCES.find(([re]) => re.test(sentence.trim()))?.[1] });
      }
    });
    const todo = work.filter((w) => !w.fixed);
    // Product names stay exactly as in the catalogue ("Anker USB-C Hub" came back as "ទីតាំង Anker", location Anker).
    const names = [...new Set(keep.map((n) => n.trim()).filter((n) => n.length >= 3))].sort((a, b) => b.length - a.length).slice(0, 40);
    const lockNames = (t: string) =>
      names.reduce((acc, name, k) => acc.replace(new RegExp(`(?<![\\p{L}\\d])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\d])`, 'giu'), ` QZ${String.fromCharCode(65 + (k % 26))}${String.fromCharCode(65 + Math.floor(k / 26))} `), t);
    const nameOf = (code: string) => {
      const k = code.charCodeAt(2) - 65 + (code.charCodeAt(3) - 65) * 26;
      return names[k] ?? code;
    };
    const locked = todo.map((w) => lockTerms(lockNames(w.text)));
    const done = todo.length ? await translate(locked, 'en') : [];
    todo.forEach((w, i) => {
      const nameCodes = (t: string) => (t.match(/QZ[A-Z]{2}/g) ?? []).sort().join(' ');
      const out = done[i] ?? '';
      const unlocked =
        nameCodes(out) === nameCodes(locked[i]) ? unlockTerms(out.replace(/QZ[A-Z]{2}/g, (c) => ` ${nameOf(c)} `), locked[i].replace(/QZ[A-Z]{2}/g, '')) : null;
      const km = unlocked === null ? '' : politeKhmer(unlocked);
      w.fixed = km && amounts(km) === amounts(w.text) && /[ក-៿]/.test(km) ? km : w.text;
    });
    return lines
      .map((_, i) =>
        work
          .filter((w) => w.line === i)
          .map((w) => w.fixed)
          .join(' '),
      )
      .join('\n')
      .trim();
  } catch (err) {
    logger.warn({ err: (err as Error).message }, '[translate] english → khmer failed');
    return null;
  }
}
