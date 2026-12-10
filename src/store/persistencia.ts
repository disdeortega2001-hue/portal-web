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
const LOCAL_SESSIONS_FILE = path.join(LOCAL_DIR, 'rialto7-sesiones.json');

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
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  saveQueue = saveQueue
    .then(() => {
      if (!getSnapshotFn) return;
      return escribirSnapshot(getSnapshotFn());
    })
    .catch((err) => {
      console.error('Error al guardar estado persistente:', err);
    });
  return saveQueue;
}

interface StoredSessionEntry {
  expires: number;
  data: session.SessionData;
}

export class JsonFileSessionStore extends session.Store {
  private sessions = new Map<string, StoredSessionEntry>();

  constructor() {
    super();
    this.cargarDesdeDisco();
  }

  private cargarDesdeDisco(): void {
    try {
      if (!fs.existsSync(LOCAL_SESSIONS_FILE)) return;
      const raw = fs.readFileSync(LOCAL_SESSIONS_FILE, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as Record<string, StoredSessionEntry>;
      const ahora = Date.now();
      let huboExpiradas = false;
      for (const [sid, entry] of Object.entries(parsed)) {
        if (entry && typeof entry.expires === 'number' && entry.expires > ahora && entry.data) {
          this.sessions.set(sid, entry);
        } else {
          huboExpiradas = true;
        }
      }
      if (huboExpiradas) {
        this.guardarEnDisco();
      }
    } catch (err) {
      console.error('No se pudieron leer las sesiones guardadas:', err);
    }
  }

  private guardarEnDisco(): void {
    try {
      fs.mkdirSync(LOCAL_DIR, { recursive: true });
      const obj: Record<string, StoredSessionEntry> = {};
      const ahora = Date.now();
      for (const [sid, entry] of this.sessions.entries()) {
        if (entry.expires > ahora) obj[sid] = entry;
        else this.sessions.delete(sid);
      }
      const tmp = `${LOCAL_SESSIONS_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
      fs.renameSync(tmp, LOCAL_SESSIONS_FILE);
    } catch (err) {
      console.error('Error al persistir sesiones locales:', err);
    }
  }

  private calcularExpiracion(sess: session.SessionData): number {
    if (sess.cookie?.expires) {
      const ts = new Date(sess.cookie.expires).getTime();
      if (!Number.isNaN(ts)) return ts;
    }
    const maxAge = typeof sess.cookie?.maxAge === 'number' ? sess.cookie.maxAge : 7 * 24 * 60 * 60 * 1000;
    return Date.now() + maxAge;
  }

  get(sid: string, cb: (err?: unknown, sessionData?: session.SessionData | null) => void): void {
    const entry = this.sessions.get(sid);
    if (!entry) return cb(null, null);
    if (entry.expires <= Date.now()) {
      this.sessions.delete(sid);
      this.guardarEnDisco();
      return cb(null, null);
    }
    cb(null, JSON.parse(JSON.stringify(entry.data)) as session.SessionData);
  }

  set(sid: string, sess: session.SessionData, cb?: (err?: unknown) => void): void {
    this.sessions.set(sid, {
      expires: this.calcularExpiracion(sess),
      data: JSON.parse(JSON.stringify(sess)) as session.SessionData,
    });
    this.guardarEnDisco();
    cb?.();
  }

  destroy(sid: string, cb?: (err?: unknown) => void): void {
    if (this.sessions.delete(sid)) {
      this.guardarEnDisco();
    }
    cb?.();
  }

  touch(sid: string, sess: session.SessionData, cb?: (err?: unknown) => void): void {
    const entry = this.sessions.get(sid);
    if (entry) {
      entry.expires = this.calcularExpiracion(sess);
      this.guardarEnDisco();
    }
    cb?.();
  }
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
