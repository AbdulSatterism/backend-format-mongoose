import statusCodes from 'http-status-codes';
import sharp from 'sharp';
import AppError from '../app/errors/AppError';
import { saveFile } from './storage';

const MAX_DIMENSION = 1600;

/**
 * Decodes and re-encodes the image. That proves it really is an image, strips
 * EXIF/GPS metadata and any embedded payload, and shrinks it.
 */
export const saveImage = async (input: Buffer): Promise<string> => {
  let output: Buffer;
  try {
    const image = sharp(input, { limitInputPixels: 50_000_000 });
    const { format } = await image.metadata();
    if (!['jpeg', 'png', 'webp', 'gif', 'heif'].includes(format)) {
      throw new Error(`Unsupported image format: ${format}`);
    }
    output = await image
      .rotate()
      .resize(MAX_DIMENSION, MAX_DIMENSION, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 82 })
      .toBuffer();
  } catch {
    throw new AppError(
      statusCodes.BAD_REQUEST,
      'The file is not a valid image',
    );
  }
  return saveFile('images', 'webp', output);
};
