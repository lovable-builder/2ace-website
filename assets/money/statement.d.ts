// Types for statement.js, so the customer app (TypeScript) can import it without allowJs.
export type Translate = (key: string, vars?: Record<string, string | number>) => string;

export type MoneyLine = {
  at: string; type: 'sale' | 'sale_unpriced' | 'refund' | 'fee' | 'fee_test'; ref: string | null; order_ref: string | null;
  sku: string | null; name: string | null; qty: number | null; net: number | null; vat: number | null; gross: number | null;
  tax_percent: number | null; kind: string | null; status: string | null;
};
export type MoneyTotals = {
  orders_shipped: number; units_sold: number; sales_net: number; sales_vat: number; sales_gross: number;
  unpriced_lines: number; unpriced_units: number; refunds: number; refunds_net: number; refunds_vat: number; refunds_gross: number;
  fees_net: number; fees_vat: number; fees_gross: number; fees_waiting_net: number; fees_by_kind: Record<string, number>; test_fees_net: number;
};
export type Statement = {
  org: { id?: string; name: string; vat_id?: string | null; address_line?: string | null; postal_code?: string | null; city?: string | null; country?: string | null };
  from: string; to: string; currency?: string; generated_at?: string;
  totals: MoneyTotals; lines: MoneyLine[]; lines_total?: number; lines_truncated?: boolean;
  closed?: boolean; closed_at?: string; changed_since_close?: boolean; live_totals?: MoneyTotals;
};
export type SummaryRow = { label: string; net: number | null; vat: number | null; gross: number | null; strong?: boolean };

export const LABELS: string[];
export const KIND: Record<string, string>;
export function zl(v: number | string | null | undefined, unit?: boolean): string;
export function day(iso: string | null | undefined): string;
export function typeLabel(l: Pick<MoneyLine, 'type' | 'kind'>, t?: Translate): string;
export function statusLabel(l: Pick<MoneyLine, 'status'>, t?: Translate): string;
export function summary(st: Statement, t?: Translate): { rows: SummaryRow[]; facts: [string, string][]; kinds: [string, number | null][] };
export const LINE_HEAD: string[];
export function lineRows(st: Statement, t?: Translate): (string | number | null)[][];
export function fileName(st: Statement, ext: string): string;
export function toCsv(st: Statement, t?: Translate): string;
export function toXlsx(st: Statement, t?: Translate): Uint8Array;
export function zip(files: Record<string, string | Uint8Array>): Uint8Array;
export function toPdf(st: Statement, t?: Translate, deps?: Record<string, unknown>): Promise<Uint8Array>;
export function download(data: BlobPart, name: string, type: string): void;
export const MIME: { csv: string; xlsx: string; pdf: string };
