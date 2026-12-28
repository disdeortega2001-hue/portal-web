import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Cada prueba levanta el portal real en una carpeta temporal: nunca toca data/ ni public/ del proyecto.
const RAIZ = path.resolve(import.meta.dirname, '..');
export const CLAVE_ADMIN = 'Clave-De-Prueba-91';
export const CLAVE_DEMO = 'Rialto7*2024';
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const abiertos: Portal[] = [];
// Por debajo de 32768: de ahí en adelante el sistema toma puertos para conexiones salientes
let puerto = 10000 + (process.pid % 220) * 100;

export interface Portal { url: string; dir: string; log: () => string; cerrar: () => Promise<void> }

export async function abrir(env: Record<string, string> = {}, dirPrevio?: string): Promise<Portal> {
  const dir = dirPrevio ?? fs.mkdtempSync(path.join(os.tmpdir(), 'rialto7-'));
  if (!dirPrevio) {
    for (const d of ['views', 'node_modules']) fs.symlinkSync(path.join(RAIZ, d), path.join(dir, d));
    fs.mkdirSync(path.join(dir, 'public/build'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'public/build/app.css'), '');
  }
  const p = puerto++;
  let log = '';
  const entorno: Record<string, string | undefined> = {
    ...process.env, SESSION_SECRET: undefined, SIGNING_SECRET: undefined, DATABASE_URL: undefined, POSTGRES_URL: undefined, DB_HOST: undefined, DATOS_DEMO: undefined, PORTAL_ABIERTO: '1',
    ADMIN_PASSWORD: CLAVE_ADMIN, CLAVES_DEMO: '1', PORT: String(p), ...env,
  };
  const hijo: ChildProcess = spawn(process.execPath, ['--import', 'tsx', path.join(RAIZ, 'server.ts')], { cwd: dir, env: entorno as NodeJS.ProcessEnv });
  hijo.stdout!.on('data', (d) => (log += d));
  hijo.stderr!.on('data', (d) => (log += d));
  const portal: Portal = {
    url: `http://localhost:${p}`, dir, log: () => log,
    cerrar: () => new Promise((ok) => { if (hijo.exitCode !== null || hijo.signalCode !== null) return ok(); hijo.once('exit', () => ok()); hijo.kill('SIGKILL'); }),
  };
  abiertos.push(portal);
  for (let i = 0; i < 150 && !log.includes('corriendo en') && hijo.exitCode === null; i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(log, /corriendo en/, log);
  return portal;
}
export async function cerrarTodo() { for (const p of abiertos) await p.cerrar(); }

export class Navegador {
  cookie = '';
  constructor(private portal: Portal) {}
  async pedir(ruta: string, op: { metodo?: string; datos?: Record<string, string> | FormData; cab?: Record<string, string> } = {}) {
    const url = ruta.startsWith('http') ? ruta : this.portal.url + ruta;
    const r = await fetch(url, {
      method: op.metodo ?? (op.datos ? 'POST' : 'GET'), redirect: 'manual',
      headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...op.cab },
      body: op.datos instanceof FormData ? op.datos : op.datos ? new URLSearchParams(op.datos) : undefined,
    });
    const c = r.headers.getSetCookie().find((x) => x.startsWith('connect.sid='));
    if (c) this.cookie = c.split(';')[0];
    return { estado: r.status, destino: r.headers.get('location') ?? '', texto: await r.text(), cab: r.headers };
  }
  ingresar(usuario: string, contrasena: string, cab?: Record<string, string>) {
    return this.pedir('/ingresar', { datos: { usuario, contrasena }, cab });
  }
}
export async function datos(p: Portal): Promise<any> {
  await new Promise((r) => setTimeout(r, 250));
  return JSON.parse(fs.readFileSync(path.join(p.dir, 'data/rialto7-db.json'), 'utf8'));
}
export const INVITADO = { tipo_identificacion: 'V', numero_identificacion: '9876543', nombre: 'Ana Prueba', telefono: '04141112233', direccion: 'Calle Principal' };
export const AJENO = { tipo_identificacion: 'J', numero_identificacion: '401234567', nombre: 'Otra Persona', telefono: '04140000000', direccion: 'Direccion cambiada' };
export async function comprar(n: Navegador, quien: Record<string, string>, metodo_pago = 'efectivo', producto = '3', cantidad = '1') {
  await n.pedir(`/carrito/${producto}`, { datos: { cantidad } });
  return n.pedir('/comprar', { datos: { ...quien, metodo_pago } });
}
export function formPago(monto: string, archivo?: { nombre: string; tipo: string; datos: Buffer | string }) {
  const f = new FormData();
  f.set('monto', monto); f.set('referencia', '12345');
  if (archivo) f.set('comprobante', new Blob([archivo.datos as any], { type: archivo.tipo }), archivo.nombre);
  return f;
}
export const urlPago = (destino: string) => destino.replace('?', '/pago?');
export function archivos(dir: string): string[] {
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}

