import express from 'express';
import session from 'express-session';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { attachContext } from './src/middleware/context.ts';
import { publicRouter } from './src/routes/public.ts';
import { authRouter } from './src/routes/auth.ts';
import { gestionRouter } from './src/routes/gestion.ts';
import { adminRouter } from './src/routes/admin.ts';
import { db } from './src/store/db.ts';
import {
  guardarAhora,
  inicializarPersistencia,
  JsonFileSessionStore,
  PgSessionStore,
  usaPostgres,
} from './src/store/persistencia.ts';
import * as h from './src/services/helpers.ts';
import { sincronizarTasaBcv } from './src/services/bcv.ts';

const app = express();
const PORT = Number(process.env.PORT || 3000);

const buildCssPath = path.resolve(process.cwd(), 'public/build/app.css');
if (!fs.existsSync(buildCssPath)) {
  execSync('npx vite build', { stdio: 'inherit' });
}

app.set('view engine', 'ejs');
app.set('views', path.resolve(process.cwd(), 'views'));
app.set('trust proxy', true);

// Archivos estáticos (imágenes, manifest y build de Vite)
app.use(express.static(path.resolve(process.cwd(), 'public')));

app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// Soporte _method=PATCH|PUT|DELETE para formularios HTML
app.use((req, _res, next) => {
  const m = req.query._method || req.body?._method;
  if (typeof m === 'string' && ['PUT', 'PATCH', 'DELETE'].includes(m.toUpperCase())) {
    req.method = m.toUpperCase();
  }
  next();
});

const modoPersistencia = await inicializarPersistencia({
  exportar: () => db.exportarEstado(),
  importar: (snap) => db.importarEstado(snap),
});

const sessionStore = usaPostgres() ? new PgSessionStore() : new JsonFileSessionStore();
const sessionSecret = process.env.SESSION_SECRET || 'rialto7-session-secret-local';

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

app.use(attachContext);

app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    res.on('finish', () => {
      void guardarAhora();
    });
  }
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

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(
    `Portal Inversiones Rialto 7 corriendo en http://0.0.0.0:${PORT} (persistencia: ${modoPersistencia})`
  );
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
