import crypto from 'node:crypto';
import { db } from '../store/db.ts';

// Modo privado: el portal está en la nube, pero solo lo ve quien abre el enlace para compartir (o quien tiene cuenta).

export function portalPrivado(): boolean {
  return db.configValor('portal_privado') === '1';
}

export function cambiarEnlace(): void {
  db.setConfig('clave_enlace', crypto.randomBytes(15).toString('base64url'), 'Clave del enlace para compartir');
}

export function hacerPrivado(privado: boolean): void {
  db.setConfig('portal_privado', privado ? '1' : '0', 'Solo entra quien tiene el enlace');
  if (privado && !db.configValor('clave_enlace')) cambiarEnlace();
}

export function claveEnlaceValida(clave: unknown): boolean {
  const actual = db.configValor('clave_enlace');
  if (!actual || typeof clave !== 'string') return false;
  const [a, b] = [actual, clave].map((x) => crypto.createHash('sha256').update(x).digest());
  return crypto.timingSafeEqual(a, b);
}

/** Un respaldo trae su propia configuración: restaurarlo no debe abrir el portal ni cambiar el enlace. */
export function conservarPrivacidad(restaurar: () => void): void {
  const antes = ['portal_privado', 'clave_enlace'].map((k) => [k, db.configValor(k)] as const);
  restaurar();
  for (const [k, v] of antes) db.setConfig(k, v);
}
