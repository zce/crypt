import type { CsvRecord } from '../csv';
import type { ImportIssue, ItemSource, TotpConfig } from '../model';

export interface ProviderFieldMapping {
  /** Canonical item field this CSV column feeds. */
  field: 'title' | 'urls' | 'username' | 'password' | 'totp' | 'notes' | 'vault';
  /** Header names (lowercase) accepted for the field. */
  columns: string[];
  required: boolean;
  description: string;
}

export interface ProviderContext {
  batchId: string;
  importedAt: string;
  fileName: string;
  /** Normalized headers of the CSV being parsed. */
  headers: string[];
}

/** A canonical-shaped record produced by a provider before vault reconciliation. */
export interface ParsedProviderItem {
  title: string;
  urls: string[];
  username: string;
  password: string;
  totp?: TotpConfig;
  notes?: string;
  vault?: string;
  source: ItemSource;
}

export interface ProviderParseResult {
  items: ParsedProviderItem[];
  warnings: ImportIssue[];
  errors: ImportIssue[];
  /** Number of data rows rejected (not imported). */
  skipped: number;
}

/**
 * A provider adapter. parse() receives non-empty data records and must never
 * include passwords, TOTP secrets or raw otpauth URIs in issue messages.
 */
export interface ImportProvider {
  id: string;
  displayName: string;
  version: string;
  description: string;
  fields: ProviderFieldMapping[];
  /** Repository-relative path of the synthetic, versioned fixture. */
  fixture: string;
  /** Returns a confidence in [0, 1] for the given CSV header row and sample data. */
  detect(headers: string[], sampleRows: string[][]): number;
  parse(rows: CsvRecord[], context: ProviderContext): ProviderParseResult;
}

export interface PlannedProvider {
  id: string;
  displayName: string;
  description: string;
  status: 'planned';
}
