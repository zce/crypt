import { t } from './i18n';

export interface CsvSyntaxIssue {
  code: string;
  message: string;
  /** 1-based physical line where the problem starts. */
  line: number;
}

export interface CsvRawRecord {
  line: number;
  cells: string[];
}

export interface CsvRecord {
  /** 1-based data record index (blank/empty records excluded, header excluded). */
  row: number;
  /** 1-based physical line where the record starts. */
  line: number;
  /** Cells aligned to the header; extra cells are omitted. */
  cells: string[];
  /** Normalized header -> value. Unknown columns are preserved here. */
  values: Record<string, string>;
}

export interface CsvTable {
  /** Unique, trimmed, lowercase header names. */
  headers: string[];
  /** Header cells as written in the file (trimmed, BOM removed). */
  rawHeaders: string[];
  /** Non-empty data records. */
  records: CsvRecord[];
  /** Total non-empty data records (including records with wrong widths). */
  rowCount: number;
  /** Raw cell arrays for the first few data records, used by provider detection. */
  sampleRows: string[][];
  errors: CsvSyntaxIssue[];
  warnings: CsvSyntaxIssue[];
}

export interface CsvSyntaxResult {
  records: CsvRawRecord[];
  errors: CsvSyntaxIssue[];
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * RFC 4180 CSV tokenizer. Supports quoted commas, escaped quotes ("") and
 * line breaks inside quoted fields. CRLF, LF and bare CR record endings are
 * accepted; a leading UTF-8 BOM is ignored. Completely blank physical lines
 * are skipped. Malformed quoting is reported in errors with a line number.
 */
export function parseCsvRecords(input: string): CsvSyntaxResult {
  const text = stripBom(input);
  const records: CsvRawRecord[] = [];
  const errors: CsvSyntaxIssue[] = [];
  const length = text.length;
  let index = 0;
  let line = 1;

  const consumeLineBreak = (): void => {
    if (text[index] === '\r' && text[index + 1] === '\n') index += 2;
    else index += 1;
    line += 1;
  };

  while (index < length) {
    // Skip whitespace-only physical lines (blank lines carry no record).
    let lookahead = index;
    while (lookahead < length && (text[lookahead] === ' ' || text[lookahead] === '\t')) lookahead += 1;
    if (lookahead >= length) break;
    if (text[lookahead] === '\r' || text[lookahead] === '\n') {
      index = lookahead;
      consumeLineBreak();
      continue;
    }

    const recordLine = line;
    const cells: string[] = [];
    let field = '';
    let recordEnded = false;

    while (!recordEnded) {
      let quotedField = false;
      if (index < length && text[index] === '"') {
        quotedField = true;
        index += 1;
        let closed = false;
        while (index < length) {
          const ch = text[index]!;
          if (ch === '"') {
            if (text[index + 1] === '"') {
              field += '"';
              index += 2;
            } else {
              index += 1;
              closed = true;
              break;
            }
          } else if (ch === '\r') {
            if (text[index + 1] === '\n') index += 2;
            else index += 1;
            field += '\n';
            line += 1;
          } else if (ch === '\n') {
            field += '\n';
            index += 1;
            line += 1;
          } else {
            field += ch;
            index += 1;
          }
        }
        if (!closed) {
          errors.push({
            code: 'unterminated_quote',
            message: t('core.csv.unterminated_quote'),
            line: recordLine,
          });
        } else if (index < length && text[index] !== ',' && text[index] !== '\r' && text[index] !== '\n') {
          errors.push({
            code: 'unexpected_char_after_quote',
            message: t('core.csv.trailing_chars'),
            line: recordLine,
          });
          // Keep the remaining text in the field so the record can still be inspected.
          while (index < length && text[index] !== ',' && text[index] !== '\r' && text[index] !== '\n') {
            field += text[index];
            index += 1;
          }
        }
      } else {
        while (index < length) {
          const ch = text[index]!;
          if (ch === ',' || ch === '\r' || ch === '\n') break;
          if (!quotedField && ch === '"') {
            errors.push({
              code: 'unexpected_quote',
              message: t('core.csv.stray_quote'),
              line: recordLine,
            });
          }
          field += ch;
          index += 1;
        }
      }

      cells.push(field);
      field = '';

      if (index >= length) {
        recordEnded = true;
      } else if (text[index] === ',') {
        index += 1;
        if (index >= length) {
          cells.push('');
          recordEnded = true;
        }
      } else if (text[index] === '\r' || text[index] === '\n') {
        consumeLineBreak();
        recordEnded = true;
      }
    }

    records.push({ line: recordLine, cells });
  }

  return { records, errors };
}

function isBlankRecord(record: CsvRawRecord): boolean {
  return record.cells.every((cell) => cell.trim() === '');
}

/**
 * Parses a CSV document into a header-indexed table while preserving unknown
 * columns. The first non-blank record is the header row.
 */
export function parseCsv(input: string): CsvTable {
  const syntax = parseCsvRecords(input);
  const errors = [...syntax.errors];
  const warnings: CsvSyntaxIssue[] = [];

  if (syntax.records.length === 0) {
    errors.push({ code: 'empty_csv', message: t('core.csv.empty_csv'), line: 1 });
    return { headers: [], rawHeaders: [], records: [], rowCount: 0, sampleRows: [], errors, warnings };
  }

  const headerRecord = syntax.records[0]!;
  const rawHeaders = headerRecord.cells.map((cell) => cell.trim());
  const seen = new Set<string>();
  const headers: string[] = [];
  const columnHeaderIndex = new Map<number, string>();

  rawHeaders.forEach((rawHeader, columnIndex) => {
    const normalized = rawHeader.toLowerCase();
    if (!normalized) {
      warnings.push({
        code: 'empty_header',
        message: t('core.csv.empty_header', { column: columnIndex + 1 }),
        line: headerRecord.line,
      });
      return;
    }
    if (seen.has(normalized)) {
      warnings.push({
        code: 'duplicate_header',
        message: t('core.csv.duplicate_header', { name: rawHeader }),
        line: headerRecord.line,
      });
      return;
    }
    seen.add(normalized);
    headers.push(normalized);
    columnHeaderIndex.set(columnIndex, normalized);
  });

  if (headers.length === 0) {
    errors.push({ code: 'missing_header', message: t('core.csv.missing_header'), line: headerRecord.line });
    return { headers: [], rawHeaders, records: [], rowCount: 0, sampleRows: [], errors, warnings };
  }

  const dataRecords = syntax.records.slice(1).filter((record) => !isBlankRecord(record));
  const records: CsvRecord[] = [];

  dataRecords.forEach((raw, dataIndex) => {
    const rowNumber = dataIndex + 1;
    if (raw.cells.length > rawHeaders.length) {
      warnings.push({
        code: 'extra_cells',
        message: t('core.csv.extra_cells', { row: rowNumber, count: raw.cells.length - rawHeaders.length }),
        line: raw.line,
      });
    }
    const values: Record<string, string> = Object.create(null) as Record<string, string>;
    const alignedCells: string[] = [];
    for (let column = 0; column < rawHeaders.length; column += 1) {
      const header = columnHeaderIndex.get(column);
      const cell = raw.cells[column] ?? '';
      alignedCells.push(cell);
      if (header) values[header] = cell;
    }
    records.push({ row: rowNumber, line: raw.line, cells: alignedCells, values });
  });

  return {
    headers,
    rawHeaders,
    records,
    rowCount: records.length,
    sampleRows: dataRecords.slice(0, 5).map((record) => record.cells),
    errors,
    warnings,
  };
}

/** Formats a CSV field for tests/fixtures. Not used by the extension runtime. */
export function encodeCsvField(value: string): string {
  if (/[",\r\n]/.test(value)) return '"' + value.replaceAll('"', '""') + '"';
  return value;
}
