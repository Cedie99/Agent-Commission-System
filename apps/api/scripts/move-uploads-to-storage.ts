/**
 * One-off: copies uploads kept on this machine's disk (UPLOAD_DIR) into the Supabase Storage bucket and points their
 * batches at the copy, so they can be read again on Vercel. Creates the private bucket if it doesn't exist.
 * Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in apps/api/.env. Safe to run twice: moved batches are skipped.
 *
 *   pnpm --filter @ocs/api exec tsx scripts/move-uploads-to-storage.ts
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { readFile } from 'node:fs/promises';
import { FileStore } from '../src/common/file-store';

/** Supabase Free allows 50 MB per file; raise it here on a paid plan. */
const FILE_SIZE_LIMIT = process.env.SUPABASE_FILE_SIZE_LIMIT ?? '50MB';

async function ensureBucket(files: FileStore) {
  const url = process.env.SUPABASE_URL!.replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  const headers = { authorization: `Bearer ${key}`, apikey: key, 'content-type': 'application/json' };
  const got = await fetch(`${url}/storage/v1/bucket/${files.bucket}`, { headers });
  if (got.ok) {
    const b = (await got.json()) as { public: boolean };
    if (b.public) throw new Error(`Bucket "${files.bucket}" is public. Uploads hold customer data: make it private first.`);
    console.log(`Bucket "${files.bucket}" exists (private).`);
    return;
  }
  const res = await fetch(`${url}/storage/v1/bucket`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: files.bucket, name: files.bucket, public: false, file_size_limit: FILE_SIZE_LIMIT }),
  });
  if (!res.ok) throw new Error(`Could not create bucket (${res.status}): ${await res.text()}`);
  console.log(`Created private bucket "${files.bucket}" (max ${FILE_SIZE_LIMIT} a file).`);
}

async function main() {
  const files = new FileStore();
  if (!files.remote) throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in apps/api/.env');
  await ensureBucket(files);
  const prisma = new PrismaClient();
  try {
    const batches = await prisma.importBatch.findMany({ where: { NOT: { storedPath: { startsWith: 'supabase:' } } }, select: { id: true, fileName: true, storedPath: true } });
    let moved = 0;
    let missing = 0;
    for (const b of batches) {
      const buffer = await readFile(b.storedPath).catch(() => null);
      if (!buffer) {
        missing++;
        console.log(`  not on this machine, left as is: ${b.fileName}`);
        continue;
      }
      const storedPath = await files.save({ originalname: b.fileName, buffer });
      await prisma.importBatch.update({ where: { id: b.id }, data: { storedPath } });
      moved++;
      console.log(`  moved ${b.fileName} (${(buffer.length / 1024 / 1024).toFixed(1)} MB)`);
    }
    console.log(`Done: ${moved} moved, ${missing} not found on this machine, ${batches.length - moved - missing} other.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
