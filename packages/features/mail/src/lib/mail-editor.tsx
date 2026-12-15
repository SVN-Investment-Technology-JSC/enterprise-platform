'use client';

import TiptapImage from '@tiptap/extension-image';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Bold, Italic, Link2, List, ListOrdered, Quote, Redo2, Strikethrough, Underline, Undo2 } from 'lucide-react';
import { useEffect } from 'react';

export interface MailEditorProps {
  readonly value: string;
  readonly onChange: (html: string) => void;
  /** Dán hoặc thả tệp vào thân thư: ảnh nhỏ nhúng thẳng, tệp khác (và ảnh lớn) chuyển thành đính kèm. */
  readonly onFiles?: (files: File[]) => void;
  readonly minHeight?: number;
  readonly autoFocus?: boolean;
  readonly label?: string;
}

const MAX_INLINE_IMAGE = 400 * 1024;

function filesOf(list: DataTransferItemList | FileList | null | undefined): File[] {
  if (!list) return [];
  return [...list].map((item) => ('getAsFile' in item ? item.getAsFile() : (item as File))).filter((file): file is File => Boolean(file));
}

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function Tool({ label, active, disabled, onClick, children }: { label: string; active?: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={`grid h-7 w-7 cursor-pointer place-items-center rounded text-slate-600 hover:bg-slate-200 disabled:cursor-default disabled:opacity-40 ${active ? 'bg-slate-200 text-slate-900' : ''}`}
    >
      {children}
    </button>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  const link = () => {
    const previous = editor.getAttributes('link').href as string | undefined;
    const url = window.prompt('Địa chỉ liên kết (https://...)', previous ?? 'https://');
    if (url === null) return;
    if (url.trim() === '') editor.chain().focus().extendMarkRange('link').unsetLink().run();
    else if (/^(https?:|mailto:)/i.test(url.trim())) editor.chain().focus().extendMarkRange('link').setLink({ href: url.trim() }).run();
  };
  return (
    <div className="flex flex-wrap items-center gap-0.5 border-b border-slate-200 bg-slate-50 px-1.5 py-1" role="toolbar" aria-label="Định dạng">
      <Tool label="Đậm" active={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()}>
        <Bold size={15} />
      </Tool>
      <Tool label="Nghiêng" active={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()}>
        <Italic size={15} />
      </Tool>
      <Tool label="Gạch chân" active={editor.isActive('underline')} onClick={() => editor.chain().focus().toggleUnderline().run()}>
        <Underline size={15} />
      </Tool>
      <Tool label="Gạch ngang" active={editor.isActive('strike')} onClick={() => editor.chain().focus().toggleStrike().run()}>
        <Strikethrough size={15} />
      </Tool>
      <span className="mx-1 h-4 w-px bg-slate-300" />
      <Tool label="Danh sách chấm" active={editor.isActive('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()}>
        <List size={15} />
      </Tool>
      <Tool label="Danh sách số" active={editor.isActive('orderedList')} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
        <ListOrdered size={15} />
      </Tool>
      <Tool label="Trích dẫn" active={editor.isActive('blockquote')} onClick={() => editor.chain().focus().toggleBlockquote().run()}>
        <Quote size={15} />
      </Tool>
      <Tool label="Liên kết" active={editor.isActive('link')} onClick={link}>
        <Link2 size={15} />
      </Tool>
      <span className="mx-1 h-4 w-px bg-slate-300" />
      <Tool label="Hoàn tác" disabled={!editor.can().undo()} onClick={() => editor.chain().focus().undo().run()}>
        <Undo2 size={15} />
      </Tool>
      <Tool label="Làm lại" disabled={!editor.can().redo()} onClick={() => editor.chain().focus().redo().run()}>
        <Redo2 size={15} />
      </Tool>
    </div>
  );
}

/** Trình soạn văn bản của Mail (Tiptap): định dạng cơ bản, liên kết, ảnh dán vào thân, tệp dán/thả thành đính kèm. */
export function MailEditor({ value, onChange, onFiles, minHeight = 220, autoFocus, label = 'Nội dung thư' }: MailEditorProps) {
  const editor = useEditor({
    extensions: [StarterKit.configure({ link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' } } }), TiptapImage.configure({ inline: true, allowBase64: true })],
    content: value,
    immediatelyRender: false,
    autofocus: autoFocus ? 'start' : false,
    editorProps: {
      attributes: { class: 'mail-prose outline-none px-3 py-2 text-[14px] leading-6', 'aria-label': label, style: `min-height:${minHeight}px` },
      handlePaste: (_view, event) => {
        const files = filesOf(event.clipboardData?.files);
        if (!files.length) return false;
        event.preventDefault();
        void handleFiles(files);
        return true;
      },
      handleDrop: (_view, event) => {
        const files = filesOf(event.dataTransfer?.files);
        if (!files.length) return false;
        event.preventDefault();
        void handleFiles(files);
        return true;
      },
    },
    onUpdate: ({ editor: instance }) => onChange(instance.getHTML()),
  });

  async function handleFiles(files: File[]) {
    const attach: File[] = [];
    for (const file of files) {
      if (/^image\/(png|jpe?g|gif|webp)$/i.test(file.type) && file.size <= MAX_INLINE_IMAGE && editor) {
        editor.chain().focus().setImage({ src: await readDataUrl(file), alt: file.name }).run();
      } else attach.push(file);
    }
    if (attach.length) onFiles?.(attach);
  }

  useEffect(() => {
    if (editor && value !== editor.getHTML() && !editor.isFocused) editor.commands.setContent(value, { emitUpdate: false });
  }, [editor, value]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded border border-slate-300 bg-white focus-within:border-blue-500">
      {editor ? <Toolbar editor={editor} /> : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
