import { randomUUID } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { logger } from './logger';

/**
 * Local-disk storage. Every API replica must share this directory. To move to
 * S3 or similar, reimplement `saveFile` and `deleteFile`; nothing else in the
 * app touches the disk.
 */
export const UPLOAD_ROOT = path.join(process.cwd(), 'uploads');

/** Returns the public path, e.g. `/images/<uuid>.webp`. */
export const saveFile = async (
  folder: string,
  extension: string,
  data: Buffer,
): Promise<string> => {
  const filename = `${randomUUID()}.${extension}`;
  const directory = path.join(UPLOAD_ROOT, folder);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, filename), data);
  return `/${folder}/${filename}`;
};

/** Best effort: a leftover file must never fail the user's request. */
export const deleteFile = async (publicPath: string | undefined | null) => {
  if (!publicPath?.startsWith('/')) return; // empty, or an external URL
  const target = path.resolve(UPLOAD_ROOT, `.${publicPath}`);
  if (!target.startsWith(UPLOAD_ROOT + path.sep)) {
    logger.warn({ publicPath }, 'Refused to delete a file outside uploads');
    return;
  }
  await fs
    .rm(target, { force: true })
    .catch(err => logger.warn({ err, publicPath }, 'Failed to delete file'));
};
