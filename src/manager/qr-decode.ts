import jsQR from 'jsqr';

/**
 * Decodes a QR code from raw RGBA pixels (canvas ImageData). Returns the
 * embedded text or null when no readable QR code is found. Runs fully locally.
 */
export function decodeQrImageData(data: Uint8ClampedArray, width: number, height: number): string | null {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) return null;
  const result = jsQR(data, width, height, { inversionAttempts: 'attemptBoth' });
  return result?.data ?? null;
}
