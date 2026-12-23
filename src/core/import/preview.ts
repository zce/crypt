import { parseCsv } from '../csv';
import type { CsvTable } from '../csv';
import { emptyImportStats } from '../model';
import type { ImportIssue, ImportRecord, ImportStats, VaultItem } from '../model';
import { detectProviders, autoDetectProvider } from '../providers';
import type { ImportProvider, ProviderDetection } from '../providers';
import { normalizeProviderItems, reconcileBatch } from './normalize';
import { reconcileImport } from './reconcile';
import type { ConflictPreviewGroup, ItemDetail, UpdatedItemDetail } from './reconcile';

export interface CsvDetectionResult {
  table: CsvTable;
  detections: ProviderDetection[];
  autoSelectedProviderId: string | null;
}

/** Parses a CSV document and ranks providers for the UI's auto-detection step. */
export function detectCsvText(text: string): CsvDetectionResult {
  const table = parseCsv(text);
  const detections = table.headers.length > 0 ? detectProviders(table.headers, table.sampleRows) : [];
  const auto = table.headers.length > 0 ? autoDetectProvider(table.headers, table.sampleRows) : null;
  return { table, detections, autoSelectedProviderId: auto?.provider.id ?? null };
}

export interface ImportPreviewOptions {
  text: string;
  fileName: string;
  provider: ImportProvider;
  existingItems: VaultItem[];
  batchId?: string;
  importedAt?: string;
}

export interface ImportPreview {
  providerId: string;
  providerName: string;
  providerVersion: string;
  batchId: string;
  importedAt: string;
  fileName: string;
  rowCount: number;
  canCommit: boolean;
  /** Final vault items after reconciliation; null when the import is blocked. */
  items: VaultItem[] | null;
  stats: ImportStats;
  issues: ImportIssue[];
  added: ItemDetail[];
  updated: UpdatedItemDetail[];
  deleted: ItemDetail[];
  conflicts: ConflictPreviewGroup[];
  /** Number of candidates in this batch with a same-batch identity conflict. */
  batchConflictCount: number;
}

function csvIssueToIssue(level: 'warning' | 'error', issue: { code: string; message: string; line: number }): ImportIssue {
  return { level, code: issue.code, message: issue.message, line: issue.line };
}

/**
 * Parses a CSV entirely in memory and reconciles it against the current vault.
 * Nothing is written to storage here. Only a preview whose canCommit is true
 * and whose plan the user confirms may be persisted.
 */
export function buildImportPreview(options: ImportPreviewOptions): ImportPreview {
  const batchId = options.batchId ?? globalThis.crypto.randomUUID();
  const importedAt = options.importedAt ?? new Date().toISOString();
  const table = parseCsv(options.text);
  const issues: ImportIssue[] = [];
  for (const error of table.errors) issues.push(csvIssueToIssue('error', error));

  const base: Omit<ImportPreview, 'canCommit' | 'stats'> = {
    providerId: options.provider.id,
    providerName: options.provider.displayName,
    providerVersion: options.provider.version,
    batchId,
    importedAt,
    fileName: options.fileName,
    rowCount: table.rowCount,
    items: null,
    issues,
    added: [],
    updated: [],
    deleted: [],
    conflicts: [],
    batchConflictCount: 0,
  };

  const csvErrorCount = table.errors.length;
  if (table.headers.length === 0) {
    return {
      ...base,
      canCommit: false,
      stats: { ...emptyImportStats(), skipped: table.rowCount, warnings: issues.filter((i) => i.level === 'warning').length },
    };
  }

  const parsed = options.provider.parse(table.records, {
    batchId,
    importedAt,
    fileName: options.fileName,
    headers: table.headers,
  });

  issues.push(...parsed.warnings, ...parsed.errors);
  for (const warning of table.warnings) issues.push(csvIssueToIssue('warning', warning));

  const warnings = issues.filter((issue) => issue.level === 'warning').length;
  const headerFatal = parsed.errors.some((error) => error.code === 'missing_columns');
  let batch: ReturnType<typeof reconcileBatch> | null = null;
  if (csvErrorCount === 0 && !headerFatal && parsed.items.length > 0) {
    batch = reconcileBatch(normalizeProviderItems(parsed.items));
  }

  if (csvErrorCount > 0 || headerFatal || !batch || batch.candidates.length === 0) {
    if (csvErrorCount === 0 && !headerFatal && parsed.items.length === 0) {
      issues.push({ level: 'error', code: 'no_items', message: '没有可导入的有效条目，已取消导入。' });
    }
    return {
      ...base,
      canCommit: false,
      stats: {
        ...emptyImportStats(),
        parsed: parsed.items.length,
        skipped: parsed.skipped,
        warnings,
      },
    };
  }

  const reconciled = reconcileImport(options.existingItems, batch.candidates, options.provider.id);
  const stats: ImportStats = {
    ...reconciled.stats,
    skipped: parsed.skipped,
    warnings,
  };

  return {
    ...base,
    canCommit: true,
    items: reconciled.items,
    stats,
    issues,
    added: reconciled.added,
    updated: reconciled.updated,
    deleted: reconciled.deleted,
    conflicts: reconciled.conflicts,
    batchConflictCount: batch.candidates.filter((candidate) => candidate.batchConflict).length,
  };
}

export const MAX_STORED_ISSUES = 100;

/** Builds the encrypted-payload summary persisted after a confirmed import. */
export function makeImportRecord(preview: ImportPreview): ImportRecord {
  const sortedIssues = [...preview.issues].sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1));
  const stored = sortedIssues.slice(0, MAX_STORED_ISSUES);
  const record: ImportRecord = {
    batchId: preview.batchId,
    provider: preview.providerId,
    providerName: preview.providerName,
    fileName: preview.fileName,
    importedAt: preview.importedAt,
    stats: { ...preview.stats },
    issues: stored,
  };
  if (sortedIssues.length > stored.length) record.omittedIssues = sortedIssues.length - stored.length;
  return record;
}
