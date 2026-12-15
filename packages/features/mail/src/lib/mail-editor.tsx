'use client';

import Highlight from '@tiptap/extension-highlight';
import TiptapImage from '@tiptap/extension-image';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import TextAlign from '@tiptap/extension-text-align';
import { Color, FontSize, TextStyle } from '@tiptap/extension-text-style';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, Highlighter, ImagePlus, Italic, Link2, List, ListOrdered, Palette, Quote, Redo2, Strikethrough, Table2, Type, Underline, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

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

const COLORS = ['#000000', '#475569', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#db2777'];
const HIGHLIGHTS = ['#fef08a', '#bbf7d0', '#bfdbfe', '#fbcfe8', '#fed7aa', '#e2e8f0'];
const SIZES = [
  { label: 'Nhỏ', value: '12px' },
  { label: 'Thường', value: '14px' },
  { label: 'Vừa', value: '16px' },
  { label: 'Lớn', value: '20px' },
  { label: 'Rất lớn', value: '26px' },
];

function Popover({ label, icon, children }: { label: string; icon: ReactNode; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <Tool label={label} onClick={() => setOpen((value) => !value)} active={open}>
        {icon}
      </Tool>
      {open ? <div className="absolute left-0 top-8 z-30 rounded-md border border-slate-200 bg-white p-1.5 shadow-lg">{children(() => setOpen(false))}</div> : null}
    </div>
  );
}

function Swatches({ colors, onPick, onClear }: { colors: readonly string[]; onPick: (color: string) => void; onClear: () => void }) {
  return (
    <div className="w-36">
      <div className="grid grid-cols-5 gap-1">
        {colors.map((color) => (
          <button key={color} type="button" aria-label={`Màu ${color}`} className="h-5 w-5 cursor-pointer rounded border border-slate-300" style={{ background: color }} onMouseDown={(event) => event.preventDefault()} onClick={() => onPick(color)} />
        ))}
      </div>
      <button type="button" className="mt-1.5 w-full cursor-pointer rounded px-1 py-0.5 text-left text-[12px] text-slate-600 hover:bg-slate-100" onMouseDown={(event) => event.preventDefault()} onClick={onClear}>
        Bỏ màu
      </button>
    </div>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  const image = useRef<HTMLInputElement>(null);
  const link = () => {
    const previous = editor.getAttributes('link').href as string | undefined;
    const url = window.prompt('Địa chỉ liên kết (https://...)', previous ?? 'https://');
    if (url === null) return;
    if (url.trim() === '') editor.chain().focus().extendMarkRange('link').unsetLink().run();
    else if (/^(https?:|mailto:)/i.test(url.trim())) editor.chain().focus().extendMarkRange('link').setLink({ href: url.trim() }).run();
  };
  const inTable = editor.isActive('table');
  return (
    <div className="flex flex-wrap items-center gap-0.5 border-b border-slate-200 bg-slate-50 px-1.5 py-1" role="toolbar" aria-label="Định dạng">
      <Popover label="Cỡ chữ" icon={<Type size={15} />}>
        {(close) => (
          <ul className="w-28">
            {SIZES.map((size) => (
              <li key={size.value}>
                <button
                  type="button"
                  className="w-full cursor-pointer rounded px-2 py-1 text-left hover:bg-slate-100"
                  style={{ fontSize: size.value }}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    editor.chain().focus().setFontSize(size.value).run();
                    close();
                  }}
                >
                  {size.label}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Popover>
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
      <Popover label="Màu chữ" icon={<Palette size={15} />}>
        {(close) => (
          <Swatches
            colors={COLORS}
            onPick={(color) => {
              editor.chain().focus().setColor(color).run();
              close();
            }}
            onClear={() => {
              editor.chain().focus().unsetColor().run();
              close();
            }}
          />
        )}
      </Popover>
      <Popover label="Màu nền chữ" icon={<Highlighter size={15} />}>
        {(close) => (
          <Swatches
            colors={HIGHLIGHTS}
            onPick={(color) => {
              editor.chain().focus().setHighlight({ color }).run();
              close();
            }}
            onClear={() => {
              editor.chain().focus().unsetHighlight().run();
              close();
            }}
          />
        )}
      </Popover>
      <span className="mx-1 h-4 w-px bg-slate-300" />
      <Tool label="Căn trái" active={editor.isActive({ textAlign: 'left' })} onClick={() => editor.chain().focus().setTextAlign('left').run()}>
        <AlignLeft size={15} />
      </Tool>
      <Tool label="Căn giữa" active={editor.isActive({ textAlign: 'center' })} onClick={() => editor.chain().focus().setTextAlign('center').run()}>
        <AlignCenter size={15} />
      </Tool>
      <Tool label="Căn phải" active={editor.isActive({ textAlign: 'right' })} onClick={() => editor.chain().focus().setTextAlign('right').run()}>
        <AlignRight size={15} />
      </Tool>
      <Tool label="Căn đều" active={editor.isActive({ textAlign: 'justify' })} onClick={() => editor.chain().focus().setTextAlign('justify').run()}>
        <AlignJustify size={15} />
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
      <Popover label="Bảng" icon={<Table2 size={15} />}>
        {(close) => (
          <ul className="w-44 text-[13px]">
            {[
              { label: 'Chèn bảng 3 × 3', run: () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(), when: true },
              { label: 'Thêm hàng bên dưới', run: () => editor.chain().focus().addRowAfter().run(), when: inTable },
              { label: 'Thêm cột bên phải', run: () => editor.chain().focus().addColumnAfter().run(), when: inTable },
              { label: 'Xoá hàng', run: () => editor.chain().focus().deleteRow().run(), when: inTable },
              { label: 'Xoá cột', run: () => editor.chain().focus().deleteColumn().run(), when: inTable },
              { label: 'Xoá bảng', run: () => editor.chain().focus().deleteTable().run(), when: inTable },
            ].map((item) => (
              <li key={item.label}>
                <button
                  type="button"
                  disabled={!item.when}
                  className="w-full cursor-pointer rounded px-2 py-1 text-left hover:bg-slate-100 disabled:cursor-default disabled:opacity-40"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    item.run();
                    close();
                  }}
                >
                  {item.label}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Popover>
      <input
        ref={image}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        hidden
        onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          if (file.size > MAX_INLINE_IMAGE) return void window.alert('Ảnh nhúng tối đa 400 KB. Ảnh lớn hơn hãy đính kèm như tệp.');
          editor.chain().focus().setImage({ src: await readDataUrl(file), alt: file.name }).run();
        }}
      />
      <Tool label="Chèn ảnh" onClick={() => image.current?.click()}>
        <ImagePlus size={15} />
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
    extensions: [StarterKit.configure({ link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' } } }), TiptapImage.configure({ inline: true, allowBase64: true }), TextStyle, Color, FontSize, Highlight.configure({ multicolor: true }), TextAlign.configure({ types: ['paragraph', 'heading'] }), Table.configure({ resizable: false }), TableRow, TableHeader, TableCell],
    content: value,
    immediatelyRender: false,
    // Không dùng autofocus của Tiptap: nó cuộn trang tới con trỏ. Tự focus ở onCreate với scrollIntoView tắt (ProseMirror focus không cuộn).
    onCreate: ({ editor: instance }) => {
      if (autoFocus) instance.commands.focus('start', { scrollIntoView: false });
    },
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
