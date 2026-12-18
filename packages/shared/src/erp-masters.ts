/**
 * ERIC6's own master data exports, read by the master data import beside (or instead of) Finance's workbook:
 *
 * - `Employee Master`: people, and the salesman TEAM records customers are assigned to. A team record is written
 *   in the name columns as "AS / SS / SM" (First Name = AS, Middle Name = SS, Last Name = SM, each ending in "/"),
 *   e.g. 000007 = "IN HOUSE/ | JOYCE MEJARITO/ | M. SANTOS". Only team records are read.
 * - `Customer Master`: each customer's code, name, Customer Type (→ channel), Active and Salesman (a team code).
 *
 * A customer's AS / SS / SM are its salesman team's names, each paid under the agent code Finance links it to once
 * (JOYCE MEJARITO → JOYZ; "IN HOUSE" = IH). The sales structure follows from which positions are in house.
 * Comm type and With TP aren't in ERIC6: a saved customer keeps its own, a new one is STANDARD without TP.
 * Pure: rows in, records + issues out.
 */
import { type Channel, type SalesStructure } from './enums';
import { cellText, findHeader, IN_HOUSE_CODE, nameKey, type Cells, type CustomerRecord, type ParsedRow, type ParsedSheet, type SheetRows } from './master-data';

/** The sheet names in ERIC6's exports. */
export const ERP_SHEETS = { customers: 'Customer Master', employees: 'Employee Master' } as const;

/** ERIC6 Customer Type → channel. A type not listed here leaves the channel blank (the worksheet holds the line). */
export const ERP_CUSTOMER_TYPES: Readonly<Record<string, Channel>> = {
  DEALER: 'DL',
  'END USER': 'EU',
  DISTRIBUTOR: 'DR',
  'PRIVATE LABEL': 'PL',
  'TOLL BLEND': 'TB',
};

/**
 * A salesman name as a key: upper case, no "/", dots as spaces, single spaces. "J.Mejarito", "J. MEJARITO" and
 * "J MEJARITO/" are the same name.
 */
export const erpNameKey = (v: unknown) =>
  cellText(v)
    .replace(/\//g, ' ')
    .replace(/\./g, ' ')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');

/** "IN HOUSE", "INHOUSE", "IH" or blank: in-house, nobody is paid. */
export const isErpInHouse = (name: string) => name === '' || name === 'IN HOUSE' || name === 'INHOUSE' || name === IN_HOUSE_CODE;

export interface ErpSalesmanRecord {
  /** The code customers carry in Customer Master's Salesman column (e.g. 000007). */
  code: string;
  /** Name keys (erpNameKey). */
  asName: string;
  ssName: string;
  smName: string;
  active: boolean;
}

export const ERP_SALESMAN_FIELDS: Partial<Record<keyof ErpSalesmanRecord, string>> = { asName: 'AS', ssName: 'SS', smName: 'SM', active: 'Active' };

export interface ErpCustomerRow {
  customerNo: string;
  name: string;
  customerType: string | null;
  /** Salesman team code; null when blank. */
  salesmanCode: string | null;
  active: boolean;
}

const boolCell = (v: unknown) => (typeof v === 'boolean' ? v : /^(true|yes|1)$/i.test(cellText(v).trim()));
const markDuplicates = <T>(rows: ParsedRow<T>[]) => {
  const first = new Map<string, number>();
  for (const r of rows) {
    const seen = first.get(r.key);
    if (seen === undefined) first.set(r.key, r.sheetRow);
    else r.duplicateOf = seen;
  }
  return rows;
};
const col = (cells: Cells, i: number) => (i >= 0 ? cells[i] : null);

/** Employee Master → its salesman team records. Rows that aren't teams (real employees) are skipped. */
export function parseErpSalesmen(rows: SheetRows): ParsedSheet<ErpSalesmanRecord> {
  const h = findHeader(rows, ['EmployeeNo', 'FirstName', 'LastName', 'Active']);
  if (!h) return { found: false, headerRow: null, rows: [] };
  const c = { code: h.col('EmployeeNo'), first: h.col('FirstName'), middle: h.col('MiddleName'), last: h.col('LastName'), active: h.col('Active') };
  const out: ParsedRow<ErpSalesmanRecord>[] = [];
  for (const [sheetRow, cells] of rows) {
    if (sheetRow <= h.rowNo) continue;
    const code = cellText(col(cells, c.code)).trim();
    const names = [c.first, c.middle, c.last].map((i) => cellText(col(cells, i)));
    if (!code || /^employee no/i.test(code) || !names.some((n) => n.includes('/'))) continue;
    const [asName, ssName, smName] = names.map(erpNameKey) as [string, string, string];
    const issues = !smName ? ['No SM in this team record'] : [];
    out.push({ sheetRow, key: code.toUpperCase(), record: { code, asName, ssName, smName, active: boolCell(col(cells, c.active)) }, issues, duplicateOf: null });
  }
  return { found: true, headerRow: h.rowNo, rows: markDuplicates(out) };
}

/** Customer Master → its rows, keyed by customer name (as Finance's list and the deposit report are). */
export function parseErpCustomers(rows: SheetRows): ParsedSheet<ErpCustomerRow> {
  const h = findHeader(rows, ['CustomerCode', 'SalesmanCode', 'CustomerTypeId']);
  if (!h) return { found: false, headerRow: null, rows: [] };
  const c = {
    code: h.col('CustomerCode'),
    company: h.col('CompanyName'),
    first: h.col('FirstName'),
    last: h.col('LastName'),
    salesman: h.col('SalesmanCode'),
    type: h.col('CustomerTypeId'),
    active: h.col('Active'),
  };
  const out: ParsedRow<ErpCustomerRow>[] = [];
  for (const [sheetRow, cells] of rows) {
    if (sheetRow <= h.rowNo) continue;
    const customerNo = cellText(col(cells, c.code)).trim();
    if (!customerNo || /^customer code$/i.test(customerNo)) continue;
    const company = cellText(col(cells, c.company)).trim();
    const name = company || [col(cells, c.first), col(cells, c.last)].map((v) => cellText(v).trim()).filter(Boolean).join(' ');
    const issues = name ? [] : ['No company or person name'];
    const salesmanCode = cellText(col(cells, c.salesman)).trim() || null;
    if (!salesmanCode) issues.push('No salesman: in house (no commission)');
    out.push({
      sheetRow,
      key: name ? nameKey(name) : customerNo.toUpperCase(),
      record: { customerNo, name: name || customerNo, customerType: cellText(col(cells, c.type)).trim() || null, salesmanCode, active: boolCell(col(cells, c.active)) },
      issues,
      duplicateOf: null,
    });
  }
  return { found: true, headerRow: h.rowNo, rows: markDuplicates(out) };
}

/**
 * The sales structure a team's agent codes make: who of AS / SS / SM is in house. AS and SS being the same code is
 * SS_SS_SM (the SS sells to the customer). An in-house SM under a paid AS or SS (e.g. BERNARD / BERNARD / IN HOUSE)
 * takes the structure it would have with an SM, and the SM's share isn't paid: no SM, no SM commission (Finance,
 * 2026-12-17, open question 87). Always a structure; the `| null` stays for callers that check.
 */
export function structureFromCodes(as: string, ss: string, sm: string): SalesStructure | null {
  const ih = (c: string) => c === IN_HOUSE_CODE;
  if (ih(as) && ih(ss)) return ih(sm) ? 'IH_IH_IH' : 'IH_IH_SM';
  if (ih(as)) return 'IH_SS_SM';
  if (ih(ss)) return 'AS_IH_SM';
  return as === ss ? 'SS_SS_SM' : 'AS_SS_SM';
}

/**
 * The AS / SS / SM of a sale: the salesman team ERIC6 printed on the deposit report line (Salesman column,
 * "Maria Cedro/ Maria Cedro/ E. Onnagan"), i.e. the team at the time of the sale, each name paid under the agent code
 * Finance linked it to (`codeOf`; in-house names are IH). Finance decided 2026-12-17 that the salesman at the time of
 * the sale gets the commission, not the customer's current team (a customer moved to another salesman keeps paying
 * the old one on older invoices). null when the column is blank: the customer's team is used. `unlinked`: names with
 * no agent code yet (the worksheet holds the line until Finance links them).
 */
export function saleTeam(
  salesman: string | null | undefined,
  codeOf: (name: string) => string | null,
): { asCode: string; ssCode: string; smCode: string; structure: SalesStructure | null; unlinked: string[] } | null {
  if (!salesman || !salesman.replace(/\//g, '').trim()) return null;
  const [as = '', ss = '', sm = ''] = salesman.split('/');
  const names = [as, ss, sm].map(erpNameKey);
  const resolved = names.map((n) => (isErpInHouse(n) ? IN_HOUSE_CODE : codeOf(n)));
  const unlinked = [...new Set(names.filter((_, i) => resolved[i] === null))];
  const codes = resolved.map((c) => c ?? IN_HOUSE_CODE) as [string, string, string];
  return { asCode: codes[0], ssCode: codes[1], smCode: codes[2], structure: unlinked.length ? null : structureFromCodes(...codes), unlinked };
}

/**
 * A customer record from its Customer Master row and salesman team. `codeOf` gives a name's agent code; null: Finance left
 * it blank, i.e. no agent in that position (some customers have none), so it is in house there (IH, never paid).
 */
export function erpCustomerRecord(
  row: ErpCustomerRow,
  team: ErpSalesmanRecord | undefined,
  codeOf: (name: string) => string | null,
): { record: CustomerRecord; issues: string[] } {
  const issues: string[] = [];
  const type = row.customerType ? nameKey(row.customerType) : null;
  const channel = type ? (ERP_CUSTOMER_TYPES[type] ?? null) : null;
  if (!channel) issues.push(type ? `Customer type "${row.customerType}" has no channel (${Object.keys(ERP_CUSTOMER_TYPES).join(', ')})` : 'No customer type');
  // No salesman: no agent at all, so in house in every position.
  let codes: [string, string, string] = row.salesmanCode ? ['', '', ''] : [IN_HOUSE_CODE, IN_HOUSE_CODE, IN_HOUSE_CODE];
  if (row.salesmanCode && !team) issues.push(`Salesman ${row.salesmanCode} isn't a team record in the Employee Master (upload the Employee Master)`);
  if (team) {
    const names = [team.asName, team.ssName, team.smName];
    const resolved = names.map((n) => (isErpInHouse(n) ? IN_HOUSE_CODE : codeOf(n)));
    const missing = names.filter((n, i) => resolved[i] === null);
    if (missing.length) issues.push(`No agent code for ${[...new Set(missing)].join(', ')}: in house there (no commission)`);
    codes = resolved.map((c) => c ?? IN_HOUSE_CODE) as [string, string, string];
  }
  const structure = codes.every(Boolean) ? structureFromCodes(...codes) : null;
  if (codes.every(Boolean) && !structure) issues.push(`No sales structure fits AS ${codes[0]} / SS ${codes[1]} / SM ${codes[2]}`);
  return {
    record: {
      customerNo: row.customerNo,
      name: row.name,
      sinceYear: null,
      channel,
      asCode: codes[0],
      ssCode: codes[1],
      smCode: codes[2],
      structure,
      commissionType: 'STANDARD',
      withTp: false,
      active: row.active,
      salesmanCode: row.salesmanCode,
      source: 'ERIC6',
    },
    issues,
  };
}

/** A salesman name customers in an upload use, with how often per position and the agent codes suggested for it. */
export interface ErpNameUse {
  name: string;
  uses: { AS: number; SS: number; SM: number };
  /** The agent code saved for this name; null: not linked yet. */
  code: string | null;
  /**
   * Codes Finance's saved assignments give the same customers in the same position (uses = how many), most first;
   * from 'people' when a person's name / alias / code is this name (uses 0 if no customer agrees).
   */
  suggestions: { code: string; uses: number; from: 'people' | 'customers' }[];
}
