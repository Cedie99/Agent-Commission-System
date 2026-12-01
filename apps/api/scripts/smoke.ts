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
  check(JSON.stringify(rep.data.months) === JSON.stringify([{ month: '2026-11', rows: 1 }, { month: '2026-10', rows: 5 }, { month: '2026-09', rows: 1 }]), 'months: Nov 1, Oct 5, Sep 1');
  const rows = rep.data.rows;
  check(rows.map((r: any) => r.invoiceNo).join(',') === 'DC0000009003,OPC000009007,OPC000009002,DC0000009001,DMY000009006', 'Oct rows, newest OR/CR Date first');
  const [gamma, zeta, beta, alpha, eps] = rows;
  check(gamma.itemNumber === '2350' && gamma.itemNumberNumeric && gamma.packaging === '12X1.1L' && gamma.volume === '132.0000' && gamma.official === null, 'GAMMA: item 2350, 12X1.1L, volume 132, no Official');
  check(gamma.as === 'Pedro Santos' && gamma.ss === ' Juan Dela Cruz' && gamma.sm === ' M. Reyes', 'Salesman split untrimmed');
  check(gamma.creditMemos.length === 1 && gamma.creditMemos[0].orNo === 'CM0000020001', 'GAMMA flagged with its credit memo');
  check(zeta.packaging === '' && zeta.volume === '0.0000' && zeta.official === '1680.0000' && zeta.tp === 'TP', 'ZETA: no packaging, Official 1,680, TP');
  check(beta.orNo === 'CR0000020002' && beta.official === '45248.0000' && beta.volume === '400.0000', 'BETA: latest payment kept, Official 45,248');
  check(alpha.priceList === 'DRO PLATINUM DEALER' && alpha.itemNumber === 'FP0621' && alpha.tp === '#N/A', 'ALPHA: first price list kept, "-O" stripped, TP #N/A');
  check(eps.volume === '296.4000' && eps.itemNumber === '2474', 'EPSILON: 24X650ML → 296.40');
  check(rep.data.totals.amount === '100866.0000' && rep.data.totals.volume === '852.4000' && rep.data.totals.official === '46928.0000', 'totals');

  console.log('Adjust a credit-memo line');
  const adj = await call(fin, 'PATCH', `/imports/${up.data.id}/report/lines/${gamma.id}`, { quantity: '8', amount: '8600', note: 'CM0000020001: 2 returned' });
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

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
