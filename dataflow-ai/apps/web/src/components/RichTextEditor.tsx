import { useEffect } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Icon } from './ui';
import { cx } from '@/lib/format';

/**
 * Simple rich-text editor (TipTap, MIT licence) for course descriptions: headings, bold/italic/underline,
 * lists, quotes and links. Produces HTML; the server keeps only safe tags.
 */
export function RichTextEditor({ value, onChange, label, minHeight = '9rem' }: { value: string; onChange: (html: string) => void; label: string; minHeight?: string }) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        code: false,
        codeBlock: false,
        link: { openOnClick: false, autolink: true, defaultProtocol: 'https' },
      }),
    ],
    content: value || '',
    shouldRerenderOnTransaction: true, // keep toolbar buttons in step with the cursor
    editorProps: { attributes: { class: 'rich-text text-sm text-on-surface', 'aria-label': label, role: 'textbox', 'aria-multiline': 'true' } },
    onUpdate: ({ editor: ed }) => onChange(ed.isEmpty ? '' : ed.getHTML()),
  });

  // Content set from outside (opening another course, "Write with AI") replaces what's in the editor
  useEffect(() => {
    if (!editor) return;
    const current = editor.isEmpty ? '' : editor.getHTML();
    if ((value || '') !== current) editor.commands.setContent(value || '', { emitUpdate: false });
  }, [value, editor]);

  return (
    <div className="rich-editor overflow-hidden rounded-xl bg-surface-container-low ring-1 ring-outline-variant/30 focus-within:ring-2 focus-within:ring-primary">
      {editor && <Toolbar editor={editor} />}
      <div style={{ minHeight }}>
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  const btn = (active: boolean) => cx('flex h-7 min-w-7 items-center justify-center rounded-md px-1.5 text-[12px] font-bold', active ? 'bg-primary text-white' : 'text-on-surface-variant hover:bg-surface-container');
  const chain = () => editor.chain().focus();
  const setLink = () => {
    const prev = editor.getAttributes('link').href as string | undefined;
    const href = window.prompt('Link address (https://…)', prev ?? 'https://');
    if (href === null) return;
    if (!href.trim() || href.trim() === 'https://') chain().extendMarkRange('link').unsetLink().run();
    else chain().extendMarkRange('link').setLink({ href: href.trim() }).run();
  };
  return (
    // onMouseDown preventDefault: clicking a button keeps the cursor (and what you type next) in the editor
    <div className="flex flex-wrap items-center gap-0.5 border-b border-outline-variant/20 bg-white/60 px-1.5 py-1" role="toolbar" aria-label="Formatting" onMouseDown={(e) => e.preventDefault()}>
      <button type="button" title="Heading" aria-label="Heading" className={btn(editor.isActive('heading', { level: 2 }))} onClick={() => chain().toggleHeading({ level: 2 }).run()}>H2</button>
      <button type="button" title="Sub-heading" aria-label="Sub-heading" className={btn(editor.isActive('heading', { level: 3 }))} onClick={() => chain().toggleHeading({ level: 3 }).run()}>H3</button>
      <span className="mx-0.5 h-5 w-px bg-outline-variant/40" />
      <button type="button" title="Bold" aria-label="Bold" className={btn(editor.isActive('bold'))} onClick={() => chain().toggleBold().run()}><Icon name="format_bold" className="text-[16px]" /></button>
      <button type="button" title="Italic" aria-label="Italic" className={btn(editor.isActive('italic'))} onClick={() => chain().toggleItalic().run()}><Icon name="format_italic" className="text-[16px]" /></button>
      <button type="button" title="Underline" aria-label="Underline" className={btn(editor.isActive('underline'))} onClick={() => chain().toggleUnderline().run()}><Icon name="format_underlined" className="text-[16px]" /></button>
      <span className="mx-0.5 h-5 w-px bg-outline-variant/40" />
      <button type="button" title="Bullet list" aria-label="Bullet list" className={btn(editor.isActive('bulletList'))} onClick={() => chain().toggleBulletList().run()}><Icon name="format_list_bulleted" className="text-[16px]" /></button>
      <button type="button" title="Numbered list" aria-label="Numbered list" className={btn(editor.isActive('orderedList'))} onClick={() => chain().toggleOrderedList().run()}><Icon name="format_list_numbered" className="text-[16px]" /></button>
      <button type="button" title="Quote" aria-label="Quote" className={btn(editor.isActive('blockquote'))} onClick={() => chain().toggleBlockquote().run()}><Icon name="format_quote" className="text-[16px]" /></button>
      <button type="button" title="Link" aria-label="Link" className={btn(editor.isActive('link'))} onClick={setLink}><Icon name="link" className="text-[16px]" /></button>
      <span className="mx-0.5 h-5 w-px bg-outline-variant/40" />
      <button type="button" title="Undo" aria-label="Undo" className={btn(false)} disabled={!editor.can().undo()} onClick={() => chain().undo().run()}><Icon name="undo" className="text-[16px]" /></button>
      <button type="button" title="Redo" aria-label="Redo" className={btn(false)} disabled={!editor.can().redo()} onClick={() => chain().redo().run()}><Icon name="redo" className="text-[16px]" /></button>
    </div>
  );
}

/** Plain-text preview of rich text (course cards, lists). */
export const htmlToText = (html: string | null | undefined) => {
  if (!html) return '';
  // DOMParser builds an inert document: no scripts run and no images load. Blocks are separated by spaces.
  const spaced = html.replace(/<\/(p|h2|h3|li|blockquote)>|<br\s*\/?>/gi, (m) => `${m} `);
  const text = new DOMParser().parseFromString(spaced, 'text/html').body.textContent ?? '';
  return text.replace(/\s+/g, ' ').trim();
};
