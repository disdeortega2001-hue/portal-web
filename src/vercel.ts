import type { IncomingMessage, ServerResponse } from 'node:http';
import { urlBaseDatos } from './store/persistencia.ts';

type Manejador = (req: IncomingMessage, res: ServerResponse) => void;
let portal: Promise<Manejador> | null = null;

/** Punto de entrada en Vercel (ver scripts/vercel.mjs). En tu computadora se usa server.ts directamente. */
export default async function entrada(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!urlBaseDatos()) {
    responder(res, 'Falta conectar la base de datos. En Vercel abre tu proyecto, entra a Storage, crea una base Postgres (Neon), conéctala y vuelve a publicar.');
    return;
  }
  try {
    portal ??= import('../server.ts').then((m) => m.default as unknown as Manejador);
    (await portal)(req, res);
  } catch (err) {
    portal = null;
    console.error(err);
    responder(res, 'El portal no pudo iniciar. Intenta de nuevo en un momento.');
  }
}

function responder(res: ServerResponse, mensaje: string): void {
  res.statusCode = 503;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end(mensaje);
}
