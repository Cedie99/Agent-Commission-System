import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet } from 'lucide-react';
import { useRef, useState } from 'react';
import { fileInputClass, ImportHistory, ImportPreview, sendImportFile } from '@/components/app/import-review';
import { Button } from '@/components/ui/button';
import { Alert, Card, CardContent, CardHeader, CardTitle, Field, PageHeader } from '@/components/ui/primitives';
import { can } from '@/lib/auth';

export const Route = createFileRoute('/_app/sales-orders')({ component: SalesOrdersPage });

/**
 * ERIC6's Sales Register by invoice (CU010): the Sales Order each invoice was billed from. The worksheet looks every SRP
 * up on the SO date (Commission rules → SRP date), so each month's invoices need their Sales Register uploaded.
 */
function SalesOrdersPage() {
  const qc = useQueryClient();
  const canWrite = can('imports:write');
  const fileRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const upload = useMutation({
    mutationFn: () => sendImportFile('SALES_ORDERS', fileRef.current),
    onSuccess: (b) => {
      setSelected(b.id);
      if (fileRef.current) fileRef.current.value = '';
      void qc.invalidateQueries({ queryKey: ['imports'] });
    },
  });

  return (
    <>
      <PageHeader title="Sales orders (SO dates)" description="ERIC6's Sales Register by invoice (CU010): the Sales Order each invoice was billed from, so the SRP is looked up on the SO date." />
      <Card>
        <CardHeader>
          <CardTitle>Upload the Sales Register</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-[1fr_280px]">
          <div className="flex flex-col gap-2 text-xs text-muted-foreground">
            <p>
              Upload ERIC6's <b className="text-foreground">CU010</b> report as exported (.xls or .pdf), or an .xlsx / .csv copy. Each row is an invoice line (Document No.) with the Sales Order it
              was billed from (SO Number, Order Date).
            </p>
            <ul className="list-disc space-y-1 pl-4">
              <li>
                The commission worksheet finds each deposit report line's SO by its invoice no. and looks the SRP up on the <b className="text-foreground">SO date</b> (ERIC6 price lists and
                the channel pricelist).
              </li>
              <li>
                A line whose invoice isn't in any upload is held as <b className="text-foreground">No SO date</b> until its Sales Register is uploaded (or Finance types the SRP on the line).
                Upload the register for every period the deposit report covers.
              </li>
              <li>
                A PDF must be ERIC6's own PDF export, not a scan. A large one takes a minute or two to read (a year: about 1,750 pages), and long customer names and item
                descriptions are cut short in it, as printed. SO no., dates, quantities and prices are read in full.
              </li>
              <li>Uploads add up. When an invoice is in several, the latest upload is used. An upload is in use as soon as it is read; Discard takes it out of use and Delete removes it for good.</li>
            </ul>
          </div>
          <div className="flex flex-col gap-3">
            <Field label="File">
              <input ref={fileRef} type="file" accept=".xls,.xlsx,.csv,.pdf" className={fileInputClass} />
            </Field>
            {upload.error && <Alert>{upload.error.message}</Alert>}
            <Button onClick={() => upload.mutate()} disabled={!canWrite || upload.isPending}>
              <FileSpreadsheet /> {upload.isPending ? 'Uploading…' : 'Upload Sales Register'}
            </Button>
          </div>
        </CardContent>
      </Card>
      <div className="mt-3">
        <ImportPreview key={selected} batchId={selected} onDeleted={() => setSelected(null)} />
      </div>
      <ImportHistory types={['SALES_ORDERS']} selected={selected} onSelect={setSelected} />
    </>
  );
}
