/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in a dev script */
/**
 * End-to-end smoke test against a running API (fresh seeded DB recommended: pnpm db:reset).
 *   pnpm --filter @ocs/api smoke
 *
 * 1. log in as finance → upload the sample raw ERIC6 deposit collection report (pnpm samples)
 * 2. check the generated OCTOBER 2026 report row by row (see samples/README.md)
 * 3. adjust a credit-memo line, export the sheet, reset the adjustment
 * 4. permissions: agents can't see imports, the report or engine settings
 */
import ExcelJS from 'exceljs';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SAMPLE_NAME } from './make-samples';
import { MASTER_SAMPLE_NAME, masterSampleWorkbook } from './master-sample';

const API = process.env.API_URL ?? 'http://localhost:3000';
const PASSWORD = process.env.SEED_DEFAULT_PASSWORD ?? 'ChangeMe123!';
const SAMPLES = resolve(__dirname, '../../../samples');

let failures = 0;
function check(cond: unknown, msg: string) {
  console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`);
  if (!cond) failures++;
}

async function call<T = any>(token: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; data: T; raw: ArrayBuffer }> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  let payload: FormData | string | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${API}${path}`, { method, headers, body: payload });
  const raw = await res.arrayBuffer();
  let data: any = null;
  try {
    data = JSON.parse(Buffer.from(raw).toString('utf8'));
  } catch {
    /* not json */
  }
  return { status: res.status, data, raw };
}

async function login(email: string) {
  const r = await call(null, 'POST', '/auth/login', { email, password: PASSWORD });
  if (r.status !== 201) throw new Error(`login ${email} failed: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data.accessToken as string;
}

async function waitFor<T>(fn: () => Promise<T>, done: (v: T) => boolean, label: string, timeoutMs = 120_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (done(v)) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function main() {
  console.log(`Smoke test against ${API}`);
  const fin = await login('finance@ocs.local');
  const as1 = await login('as1@ocs.local');

  console.log('AGENT list');
  const priorAgents = (await call(fin, 'GET', '/settings/report-agents')).data;
  const put = await call(fin, 'PUT', '/settings/report-agents', { agents: [{ name: 'JUAN DELA CRUZ', type: 'SS' }, { name: 'ZETA HAULERS INC.', type: 'TP' }] });
  check(put.status === 200 && put.data.length === 2, 'finance sets the AGENT / TYPE list');

  console.log('Upload');
  const file = `${SAMPLE_NAME}.xlsx`;
  const fd = new FormData();
  fd.append('file', new Blob([readFileSync(resolve(SAMPLES, file))]), file);
  const up = await call(fin, 'POST', '/imports', fd);
  check(up.status === 201, `upload ${file} → ${up.status}`);
  const batch = await waitFor(() => call(fin, 'GET', `/imports/${up.data.id}`), (r) => !['UPLOADED', 'VALIDATING'].includes(r.data.status), 'validation');
  check(batch.data.status === 'VALIDATED', `validated: ${batch.data.rowCount} rows, ${batch.data.errorCount} errors`);
  const s = batch.data.reportStats ?? {};
  check(s.creditMemoRows === 1 && s.zeroQuantityRows === 1 && s.supersededRows === 3 && s.selected === 7, `selection stats ${JSON.stringify(s)}`);

  console.log('Report');
  const rep = await call(fin, 'GET', `/imports/${up.data.id}/report`);
  check(rep.data.month === '2026-10' && rep.data.sheetName === 'OCTOBER 2026', `defaults to the month in the file name (${rep.data.sheetName})`);
  check(
    JSON.stringify(rep.data.months) ===
      JSON.stringify([
        { month: '2026-11', rows: 1, creditMemos: 0 },
        { month: '2026-10', rows: 5, creditMemos: 1 },
        { month: '2026-09', rows: 1, creditMemos: 0 },
      ]),
    'months: Nov 1, Oct 5 (+1 CM), Sep 1',
  );
  const rows = rep.data.rows;
  check(rows.map((r: any) => r.invoiceNo).join(',') === 'DC0000009003,OPC000009007,OPC000009002,DC0000009001,DMY000009006', 'Oct rows, newest OR/CR Date first');
  const [gamma, zeta, beta, alpha, eps] = rows;
  check(gamma.itemNumber === '2350' && gamma.itemNumberNumeric && gamma.packaging === '12X1.1L' && gamma.volume === '132.0000' && gamma.official === null, 'GAMMA: item 2350, 12X1.1L, volume 132, no Official');
  check(gamma.as === 'Pedro Santos' && gamma.ss === ' Juan Dela Cruz' && gamma.sm === ' M. Reyes', 'Salesman split untrimmed');
  check(gamma.orNo === 'AR0000020003' && !('creditMemos' in gamma), 'GAMMA: its payment row, with no credit-memo mark');
  const cms = rep.data.creditMemos;
  check(
    cms.length === 1 && cms[0].cmNo === 'CM0000020001' && cms[0].cmDate === '2026-10-15' && cms[0].invoiceNo === 'DC0000009003' && cms[0].amount === '10750.0000' && cms[0].volume === '132.0000',
    'credit memos: CM0000020001 listed separately, as exported',
  );
  check(rep.data.creditMemoTotals.rows === 1 && rep.data.creditMemoTotals.amount === '10750.0000', 'credit memo totals');
  check(zeta.packaging === '' && zeta.volume === '0.0000' && zeta.official === '1680.0000' && zeta.tp === 'TP', 'ZETA: no packaging, Official 1,680, TP');
  check(beta.orNo === 'CR0000020002' && beta.official === '45248.0000' && beta.volume === '400.0000', 'BETA: latest payment kept, Official 45,248');
  check(alpha.priceList === 'DRO PLATINUM DEALER' && alpha.itemNumber === 'FP0621' && alpha.tp === '#N/A', 'ALPHA: first price list kept, "-O" stripped, TP #N/A');
  check(eps.volume === '296.4000' && eps.itemNumber === '2474', 'EPSILON: 24X650ML → 296.40');
  check(rep.data.totals.amount === '100866.0000' && rep.data.totals.volume === '852.4000' && rep.data.totals.official === '46928.0000', 'totals');

  console.log('Adjust a line');
  const adj = await call(fin, 'PATCH', `/imports/${up.data.id}/report/lines/${gamma.id}`, { quantity: '8', amount: '8600', note: '2 returned' });
  check(adj.status === 200 && adj.data.volume === '105.6000' && adj.data.amount === '8600.0000' && adj.data.adjusted, 'adjusted qty 8 / amount 8,600 → volume 105.6');
  const exc = await call(fin, 'PATCH', `/imports/${up.data.id}/report/lines/${zeta.id}`, { excluded: true });
  check(exc.status === 200 && exc.data.excluded, 'excluded a line');
  const xlsx = await call(fin, 'GET', `/imports/${up.data.id}/report.xlsx`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(xlsx.raw);
  const ws = wb.getWorksheet('OCTOBER 2026');
  check(xlsx.status === 200 && ws?.getRow(1).getCell(19).value === 'TYPE' && ws.getRow(2).getCell(9).value === 8600 && ws.getRow(3).getCell(2).value === 'OPC000009002', 'export: sheet OCTOBER 2026, adjusted amount, excluded row left out');
  check(ws?.getRow(2).getCell(18).value === 'JUAN DELA CRUZ', 'export: AGENT list in column R');
  await call(fin, 'PATCH', `/imports/${up.data.id}/report/lines/${gamma.id}`, { quantity: null, amount: null, note: null });
  const reset = await call(fin, 'PATCH', `/imports/${up.data.id}/report/lines/${zeta.id}`, { excluded: false });
  check(reset.data.excluded === false && (await call(fin, 'GET', `/imports/${up.data.id}/report`)).data.rows[0].amount === '10750.0000', 'adjustments reset to the export values');

  await masterData(fin, as1);

  console.log('Permissions (as1@ocs.local)');
  check((await call(as1, 'GET', '/imports')).status === 403, 'AS cannot list imports');
  check((await call(as1, 'GET', `/imports/${up.data.id}/report`)).status === 403, 'AS cannot read the report');
  check((await call(as1, 'PUT', '/settings/report-agents', { agents: [] })).status === 403, 'AS cannot change the AGENT list');
  check((await call(as1, 'GET', '/settings/engine')).status === 403, 'AS cannot read engine settings (grace period)');

  await call(fin, 'DELETE', `/imports/${up.data.id}`);
  await call(fin, 'PUT', '/settings/report-agents', { agents: priorAgents });

  console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll smoke checks passed');
  process.exit(failures ? 1 : 0);
}

/** Steps 1–5: the master data import (Customer List, people, Pricelist, TPF, SC), its pages' APIs and the rules. */
async function masterData(fin: string, as1: string) {
  const upload = async (changed: boolean) => {
    const fd = new FormData();
    fd.append('file', new Blob([await masterSampleWorkbook({ changed })]), `${MASTER_SAMPLE_NAME}.xlsx`);
    const up = await call(fin, 'POST', '/master-data/imports', fd);
    check(up.status === 201, `master data upload (${changed ? 'changed' : 'first'}) → ${up.status}`);
    const v = await waitFor(() => call(fin, 'GET', `/master-data/imports/${up.data.batch.id}`), (r) => !['UPLOADED', 'VALIDATING'].includes(r.data.batch.status), 'master data read');
    return v.data;
  };
  const list = (v: any, l: string) => v.lists.find((x: any) => x.list === l);

  console.log('Master data: rules');
  const rules = await call(fin, 'GET', '/commission-rules/current?date=2026-10-01');
  check(rules.status === 200 && rules.data.rules.sasiPerLiter.EU === '0.5' && rules.data.rules.volume.standard.EU.D30 === '3.5' && rules.data.rules.volume.standard.RM.COD === null, "rules v1 = Finance's Commission Reference");

  console.log('Master data: first import');
  const first = await upload(false);
  check(first.batch.status === 'VALIDATED', `read: ${JSON.stringify(first.batch.errors)}`);
  const c = list(first, 'customers');
  check(c.found && c.NEW === 6 && c.DUPLICATE === 1 && c.withIssues === 1, `customers: 6 new, 1 duplicate, 1 with issues (${JSON.stringify(c)})`);
  check(list(first, 'people').NEW === 4, 'people: JUAN, PEDRO, MIKE, ANA');
  check(list(first, 'pricelist').NEW === 5 && list(first, 'pricelist').DUPLICATE === 1 && list(first, 'pricelist').withIssues === 1, 'pricelist: 5 items, 1 duplicate, SACHET flagged');
  check(list(first, 'tpf').NEW === 2 && list(first, 'tpf').withIssues === 1, 'TPF: 2, the HOLD remark flagged');
  check(list(first, 'sc').NEW === 2 && list(first, 'sc').DUPLICATE === 1, 'SC: 2, 1 duplicate');
  check(JSON.stringify(first.unknownAgentCodes.map((u: any) => u.code).sort()) === JSON.stringify(['LITO', 'ROSA', 'RSR.MLA']), `unknown agent codes ${JSON.stringify(first.unknownAgentCodes)}`);
  const beta = (await call(fin, 'GET', `/master-data/imports/${first.batch.id}/rows?list=customers&q=BETA`)).data.items[0];
  check(beta.record.channel === 'DR' && beta.record.ssCode === 'JUAN' && beta.record.structure === 'IH_SS_SM', 'BETA: "dr" → DR, "juan" → JUAN, "ih-SS-SM" → IH_SS_SM');
  const ana = (await call(fin, 'GET', `/master-data/imports/${first.batch.id}/rows?list=people&q=MIKE`)).data.items[0];
  check(ana.record.role === 'SM' && ana.issues[0]?.startsWith('No role'), 'MIKE (no role in the list) → SM, the column he appears in most, and says so');
  check((await call(as1, 'GET', '/master-data/imports')).status === 403, 'AS cannot see master data imports');

  const commitBody = { lists: ['customers', 'people', 'pricelist', 'tpf', 'sc'], customersEffectiveFrom: '2026-01-01', pricelistEffectiveFrom: '2026-09-01', pricelistName: 'SEPTEMBER 2026 PRICELIST' };
  const done = await call(fin, 'POST', `/master-data/imports/${first.batch.id}/commit`, commitBody);
  check(done.status === 201 && done.data.batch.status === 'COMMITTED' && done.data.commit.added.customers === 6, `commit → ${done.status} ${JSON.stringify(done.data.commit ?? done.data)}`);

  const custs = (await call(fin, 'GET', '/customer-accounts?pageSize=50')).data;
  check(custs.total === 6, `6 customers saved (${custs.total})`);
  const zeta = custs.items.find((x: any) => x.name === 'ZETA HAULERS INC.');
  check(zeta.current.channel === null && zeta.current.structure === null, 'ZETA saved with no channel / structure (computing will raise an exception)');
  check((await call(fin, 'GET', '/customer-accounts?incomplete=true')).data.total === 1, 'filter: 1 customer with a missing channel / structure');
  check((await call(fin, 'GET', '/customer-accounts?agent=juan')).data.total === 4, 'filter by agent code JUAN (any column): ALPHA, BETA, GAMMA, ZETA');

  const pls = (await call(fin, 'GET', '/channel-pricelists')).data;
  check(pls.length === 1 && pls[0].itemCount === 5 && pls[0].effectiveFrom === '2026-09-01', 'one pricelist version from 2026-09-01, 5 items');
  const fr = (await call(fin, 'GET', `/channel-pricelists/${pls[0].id}/items?q=FR0146`)).data.items[0];
  check(fr.perLiter.DR === '100' && fr.perLiter.EU === '120' && fr.litersPerPackage === '200.0000', 'FR0146: DR 20,000 / 200 L = 100 per liter');
  const coolant = (await call(fin, 'GET', `/channel-pricelists/${pls[0].id}/items?q=2350`)).data.items[0];
  check(coolant.productCode === '2350' && coolant.perLiter.PL === '100', 'all-digit code 2350 kept; PL 1,320 / 13.2 L = 100');

  const tpfs = (await call(fin, 'GET', '/tpf-agreements')).data.items;
  const hold = tpfs.find((t: any) => t.tpfNo === 'TP900002');
  check(hold.type === 'ONE_TIME' && hold.invoiceNo === 'DC0000009003' && hold.notes === 'HOLD' && hold.entryDate === null, 'TP900002: one time, its HOLD remark kept as a note');
  const scs = (await call(fin, 'GET', '/special-commissions')).data.items;
  check(scs.length === 2 && scs.find((s: any) => s.scCode === 'MIKE1P').amountPerLiter === '1.0000', 'SC: MIKE1P ₱1/L (the first of the two rows)');

  console.log('Master data: people and agent codes');
  const unknown = (await call(fin, 'GET', '/agent-codes/unknown')).data;
  check(JSON.stringify(unknown.map((u: any) => u.code).sort()) === JSON.stringify(['LITO', 'ROSA', 'RSR.MLA']), 'still unknown: LITO, ROSA, RSR.MLA');
  const mike = (await call(fin, 'GET', '/people?q=MIKE')).data.items.find((p: any) => p.code === 'MIKE');
  const withAlias = await call(fin, 'PUT', `/people/${mike.id}`, { code: 'MIKE', fullName: mike.fullName, role: mike.role, status: mike.status, aliases: ['RSR.MLA'] });
  check(withAlias.status === 200 && withAlias.data.aliases[0] === 'RSR.MLA', 'Finance adds RSR.MLA as an alias');
  check((await call(fin, 'GET', '/agent-codes/unknown')).data.length === 2, 'RSR.MLA no longer unknown');
  const juan = (await call(fin, 'GET', '/people?q=JUAN')).data.items.find((p: any) => p.code === 'JUAN');
  const clash = await call(fin, 'PUT', `/people/${juan.id}`, { code: 'JUAN', fullName: juan.fullName, role: juan.role, status: juan.status, aliases: ['rsr.mla'] });
  check(clash.status === 409, 'an alias already used by another person is refused');

  console.log('Master data: re-import (changed)');
  const second = await upload(true);
  const c2 = list(second, 'customers');
  check(c2.NEW === 1 && c2.UPDATED === 1 && c2.UNCHANGED === 5, `customers: 1 new (ETA), 1 updated (BETA), 5 unchanged (${JSON.stringify(c2)})`);
  const betaRow = (await call(fin, 'GET', `/master-data/imports/${second.batch.id}/rows?list=customers&filter=UPDATED`)).data.items[0];
  check(JSON.stringify(betaRow.changes) === JSON.stringify(['Channel: DR → EU', 'SS: JUAN → PEDRO']), `BETA changes ${JSON.stringify(betaRow.changes)}`);
  check(list(second, 'tpf').UPDATED === 1 && list(second, 'pricelist').UPDATED === 1, 'TPF TP900001 and pricelist FR0146 updated');
  const clashDate = await call(fin, 'POST', `/master-data/imports/${second.batch.id}/commit`, { ...commitBody, customersEffectiveFrom: '2026-10-01' });
  check(clashDate.status === 409, 'a second pricelist on the same date is refused');
  const done2 = await call(fin, 'POST', `/master-data/imports/${second.batch.id}/commit`, { ...commitBody, customersEffectiveFrom: '2026-10-01', pricelistEffectiveFrom: '2026-10-01', pricelistName: 'OCTOBER 2026 PRICELIST' });
  check(done2.status === 201 && done2.data.commit.updated.customers === 1 && done2.data.commit.added.customers === 1, 'second commit');
  const betaId = (await call(fin, 'GET', '/customer-accounts?q=BETA')).data.items[0].id;
  const betaDetail = (await call(fin, 'GET', `/customer-accounts/${betaId}`)).data;
  check(
    betaDetail.versions.length === 2 && betaDetail.versions[0].effectiveFrom === '2026-10-01' && betaDetail.versions[0].channel === 'EU' && betaDetail.versions[1].channel === 'DR',
    'BETA keeps its history: DR from 2026-01-01, EU from 2026-10-01',
  );
  check((await call(fin, 'GET', '/channel-pricelists')).data.length === 2, 'two pricelist versions');
  check((await call(fin, 'GET', '/tpf-agreements?q=TP900001')).data.items[0].amountPerLiter === '6.0000', 'TP900001 now ₱6/L');

  console.log('Master data: edits in the app');
  const back = await call(fin, 'POST', `/customer-accounts/${betaId}/versions`, { effectiveFrom: '2026-09-01', channel: 'DL', asCode: 'IH', ssCode: 'JUAN', smCode: 'MIKE', structure: 'IH_SS_SM', commissionType: 'STANDARD' });
  check(back.status === 409, 'a change dated before the latest assignment is refused');
  const next = await call(fin, 'POST', `/customer-accounts/${betaId}/versions`, { effectiveFrom: '2026-11-01', channel: 'DL', asCode: 'ih', ssCode: 'juan', smCode: 'mike', structure: 'IH_SS_SM', commissionType: 'STANDARD', note: 'Back to Juan' });
  check(next.status === 201 && next.data.versions.length === 3 && next.data.current.ssCode === 'JUAN' && next.data.current.source === 'finance@ocs.local', 'new assignment from 2026-11-01, codes upper-cased');
  const newRules = await call(fin, 'POST', '/commission-rules', { effectiveFrom: '2026-11-01', note: 'Smoke: SASI EU 0.60', rules: { ...rules.data.rules, sasiPerLiter: { ...rules.data.rules.sasiPerLiter, EU: '0.60' } } });
  check(newRules.status === 201, 'new rules version');
  check((await call(fin, 'GET', '/commission-rules/current?date=2026-10-31')).data.rules.sasiPerLiter.EU === '0.5' && (await call(fin, 'GET', '/commission-rules/current?date=2026-11-01')).data.rules.sasiPerLiter.EU === '0.6', 'rules by date: 0.5 until Oct 31, 0.6 from Nov 1');
  check((await call(fin, 'POST', '/commission-rules', { effectiveFrom: '2026-11-01', rules: rules.data.rules })).status === 409, 'one rules version per date');
  check((await call(as1, 'GET', '/customer-accounts')).status === 403, 'AS cannot read customers');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
