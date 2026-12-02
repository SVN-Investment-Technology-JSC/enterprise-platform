'use client';

import { getFormulaVariables, formatFormulaVariable } from '@enterprise-platform/contracts-procedure-engine';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { useMemo, useRef, useState } from 'react';
import styles from './flow-editors.module.scss';
import {
  OPERAND_MODE_LABELS,
  formulaInputError,
  insertAtCursor,
  operandModeOf,
  switchOperandText,
  trialFormula,
  type FormulaVariableChoice,
  type OperandMode,
} from './formula-rule-model';

const MODE_OPTIONS = (Object.keys(OPERAND_MODE_LABELS) as OperandMode[]).map((mode) => ({
  value: mode,
  label: OPERAND_MODE_LABELS[mode],
}));

const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

/** Ô thử nhanh: nhập giá trị mẫu cho từng biến trong công thức để xem kết quả. */
function FormulaQuickTest({ source }: { source: string }) {
  const [open, setOpen] = useState(false);
  const [samples, setSamples] = useState<Record<string, string>>({});
  const variables = useMemo(() => getFormulaVariables(source), [source]);
  const result = useMemo(() => trialFormula(source, samples), [source, samples]);
  return (
    <div className={styles.quickTest}>
      <button type="button" className={styles.linkButton} aria-expanded={open} onClick={() => setOpen(!open)}>
        Thử nhanh
      </button>
      {open ? (
        <div className={styles.quickTestBody}>
          {variables.map((variable) => {
            const token = formatFormulaVariable(variable);
            return (
              <label key={token} className={styles.quickTestRow}>
                <code>{token}</code>
                <input
                  className={styles.input}
                  inputMode="decimal"
                  placeholder="Giá trị mẫu"
                  aria-label={`Giá trị mẫu của ${token}`}
                  value={samples[token] ?? ''}
                  onChange={(event) => setSamples({ ...samples, [token]: event.target.value })}
                />
              </label>
            );
          })}
          <p className={result.status === 'ok' ? styles.quickTestOk : styles.hint} aria-live="polite">
            {result.message}
          </p>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Một vế của điều kiện công thức: chọn "Giá trị | Biến | Công thức" rồi nhập.
 * Mọi chế độ đều lưu ra cùng một chuỗi công thức; chế độ chỉ là cách nhập.
 */
export function FormulaOperandEditor({
  label,
  value,
  choices,
  onChange,
  fixedFormula = false,
}: {
  /** Tên vế ("Vế trái", "Vế phải", "Cận trên") — dùng cho nhãn truy cập. */
  label: string;
  value: string;
  choices: readonly FormulaVariableChoice[];
  onChange: (next: string) => void;
  /** Chỉ nhập công thức: ẩn lựa chọn "Giá trị | Biến | Công thức" (dùng ngoài điều kiện, ví dụ ô Số tiền của bước Tài chính). */
  fixedFormula?: boolean;
}) {
  const [pickedMode, setMode] = useState<OperandMode>(() => operandModeOf(value));
  const mode: OperandMode = fixedFormula ? 'formula' : pickedMode;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const allowed = useMemo(() => new Set(choices.map((choice) => choice.token)), [choices]);
  const options = useMemo(
    () => choices.map((choice) => ({ value: choice.token, label: choice.label, description: choice.description })),
    [choices],
  );
  const formulaError = mode === 'formula' ? formulaInputError(value, allowed) : undefined;
  const valueError = mode === 'value' && value.trim() && !PLAIN_NUMBER.test(value.trim()) ? 'Giá trị phải là một số, dùng dấu chấm cho số thập phân.' : undefined;

  const insertVariable = (token: string) => {
    if (!token) return;
    const area = textareaRef.current;
    const next = insertAtCursor(value, area?.selectionStart, area?.selectionEnd, token);
    onChange(next.text);
    // Trả con trỏ về ngay sau biến vừa chèn để gõ tiếp.
    requestAnimationFrame(() => {
      const target = textareaRef.current;
      if (!target) return;
      target.focus();
      target.setSelectionRange(next.cursor, next.cursor);
    });
  };

  return (
    <div className={styles.operand}>
      <div className={styles.operandHead}>
        <span className={styles.operandLabel}>{label}</span>
        {fixedFormula ? null : (
        <div className={styles.operandMode}>
          <SearchableSelect
            options={MODE_OPTIONS}
            value={mode}
            clearable={false}
            searchInDropdown
            hideDropdownSearch
            dropdownMinWidth={120}
            height={32}
            onChange={(next) => {
              const target = next as OperandMode;
              setMode(target);
              onChange(switchOperandText(value, target));
            }}
          />
        </div>
        )}
      </div>

      {mode === 'value' ? (
        <input
          className={styles.input}
          inputMode="decimal"
          placeholder="Số"
          aria-label={`${label}: giá trị`}
          value={value}
          onChange={(event) => onChange(event.target.value.replace(',', '.'))}
        />
      ) : null}
      {mode === 'variable' ? (
        <SearchableSelect
          options={options}
          value={allowed.has(value.trim()) ? value.trim() : ''}
          placeholder="Chọn biến…"
          clearable={false}
          onChange={(next) => onChange(next)}
        />
      ) : null}
      {mode === 'formula' ? (
        <div className={styles.formulaBox}>
          <textarea
            ref={textareaRef}
            className={styles.formulaInput}
            rows={2}
            spellCheck={false}
            placeholder="Ví dụ: [gia_tri] * 1.1 + 100"
            aria-label={`${label}: công thức`}
            aria-invalid={formulaError ? true : undefined}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
          <div className={styles.formulaTools}>
            <div className={styles.insertVariable}>
              <SearchableSelect
                options={options}
                value=""
                placeholder="Chèn biến"
                clearable={false}
                disabled={!options.length}
                height={32}
                onChange={insertVariable}
              />
            </div>
            <span className={styles.hint}>Dùng + - * / % ^, ngoặc và các hàm round, roundup, rounddown, abs, min, max, sqrt.</span>
          </div>
          {formulaError ? (
            <p role="alert" className={styles.errorText}>
              {formulaError}
            </p>
          ) : null}
          {value.trim() && !formulaError ? <FormulaQuickTest source={value} /> : null}
        </div>
      ) : null}
      {valueError ? (
        <p role="alert" className={styles.errorText}>
          {valueError}
        </p>
      ) : null}
    </div>
  );
}
