import { describe, expect, it } from 'vitest';
import { erpCustomerRecord, erpNameKey, parseErpCustomers, parseErpSalesmen, saleTeam, structureFromCodes, type SheetRows } from '../src';

// ERIC6 exports: machine names on row 1, display names on row 2.
const employees: SheetRows = [
  [1, ['EmployeeNo', 'Salutation', 'FirstName', 'MiddleName', 'LastName', 'Active']],
  [2, ['Employee No.', 'Salutation', 'First Name', 'Middle Name', 'Last Name', 'Active']],
  [3, ['000007', null, 'IN HOUSE/', 'ROSA LIMCAO/', 'P. TANCO', true]],
  [4, ['000220', null, 'NOEL VERANO/', 'J.Limcao/', 'J.Limcao', true]],
  [5, ['108605', null, 'Rosa', 'L.', 'Limcao', false]], // a person, not a team
  [6, ['000007', null, 'X/', 'Y/', 'Z', true]],
];

const customers: SheetRows = [
  [1, ['AccountType', 'CustomerCode', 'FirstName', 'LastName', 'CompanyName', 'SalesmanCode', 'Active', 'CustomerTypeId']],
  [2, ['Account Type', 'Customer Code', 'First Name', 'Last Name', 'Company Name', 'Salesman', 'Active', 'Customer Type']],
  [3, ['Corporate', 'Z0067', null, null, 'Brightway  Enterprises ', '000007', true, 'DEALER']],
  [4, ['Individual', 'C0101', 'Juan', 'Cruz', null, '000220', false, 'END USER']],
  [5, ['Corporate', 'Z0099', null, null, 'NO SALESMAN CO', null, true, 'GOVERNMENT']],
];

describe('ERIC6 Employee Master', () => {
  it('reads only the salesman team records, names as keys', () => {
    const s = parseErpSalesmen(employees);
    expect(s.found).toBe(true);
    expect(s.rows.map((r) => r.key)).toEqual(['000007', '000220', '000007']);
    expect(s.rows[0]!.record).toEqual({ code: '000007', asName: 'IN HOUSE', ssName: 'ROSA LIMCAO', smName: 'P TANCO', active: true });
    expect(s.rows[1]!.record.ssName).toBe('J LIMCAO');
    expect(s.rows[2]!.duplicateOf).toBe(3);
  });

  it('normalizes salesman names', () => {
    expect(erpNameKey('J. LIMCAO/')).toBe('J LIMCAO');
    expect(erpNameKey(' j.limcao ')).toBe('J LIMCAO');
  });
});

describe('ERIC6 Customer Master', () => {
  it('keys customers by name (company, else first + last)', () => {
    const c = parseErpCustomers(customers);
    expect(c.rows.map((r) => r.key)).toEqual(['BRIGHTWAY ENTERPRISES', 'JUAN CRUZ', 'NO SALESMAN CO']);
    expect(c.rows[1]!.record).toMatchObject({ customerNo: 'C0101', salesmanCode: '000220', active: false, customerType: 'END USER' });
    expect(c.rows[2]!.issues).toContain('No salesman: in house (no commission)');
  });

  it('takes AS / SS / SM from the salesman team and the structure from who is in house', () => {
    const team = parseErpSalesmen(employees).rows[0]!.record;
    const codes: Record<string, string> = { 'ROSA LIMCAO': 'ROSIE', 'P TANCO': 'PAUL' };
    const { record, issues } = erpCustomerRecord(parseErpCustomers(customers).rows[0]!.record, team, (n) => codes[n] ?? null);
    expect(issues).toEqual([]);
    expect(record).toMatchObject({ channel: 'DL', asCode: 'IH', ssCode: 'ROSIE', smCode: 'PAUL', structure: 'IH_SS_SM', commissionType: 'STANDARD', active: true, source: 'ERIC6' });
  });

  it('treats names without an agent code as in house, and flags unknown salesmen and customer types', () => {
    const rows = parseErpCustomers(customers).rows;
    const team = parseErpSalesmen(employees).rows[1]!.record;
    const unlinked = erpCustomerRecord(rows[1]!.record, team, () => null);
    expect(unlinked.issues).toEqual(['No agent code for NOEL VERANO, J LIMCAO: in house there (no commission)']);
    expect(unlinked.record).toMatchObject({ channel: 'EU', asCode: 'IH', ssCode: 'IH', smCode: 'IH', structure: 'IH_IH_IH' });
    const noTeam = erpCustomerRecord({ ...rows[0]!.record, salesmanCode: '999999' }, undefined, () => null);
    expect(noTeam.issues[0]).toMatch(/Salesman 999999 isn't a team record/);
    expect(erpCustomerRecord(rows[2]!.record, undefined, () => null).issues[0]).toMatch(/Customer type "GOVERNMENT" has no channel/);
  });
});

describe('structureFromCodes', () => {
  it.each([
    ['IH', 'IH', 'IH', 'IH_IH_IH'],
    ['IH', 'IH', 'PAUL', 'IH_IH_SM'],
    ['IH', 'ROSIE', 'PAUL', 'IH_SS_SM'],
    ['CECILE A.', 'IH', 'PAUL', 'AS_IH_SM'],
    ['ROSIE', 'ROSIE', 'PAUL', 'SS_SS_SM'],
    ['CECILE A.', 'ROSIE', 'PAUL', 'AS_SS_SM'],
    // An in-house SM under a paid AS or SS: the structure with an SM, whose share isn't paid (open question 87).
    ['CECILE A.', 'ROSIE', 'IH', 'AS_SS_SM'],
    ['ROSIE', 'ROSIE', 'IH', 'SS_SS_SM'],
    ['IH', 'ROSIE', 'IH', 'IH_SS_SM'],
    ['CECILE A.', 'IH', 'IH', 'AS_IH_SM'],
  ])('%s / %s / %s → %s', (as, ss, sm, want) => expect(structureFromCodes(as, ss, sm)).toBe(want));
});

describe('saleTeam: AS / SS / SM from the invoice’s Salesman column (the team at the time of the sale)', () => {
  // Invented names.
  const codes: Record<string, string> = { 'ANA REYES': 'ANA', 'B TANCO': 'BEN', 'C CRUZ': 'CARL' };
  const codeOf = (n: string) => codes[n] ?? null;

  it('reads the names as ERIC6 prints them, each under its linked agent code', () => {
    expect(saleTeam('Ana Reyes/ Ana Reyes/ B. Tanco', codeOf)).toEqual({ asCode: 'ANA', ssCode: 'ANA', smCode: 'BEN', structure: 'SS_SS_SM', unlinked: [] });
    expect(saleTeam('In House/ C. Cruz/ B. Tanco', codeOf)).toEqual({ asCode: 'IH', ssCode: 'CARL', smCode: 'BEN', structure: 'IH_SS_SM', unlinked: [] });
    expect(saleTeam('In House/ In House/ In House', codeOf)?.structure).toBe('IH_IH_IH');
  });

  it('names with no agent code are listed and leave no structure (the line is held)', () => {
    expect(saleTeam('In House/ Dina Lopez/ B. Tanco', codeOf)).toEqual({ asCode: 'IH', ssCode: 'IH', smCode: 'BEN', structure: null, unlinked: ['DINA LOPEZ'] });
  });

  it('a blank column: null (the customer’s team is used)', () => {
    expect(saleTeam('', codeOf)).toBeNull();
    expect(saleTeam(' / / ', codeOf)).toBeNull();
    expect(saleTeam(null, codeOf)).toBeNull();
  });
});
