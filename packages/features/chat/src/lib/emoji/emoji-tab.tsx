'use client';

import { Clock, Flag, Hand, Hash, Lightbulb, PawPrint, Plane, Search, Smile, Trophy, Utensils, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type KeyboardEvent } from 'react';
import styles from '../emoji-sticker.module.scss';
import { emojiWithTone, searchEmoji, type EmojiCatalog, type EmojiEntry } from './emoji-model';
import { buildEmojiRows, EMOJI_CELL, neighborCell, rowsHeight, visibleRows, type EmojiCell, type EmojiSection } from './emoji-rows';

const GROUP_ICONS: Record<string, ComponentType<{ size?: number; 'aria-hidden'?: boolean }>> = {
  recent: Clock,
  smileys: Smile,
  people: Hand,
  animals: PawPrint,
  food: Utensils,
  travel: Plane,
  activities: Trophy,
  objects: Lightbulb,
  symbols: Hash,
  flags: Flag,
};

/** Mẫu hiển thị tông màu da: hex của bàn tay vẫy với từng tông. */
const TONE_SAMPLE = ['1f44b', '1f44b-1f3fb', '1f44b-1f3fc', '1f44b-1f3fd', '1f44b-1f3fe', '1f44b-1f3ff'];
const TONE_NAMES = ['Màu da mặc định', 'Màu da sáng', 'Màu da sáng trung bình', 'Màu da trung bình', 'Màu da tối trung bình', 'Màu da tối'];
const toneChar = (tone: number) => String.fromCodePoint(...(TONE_SAMPLE[tone] ?? TONE_SAMPLE[0]).split('-').map((part) => Number.parseInt(part, 16)));

export interface EmojiTabProps {
  readonly catalog: EmojiCatalog | null;
  readonly recent: readonly string[];
  readonly tone: number;
  readonly autoFocus: boolean;
  readonly onTone: (tone: number) => void;
  readonly onPick: (char: string) => void;
}

/** Tab "Emoji": ô tìm kiếm, chọn màu da, thanh nhóm và lưới ảo hoá (chỉ dựng các dòng đang nhìn thấy). */
export function EmojiTab({ catalog, recent, tone, autoFocus, onTone, onPick }: EmojiTabProps) {
  const [query, setQuery] = useState('');
  const [toneOpen, setToneOpen] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [active, setActive] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  const focusAfter = useRef(false);

  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const columns = Math.max(5, Math.floor(((size.width || 320) - 12) / EMOJI_CELL));
  const searching = query.trim().length > 0;

  const sections = useMemo<EmojiSection[]>(() => {
    if (!catalog) return [];
    if (searching) {
      const hits = searchEmoji(catalog, query);
      return hits.length > 0 ? [{ id: 'search', label: 'Kết quả', cells: hits.map((entry) => cellOf(entry, tone)) }] : [];
    }
    const list: EmojiSection[] = [];
    const recentCells = recent.map((char) => {
      const entry = catalog.byChar.get(char.replace(/️/g, ''));
      return { key: `r:${char}`, char, label: entry?.label ?? char } satisfies EmojiCell;
    });
    if (recentCells.length > 0) list.push({ id: 'recent', label: 'Dùng gần đây', cells: recentCells });
    for (const group of catalog.groups) list.push({ id: group.id, label: group.label, cells: group.entries.map((entry) => cellOf(entry, tone)) });
    return list;
  }, [catalog, query, searching, recent, tone]);

  const layout = useMemo(() => buildEmojiRows(sections, columns), [sections, columns]);
  const total = rowsHeight(layout.rows);
  const height = size.height || 280;
  const shown = visibleRows(layout.rows, scrollTop, height);
  const cellCount = layout.cells.length;
  const activeIndex = Math.min(active, Math.max(cellCount - 1, 0));

  // Đổi từ khoá thì về đầu danh sách.
  useEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0;
    setScrollTop(0);
    setActive(0);
  }, [query]);

  // Sau khi phím mũi tên đổi ô: cuộn tới ô đó rồi đặt tiêu điểm.
  useEffect(() => {
    if (!focusAfter.current) return;
    const position = layout.positions[activeIndex];
    const element = viewport.current;
    if (!position || !element) return;
    const row = layout.rows[position.row];
    if (row.top < element.scrollTop) element.scrollTop = row.top;
    else if (row.top + row.height > element.scrollTop + element.clientHeight) element.scrollTop = row.top + row.height - element.clientHeight;
    const target = element.querySelector<HTMLElement>(`[data-cell="${activeIndex}"]`);
    if (target) {
      target.focus();
      focusAfter.current = false;
    }
  });

  // Ô đang giữ tab-stop cuộn khuất khỏi khung thì chuyển tab-stop sang ô đầu dòng đang thấy (để Tab vẫn vào được lưới).
  useEffect(() => {
    if (focusAfter.current || cellCount === 0) return;
    const firstShown = shown.find((row) => row.kind === 'cells');
    if (!firstShown || firstShown.kind !== 'cells') return;
    if (activeIndex < firstShown.first || !shown.some((row) => row.kind === 'cells' && activeIndex >= row.first && activeIndex < row.first + row.cells.length)) {
      setActive(firstShown.first);
    }
  }, [shown, activeIndex, cellCount]);

  const jump = useCallback(
    (id: string) => {
      const element = viewport.current;
      const top = layout.sectionTops.get(id);
      if (element && top !== undefined) element.scrollTop = top;
    },
    [layout],
  );

  const currentSection = useMemo(() => {
    let current = layout.sectionOrder[0] ?? '';
    for (const id of layout.sectionOrder) if ((layout.sectionTops.get(id) ?? 0) <= scrollTop + 4) current = id;
    return current;
  }, [layout, scrollTop]);

  const onGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const move = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Home: 'home', End: 'end' }[event.key] as
      | 'left' | 'right' | 'up' | 'down' | 'home' | 'end' | undefined;
    if (!move) return;
    event.preventDefault();
    focusAfter.current = true;
    setActive(neighborCell(layout, activeIndex, move));
  };

  const tabs = searching ? [] : layout.sectionOrder;

  return (
    <div className={styles.tabBody}>
      <div className={styles.searchRow}>
        <label className={styles.searchBox}>
          <Search size={16} aria-hidden />
          <input
            type="search"
            className={styles.searchInput}
            value={query}
            autoFocus={autoFocus}
            placeholder="Tìm emoji"
            aria-label="Tìm emoji"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown' && cellCount > 0) {
                event.preventDefault();
                focusAfter.current = true;
                setActive(0);
                setScrollTop((value) => value);
              }
            }}
          />
          {query ? (
            <button type="button" className={styles.searchClear} aria-label="Xoá từ khoá" onClick={() => setQuery('')}>
              <X size={14} aria-hidden />
            </button>
          ) : null}
        </label>
        <div className={styles.toneWrap}>
          <button
            type="button"
            className={styles.toneButton}
            aria-label="Chọn màu da"
            title="Màu da"
            aria-haspopup="listbox"
            aria-expanded={toneOpen}
            onClick={() => setToneOpen((value) => !value)}
          >
            {toneChar(tone)}
          </button>
          {toneOpen ? (
            <div className={styles.toneList} role="listbox" aria-label="Màu da">
              {TONE_SAMPLE.map((_, index) => (
                <button
                  key={index}
                  type="button"
                  role="option"
                  aria-selected={index === tone}
                  aria-label={TONE_NAMES[index]}
                  title={TONE_NAMES[index]}
                  className={index === tone ? `${styles.toneOption} ${styles.toneOptionOn}` : styles.toneOption}
                  onClick={() => {
                    onTone(index);
                    setToneOpen(false);
                  }}
                >
                  {toneChar(index)}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
      {tabs.length > 0 ? (
        <div className={styles.groupTabs} role="tablist" aria-label="Nhóm emoji">
          {tabs.map((id) => {
            const Icon = GROUP_ICONS[id] ?? Smile;
            const label = sections.find((section) => section.id === id)?.label ?? id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={currentSection === id}
                aria-label={label}
                title={label}
                className={currentSection === id ? `${styles.groupTab} ${styles.groupTabOn}` : styles.groupTab}
                onClick={() => jump(id)}
              >
                <Icon size={18} aria-hidden />
              </button>
            );
          })}
        </div>
      ) : null}
      <div
        ref={viewport}
        className={styles.viewport}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        onKeyDown={onGridKey}
        role="grid"
        aria-label="Danh sách emoji"
        aria-rowcount={layout.rows.length}
      >
        {!catalog ? <p className={styles.note}>Đang tải…</p> : null}
        {catalog && cellCount === 0 ? <p className={styles.note}>Không có emoji phù hợp</p> : null}
        <div className={styles.virtual} style={{ height: total, ['--cols' as string]: columns }}>
          {shown.map((row) =>
            row.kind === 'header' ? (
              <div key={row.key} className={styles.sectionHeader} role="presentation" style={{ top: row.top, height: row.height }}>
                {row.label}
              </div>
            ) : (
              <div key={row.key} className={styles.emojiRow} role="row" style={{ top: row.top, height: row.height }}>
                {row.cells.map((cell, offset) => {
                  const index = row.first + offset;
                  return (
                    <button
                      key={cell.key}
                      type="button"
                      role="gridcell"
                      data-cell={index}
                      tabIndex={index === activeIndex ? 0 : -1}
                      className={styles.emojiCell}
                      title={cell.label}
                      aria-label={cell.label}
                      onFocus={() => setActive(index)}
                      onClick={() => onPick(cell.char)}
                    >
                      {cell.char}
                    </button>
                  );
                })}
              </div>
            ),
          )}
        </div>
      </div>
    </div>
  );
}

function cellOf(entry: EmojiEntry, tone: number): EmojiCell {
  return { key: entry.hex, char: emojiWithTone(entry, tone), label: entry.label };
}
