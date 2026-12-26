import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { encolarArchivo, leerArchivoBd, usaPostgres } from '../store/persistencia.ts';

const DIR_FOTOS = path.resolve(process.cwd(), 'public', 'uploads');
const DIR_COMPROBANTES = path.resolve(process.cwd(), 'data', 'comprobantes');

export const TIPOS: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
};

/** Decide el tipo por el contenido; el nombre y el tipo que envía el navegador se pueden falsificar. */
export function extensionReal(b: Buffer): '.jpg' | '.png' | '.webp' | '.pdf' | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return '.jpg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return '.webp';
  if (b.toString('latin1', 0, 5) === '%PDF-') return '.pdf';
  return null;
}

export function errorDeArchivo(b: Buffer, uso: 'foto' | 'comprobante'): string | null {
  const ext = extensionReal(b);
  if (uso === 'foto') return ext && ext !== '.pdf' ? null : 'La foto debe ser una imagen JPG, PNG o WEBP.';
  return ext ? null : 'El comprobante debe ser un archivo JPG, PNG, WEBP o PDF.';
}

export function guardarArchivo(b: Buffer, uso: 'foto' | 'comprobante'): string {
  const error = errorDeArchivo(b, uso);
  if (error) throw new Error(error);
  const nombre = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${extensionReal(b)}`;
  const guardado = `${uso === 'foto' ? 'uploads' : 'comprobantes'}/${nombre}`;
  if (usaPostgres()) {
    encolarArchivo(guardado, b);
    return guardado;
  }
  const destino = rutaEnDisco(guardado);
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.writeFileSync(destino, b);
  return guardado;
}

/** Repone un archivo de un respaldo con su mismo nombre. Devuelve false si la ruta o el contenido no son los esperados. */
export function restaurarArchivo(guardado: string, b: Buffer): boolean {
  if (!/^(uploads|comprobantes)\/[A-Za-z0-9_-][A-Za-z0-9._-]*\.(jpe?g|png|webp|pdf)$/i.test(guardado)) return false;
  if (!extensionReal(b)) return false;
  if (usaPostgres()) {
    encolarArchivo(guardado, b);
    return true;
  }
  const destino = rutaEnDisco(guardado);
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.writeFileSync(destino, b);
  return true;
}

/** Los comprobantes anteriores a la carpeta privada siguen en public/uploads. */
function rutaEnDisco(guardado: string): string {
  const dir = guardado.startsWith('uploads/') ? DIR_FOTOS : DIR_COMPROBANTES;
  return path.join(dir, path.basename(guardado));
}

export async function leerArchivoGuardado(guardado: string): Promise<Buffer | null> {
  if (usaPostgres()) return leerArchivoBd(guardado);
  const ruta = rutaEnDisco(guardado);
  return fs.existsSync(ruta) ? fs.readFileSync(ruta) : null;
}
