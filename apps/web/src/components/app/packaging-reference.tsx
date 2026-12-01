/**
 * The packaging list from Finance's `Sheet1`, as the report uses it (packages/shared/src/packaging.ts):
 * each token in search order with its volume per unit. Read straight from the same table the report
 * is computed with, so this page can't disagree with the results.
 */
import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import { useState } from 'react';
import { formatDecimal, PACKAGING_MULTIPLIERS, PACKAGING_TOKENS } from '@ocs/shared';
import { Badge, Card, CardContent, CardHeader, CardTitle, Input } from '@/components/ui/primitives';
import { cn } from '@/lib/utils';

/** Tokens whose volume isn't from the sheet's Volume formula, and why. */
const NOTES: Record<string, string> = {
  PACKAGING: "Sheet1's header cell. The formula searches it too, so a description containing the word PACKAGING gets this, with volume 0.",
  PCS: 'Pieces: volume 0 in the formula.',
  '24X650ML': "No branch in the Volume formula; Finance types the volume in by hand (24 × 0.65 L). The system applies it automatically.",
  '24X250ML': "No branch in the Volume formula; Finance types the volume in by hand (24 × 0.25 L). The system applies it automatically.",
  '6X2KG': "No branch in the Volume formula; Finance types the volume in by hand (6 × 2). The system applies it automatically.",
};

export function PackagingReferenceCard() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const needle = q.trim().toUpperCase();
  const rows = PACKAGING_TOKENS.map((token, i) => ({ no: i + 1, token, perUnit: PACKAGING_MULTIPLIERS[token] ?? null })).filter((r) => !needle || r.token.includes(needle));

  return (
    <Card className="mt-3">
      <CardHeader>
        <button className="flex items-center gap-1.5 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          <CardTitle>Packaging reference (Sheet1)</CardTitle>
          <span className="text-xs text-muted-foreground">{PACKAGING_TOKENS.length} packagings</span>
        </button>
        {open && (
          <div className="relative w-56">
            <Search className="absolute left-2 top-2 size-3.5 text-muted-foreground" />
            <Input placeholder="Find packaging" className="pl-7" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        )}
      </CardHeader>
      {open && (
        <CardContent>
          <p className="mb-2 text-xs text-muted-foreground">
            How the report fills <b>Packaging</b> and <b>Volume</b>: it looks for these packagings in the Item Description, top to bottom, as a separate word (e.g. “FAMOUS GEAR OIL 90 <b>24X1</b>” → 24X1).
            The first one found is the Packaging, and <b>Volume = Quantity × volume per unit</b> (59 × 24 = 1,416.00). No match → Packaging blank, Volume 0.
          </p>
          <div className="overflow-auto rounded-md border border-border" style={{ maxHeight: '420px' }}>
            <table className="w-full border-collapse text-[12px]">
              <thead className="sticky top-0">
                <tr>
                  <th className="w-12 border border-border bg-muted px-1.5 py-1 text-right font-normal text-muted-foreground">Order</th>
                  <th className="border border-border bg-[#ffff00] px-1.5 py-1 text-left font-normal text-black">PACKAGING</th>
                  <th className="border border-border bg-[#ffff00] px-1.5 py-1 text-right font-normal text-black">Volume per unit</th>
                  <th className="border border-border bg-muted px-1.5 py-1 text-left font-normal text-muted-foreground">Note</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.token} className={cn(NOTES[r.token] && 'bg-amber-50/60')}>
                    <td className="border border-border px-1.5 text-right text-muted-foreground">{r.no}</td>
                    <td className="whitespace-nowrap border border-border px-1.5 font-medium">{r.token}</td>
                    <td className="num border border-border px-1.5">{r.perUnit === null ? '0' : formatDecimal(r.perUnit, r.perUnit.includes('.') ? r.perUnit.split('.')[1]!.length : 0)}</td>
                    <td className="border border-border px-1.5 text-muted-foreground">
                      {NOTES[r.token] && (
                        <>
                          <Badge tone="warning" className="mr-1">
                            note
                          </Badge>
                          {NOTES[r.token]}
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-2 py-4 text-center text-muted-foreground">
                      No packaging matches “{q}”.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">
            Sheet1 lists 6X2 three times and 12X1 twice; only the first of each can ever be matched, so they appear once here. Order matters: the first packaging found in a description wins.
          </p>
        </CardContent>
      )}
    </Card>
  );
}
