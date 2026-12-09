/** Sends a generated file as a download. The web's download() reads the name from Content-Disposition. */
import type { Response } from 'express';

/** A file name safe in a header and on Windows: no quotes, slashes or other reserved characters; ASCII only. */
export const safeFileName = (name: string) =>
  name
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/[^\x20-\x7E]/g, '_')
    .trim();

export function sendFile(res: Response, fileName: string, contentType: string, buffer: Buffer) {
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${safeFileName(fileName)}"`);
  res.send(buffer);
}
