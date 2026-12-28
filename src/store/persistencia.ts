import fs from 'node:fs';
import path from 'node:path';
import session from 'express-session';
import { Pool, type PoolClient } from 'pg';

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
  intentos?: Record<string, { n: number; vence: number }>;
}

const LOCAL_DIR = path.resolve(process.cwd(), 'data');
const LOCAL_FILE = path.join(LOCAL_DIR, 'rialto7-db.json');
/** El estado justo antes del último guardado: sirve si un apagón daña el archivo principal. */
const LOCAL_ANTERIOR = path.join(LOCAL_DIR, 'rialto7-db.anterior.json');
const COPIAS_DIR = path.join(LOCAL_DIR, 'copias');
const COPIAS_DIARIAS = 30;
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

export function urlBaseDatos(): string {
  const { DATABASE_URL, POSTGRES_URL, DB_HOST, DB_PORT, DB_NAME, DB_USERNAME, DB_PASSWORD } = process.env;
  const completa = String(DATABASE_URL || POSTGRES_URL || '').trim();
  if (completa || !DB_HOST || !DB_NAME) return completa;
  // Wasmer entrega la conexión en partes
  const [usuario, clave, base] = [DB_USERNAME, DB_PASSWORD, DB_NAME].map((v) => encodeURIComponent(v || ''));
  return `postgres://${usuario}:${clave}@${DB_HOST}:${DB_PORT || 5432}/${base}`;
}

let importarFn: ((snap: PersistedSnapshot) => void) | null = null;

export async function inicializarPersistencia(opts: {
  exportar: () => PersistedSnapshot;
  importar: (snap: PersistedSnapshot) => void;
  /** Estado con el que nace una base de datos vacía. */
  prepararInicial?: () => void;
}): Promise<'postgres' | 'archivo'> {
  getSnapshotFn = opts.exportar;
  importarFn = opts.importar;
  const dbUrl = urlBaseDatos();

  if (dbUrl) {
    pool = new Pool({
      connectionString: dbUrl,
      max: 5,
      ssl: isLocalConnection(dbUrl) ? false : { rejectUnauthorized: false },
    });
    // Una conexión inactiva que se corta no debe tumbar el portal; la siguiente consulta abre otra
    pool.on('error', (err) => console.error('Conexión a la base de datos cerrada:', err.message));

    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      // Varias copias pueden arrancar a la vez: solo una crea las tablas
      await c.query('SELECT pg_advisory_xact_lock(7050668510)');
      await c.query(`
        CREATE TABLE IF NOT EXISTS rialto7_estado (
          id INTEGER PRIMARY KEY,
          datos JSONB NOT NULL,
          actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        ALTER TABLE rialto7_estado ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1;
        CREATE TABLE IF NOT EXISTS rialto7_sesiones (
          sid TEXT PRIMARY KEY,
          datos JSONB NOT NULL,
          expira_en TIMESTAMPTZ NOT NULL
        );
        CREATE TABLE IF NOT EXISTS rialto7_archivos (
          ruta TEXT PRIMARY KEY,
          datos BYTEA NOT NULL,
          creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        -- Supabase publica una API sobre estas tablas: sin políticas, nadie las lee por ahí. El portal es el dueño y no se ve afectado
        ALTER TABLE rialto7_estado ENABLE ROW LEVEL SECURITY;
        ALTER TABLE rialto7_sesiones ENABLE ROW LEVEL SECURITY;
        ALTER TABLE rialto7_archivos ENABLE ROW LEVEL SECURITY;
        DELETE FROM rialto7_sesiones WHERE expira_en < NOW();
      `);
      const { rowCount } = await c.query('SELECT 1 FROM rialto7_estado WHERE id = 1');
      if (!rowCount) {
        opts.prepararInicial?.();
        await c.query('INSERT INTO rialto7_estado (id, datos) VALUES (1, $1::jsonb)', [JSON.stringify(opts.exportar())]);
      }
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
    await refrescar();
    return 'postgres';
  }

  fs.mkdirSync(LOCAL_DIR, { recursive: true });
  const guardado = leerGuardado();
  if (guardado) opts.importar(guardado);
  escribirSnapshot(opts.exportar());
  return 'archivo';
}

function leerSnapshot(archivo: string): PersistedSnapshot | null {
  try {
    const snap = JSON.parse(fs.readFileSync(archivo, 'utf8')) as PersistedSnapshot;
    return Array.isArray(snap?.usuarios) && Array.isArray(snap.productos) ? snap : null;
  } catch {
    return null;
  }
}

/** Copias diarias, de la más vieja a la más nueva (el nombre lleva la fecha). */
function copiasDiarias(): string[] {
  if (!fs.existsSync(COPIAS_DIR)) return [];
  return fs.readdirSync(COPIAS_DIR).filter((f) => /^rialto7-\d{4}-\d\d-\d\d\.json$/.test(f)).sort().map((f) => path.join(COPIAS_DIR, f));
}

/** null solo si el portal nunca ha guardado nada. Con datos ilegibles no arranca: empezar de cero los pisaría. */
function leerGuardado(): PersistedSnapshot | null {
  const fuentes = [LOCAL_FILE, LOCAL_ANTERIOR, ...copiasDiarias().reverse()].filter((f) => fs.existsSync(f));
  if (fuentes.length === 0) return null;
  for (const f of fuentes) {
    const snap = leerSnapshot(f);
    if (!snap) continue;
    if (f !== LOCAL_FILE) {
      if (fs.existsSync(LOCAL_FILE)) fs.renameSync(LOCAL_FILE, path.join(LOCAL_DIR, `rialto7-db.danado-${Date.now()}.json`));
      console.error(`El archivo de datos estaba dañado o faltaba. Se recuperó ${path.relative(LOCAL_DIR, f)}; revisa los últimos cambios.`);
    }
    return snap;
  }
  throw new Error('No se pudo leer data/rialto7-db.json ni sus copias. El portal no se abre para no borrar tus datos: conserva la carpeta «data» y pide ayuda.');
}

/** Escribe y espera a que el disco lo tenga de verdad; así un corte de luz no deja el archivo vacío. */
function escribirSeguro(destino: string, json: string): void {
  const tmp = `${destino}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, json, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  renombrar(tmp, destino);
}

/** En Windows el antivirus puede tener el archivo tomado un instante. */
function renombrar(de: string, a: string): void {
  for (let intento = 1; ; intento++) {
    try {
      fs.renameSync(de, a);
      return;
    } catch (err) {
      const codigo = (err as NodeJS.ErrnoException).code || '';
      if (intento >= 6 || !['EPERM', 'EACCES', 'EBUSY'].includes(codigo)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, intento * 30);
    }
  }
}

let ultimoEscrito = '';

function escribirSnapshot(snapshot: PersistedSnapshot): void {
  const json = JSON.stringify(snapshot);
  if (json === ultimoEscrito && fs.existsSync(LOCAL_FILE)) return;
  fs.mkdirSync(LOCAL_DIR, { recursive: true });
  if (ultimoEscrito) escribirSeguro(LOCAL_ANTERIOR, ultimoEscrito);
  escribirSeguro(LOCAL_FILE, json);
  ultimoEscrito = json;
  copiarDelDia(json);
}

/** La copia del día es la primera de esa fecha: conserva cómo estaba todo antes de los cambios de hoy. */
function copiarDelDia(json: string): void {
  const hoy = new Date();
  const fecha = [hoy.getFullYear(), String(hoy.getMonth() + 1).padStart(2, '0'), String(hoy.getDate()).padStart(2, '0')].join('-');
  const destino = path.join(COPIAS_DIR, `rialto7-${fecha}.json`);
  try {
    if (!fs.existsSync(destino)) {
      fs.mkdirSync(COPIAS_DIR, { recursive: true });
      escribirSeguro(destino, json);
    }
    for (const vieja of copiasDiarias().slice(0, -COPIAS_DIARIAS)) fs.rmSync(vieja);
  } catch (err) {
    console.error('No se pudo guardar la copia del día:', err);
  }
}

export function programarGuardado(): void {
  if (!getSnapshotFn || pool) return; // Con base de datos, guarda la transacción de cada solicitud
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void guardarAhora();
  }, 60);
}

let errorAlGuardar = false;

/** true si el último guardado en disco falló: los cambios siguen solo en memoria. */
export function falloElGuardado(): boolean {
  return errorAlGuardar;
}

export function guardarAhora(): Promise<void> {
  if (!getSnapshotFn || pool) return Promise.resolve();
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  saveQueue = saveQueue
    .then(() => {
      if (!getSnapshotFn) return;
      escribirSnapshot(getSnapshotFn());
      errorAlGuardar = false;
    })
    .catch((err) => {
      errorAlGuardar = true;
      console.error('Error al guardar estado persistente:', err);
    });
  return saveQueue;
}

// ---- Base de datos compartida por varias copias del portal ----

let versionLocal = '';
let ultimoTurno: Promise<void> = Promise.resolve();
let archivosPendientes: Array<{ ruta: string; datos: Buffer }> = [];

/** Dentro de una misma copia, solo una solicitud a la vez carga o modifica el estado en memoria. */
async function tomarTurno(): Promise<() => void> {
  const anterior = ultimoTurno;
  let soltar!: () => void;
  ultimoTurno = new Promise((ok) => (soltar = ok));
  await anterior;
  return soltar;
}

async function cargarSiCambio(c: Pool | PoolClient, version: string): Promise<void> {
  if (version === versionLocal) return;
  const r = await c.query<{ version: string; datos: PersistedSnapshot }>('SELECT version, datos FROM rialto7_estado WHERE id = 1');
  importarFn!(r.rows[0].datos);
  versionLocal = r.rows[0].version;
}

/** Trae lo que otra copia haya guardado. */
export async function refrescar(): Promise<void> {
  if (!pool) return;
  const soltar = await tomarTurno();
  try {
    const r = await pool.query<{ version: string }>('SELECT version FROM rialto7_estado WHERE id = 1');
    await cargarSiCambio(pool, r.rows[0].version);
  } finally {
    soltar();
  }
}

export interface Transaccion {
  confirmar(): Promise<void>;
  descartar(): Promise<void>;
}

/** Bloquea el estado entre todas las copias hasta confirmar o descartar los cambios. */
export async function abrirTransaccion(): Promise<Transaccion> {
  const soltar = await tomarTurno();
  let c: PoolClient | null = null;
  let abierta = true;

  const cerrar = async (sql: 'COMMIT' | 'ROLLBACK') => {
    abierta = false;
    archivosPendientes = [];
    let error: Error | undefined;
    try {
      await c?.query(sql);
    } catch (err) {
      error = err as Error;
    }
    if (sql === 'ROLLBACK' || error) versionLocal = '';
    c?.release(error);
    soltar();
    if (error && sql === 'COMMIT') throw error;
  };

  try {
    c = await pool!.connect();
    await c.query("BEGIN; SET LOCAL lock_timeout = '15s'; SET LOCAL idle_in_transaction_session_timeout = '60s'");
    const r = await c.query<{ version: string }>('SELECT version FROM rialto7_estado WHERE id = 1 FOR UPDATE');
    await cargarSiCambio(c, r.rows[0].version);
    archivosPendientes = [];
    const antes = JSON.stringify(getSnapshotFn!());

    return {
      async confirmar() {
        if (!abierta) return;
        try {
          for (const a of archivosPendientes) {
            await c!.query(
              'INSERT INTO rialto7_archivos (ruta, datos) VALUES ($1, $2) ON CONFLICT (ruta) DO UPDATE SET datos = EXCLUDED.datos',
              [a.ruta, a.datos]
            );
          }
          const ahora = JSON.stringify(getSnapshotFn!());
          if (ahora !== antes) {
            const u = await c!.query<{ version: string }>(
              'UPDATE rialto7_estado SET datos = $1::jsonb, version = version + 1, actualizado_en = NOW() WHERE id = 1 RETURNING version',
              [ahora]
            );
            versionLocal = u.rows[0].version;
          }
        } catch (err) {
          await cerrar('ROLLBACK');
          throw err;
        }
        await cerrar('COMMIT');
      },
      async descartar() {
        if (abierta) await cerrar('ROLLBACK');
      },
    };
  } catch (err) {
    await cerrar('ROLLBACK');
    throw err;
  }
}

/** Se guarda junto con los demás cambios de la solicitud. */
export function encolarArchivo(ruta: string, datos: Buffer): void {
  archivosPendientes.push({ ruta, datos });
}

export async function leerArchivoBd(ruta: string): Promise<Buffer | null> {
  const r = await pool!.query<{ datos: Buffer }>('SELECT datos FROM rialto7_archivos WHERE ruta = $1', [ruta]);
  return r.rows[0]?.datos ?? null;
}

export async function listarArchivosBd(prefijo: string): Promise<Array<{ ruta: string; datos: Buffer; creado_en: Date }>> {
  const r = await pool!.query<{ ruta: string; datos: Buffer; creado_en: Date }>(
    'SELECT ruta, datos, creado_en FROM rialto7_archivos WHERE starts_with(ruta, $1)',
    [prefijo]
  );
  return r.rows;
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
