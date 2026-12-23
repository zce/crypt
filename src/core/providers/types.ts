import type { Account, Vault } from '../schema';

/** Account candidate produced by an import provider (id optional, e.g. Crypt backup). */
export type ImportedAccount = Omit<Account, 'id'> & { id?: string };

export interface ProviderIssue {
  level: 'warning' | 'error';
  code: string;
  message: string;
  /** 1-based data row (CSV) when applicable. */
  row?: number;
  /** 1-based physical line when applicable. */
  line?: number;
}

export interface ProviderParseResult {
  accounts: ImportedAccount[];
  warnings: ProviderIssue[];
  errors: ProviderIssue[];
  /** Rows/entries intentionally skipped (e.g. blank CSV rows). */
  skipped: number;
  /** Number of data rows/entries considered. */
  rowCount: number;
}

export type ProviderId = 'crypt' | 'apple' | 'chrome';

export interface VaultProvider {
  id: ProviderId;
  displayName: string;
  description: string;
  kind: 'json' | 'csv';
  accept: string;
  exportFileBase: string;
  exportExtension: 'json' | 'csv';
  /** Whether this format can express TOTP secrets; false keeps existing TOTP on update. */
  importsTotp: boolean;
  /** Whether this format can express tags; false keeps existing tags on update. */
  importsTags: boolean;
  /** Returns a confidence in [0, 1] for the provided file text. */
  detect(input: string): number;
  parse(input: string): ProviderParseResult;
  serialize(vault: Vault): string;
}
