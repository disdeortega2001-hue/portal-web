import './src/services/zona.ts';
import { hacerPrivado } from './src/services/privacidad.ts';
import express from 'express';
import session from 'express-session';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import ejs from 'ejs';
import { attachContext, exigirEnlace, exigirMismoOrigen, sincronizarEstado } from './src/middleware/context.ts';
import { publicRouter } from './src/routes/public.ts';
import { authRouter } from './src/routes/auth.ts';
import { gestionRouter } from './src/routes/gestion.ts';
import { adminRouter } from './src/routes/admin.ts';
import { db } from './src/store/db.ts';
import {
  abrirTransaccion,
  guardarAhora,
  inicializarPersistencia,
  JsonFileSessionStore,
  PgSessionStore,
  refrescar,
  usaPostgres,
} from './src/store/persistencia.ts';
import * as h from './src/services/helpers.ts';
import { sincronizarTasaBcv } from './src/services/bcv.ts';
import { leerArchivoGuardado, TIPOS } from './src/services/archivos.ts';
import { obtenerSecreto } from './src/services/secretos.ts';

const app = express();
const EN_VERCEL = Boolean(process.env.VERCEL);
const PORT = Number(process.env.PORT || 3000);

const buildCssPath = path.resolve(process.cwd(), 'public/build/app.css');
if (!EN_VERCEL && !fs.existsSync(buildCssPath)) {
  execSync('npx vite build', { stdio: 'inherit' });
}

app.engine('ejs', ejs.renderFile as unknown as Parameters<typeof app.engine>[1]);
app.set('view engine', 'ejs');
app.set('views', path.resolve(process.cwd(), 'views'));
// Cuántos servidores intermedios hay delante (1 en la mayoría de los hostings). Con «true» cualquiera podría falsificar su IP.
app.set('trust proxy', Number(process.env.TRUST_PROXY || 1));

// De uploads/ solo son públicas las fotos de productos
app.use(async (req, res, next) => {
  let ruta: string;
  try {
    ruta = path.posix.normalize(decodeURIComponent(req.path).replace(/\\/g, '/')).replace(/^\/+/, '');
  } catch {
    res.sendStatus(400);
    return;
  }
  if (!ruta.toLowerCase().startsWith('uploads/')) {
    next();
    return;
  }
  await refrescar();
  const tipo = TIPOS[path.extname(ruta).toLowerCase()];
  const datos = tipo && db.productos.some((p) => p.imagen === ruta) ? await leerArchivoGuardado(ruta) : null;
  if (!datos) {
    res.sendStatus(404);
    return;
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  // El nombre lleva parte al azar y nunca se reutiliza
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.type(tipo).end(datos);
});

// Archivos estáticos (imágenes, manifest y build de Vite)
app.use(express.static(path.resolve(process.cwd(), 'public')));

app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// Soporte _method=PATCH|PUT|DELETE para formularios HTML
app.use((req, _res, next) => {
  if (req.method !== 'POST') {
    next();
    return;
  }
  const m = req.query._method || req.body?._method;
  if (typeof m === 'string' && ['PUT', 'PATCH', 'DELETE'].includes(m.toUpperCase())) {
    req.method = m.toUpperCase();
  }
  next();
});

const modoPersistencia = await inicializarPersistencia({
  exportar: () => db.exportarEstado(),
  importar: (snap) => db.importarEstado(snap),
  prepararInicial: () => {
    if (process.env.DATOS_DEMO !== '1') db.quitarDatosDemo();
    // La tasa de fábrica no es real: la primera visita trae la del BCV
    db.setConfig('tasa_consultada_en', new Date(0).toISOString());
    // Recién publicado, nadie lo ve sin el enlace hasta que Dirección decida abrirlo
    if (process.env.PORTAL_ABIERTO !== '1') hacerPrivado(true);
  },
});

const tx = usaPostgres() ? await abrirTransaccion() : null;
const claveInicial = db.asegurarClaveAdmin();
if (tx) await tx.confirmar();
else if (claveInicial.cambio) await guardarAhora();
if (claveInicial.generada) {
  console.log(`Clave inicial de admin: ${claveInicial.generada}  (se muestra una sola vez; cámbiala al ingresar)`);
}

const sessionStore = usaPostgres() ? new PgSessionStore() : new JsonFileSessionStore();
const sessionSecret = obtenerSecreto('SESSION_SECRET');

const sessionMiddleware = session({
  store: sessionStore,
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  proxy: true,
  cookie: {
    httpOnly: true,
    sameSite: 'auto' as unknown as 'lax',
    secure: 'auto',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  },
});

// Nginx en AI Studio reenvía por HTTP interno (X-Forwarded-Proto: http) aunque el navegador accede por HTTPS en iframe.
// Normalizamos el protocolo para emitir SameSite=None; Secure; Partitioned en vista previa y SameSite=Lax en localhost HTTP.
app.use((req, res, next) => {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  const origin = String(req.headers.origin || '').toLowerCase();
  const referer = String(req.headers.referer || '').toLowerCase();
  const secDest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  const secSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();

  const isHttpsOrIframe =
    req.secure ||
    proto === 'https' ||
    origin.startsWith('https://') ||
    referer.startsWith('https://') ||
    host.includes('.run.app') ||
    host.includes('.googleusercontent.com') ||
    secDest === 'iframe' ||
    secSite === 'cross-site';

  if (isHttpsOrIframe) {
    if (proto !== 'https') {
      req.headers['x-forwarded-proto'] = 'https';
    }
    const origSetHeader = res.setHeader.bind(res);
    res.setHeader = ((name: string, value: number | string | readonly string[]) => {
      if (name.toLowerCase() === 'set-cookie') {
        const list = Array.isArray(value) ? value : [String(value)];
        const patched = list.map((c) =>
          /SameSite=None/i.test(c) && !/Partitioned/i.test(c) ? `${c}; Partitioned` : c
        );
        return origSetHeader(name, patched);
      }
      return origSetHeader(name, value);
    }) as typeof res.setHeader;
  }

  sessionMiddleware(req, res, next);
});

app.use(sincronizarEstado);
app.use(attachContext);
app.use(exigirMismoOrigen);
app.use(exigirEnlace);

app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  next();
});

app.use('/', publicRouter);
app.use('/', authRouter);
app.use('/gestion', gestionRouter);
app.use('/admin', adminRouter);

// 404
app.use((req, res) => {
  res.locals.db = db;
  res.locals.h = h;
  res.locals.reqPath = req.path;
  res.status(404).render('error', { codigo: 404, mensaje: 'La página que buscas no existe.' });
});

// Error handler
app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  res.locals.db = db;
  res.locals.h = h;
  res.locals.reqPath = req.path;
  res.status(500).render('error', { codigo: 500, mensaje: 'Ocurrió un error interno. Intenta de nuevo.' });
});

export default app;

if (!EN_VERCEL) {
  const server = app.listen(PORT, '0.0.0.0', (error?: Error) => {
    // Express 5 también llama aquí cuando no pudo abrir el puerto
    if (error) {
      const enUso = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
      console.error(enUso ? `El puerto ${PORT} ya está en uso: el portal ya está abierto en otra ventana.` : error);
      process.exit(1);
    }
    console.log(
      `Portal Inversiones Rialto 7 corriendo en http://0.0.0.0:${PORT} (persistencia: ${modoPersistencia})`
    );
    if (usaPostgres()) return; // Se renueva con las visitas (actualizarTasaSiVencio)
    void sincronizarTasaBcv('Sistema').then((r) => {
      if (r.ok && r.tasa) {
        console.log(`Tasa BCV sincronizada: Bs. ${r.tasa.toFixed(2)}`);
        void guardarAhora();
      }
    });
    setInterval(() => {
      void sincronizarTasaBcv('Sistema').then((r) => {
        if (r.ok) void guardarAhora();
      });
    }, 4 * 60 * 60 * 1000).unref();
  });

  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => {
      void guardarAhora().finally(() => {
        server.close(() => process.exit(0));
      });
    });
  }
}
