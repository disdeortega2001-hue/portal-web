import fs from 'node:fs';
import path from 'node:path';
import session from 'express-session';
import { Pool } from 'pg';

export interface PersistedSnapshot {
  version?: number;
  usuarios?: unknown[];
  categorias?: unknown[];
  productos?: unknown[];
  clientes?: unknown[];
  cotizaciones?: unknown[];
  detalleCotizaciones?: unknown[];
  pedidos?: unknown[];
  detallePedidos?: unknown[];
  pagos?: unknown[];
  movimientos?: unknown[];
  reportes?: unknown[];
  registros?: unknown[];
  config?: Array<[string, unknown]>;
  seq?: Record<string, number>;
}

const LOCAL_DIR = path.resolve(process.cwd(), 'data');
const LOCAL_FILE = path.join(LOCAL_DIR, 'rialto7-db.json');

let pool: Pool | null = null;
let saveQueue: Promise<void> = Promise.resolve();
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let getSnapshotFn: (() => PersistedSnapshot) | null = null;

function isLocalConnection(url: string): boolean {
  return /@(localhost|127\.0\.0\.1)(:|\/)/i.test(url) || /sslmode=disable/i.test(url);
}

export function usaPostgres(): boolean {
  return Boolean(pool);
}

export async function inicializarPersistencia(opts: {
  exportar: () => PersistedSnapshot;
  importar: (snap: PersistedSnapshot) => void;
}): Promise<'postgres' | 'archivo'> {
  getSnapshotFn = opts.exportar;
  const dbUrl = String(process.env.DATABASE_URL || '').trim();

  if (dbUrl) {
    pool = new Pool({
      connectionString: dbUrl,
      max: 5,
      ssl: isLocalConnection(dbUrl) ? false : { rejectUnauthorized: false },
    });

    await pool.query(`
      CREATE TABLE IF NOT EXISTS rialto7_estado (
        id INTEGER PRIMARY KEY,
        datos JSONB NOT NULL,
        actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS rialto7_sesiones (
        sid TEXT PRIMARY KEY,
        datos JSONB NOT NULL,
        expira_en TIMESTAMPTZ NOT NULL
      )
    `);

    const res = await pool.query<{ datos: PersistedSnapshot }>(
      'SELECT datos FROM rialto7_estado WHERE id = $1',
      [1]
    );
    if (res.rows.length > 0 && res.rows[0].datos) {
      opts.importar(res.rows[0].datos);
    } else {
      const inicial = opts.exportar();
      await pool.query(
        'INSERT INTO rialto7_estado (id, datos, actualizado_en) VALUES ($1, $2::jsonb, NOW()) ON CONFLICT (id) DO UPDATE SET datos = EXCLUDED.datos, actualizado_en = NOW()',
        [1, JSON.stringify(inicial)]
      );
    }
    return 'postgres';
  }

  fs.mkdirSync(LOCAL_DIR, { recursive: true });
  if (fs.existsSync(LOCAL_FILE)) {
    try {
      const raw = fs.readFileSync(LOCAL_FILE, 'utf8');
      if (raw.trim()) {
        opts.importar(JSON.parse(raw) as PersistedSnapshot);
        return 'archivo';
      }
    } catch (err) {
      console.error('No se pudo leer data/rialto7-db.json, se conserva estado inicial:', err);
    }
  }
  await escribirSnapshot(opts.exportar());
  return 'archivo';
}

async function escribirSnapshot(snapshot: PersistedSnapshot): Promise<void> {
  const json = JSON.stringify(snapshot);
  if (pool) {
    await pool.query(
      'INSERT INTO rialto7_estado (id, datos, actualizado_en) VALUES ($1, $2::jsonb, NOW()) ON CONFLICT (id) DO UPDATE SET datos = EXCLUDED.datos, actualizado_en = NOW()',
      [1, json]
    );
    return;
  }
  fs.mkdirSync(LOCAL_DIR, { recursive: true });
  const tmpFile = `${LOCAL_FILE}.tmp`;
  fs.writeFileSync(tmpFile, json, 'utf8');
  fs.renameSync(tmpFile, LOCAL_FILE);
}

export function programarGuardado(): void {
  if (!getSnapshotFn) return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void guardarAhora();
  }, 60);
}

export function guardarAhora(): Promise<void> {
  if (!getSnapshotFn) return Promise.resolve();
  const snap = getSnapshotFn();
  saveQueue = saveQueue
    .then(() => escribirSnapshot(snap))
    .catch((err) => {
      console.error('Error al guardar estado persistente:', err);
    });
  return saveQueue;
}

export class PgSessionStore extends session.Store {
  get(sid: string, cb: (err?: unknown, sessionData?: session.SessionData | null) => void): void {
    if (!pool) return cb(null, null);
    pool
      .query<{ datos: session.SessionData }>(
        'SELECT datos FROM rialto7_sesiones WHERE sid = $1 AND expira_en > NOW()',
        [sid]
      )
      .then((res) => cb(null, res.rows[0]?.datos ?? null))
      .catch((err) => cb(err));
  }

  set(sid: string, sess: session.SessionData, cb?: (err?: unknown) => void): void {
    if (!pool) return cb?.();
    const maxAge = typeof sess.cookie?.maxAge === 'number' ? sess.cookie.maxAge : 7 * 24 * 60 * 60 * 1000;
    const expira = new Date(Date.now() + maxAge);
    pool
      .query(
        'INSERT INTO rialto7_sesiones (sid, datos, expira_en) VALUES ($1, $2::jsonb, $3) ON CONFLICT (sid) DO UPDATE SET datos = EXCLUDED.datos, expira_en = EXCLUDED.expira_en',
        [sid, JSON.stringify(sess), expira]
      )
      .then(() => cb?.())
      .catch((err) => cb?.(err));
  }

  destroy(sid: string, cb?: (err?: unknown) => void): void {
    if (!pool) return cb?.();
    pool
      .query('DELETE FROM rialto7_sesiones WHERE sid = $1', [sid])
      .then(() => cb?.())
      .catch((err) => cb?.(err));
  }

  touch(sid: string, sess: session.SessionData, cb?: (err?: unknown) => void): void {
    if (!pool) return cb?.();
    const maxAge = typeof sess.cookie?.maxAge === 'number' ? sess.cookie.maxAge : 7 * 24 * 60 * 60 * 1000;
    const expira = new Date(Date.now() + maxAge);
    pool
      .query('UPDATE rialto7_sesiones SET expira_en = $2 WHERE sid = $1', [sid, expira])
      .then(() => cb?.())
      .catch((err) => cb?.(err));
  }
}
