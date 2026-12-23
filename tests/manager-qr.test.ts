import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { encodeQr, qrDarkPath } from '../src/manager/qr';
import { decodeQrImageData } from '../src/manager/qr-decode';
import { toOtpAuthUri } from '../src/prototype/export';

function renderRgba(modules: boolean[][], scale = 4, border = 4): { data: Uint8ClampedArray; width: number } {
  const size = modules.length;
  const side = (size + border * 2) * scale;
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const mx = Math.floor(x / scale) - border;
      const my = Math.floor(y / scale) - border;
      const dark = mx >= 0 && my >= 0 && mx < size && my < size && modules[my]![mx]!;
      if (dark) {
        const offset = (y * side + x) * 4;
        data[offset] = 0;
        data[offset + 1] = 0;
        data[offset + 2] = 0;
      }
    }
  }
  return { data, width: side };
}

function decode(text: string): string | null {
  const matrix = encodeQr(text);
  const { data, width } = renderRgba(matrix.modules, 4);
  return jsQR(data, width, width)?.data ?? null;
}

describe('offline QR encoder', () => {
  const samples: Array<[string, number]> = [
    ['otpauth://totp/A?secret=JBSWY3DPEHPK3PXP', 1],
    [
      'otpauth://totp/Example%20Shop:alice%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example+Shop&algorithm=SHA1&digits=6&period=30',
      6,
    ],
    [
      'otpauth://totp/' + encodeURIComponent('A somewhat longer issuer name:account@example.com') +
        '?secret=' + 'JBSWY3DPEHPK3PXP'.repeat(3) + '&issuer=' + encodeURIComponent('A somewhat longer issuer name') +
        '&algorithm=SHA256&digits=8&period=60',
      10,
    ],
    [
      'otpauth://totp/' + 'x'.repeat(220) + '?secret=JBSWY3DPEHPK3PXP&issuer=' + 'y'.repeat(40) + '&digits=8&period=60',
      0,
    ],
  ];

  for (const [text, minVersion] of samples) {
    it('round-trips through jsQR: length ' + text.length + (minVersion ? ' (version >= ' + minVersion + ')' : ''), () => {
      const matrix = encodeQr(text);
      if (minVersion) expect(matrix.version).toBeGreaterThanOrEqual(minVersion);
      expect(matrix.size).toBe(matrix.version * 4 + 17);
      expect(decode(text)).toBe(text);
    });
  }

  it('encodes UTF-8 byte mode text and decodes back to the same string', () => {
    const text = 'otpauth://totp/' + encodeURIComponent('示例:爱丽丝@example.com') + '?secret=JBSWY3DPEHPK3PXP&issuer=' + encodeURIComponent('示例');
    expect(decode(text)).toBe(text);
  });

  it('finds and encodes up to version 40 capacity', () => {
    const text = 'a'.repeat(2000);
    const matrix = encodeQr(text);
    expect(matrix.version).toBeGreaterThan(30);
    expect(matrix.modules).toHaveLength(matrix.size);
    expect(decode(text)).toBe(text);
  });

  it('rejects data beyond QR capacity', () => {
    expect(() => encodeQr('a'.repeat(2400))).toThrow(/too long/);
  });

  it('includes standard finder, timing and dark-module patterns', () => {
    const matrix = encodeQr('https://example.com');
    const { size, modules } = matrix;
    for (const [ox, oy] of [[0, 0], [size - 7, 0], [0, size - 7]] as const) {
      for (let y = 0; y < 7; y++) {
        for (let x = 0; x < 7; x++) {
          const ring = Math.max(Math.abs(x - 3), Math.abs(y - 3));
          expect(modules[oy + y]![ox + x]).toBe(ring !== 2);
        }
      }
    }
    for (let i = 8; i < size - 8; i++) {
      expect(modules[6]![i]).toBe(i % 2 === 0);
      expect(modules[i]![6]).toBe(i % 2 === 0);
    }
    expect(modules[size - 8]![8]).toBe(true);
  });

  it('decodes the otpauth URI built for a TOTP QR dialog', () => {
    const uri = toOtpAuthUri(
      { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA256', digits: 8, period: 60, issuer: 'Example Shop', account: 'alice@example.com' },
      'fallback',
    );
    const matrix = encodeQr(uri);
    const { data, width } = renderRgba(matrix.modules, 4);
    expect(jsQR(data, width, width)?.data).toBe(uri);
    expect(uri).toContain('issuer=Example+Shop');
    expect(uri).toContain('algorithm=SHA256');
  });

  it('decodes RGBA pixels (normal and inverted) and returns null when no QR exists', () => {
    const text = 'otpauth://totp/QR%20Shop:qr-user?secret=GEZDGNBVGY3TQOJQ&issuer=QR%20Shop&period=45';
    const matrix = encodeQr(text);
    const normal = renderRgba(matrix.modules, 4);
    expect(decodeQrImageData(normal.data, normal.width, normal.width)).toBe(text);

    const inverted = renderRgba(matrix.modules, 4);
    for (let i = 0; i < inverted.data.length; i += 4) {
      inverted.data[i] = 255 - inverted.data[i]!;
      inverted.data[i + 1] = 255 - inverted.data[i + 1]!;
      inverted.data[i + 2] = 255 - inverted.data[i + 2]!;
    }
    expect(decodeQrImageData(inverted.data, inverted.width, inverted.width)).toBe(text);

    const blank = new Uint8ClampedArray(64 * 64 * 4).fill(255);
    expect(decodeQrImageData(blank, 64, 64)).toBeNull();
    expect(decodeQrImageData(new Uint8ClampedArray(10), 64, 64)).toBeNull();
    expect(decodeQrImageData(blank, 0, 64)).toBeNull();
  });

  it('produces a unit-grid SVG path only for dark modules', () => {
    const matrix = encodeQr('crypt');
    const path = qrDarkPath(matrix);
    let dark = 0;
    for (const row of matrix.modules) for (const cell of row) if (cell) dark++;
    expect(path.split('M').length - 1).toBe(dark);
    expect(path.startsWith('M')).toBe(true);
  });
});
