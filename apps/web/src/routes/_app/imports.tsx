import { createFileRoute, Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ImportType } from '@ocs/shared';
import { fileInputClass, ImportHistory, ImportPreview, sendImportFile } from '@/components/app/import-review';
import { Button } from '@/components/ui/button';
import { Alert, Card, CardContent, CardHeader, CardTitle, Field, PageHeader, Select } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { can } from '@/lib/auth';

export const Route = createFileRoute('/_app/imports')({ component: ImportsPage });

interface Mapping {
  id: string;
  name: string;
  importType: ImportType;
  isDefault: boolean;
}

/** Sales and collections. Price list items have their own page (price-list-items.tsx). */
const TYPES: ImportType[] = ['SALES', 'COLLECTIONS'];

function ImportsPage() {
  const qc = useQueryClient();
  const canWrite = can('imports:write');
  const [type, setType] = useState<ImportType>('SALES');
  const [mappingId, setMappingId] = useState<string>('');
  const fileRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const mappings = useQuery({ queryKey: ['mappings', type], queryFn: () => api<Mapping[]>(`/settings/import-mappings?type=${type}`) });
  const upload = useMutation({
    mutationFn: () => sendImportFile(type, fileRef.current, mappingId || undefined),
    onSuccess: (b) => {
      setSelected(b.id);
      if (fileRef.current) fileRef.current.value = '';
      void qc.invalidateQueries({ queryKey: ['imports'] });
    },
  });

  return (
    <>
      <PageHeader title="Imports" description="Upload ERIC6 sales and collections exports (.xlsx / .csv). Rows are validated, previewed, then committed." />
      <div className="grid gap-3 lg:grid-cols-[340px_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>Upload</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Field label="Report type">
              <Select
                value={type}
                onChange={(e) => {
                  setType(e.target.value as ImportType);
                  setMappingId('');
                }}
              >
                <option value="SALES">Sales (invoice lines)</option>
                <option value="COLLECTIONS">Collections (OR / checks)</option>
              </Select>
            </Field>
            <Field label="Column mapping" hint="Config-driven. Edit mappings in Settings when the real ERIC6 headers are known.">
              <Select value={mappingId} onChange={(e) => setMappingId(e.target.value)}>
                <option value="">Default</option>
                {mappings.data?.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                    {m.isDefault ? ' (default)' : ''}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="File">
              <input ref={fileRef} type="file" accept=".xlsx,.xlsm,.csv" className={fileInputClass} />
            </Field>
            {upload.error && <Alert>{upload.error.message}</Alert>}
            <Button onClick={() => upload.mutate()} disabled={!canWrite || upload.isPending}>
              <Upload /> {upload.isPending ? 'Uploading…' : 'Upload & validate'}
            </Button>
            <p className="text-[11px] text-muted-foreground">Sample templates are in /samples (sales-template.xlsx, collections-template.xlsx).</p>
            <p className="text-[11px] text-muted-foreground">
              Importing ERIC6 prices? Use{' '}
              <Link to="/price-list-items" className="text-primary underline">
                Price List Items
              </Link>
              .
            </p>
          </CardContent>
        </Card>
        <ImportPreview key={selected} batchId={selected} />
      </div>
      <ImportHistory types={TYPES} selected={selected} onSelect={setSelected} />
    </>
  );
}
