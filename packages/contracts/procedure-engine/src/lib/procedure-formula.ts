/**
 * Công thức trong điều kiện rẽ nhánh — hàm thuần, dùng chung cho server (quyết
 * định thật, kiểm tra lúc công bố) và UI (báo lỗi khi gõ, thử nhanh).
 *
 * Không dùng `eval` hay `Function`: tokenizer + parser đệ quy tự viết, chỉ chấp
 * nhận số, biến trong `[ ]`, phép tính, ngoặc và đúng bảy hàm trong
 * `PROCEDURE_FORMULA_FUNCTIONS`. Mọi thứ khác bị từ chối ngay lúc tách từ.
 *
 * Cú pháp:
 * - Phép tính `+ - * / %` (chia dư), `^` (luỹ thừa, kết hợp phải), dấu trừ đơn
 *   ngôi, ngoặc. Quy ước: `-2 ^ 2` = -(2 ^ 2) = -4 (như toán học, khác Excel).
 * - Hàm `round(x, n)`, `roundup(x, n)`, `rounddown(x, n)`, `abs(x)`, `sqrt(x)`,
 *   `min(a, b, ...)`, `max(a, b, ...)`. `round` làm tròn nửa ra xa số 0; `roundup`
 *   làm tròn ra xa số 0, `rounddown` về phía số 0.
 * - Biến `[ma_thuoc_tinh]` (cấp quy trình) hoặc `[ma_buoc.ma_thuoc_tinh]` (cấp
 *   bước, `ma_buoc` là `key` của bước). Phần trăm là số thô (5% = 5).
 * - Số thập phân dùng dấu chấm; đối số cách nhau bằng dấu phẩy.
 *
 * Kết quả "trống" (`undefined`) khi: chia cho 0, biến trống, căn số âm, hoặc kết
 * quả không hữu hạn. Không bao giờ ném lỗi lúc tính.
 */

export const PROCEDURE_FORMULA_MAX_LENGTH = 500;
export const PROCEDURE_FORMULA_MAX_DEPTH = 20;
/** Số chữ số thập phân giữ lại ở kết quả, để `0.1 + 0.2` bằng `0.3`. */
export const PROCEDURE_FORMULA_PRECISION = 10;

export const PROCEDURE_FORMULA_FUNCTIONS = [
  'round',
  'roundup',
  'rounddown',
  'abs',
  'min',
  'max',
  'sqrt',
] as const;

export type ProcedureFormulaFunction = (typeof PROCEDURE_FORMULA_FUNCTIONS)[number];

/** Số đối số tối thiểu và tối đa của từng hàm. */
const FUNCTION_ARITY: Readonly<Record<ProcedureFormulaFunction, { min: number; max: number }>> = {
  round: { min: 2, max: 2 },
  roundup: { min: 2, max: 2 },
  rounddown: { min: 2, max: 2 },
  abs: { min: 1, max: 1 },
  sqrt: { min: 1, max: 1 },
  min: { min: 1, max: Number.POSITIVE_INFINITY },
  max: { min: 1, max: Number.POSITIVE_INFINITY },
};

/** Biến trong công thức: `[code]` (cấp quy trình) hoặc `[stepKey.code]` (cấp bước). */
export interface ProcedureFormulaVariable {
  /** Vắng mặt = thuộc tính cấp quy trình. */
  readonly stepKey?: string;
  readonly code: string;
}

export type ProcedureFormulaBinaryOperator = '+' | '-' | '*' | '/' | '%' | '^';

export type ProcedureFormulaNode =
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'variable'; readonly variable: ProcedureFormulaVariable }
  | { readonly kind: 'negate'; readonly operand: ProcedureFormulaNode }
  | {
      readonly kind: 'binary';
      readonly operator: ProcedureFormulaBinaryOperator;
      readonly left: ProcedureFormulaNode;
      readonly right: ProcedureFormulaNode;
    }
  | {
      readonly kind: 'call';
      readonly name: ProcedureFormulaFunction;
      readonly args: readonly ProcedureFormulaNode[];
    };

export interface ProcedureFormulaError {
  /** Thông báo tiếng Việt, đã mở đầu bằng "Vị trí N: ". */
  readonly message: string;
  /** Vị trí ký tự (bắt đầu từ 1) nơi phát hiện lỗi. */
  readonly position: number;
}

export type ProcedureFormulaParseResult =
  | {
      readonly ok: true;
      readonly node: ProcedureFormulaNode;
      /** Biến dùng trong công thức, không trùng lặp, theo thứ tự xuất hiện. */
      readonly variables: readonly ProcedureFormulaVariable[];
    }
  | { readonly ok: false; readonly error: ProcedureFormulaError };

// ------------------------------------------------------------------ Tách từ

type TokenType = 'number' | 'variable' | 'ident' | 'op' | 'end';

interface Token {
  readonly type: TokenType;
  /** Vị trí bắt đầu, từ 1. */
  readonly pos: number;
  readonly text: string;
  readonly value?: number;
  readonly variable?: ProcedureFormulaVariable;
}

class FormulaSyntaxError extends Error {
  constructor(
    message: string,
    readonly position: number,
  ) {
    super(message);
    Object.setPrototypeOf(this, FormulaSyntaxError.prototype);
  }
}

const OPERATOR_CHARS = '+-*/%^(),';
const VARIABLE_PATTERN = /^(?:([A-Za-z0-9][A-Za-z0-9_-]*)\.)?([A-Za-z][A-Za-z0-9_]*)$/;

function isDigit(char: string): boolean {
  return char >= '0' && char <= '9';
}

function isLetter(char: string): boolean {
  return (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z');
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source.charAt(index);
    const pos = index + 1;
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') {
      index += 1;
      continue;
    }
    if (isDigit(char) || (char === '.' && isDigit(source.charAt(index + 1)))) {
      const start = index;
      while (isDigit(source.charAt(index))) index += 1;
      if (source.charAt(index) === '.') {
        if (!isDigit(source.charAt(index + 1))) {
          throw new FormulaSyntaxError('Số thập phân cần có chữ số sau dấu chấm.', index + 1);
        }
        index += 1;
        while (isDigit(source.charAt(index))) index += 1;
      }
      const next = source.charAt(index);
      if (isLetter(next) || next === '_' || next === '.') {
        throw new FormulaSyntaxError(
          `Sau số “${source.slice(start, index)}” không được có ký tự “${next}”.`,
          index + 1,
        );
      }
      const text = source.slice(start, index);
      tokens.push({ type: 'number', pos, text, value: Number(text) });
      continue;
    }
    if (char === '[') {
      const close = source.indexOf(']', index + 1);
      if (close < 0) throw new FormulaSyntaxError('Thiếu dấu “]” đóng biến.', pos);
      const raw = source.slice(index + 1, close);
      if (raw.includes('[')) throw new FormulaSyntaxError('Biến không được chứa dấu “[”.', pos);
      const match = VARIABLE_PATTERN.exec(raw.trim());
      if (!match) {
        throw new FormulaSyntaxError(
          `Biến “[${raw}]” không hợp lệ: dùng [ma_thuoc_tinh] hoặc [ma_buoc.ma_thuoc_tinh].`,
          pos,
        );
      }
      const variable: ProcedureFormulaVariable = match[1]
        ? { stepKey: match[1], code: match[2] ?? '' }
        : { code: match[2] ?? '' };
      tokens.push({ type: 'variable', pos, text: source.slice(index, close + 1), variable });
      index = close + 1;
      continue;
    }
    if (isLetter(char) || char === '_') {
      const start = index;
      while (isLetter(source.charAt(index)) || isDigit(source.charAt(index)) || source.charAt(index) === '_') {
        index += 1;
      }
      tokens.push({ type: 'ident', pos, text: source.slice(start, index) });
      continue;
    }
    if (OPERATOR_CHARS.includes(char)) {
      tokens.push({ type: 'op', pos, text: char });
      index += 1;
      continue;
    }
    throw new FormulaSyntaxError(`Ký tự “${char}” không được phép trong công thức.`, pos);
  }
  tokens.push({ type: 'end', pos: source.length + 1, text: '' });
  return tokens;
}

// ------------------------------------------------------------------ Parser

function isFunctionName(name: string): name is ProcedureFormulaFunction {
  return (PROCEDURE_FORMULA_FUNCTIONS as readonly string[]).includes(name);
}

class Parser {
  private cursor = 0;
  readonly variables: ProcedureFormulaVariable[] = [];
  private readonly seen = new Set<string>();

  constructor(private readonly tokens: readonly Token[]) {}

  private peek(): Token {
    return this.tokens[this.cursor] ?? { type: 'end', pos: 1, text: '' };
  }

  private advance(): Token {
    const token = this.peek();
    if (token.type !== 'end') this.cursor += 1;
    return token;
  }

  private isOp(text: string): boolean {
    const token = this.peek();
    return token.type === 'op' && token.text === text;
  }

  private checkDepth(depth: number, pos: number): void {
    if (depth > PROCEDURE_FORMULA_MAX_DEPTH) {
      throw new FormulaSyntaxError(
        `Công thức lồng quá sâu (tối đa ${PROCEDURE_FORMULA_MAX_DEPTH} cấp ngoặc/hàm).`,
        pos,
      );
    }
  }

  parseAll(): ProcedureFormulaNode {
    const node = this.parseExpression(0);
    const token = this.peek();
    if (token.type !== 'end') {
      if (token.type === 'op' && token.text === ')') {
        throw new FormulaSyntaxError('Thừa dấu đóng ngoặc “)”.', token.pos);
      }
      throw new FormulaSyntaxError(
        `Không mong đợi “${token.text}” ở đây; có thể thiếu phép tính giữa hai giá trị.`,
        token.pos,
      );
    }
    return node;
  }

  private parseExpression(depth: number): ProcedureFormulaNode {
    let left = this.parseTerm(depth);
    while (this.isOp('+') || this.isOp('-')) {
      const operator = this.advance().text as '+' | '-';
      const right = this.parseTerm(depth);
      left = { kind: 'binary', operator, left, right };
    }
    return left;
  }

  private parseTerm(depth: number): ProcedureFormulaNode {
    let left = this.parseUnary(depth);
    while (this.isOp('*') || this.isOp('/') || this.isOp('%')) {
      const operator = this.advance().text as '*' | '/' | '%';
      const right = this.parseUnary(depth);
      left = { kind: 'binary', operator, left, right };
    }
    return left;
  }

  private parseUnary(depth: number): ProcedureFormulaNode {
    if (this.isOp('-')) {
      const token = this.advance();
      this.checkDepth(depth + 1, token.pos);
      return { kind: 'negate', operand: this.parseUnary(depth + 1) };
    }
    return this.parsePower(depth);
  }

  /** `a ^ b ^ c` = `a ^ (b ^ c)`: số mũ đi qua `parseUnary` nên kết hợp phải và nhận được `2 ^ -1`. */
  private parsePower(depth: number): ProcedureFormulaNode {
    const base = this.parsePrimary(depth);
    if (this.isOp('^')) {
      this.advance();
      const exponent = this.parseUnary(depth);
      return { kind: 'binary', operator: '^', left: base, right: exponent };
    }
    return base;
  }

  private parsePrimary(depth: number): ProcedureFormulaNode {
    const token = this.peek();
    switch (token.type) {
      case 'number':
        this.advance();
        return { kind: 'number', value: token.value ?? 0 };
      case 'variable': {
        this.advance();
        const variable = token.variable;
        if (!variable) throw new FormulaSyntaxError('Biến không hợp lệ.', token.pos);
        const key = `${variable.stepKey ?? ''}|${variable.code}`;
        if (!this.seen.has(key)) {
          this.seen.add(key);
          this.variables.push(variable);
        }
        return { kind: 'variable', variable };
      }
      case 'ident':
        return this.parseCall(token, depth);
      case 'op':
        if (token.text === '(') {
          this.advance();
          this.checkDepth(depth + 1, token.pos);
          const inner = this.parseExpression(depth + 1);
          this.expectClose();
          return inner;
        }
        throw new FormulaSyntaxError(`Thiếu giá trị trước “${token.text}”.`, token.pos);
      default:
        throw new FormulaSyntaxError('Công thức kết thúc đột ngột, còn thiếu giá trị.', token.pos);
    }
  }

  private expectClose(): void {
    const token = this.peek();
    if (token.type === 'op' && token.text === ')') {
      this.advance();
      return;
    }
    throw new FormulaSyntaxError('Thiếu dấu đóng ngoặc “)”.', token.pos);
  }

  private parseCall(nameToken: Token, depth: number): ProcedureFormulaNode {
    this.advance();
    const name = nameToken.text.toLowerCase();
    if (!isFunctionName(name)) {
      throw new FormulaSyntaxError(
        `“${nameToken.text}” không được hỗ trợ. Hàm hợp lệ: ${PROCEDURE_FORMULA_FUNCTIONS.join(', ')}; biến phải viết trong [ ].`,
        nameToken.pos,
      );
    }
    if (!this.isOp('(')) {
      throw new FormulaSyntaxError(`Sau hàm “${nameToken.text}” cần dấu mở ngoặc “(”.`, this.peek().pos);
    }
    this.advance();
    this.checkDepth(depth + 1, nameToken.pos);
    const args: ProcedureFormulaNode[] = [];
    if (!this.isOp(')')) {
      args.push(this.parseExpression(depth + 1));
      while (this.isOp(',')) {
        this.advance();
        args.push(this.parseExpression(depth + 1));
      }
    }
    this.expectClose();
    const arity = FUNCTION_ARITY[name];
    if (args.length < arity.min || args.length > arity.max) {
      const expected =
        arity.min === arity.max
          ? `đúng ${arity.min}`
          : arity.max === Number.POSITIVE_INFINITY
            ? `ít nhất ${arity.min}`
            : `${arity.min} đến ${arity.max}`;
      throw new FormulaSyntaxError(
        `Hàm “${nameToken.text}” cần ${expected} đối số, hiện có ${args.length}.`,
        nameToken.pos,
      );
    }
    return { kind: 'call', name, args };
  }
}

const PARSE_CACHE = new Map<string, ProcedureFormulaParseResult>();
const PARSE_CACHE_LIMIT = 500;

function parseUncached(source: string): ProcedureFormulaParseResult {
  const fail = (message: string, position: number): ProcedureFormulaParseResult => ({
    ok: false,
    error: { message: `Vị trí ${position}: ${message}`, position },
  });
  if (!source.trim()) return fail('Công thức đang trống.', 1);
  if (source.length > PROCEDURE_FORMULA_MAX_LENGTH) {
    return fail(
      `Công thức dài ${source.length} ký tự, vượt giới hạn ${PROCEDURE_FORMULA_MAX_LENGTH} ký tự.`,
      PROCEDURE_FORMULA_MAX_LENGTH + 1,
    );
  }
  try {
    const parser = new Parser(tokenize(source));
    const node = parser.parseAll();
    return { ok: true, node, variables: parser.variables };
  } catch (error) {
    if (error instanceof FormulaSyntaxError) return fail(error.message, error.position);
    throw error;
  }
}

/** Parse công thức; kết quả được nhớ lại theo chuỗi nguồn nên gọi lặp không tốn thêm. */
export function parseFormula(source: string): ProcedureFormulaParseResult {
  const cached = PARSE_CACHE.get(source);
  if (cached) return cached;
  const result = parseUncached(source);
  if (PARSE_CACHE.size >= PARSE_CACHE_LIMIT) {
    const oldest = PARSE_CACHE.keys().next();
    if (!oldest.done) PARSE_CACHE.delete(oldest.value);
  }
  PARSE_CACHE.set(source, result);
  return result;
}

/** Lỗi cú pháp đầu tiên, hoặc `undefined` nếu công thức hợp lệ. */
export function checkFormulaSyntax(source: string): ProcedureFormulaError | undefined {
  const result = parseFormula(source);
  return result.ok ? undefined : result.error;
}

/** Danh sách biến dùng trong công thức; rỗng khi công thức sai cú pháp. */
export function getFormulaVariables(source: string): readonly ProcedureFormulaVariable[] {
  const result = parseFormula(source);
  return result.ok ? result.variables : [];
}

/** `[ma]` hoặc `[ma_buoc.ma]`. */
export function formatFormulaVariable(variable: ProcedureFormulaVariable): string {
  return variable.stepKey ? `[${variable.stepKey}.${variable.code}]` : `[${variable.code}]`;
}

// ------------------------------------------------------------------ Tính

/** Giá trị số của một biến, hoặc `undefined` khi biến trống / không phải số / không tồn tại. */
export type ProcedureFormulaVariableResolver = (variable: ProcedureFormulaVariable) => number | undefined;

/** Làm tròn về `PROCEDURE_FORMULA_PRECISION` chữ số thập phân; -0 thành 0. */
export function roundFormulaResult(value: number): number {
  if (!Number.isFinite(value)) return value;
  return Number(value.toFixed(PROCEDURE_FORMULA_PRECISION)) + 0;
}

type RoundMode = 'half' | 'up' | 'down';

function roundTo(value: number, digits: number, mode: RoundMode): number | undefined {
  if (!Number.isInteger(digits) || Math.abs(digits) > 15) return undefined;
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  const scale = 10 ** Math.abs(digits);
  // Làm tròn tích về 10 chữ số trước để 1.201 * 100 = 120.10000000000001 không bị roundup thành 121.
  const scaled = Number((digits >= 0 ? abs * scale : abs / scale).toFixed(PROCEDURE_FORMULA_PRECISION));
  const rounded = mode === 'half' ? Math.floor(scaled + 0.5) : mode === 'up' ? Math.ceil(scaled) : Math.floor(scaled);
  const result = sign * (digits >= 0 ? rounded / scale : rounded * scale);
  return Number.isFinite(result) ? result : undefined;
}

function evaluateNode(node: ProcedureFormulaNode, resolve: ProcedureFormulaVariableResolver): number | undefined {
  switch (node.kind) {
    case 'number':
      return Number.isFinite(node.value) ? node.value : undefined;
    case 'variable': {
      const value = resolve(node.variable);
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    }
    case 'negate': {
      const operand = evaluateNode(node.operand, resolve);
      return operand === undefined ? undefined : -operand;
    }
    case 'binary': {
      const left = evaluateNode(node.left, resolve);
      const right = evaluateNode(node.right, resolve);
      if (left === undefined || right === undefined) return undefined;
      let result: number;
      switch (node.operator) {
        case '+':
          result = left + right;
          break;
        case '-':
          result = left - right;
          break;
        case '*':
          result = left * right;
          break;
        case '/':
          if (right === 0) return undefined;
          result = left / right;
          break;
        case '%':
          if (right === 0) return undefined;
          result = left % right;
          break;
        case '^':
          result = left ** right;
          break;
      }
      return Number.isFinite(result) ? result : undefined;
    }
    case 'call': {
      const values: number[] = [];
      for (const arg of node.args) {
        const value = evaluateNode(arg, resolve);
        if (value === undefined) return undefined;
        values.push(value);
      }
      const first = values[0];
      if (first === undefined) return undefined;
      switch (node.name) {
        case 'abs':
          return Math.abs(first);
        case 'sqrt':
          return first < 0 ? undefined : Math.sqrt(first);
        case 'min':
          return Math.min(...values);
        case 'max':
          return Math.max(...values);
        case 'round':
          return values[1] === undefined ? undefined : roundTo(first, values[1], 'half');
        case 'roundup':
          return values[1] === undefined ? undefined : roundTo(first, values[1], 'up');
        case 'rounddown':
          return values[1] === undefined ? undefined : roundTo(first, values[1], 'down');
      }
    }
  }
}

/** Tính một cây đã parse; kết quả đã làm tròn, `undefined` = "trống". */
export function evaluateFormulaNode(
  node: ProcedureFormulaNode,
  resolve: ProcedureFormulaVariableResolver,
): number | undefined {
  const value = evaluateNode(node, resolve);
  return value === undefined || !Number.isFinite(value) ? undefined : roundFormulaResult(value);
}

/** Parse (có cache) rồi tính. Công thức sai cú pháp cũng cho "trống". */
export function evaluateFormula(source: string, resolve: ProcedureFormulaVariableResolver): number | undefined {
  const parsed = parseFormula(source);
  return parsed.ok ? evaluateFormulaNode(parsed.node, resolve) : undefined;
}

// ------------------------------------------------------------------ Phân loại và mô tả

const PLAIN_NUMBER_PATTERN = /^\s*-?\d+(?:\.\d+)?\s*$/;

/**
 * Vế của điều kiện đang là gì: một số thuần ("Giá trị"), đúng một biến
 * ("Biến"), hay biểu thức khác ("Công thức"). Suy ra từ chuỗi nên không cần
 * lưu thêm trường nào.
 */
export function classifyFormulaOperand(source: string | undefined): 'value' | 'variable' | 'formula' {
  if (source === undefined || !source.trim() || PLAIN_NUMBER_PATTERN.test(source)) return 'value';
  const parsed = parseFormula(source);
  return parsed.ok && parsed.node.kind === 'variable' ? 'variable' : 'formula';
}

/** Tên hiển thị cho một biến (ví dụ tên thuộc tính); `undefined` thì in `[mã]`. */
export type ProcedureFormulaLabeler = (variable: ProcedureFormulaVariable) => string | undefined;

const displayNumber = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: PROCEDURE_FORMULA_PRECISION });

const PRECEDENCE = { additive: 1, multiplicative: 2, unary: 3, power: 4, atom: 5 } as const;

function precedenceOf(node: ProcedureFormulaNode): number {
  switch (node.kind) {
    case 'binary':
      if (node.operator === '+' || node.operator === '-') return PRECEDENCE.additive;
      if (node.operator === '^') return PRECEDENCE.power;
      return PRECEDENCE.multiplicative;
    case 'negate':
      return PRECEDENCE.unary;
    default:
      return PRECEDENCE.atom;
  }
}

const OPERATOR_SYMBOLS: Readonly<Record<ProcedureFormulaBinaryOperator, string>> = {
  '+': '+',
  '-': '-',
  '*': '×',
  '/': '÷',
  '%': '%',
  '^': '^',
};

function render(node: ProcedureFormulaNode, labeler: ProcedureFormulaLabeler | undefined): string {
  const wrap = (child: ProcedureFormulaNode, needsParens: boolean) =>
    needsParens ? `(${render(child, labeler)})` : render(child, labeler);
  switch (node.kind) {
    case 'number':
      return displayNumber.format(node.value);
    case 'variable': {
      const label = labeler?.(node.variable);
      return label ? `[${label}]` : formatFormulaVariable(node.variable);
    }
    case 'negate':
      return `-${wrap(node.operand, precedenceOf(node.operand) <= PRECEDENCE.unary)}`;
    case 'binary': {
      const own = precedenceOf(node);
      const rightAssociative = node.operator === '^';
      const leftParens = rightAssociative ? precedenceOf(node.left) <= own : precedenceOf(node.left) < own;
      const rightParens = rightAssociative ? precedenceOf(node.right) < own : precedenceOf(node.right) <= own;
      return `${wrap(node.left, leftParens)} ${OPERATOR_SYMBOLS[node.operator]} ${wrap(node.right, rightParens)}`;
    }
    case 'call':
      return `${node.name}(${node.args.map((arg) => render(arg, labeler)).join(', ')})`;
  }
}

/**
 * Viết lại công thức cho người đọc: `×`, `÷`, số theo kiểu Việt Nam, biến theo
 * tên (nếu có `labeler`), ngoặc chỉ giữ chỗ cần. Sai cú pháp thì trả nguyên chuỗi.
 */
export function describeFormula(source: string, labeler?: ProcedureFormulaLabeler): string {
  const parsed = parseFormula(source);
  return parsed.ok ? render(parsed.node, labeler) : source.trim();
}
