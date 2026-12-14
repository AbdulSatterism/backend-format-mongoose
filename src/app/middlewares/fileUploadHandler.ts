import { RequestHandler } from 'express';
import { fileTypeFromBuffer } from 'file-type';
import statusCodes from 'http-status-codes';
import multer from 'multer';
import { promisify } from 'util';
import { saveImage } from '../../shared/image';
import { deleteFile, saveFile } from '../../shared/storage';
import AppError from '../errors/AppError';

const DEFAULT_MAX_SIZE = 5 * 1024 * 1024;

/**
 * Allowed extensions per category, matched against the file CONTENT. The
 * client's file name and MIME type are never trusted. Images are not listed
 * because they are re-encoded instead (see shared/image.ts).
 */
const ALLOWED = {
  videos: { folder: 'videos', extensions: ['mp4', 'webm', 'mov'] },
  audios: { folder: 'audios', extensions: ['mp3', 'm4a', 'wav', 'ogg'] },
  documents: { folder: 'docs', extensions: ['pdf', 'docx', 'xlsx'] },
} as const;

interface UploadFields {
  [field: string]: {
    fileType: 'images' | keyof typeof ALLOWED;
    maxCount?: number;
    /** Bytes. Files are buffered in memory, so keep this modest. */
    size?: number;
  };
}

const store = async (
  file: Express.Multer.File,
  rule: UploadFields[string],
): Promise<string> => {
  if (file.size > (rule.size ?? DEFAULT_MAX_SIZE)) {
    throw new AppError(
      statusCodes.REQUEST_TOO_LONG,
      `${file.fieldname} is too large`,
    );
  }
  if (rule.fileType === 'images') return saveImage(file.buffer);

  const { folder, extensions } = ALLOWED[rule.fileType];
  const detected = await fileTypeFromBuffer(file.buffer);
  if (!detected || !(extensions as readonly string[]).includes(detected.ext)) {
    throw new AppError(
      statusCodes.BAD_REQUEST,
      `${file.fieldname} must be one of: ${extensions.join(', ')}`,
    );
  }
  return saveFile(folder, detected.ext, file.buffer);
};

/**
 * Parses multipart/form-data and stores the files. Place it AFTER auth() so
 * that anonymous clients cannot fill the disk.
 *
 * Stored paths go to `res.locals.files[field]` (string, or string[] when
 * maxCount > 1), separate from the client-controlled body. If the response is
 * an error, the stored files are removed again.
 */
const fileUploader = (fields: UploadFields): RequestHandler => {
  const parse = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: Math.max(
        ...Object.values(fields).map(rule => rule.size ?? DEFAULT_MAX_SIZE),
      ),
      files: Object.values(fields).reduce(
        (total, rule) => total + (rule.maxCount ?? 1),
        0,
      ),
      fields: 50,
      fieldSize: 100 * 1024,
    },
  }).fields(
    Object.entries(fields).map(([name, rule]) => ({
      name,
      maxCount: rule.maxCount ?? 1,
    })),
  );

  return async (req, res, next) => {
    await promisify(parse)(req, res);

    // Supports clients that send their JSON in a single `data` form field.
    if (typeof req.body?.data === 'string') {
      const { data, ...rest } = req.body;
      try {
        req.body = { ...rest, ...JSON.parse(data) };
      } catch {
        throw new AppError(
          statusCodes.BAD_REQUEST,
          'The "data" field must be valid JSON',
        );
      }
    }

    const stored: string[] = [];
    res.on('finish', () => {
      if (res.statusCode >= 400) void Promise.all(stored.map(deleteFile));
    });

    const uploads = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
    res.locals.files = {};

    for (const [field, rule] of Object.entries(fields)) {
      const paths: string[] = [];
      for (const file of uploads[field] ?? []) {
        const storedPath = await store(file, rule);
        stored.push(storedPath);
        paths.push(storedPath);
      }
      if (paths.length) {
        res.locals.files[field] = (rule.maxCount ?? 1) > 1 ? paths : paths[0];
      }
    }
    next();
  };
};

export default fileUploader;
