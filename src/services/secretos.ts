import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { urlBaseDatos } from '../store/persistencia.ts';

const ARCHIVO = path.resolve(process.cwd(), 'data', 'secretos.json');

/** Usa la variable de entorno; si falta, crea un secreto propio y lo conserva en data/ (fuera de GitHub). */
export function obtenerSecreto(nombre: 'SESSION_SECRET' | 'SIGNING_SECRET'): string {
  const delEntorno = String(process.env[nombre] || '').trim();
  if (delEntorno) return delEntorno;

  // Con base de datos todas las copias deben usar el mismo secreto: se deriva de su dirección, que ya es privada
  const bd = urlBaseDatos();
  if (bd) return crypto.createHmac('sha256', bd).update(nombre).digest('hex');

  let guardados: Record<string, string> = {};
  if (fs.existsSync(ARCHIVO)) guardados = JSON.parse(fs.readFileSync(ARCHIVO, 'utf8')) as Record<string, string>;
  if (!guardados[nombre]) {
    guardados[nombre] = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(path.dirname(ARCHIVO), { recursive: true });
    fs.writeFileSync(ARCHIVO, JSON.stringify(guardados), { encoding: 'utf8', mode: 0o600 });
  }
  return guardados[nombre];
}
