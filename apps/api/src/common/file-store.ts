/**
 * Where uploaded files are kept: a private Supabase Storage bucket when SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are
 * set (always on Vercel, whose disk is wiped and whose requests are capped at 4.5 MB), else UPLOAD_DIR on this machine.
 *
 * With Storage, the browser sends the file straight to the bucket through a signed upload URL (`createUpload`), then
 * names it to the API (`takeUpload`); the file never passes through an API request. A batch's storedPath is then
 * `supabase:<object path>`; older batches keep their disk path, read from disk.
 */
import { BadRequestException, Controller, Get, Global, Injectable, Logger, Module, Query } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { z } from 'zod';
import { RequirePermission } from './auth';
import { ZodPipe } from './zod.pipe';

const PREFIX = 'supabase:';
/** Only paths createUpload hands out can be named back. */
const UPLOAD_PATH = /^uploads\/[0-9a-f-]{36}-[\w.-]{1,200}$/;

/** A file the API received: from a multipart request (disk mode) or from the bucket (storedPath already set). */
export interface ReceivedFile {
  originalname: string;
  buffer: Buffer;
  /** Set when the file is already kept (in the bucket): use it as the batch's storedPath. */
  storedPath?: string;
}

export const safeFileName = (name: string) => basename(name).replace(/[^\w.-]/g, '_').slice(-200) || 'file';

@Injectable()
export class FileStore {
  private readonly log = new Logger(FileStore.name);
  private readonly url = process.env.SUPABASE_URL?.replace(/\/+$/, '');
  private readonly key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  readonly bucket = process.env.SUPABASE_STORAGE_BUCKET ?? 'uploads';
  private readonly dir = resolve(process.env.UPLOAD_DIR ?? './uploads');

  /** True when new uploads go to Supabase Storage. */
  get remote(): boolean {
    return Boolean(this.url && this.key);
  }

  private objectUrl(path: string) {
    return `${this.url}/storage/v1/object/${this.bucket}/${path.split('/').map(encodeURIComponent).join('/')}`;
  }

  private headers(extra: Record<string, string> = {}) {
    if (!this.remote) throw new Error('Supabase Storage is not configured (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)');
    return { authorization: `Bearer ${this.key}`, apikey: this.key!, ...extra };
  }

  /** Where the browser should send a file: a signed upload URL (valid 2 hours), or `disk` to post it to the API. */
  async createUpload(fileName: string): Promise<{ mode: 'disk' } | { mode: 'storage'; key: string; uploadUrl: string }> {
    if (!this.remote) return { mode: 'disk' };
    const path = `uploads/${randomUUID()}-${safeFileName(fileName)}`;
    const res = await fetch(`${this.url}/storage/v1/object/upload/sign/${this.bucket}/${path}`, { method: 'POST', headers: this.headers() });
    if (!res.ok) throw new Error(`Supabase Storage refused an upload URL (${res.status}): ${await res.text()}`);
    const { url } = (await res.json()) as { url: string };
    return { mode: 'storage', key: path, uploadUrl: `${this.url}/storage/v1${url}` };
  }

  /** The file the browser sent to the bucket under `key` (from createUpload). */
  async takeUpload(key: string, fileName: string, maxMb: number): Promise<ReceivedFile> {
    if (!this.remote) throw new BadRequestException('Uploads go to the API directly here (field "file")');
    if (!UPLOAD_PATH.test(key)) throw new BadRequestException('Unknown upload');
    const buffer = await this.read(PREFIX + key).catch(() => {
      throw new BadRequestException('The uploaded file was not found. Upload it again.');
    });
    if (buffer.length > maxMb * 1024 * 1024) {
      await this.remove(PREFIX + key);
      throw new BadRequestException(`The file is larger than ${maxMb} MB`);
    }
    return { originalname: basename(fileName), buffer, storedPath: PREFIX + key };
  }

  /** Keeps a received file; returns its storedPath. */
  async save(file: ReceivedFile): Promise<string> {
    if (file.storedPath) return file.storedPath;
    const name = `${randomUUID()}-${safeFileName(file.originalname)}`;
    if (this.remote) {
      const res = await fetch(this.objectUrl(`uploads/${name}`), { method: 'POST', headers: this.headers({ 'content-type': 'application/octet-stream' }), body: new Uint8Array(file.buffer) });
      if (!res.ok) throw new Error(`Supabase Storage refused the file (${res.status}): ${await res.text()}`);
      return `${PREFIX}uploads/${name}`;
    }
    await mkdir(this.dir, { recursive: true });
    const path = join(this.dir, name);
    await writeFile(path, file.buffer);
    return path;
  }

  async read(storedPath: string): Promise<Buffer> {
    if (!storedPath.startsWith(PREFIX)) return readFile(storedPath);
    const res = await fetch(this.objectUrl(storedPath.slice(PREFIX.length)), { headers: this.headers() });
    if (!res.ok) throw new Error(`Could not read the uploaded file from Supabase Storage (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }

  /** Best effort: a file that is already gone is fine. */
  async remove(storedPath: string): Promise<void> {
    try {
      if (!storedPath.startsWith(PREFIX)) return await unlink(storedPath);
      const res = await fetch(`${this.url}/storage/v1/object/${this.bucket}`, {
        method: 'DELETE',
        headers: this.headers({ 'content-type': 'application/json' }),
        body: JSON.stringify({ prefixes: [storedPath.slice(PREFIX.length)] }),
      });
      if (!res.ok) this.log.warn(`Could not delete ${storedPath} (${res.status})`);
    } catch {
      // already gone, or the disk path is from another machine
    }
  }
}

const UploadTargetQuery = z.object({ fileName: z.string().min(1).max(255) });

/** Step 1 of an upload: where to send the file. Step 2 is the page's own POST (imports, master data), naming the key. */
@Controller('files')
class FilesController {
  constructor(private readonly files: FileStore) {}

  @Get('upload-target')
  @RequirePermission(['imports:write', 'pricelists:write', 'masterdata:write'])
  uploadTarget(@Query(new ZodPipe(UploadTargetQuery)) q: z.infer<typeof UploadTargetQuery>) {
    return this.files.createUpload(q.fileName);
  }
}

@Global()
@Module({ providers: [FileStore], controllers: [FilesController], exports: [FileStore] })
export class FilesModule {}

/** An upload request's file: posted to the API (disk mode) or already in the bucket (`uploadKey` + `fileName` in the body). */
export async function receivedFile(
  files: FileStore,
  file: Express.Multer.File | undefined,
  body: { uploadKey?: unknown; fileName?: unknown },
  maxMb: number,
): Promise<ReceivedFile | undefined> {
  if (file) return file;
  if (typeof body.uploadKey !== 'string' || typeof body.fileName !== 'string') return undefined;
  return files.takeUpload(body.uploadKey, body.fileName, maxMb);
}
