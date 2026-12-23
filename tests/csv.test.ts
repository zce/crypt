import { describe, expect, it } from 'vitest';
import { encodeCsvField, parseCsv } from '../src/core/csv';

describe('RFC 4180 CSV parser', () => {
  it('handles BOM, CRLF, quoted commas, escaped quotes, multiline notes, blank lines and unknown columns', () => {
    const input =
      '\uFEFFTitle,Notes,Unknown\r\n' +
      '"A, B","line1\r\n""quoted"" line2",x\r\n' +
      '\r\n' +
      '   \r\n' +
      'C,plain,\r\n';
    const table = parseCsv(input);
    expect(table.errors).toEqual([]);
    expect(table.headers).toEqual(['title', 'notes', 'unknown']);
    expect(table.records).toHaveLength(2);
    expect(table.records[0]).toMatchObject({ row: 1, line: 2 });
    expect(table.records[0]!.values.title).toBe('A, B');
    expect(table.records[0]!.values.notes).toBe('line1\n"quoted" line2');
    expect(table.records[0]!.values.unknown).toBe('x');
    expect(table.records[1]).toMatchObject({ row: 2, line: 6 });
    expect(table.records[1]!.values).toEqual({ title: 'C', notes: 'plain', unknown: '' });
  });

  it('pads short rows, ignores extra cells with a warning, and handles a trailing comma at EOF', () => {
    const table = parseCsv('a,b,c\n1,2\n3,4,5,6\n7,8,');
    expect(table.records).toHaveLength(3);
    expect(table.records[0]!.values).toEqual({ a: '1', b: '2', c: '' });
    expect(table.records[1]!.values).toEqual({ a: '3', b: '4', c: '5' });
    expect(table.records[2]!.values).toEqual({ a: '7', b: '8', c: '' });
    expect(table.warnings.map((warning) => warning.code)).toEqual(['extra_cells']);
  });

  it('supports LF, bare CR and quoted line breaks with CRLF normalization', () => {
    const table = parseCsv('a,b\r1,"x\r\ny"\r2,"p\rq"');
    expect(table.records).toHaveLength(2);
    expect(table.records[0]!.values).toEqual({ a: '1', b: 'x\ny' });
    expect(table.records[1]!.values).toEqual({ a: '2', b: 'p\nq' });
    expect(table.records[1]!.line).toBe(4);
  });

  it('skips comma-only blank rows and quoted empty fields stay representable', () => {
    const table = parseCsv('a,b\n,\n   \n\t\n');
    expect(table.records).toHaveLength(0);
    const table2 = parseCsv('a,b\n"",x\n');
    expect(table2.records).toHaveLength(1);
    expect(table2.records[0]!.values).toEqual({ a: '', b: 'x' });
  });

  it('reports unterminated quotes with a line number', () => {
    const table = parseCsv('a,b\n1,"oops\nstill inside');
    expect(table.errors).toHaveLength(1);
    expect(table.errors[0]).toMatchObject({ code: 'unterminated_quote', line: 2 });
    expect(table.records).toHaveLength(1);
  });

  it('reports stray quotes in unquoted fields and characters after a closing quote', () => {
    const table = parseCsv('a,b\nfoo"bar,baz\n"ok"junk,2\n');
    expect(table.errors.map((error) => error.code)).toEqual(['unexpected_quote', 'unexpected_char_after_quote']);
    expect(table.errors.map((error) => error.line)).toEqual([2, 3]);
  });

  it('reports an empty CSV and empty headers', () => {
    expect(parseCsv('\uFEFF\r\n\n').errors.map((error) => error.code)).toEqual(['empty_csv']);
    const table = parseCsv('a,,b,a\n1,2,3,4\n');
    expect(table.headers).toEqual(['a', 'b']);
    expect(table.warnings.map((warning) => warning.code)).toEqual(['empty_header', 'duplicate_header']);
    expect(table.records[0]!.values).toEqual({ a: '1', b: '3' });
  });

  it('reports a missing valid header row', () => {
    const table = parseCsv(',,\n1,2\n');
    expect(table.headers).toEqual([]);
    expect(table.records).toEqual([]);
    expect(table.errors.map((error) => error.code)).toContain('missing_header');
  });

  it('handles headers with surrounding spaces and uppercase letters case-insensitively', () => {
    const table = parseCsv(' Name , URL \nAlice,https://example.com\n');
    expect(table.headers).toEqual(['name', 'url']);
    expect(table.records[0]!.values.name).toBe('Alice');
  });

  it('round-trips fields with encodeCsvField', () => {
    const value = 'comma, quote " and\nnewline';
    const table = parseCsv('v\n' + encodeCsvField(value) + '\n');
    expect(table.records[0]!.values.v).toBe(value);
  });
});
