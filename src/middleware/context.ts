import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { claveEnlaceValida, portalPrivado } from '../services/privacidad.ts';
import { db } from '../store/db.ts';
import { abrirTransaccion, falloElGuardado, guardarAhora, refrescar, usaPostgres } from '../store/persistencia.ts';
import { actualizarTasaSiVencio } from '../services/bcv.ts';
import * as h from '../services/helpers.ts';
import { calcularComercial, type LineaEntrada } from '../services/calculadora.ts';
import type { Cliente, ContactoDocumento, RolUsuario, Usuario } from '../types.ts';

export interface RecordadoDatos {
  tipo_identificacion: string;
  numero_identificacion: string;
  nombre: string;
  telefono: string;
  correo?: string;
  direccion: string;
}

declare module 'express-session' {
  interface SessionData {
    userId?: number;
    enlace?: string;
    cart?: Record<string, number>;
    moneda?: 'USD' | 'VES';
    intended?: string;
    flash?: { exito?: string; error?: string };
    old?: Record<string, string>;
    errors?: Record<string, string>;
    recordado?: RecordadoDatos;
    codigosRespaldoGenerados?: string[];
    codigosRespaldoAdmin?: { userId: number; codigos: string[] };
  }
}

declare global {
  namespace Express {
    interface Request {
      usuario: Usuario | null;
      cliente: Cliente | null;
      errorArchivo?: string;
    }
  }
}

export function attachContext(req: Request, res: Response, next: NextFunction): void {
  const userId = req.session?.userId;
  const usr = userId ? db.usuarios.find((u) => u.id === userId && u.estado === 'activo') || null : null;
  if (userId && !usr && req.session) {
    delete req.session.userId;
  }
  req.usuario = usr;
  req.cliente = usr ? db.clientes.find((c) => c.id_usuario === usr.id) || null : null;

  const cart = req.session?.cart || {};
  const itemsCarrito = Object.values(cart).reduce((acc, q) => acc + (Number(q) || 0), 0);

  const flash = req.session?.flash || {};
  const old = req.session?.old || {};
  const errors = req.session?.errors || {};
  if (req.method === 'GET' && req.session) {
    delete req.session.flash;
    delete req.session.old;
    delete req.session.errors;
  }

  res.locals.db = db;
  res.locals.h = h;
  res.locals.usuario = req.usuario;
  res.locals.cliente = req.cliente;
  res.locals.itemsCarrito = itemsCarrito;
  res.locals.reqPath = req.path;
  res.locals.flash = flash;
  res.locals.old = old;
  res.locals.errors = errors;
  res.locals.recordado = req.session?.recordado || null;
  next();
}

function puedeGuardarIntended(req: Request): boolean {
  if (req.method !== 'GET') return false;
  if (req.xhr) return false;
  const accept = String(req.headers.accept || '');
  if (accept.includes('application/json') && !accept.includes('text/html')) return false;
  if (/\/(datos|sugerencias|stock)$/i.test(req.path)) return false;
  return true;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.usuario) {
    if (req.session && puedeGuardarIntended(req)) {
      req.session.intended = req.originalUrl;
      req.session.save(() => res.redirect('/ingresar'));
      return;
    }
    res.redirect('/ingresar');
    return;
  }
  next();
}

export function requireRole(...roles: RolUsuario[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.usuario) {
      if (req.session && puedeGuardarIntended(req)) {
        req.session.intended = req.originalUrl;
        req.session.save(() => res.redirect('/ingresar'));
        return;
      }
      res.redirect('/ingresar');
      return;
    }
    if (!roles.includes(req.usuario.rol)) {
      res.status(403).render('error', { codigo: 403, mensaje: 'No tienes permiso para acceder a esta sección.' });
      return;
    }
    next();
  };
}

export function flashRedirect(
  req: Request,
  res: Response,
  url: string,
  opts: { exito?: string; error?: string; old?: Record<string, string>; errors?: Record<string, string> }
): void {
  const esMutacion = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
  const finalizar = () => {
    if (req.session) {
      if (opts.exito || opts.error) {
        req.session.flash = { ...(opts.exito ? { exito: opts.exito } : {}), ...(opts.error ? { error: opts.error } : {}) };
      }
      if (opts.old) req.session.old = opts.old;
      if (opts.errors) req.session.errors = opts.errors;
      req.session.save(() => {
        res.redirect(url);
      });
      return;
    }
    res.redirect(url);
  };

  if (esMutacion && !opts.errors) {
    void guardarAhora().finally(finalizar);
    return;
  }
  finalizar();
}

export function getCartLineas(req: Request): LineaEntrada[] {
  const cart = req.session?.cart || {};
  const lineas: LineaEntrada[] = [];
  for (const [idStr, qty] of Object.entries(cart)) {
    const id = Number(idStr);
    const prod = db.productos.find((p) => p.id === id && !p.deletedAt && p.activo);
    const cantidad = Math.floor(Number(qty));
    if (prod && cantidad > 0) {
      lineas.push({ producto: prod, precio: prod.precio, cantidad, exento: prod.exento_iva });
    }
  }
  return lineas;
}

export function getCartResumen(req: Request, monedaOverride?: 'USD' | 'VES') {
  const moneda = monedaOverride || req.session?.moneda || 'USD';
  return calcularComercial(getCartLineas(req), moneda, {
    tasaCambio: db.tasaCambio(),
    porcentajeIva: db.porcentajeIva(),
    porcentajeIgtf: db.porcentajeIgtf(),
  });
}

export function parseClienteForm(body: Record<string, unknown>, reqCorreo = false): {
  datos?: RecordadoDatos & { identificacion: string };
  errors?: Record<string, string>;
} {
  const tipo = String(body.tipo_identificacion || 'V').toUpperCase();
  const rawNum = String(body.numero_identificacion || '').trim();
  const num = rawNum.replace(/\D/g, '');
  const nombre = String(body.nombre || '').trim();
  const rawTel = String(body.telefono || '').trim();
  const telDigits = rawTel.replace(/\D/g, '');
  const correo = String(body.correo || '').trim();
  const direccion = String(body.direccion || '').trim();

  const maxDoc = tipo === 'V' || tipo === 'E' ? 9 : 10;
  const minDoc = tipo === 'J' || tipo === 'G' ? 8 : 6;

  const errs: Record<string, string> = {};
  if (!['V', 'E', 'J', 'G', 'P'].includes(tipo)) {
    errs.identificacion = 'Tipo de documento inválido.';
  } else if (!/^\d+$/.test(rawNum)) {
    errs.identificacion = 'En el número de cédula o RIF solo se permiten dígitos (sin letras ni guiones).';
  } else if (num.length < minDoc || num.length > maxDoc) {
    errs.identificacion = `Para ${tipo}, ingresa entre ${minDoc} y ${maxDoc} dígitos.`;
  }

  if (nombre.length < 3) errs.nombre = 'El nombre debe tener al menos 3 letras.';

  if (!/^[0-9-]+$/.test(rawTel) || !/^0[0-9]{10}$/.test(telDigits)) {
    errs.telefono = 'Teléfono inválido: debe contener exactamente 11 dígitos iniciando en 0 (ej. 0414-1234567).';
  }

  if (reqCorreo && (!correo || !h.esCorreoValido(correo))) {
    errs.correo = 'Usa un correo de Gmail o Hotmail.';
  } else if (!reqCorreo && correo && !h.esCorreoValido(correo)) {
    errs.correo = 'Usa un correo de Gmail o Hotmail.';
  }
  if (direccion.length < 5) errs.direccion = 'Escribe la dirección completa.';

  if (Object.keys(errs).length > 0) return { errors: errs };

  const identificacion = `${tipo}-${num}`;
  const telefono = `${telDigits.slice(0, 4)}-${telDigits.slice(4)}`;
  return {
    datos: {
      tipo_identificacion: tipo,
      numero_identificacion: num,
      identificacion,
      nombre,
      telefono,
      ...(correo ? { correo: correo.toLowerCase() } : {}),
      direccion,
    },
  };
}

export function parseTelefonoOpcional(raw: unknown): { valor: string; error?: string } {
  const txt = String(raw || '').trim();
  if (!txt) return { valor: '' };
  const digits = txt.replace(/\D/g, '');
  if (!/^[0-9-]+$/.test(txt) || !/^0[0-9]{10}$/.test(digits)) {
    return { valor: txt, error: 'El número telefónico debe tener exactamente 11 dígitos iniciando en 0 (ej. 0412-9477195).' };
  }
  return { valor: `${digits.slice(0, 4)}-${digits.slice(4)}` };
}

export function parseIdentificacionOpcional(
  tipoRaw: unknown,
  numRaw: unknown,
  completoRaw?: unknown
): { valor: string | null; error?: string } {
  const numTxt = String(numRaw || '').trim();
  const completoTxt = String(completoRaw || '').trim();
  if (!numTxt && !completoTxt) return { valor: null };

  let tipo = String(tipoRaw || 'V').toUpperCase();
  let num = numTxt;
  if (!num && completoTxt) {
    const m = completoTxt.toUpperCase().match(/^([VEJGP])?-?\s*(.+)$/);
    if (m) {
      tipo = m[1] || 'V';
      num = m[2].trim();
    } else {
      num = completoTxt;
    }
  }

  if (!['V', 'E', 'J', 'G', 'P'].includes(tipo) || !/^\d+$/.test(num)) {
    return { valor: null, error: 'La cédula/RIF solo debe contener números válidos.' };
  }
  const maxDoc = tipo === 'V' || tipo === 'E' ? 9 : 10;
  if (num.length < 6 || num.length > maxDoc) {
    return { valor: null, error: `La cédula/RIF (${tipo}) debe tener entre 6 y ${maxDoc} dígitos.` };
  }
  return { valor: `${tipo}-${num}` };
}

export function normalizarDocClave(identificacion: string): string {
  return identificacion.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function resolveOrCreateCliente(datos: {
  identificacion: string;
  nombre: string;
  telefono: string;
  correo?: string;
  direccion: string;
}): Cliente {
  const norm = datos.identificacion.toUpperCase();
  const clave = normalizarDocClave(norm);
  let cli = db.clientes.find((c) => normalizarDocClave(c.identificacion) === clave);
  const ahora = new Date();
  if (cli) {
    cli.nombre = datos.nombre;
    cli.telefono = datos.telefono;
    if (datos.correo) cli.correo = datos.correo;
    cli.direccion = datos.direccion;
    cli.updatedAt = ahora;
    return cli;
  }
  const id = Math.max(0, ...db.clientes.map((c) => c.id)) + 1;
  cli = {
    id,
    id_usuario: null,
    id_usuario_solicitante: null,
    solicitud_vinculacion_en: null,
    identificacion: norm,
    nombre: datos.nombre,
    telefono: datos.telefono,
    correo: datos.correo || null,
    direccion: datos.direccion,
    credito_habilitado: false,
    limite_credito: null,
    plazo_credito_dias: 30,
    notas: [],
    createdAt: ahora,
    updatedAt: ahora,
  };
  db.clientes.push(cli);
  return cli;
}

/** Compra sin cuenta: si el documento ya está registrado no se toca la ficha; lo escrito queda solo en el pedido. */
export function clienteDeInvitado(datos: Parameters<typeof resolveOrCreateCliente>[0]): {
  cliente: Cliente;
  contacto: ContactoDocumento | null;
} {
  const clave = normalizarDocClave(datos.identificacion);
  const existente = db.clientes.find((c) => normalizarDocClave(c.identificacion) === clave);
  if (!existente) return { cliente: resolveOrCreateCliente(datos), contacto: null };
  return {
    cliente: existente,
    contacto: { nombre: datos.nombre, telefono: datos.telefono, correo: datos.correo || null, direccion: datos.direccion },
  };
}

export const uploadMemory = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024 },
});

/** Lee un archivo en memoria; si es muy grande deja el aviso en req.errorArchivo en vez de fallar. */
export function leerArchivo(campo: string, maxMb = 4) {
  const leer = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxMb * 1024 * 1024 } }).single(campo);
  return (req: Request, res: Response, next: NextFunction): void => {
    leer(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) {
        req.errorArchivo = err.code === 'LIMIT_FILE_SIZE' ? `El archivo no puede pesar más de ${maxMb} MB.` : 'No se pudo leer el archivo.';
        next();
        return;
      }
      next(err);
    });
  };
}

// Consultas que dejan constancia en el registro de cambios o en los reportes
const CONSULTA_QUE_REGISTRA = /\/(exportar|pdf|excel|comprobante)$|^\/gestion\/reportes|^\/admin\/respaldos\/./;

/**
 * Con base de datos, cada solicitud trabaja sobre lo último guardado. Las que modifican algo lo hacen
 * en una transacción, y la respuesta sale solo cuando el cambio ya quedó guardado.
 */
export async function sincronizarEstado(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!usaPostgres()) {
    // En disco: no se responde «guardado» hasta que el archivo esté escrito
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      retenerRespuesta(req, res, async () => {
        await guardarAhora();
        if (falloElGuardado()) throw new Error('El archivo de datos no se pudo escribir.');
      });
    }
    next();
    return;
  }
  if (['GET', 'HEAD'].includes(req.method) && !CONSULTA_QUE_REGISTRA.test(req.path)) {
    await actualizarTasaSiVencio();
    await refrescar();
    next();
    return;
  }

  const tx = await abrirTransaccion();
  // Si el visitante se va y la respuesta nunca termina, no se deja el portal bloqueado
  const limite = setTimeout(() => void tx.descartar(), 55_000);
  retenerRespuesta(req, res, () => {
    clearTimeout(limite);
    return res.statusCode >= 500 ? tx.descartar() : tx.confirmar();
  });
  next();
}

/** La respuesta sale solo cuando lo hecho ya está guardado; si no se pudo guardar, lo dice. */
function retenerRespuesta(req: Request, res: Response, guardar: () => Promise<void>): void {
  const terminar = res.end;
  res.end = ((...args: unknown[]) => {
    res.end = terminar;
    guardar().then(
      () => terminar.apply(res, args as Parameters<typeof terminar>),
      (err) => {
        console.error('No se pudo guardar:', err);
        if (res.headersSent) {
          res.destroy();
          return;
        }
        delete req.session.flash;
        for (const nombre of res.getHeaderNames()) res.removeHeader(nombre);
        res.statusCode = 503;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        terminar.call(res, 'No se pudo guardar el cambio. Vuelve atrás e intenta de nuevo.', 'utf8');
      }
    );
    return res;
  }) as typeof res.end;
}

const SIEMPRE_ABIERTO = /^\/(ingresar|salir|recuperar-contrasena(\/codigo)?)$/;

/** En modo privado, sin el enlace para compartir ni una cuenta solo se ve un aviso. */
export function exigirEnlace(req: Request, res: Response, next: NextFunction): void {
  if (!portalPrivado()) {
    if (req.path.startsWith('/enlace/')) res.redirect('/');
    else next();
    return;
  }
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const enlace = req.path.match(/^\/enlace\/([^/]+)$/)?.[1];
  if (enlace && claveEnlaceValida(enlace)) {
    req.session.enlace = enlace;
    req.session.save(() => res.redirect('/'));
    return;
  }
  if (!enlace && (req.usuario || SIEMPRE_ABIERTO.test(req.path) || claveEnlaceValida(req.session?.enlace))) {
    next();
    return;
  }
  res.status(403).render('privado');
}

/** Rechaza formularios enviados desde otras páginas web (CSRF). */
export function exigirMismoOrigen(req: Request, res: Response, next: NextFunction): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    next();
    return;
  }
  const sitio = req.get('sec-fetch-site');
  let permitido: boolean;
  if (sitio) {
    permitido = sitio === 'same-origin' || sitio === 'none';
  } else {
    const origen = req.get('origin') || req.get('referer');
    const hosts = [req.get('host'), String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()];
    // Sin ninguna cabecera no es un navegador, así que no hay sesión ajena que aprovechar
    permitido = !origen || (URL.canParse(origen) && hosts.includes(new URL(origen).host));
  }
  if (!permitido) {
    res.status(403).render('error', { codigo: 403, mensaje: 'Por seguridad, esta acción solo se puede enviar desde el portal. Vuelve a abrir la página e intenta de nuevo.' });
    return;
  }
  next();
}

/** Cambia el identificador de sesión al ingresar y conserva el carrito del visitante. */
export function iniciarSesion(req: Request, usuarioId: number): Promise<void> {
  const { cart, moneda, recordado } = req.session;
  return new Promise((ok, falla) => {
    req.session.regenerate((err) => {
      if (err) {
        falla(err);
        return;
      }
      Object.assign(req.session, { userId: usuarioId, ...(cart && { cart }), ...(moneda && { moneda }), ...(recordado && { recordado }) });
      ok();
    });
  });
}

export function resolvePublicOrigin(req: Request): string {
  const fwdHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  let host = fwdHost || req.get('host') || '';

  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?$/i.test(host)) {
    const originHdr = String(req.headers.origin || '').trim();
    const refererHdr = String(req.headers.referer || '').trim();
    for (const raw of [originHdr, refererHdr]) {
      if (!raw) continue;
      try {
        const u = new URL(raw);
        if (u.host && !/^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?$/i.test(u.host)) {
          return `${u.protocol}//${u.host}`;
        }
      } catch {
        // Ignorar URL inválida
      }
    }
  }

  const protoHdr = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const isHttps =
    req.secure ||
    protoHdr === 'https' ||
    host.includes('.run.app') ||
    host.includes('.googleusercontent.com');
  return `${isHttps ? 'https' : req.protocol || 'http'}://${host}`;
}
