import sanitizeHtml from 'sanitize-html';

/**
 * Course descriptions are written in a rich-text editor (or by AI) and shown on a public page,
 * so only simple formatting survives: no scripts, styles, images, iframes or event handlers.
 */
const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: ['p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'h2', 'h3', 'ul', 'ol', 'li', 'blockquote', 'a', 'hr'],
  allowedAttributes: { a: ['href', 'target', 'rel'] },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowProtocolRelative: false,
  // Editors leave empty bullets/paragraphs behind (e.g. an Enter at the end of a list)
  exclusiveFilter: (frame) => ['li', 'p', 'h2', 'h3'].includes(frame.tag) && !frame.text.trim() && !frame.mediaChildren?.length,
  transformTags: {
    a: sanitizeHtml.simpleTransform('a', { target: '_blank', rel: 'noopener noreferrer nofollow' }),
    h1: 'h2',
    h4: 'h3',
  },
};

export function sanitizeRichText(html: string | null | undefined): string | null {
  if (!html) return null;
  const clean = sanitizeHtml(html, OPTIONS).trim();
  return stripTags(clean) ? clean : null; // an editor left empty ("<p></p>") saves as nothing
}

const looksLikeHtml = (s: string) => /<\/?(p|br|ul|ol|li|h2|h3|strong|em|b|i|u|blockquote|a)\b/i.test(s);
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** For display: older plain-text descriptions become paragraphs; HTML is sanitized again on the way out. */
export function toSafeHtml(stored: string | null | undefined): string | null {
  if (!stored) return null;
  if (looksLikeHtml(stored)) return sanitizeRichText(stored);
  return stored
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

export function stripTags(html: string | null | undefined): string {
  return sanitizeHtml(html ?? '', { allowedTags: [], allowedAttributes: {} }).replace(/\s+/g, ' ').trim();
}
