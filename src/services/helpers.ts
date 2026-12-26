import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import type { Producto } from '../types.ts';
import { obtenerSecreto } from './secretos.ts';

const SIGNING_SECRET = obtenerSecreto('SIGNING_SECRET');

export const MARCAS_EXCLUSIVAS: Record<string, string> = {
  'Marchesan Tatu': 'img/marcas/marchesan-tatu.jpg',
  'Colombo Aemco': 'img/marcas/colombo-aemco.png',
  'Vicon': 'img/marcas/vicon.jpg',
  'Lumagi': 'img/marcas/lumagi.jpg',
};

export interface DefinicionMetodoPago {
  nombre: string;
  moneda: 'USD' | 'VES';
  en_linea: boolean;
  descripcion: string;
  campos: Record<string, string>;
}

export const METODOS_PAGO: Record<string, DefinicionMetodoPago> = {
  pago_movil: {
    nombre: 'Pago Móvil',
    moneda: 'VES',
    en_linea: true,
    descripcion: 'En bolívares, a la tasa del día.',
    campos: {
      pago_movil_banco: 'Banco',
      pago_movil_telefono: 'Teléfono',
      pago_movil_documento: 'Cédula o RIF',
    },
  },
  transferencia: {
    nombre: 'Transferencia bancaria',
    moneda: 'VES',
    en_linea: true,
    descripcion: 'En bolívares, a la tasa del día.',
    campos: {
      transferencia_banco: 'Banco',
      transferencia_cuenta: 'Número de cuenta',
      transferencia_titular: 'Titular',
      transferencia_documento: 'RIF',
    },
  },
  zelle: {
    nombre: 'Zelle',
    moneda: 'USD',
    en_linea: true,
    descripcion: 'En dólares.',
    campos: {
      zelle_correo: 'Correo',
      zelle_titular: 'Titular',
    },
  },
  efectivo: {
    nombre: 'Efectivo en dólares en la tienda',
    moneda: 'USD',
    en_linea: false,
    descripcion: 'En dólares, al retirar en el Edificio Campagna.',
    campos: {},
  },
  punto_venta: {
    nombre: 'Punto de venta en la tienda',
    moneda: 'VES',
    en_linea: false,
    descripcion: 'Tarjeta de débito o crédito al retirar.',
    campos: {},
  },
};

export const OPCIONES_CREDITO = {
  credito_usd: {
    nombre: 'A crédito en dólares',
    moneda: 'USD' as const,
    descripcion: 'Con IGTF (3%). Pagas cuando puedas en USD o Bs. a la tasa del día.',
  },
  credito_ves: {
    nombre: 'A crédito en bolívares',
    moneda: 'VES' as const,
    descripcion: 'Con IVA (16%). La deuda queda expresada en USD a la tasa de hoy.',
  },
};

export const CATEGORIAS_NOTA_CLIENTE: Record<
  'impago' | 'comportamiento' | 'devoluciones' | 'general',
  { etiqueta: string; ejemplo: string; alerta: boolean }
> = {
  impago: {
    etiqueta: 'No pagó / Morosidad',
    ejemplo: 'No pagó pedido o dejó saldo pendiente sin reportar.',
    alerta: true,
  },
  comportamiento: {
    etiqueta: 'Mal comportamiento',
    ejemplo: 'Tuvo mal comportamiento o trato inadecuado con el personal.',
    alerta: true,
  },
  devoluciones: {
    etiqueta: 'Devoluciones frecuentes',
    ejemplo: 'Regresa mucho la mercancía o solicita cambios constantes.',
    alerta: true,
  },
  general: {
    etiqueta: 'Nota general',
    ejemplo: 'Observación administrativa o comercial sobre el cliente.',
    alerta: false,
  },
};

export const EMPRESA_RIF = 'J-50668510-8';

export function formatNumVe(v: number | string, decimals = 2): string {
  const num = Number(v || 0);
  return num.toLocaleString('es-VE', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatUsd(v: number | string): string {
  return 'USD ' + formatNumVe(v, 2);
}

export function formatBs(v: number | string): string {
  return 'Bs. ' + formatNumVe(v, 2);
}

export function formatFecha(d: Date | string | null | undefined): string {
  if (!d) return '—';
  const date = typeof d === 'string' ? new Date(d) : d;
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = date.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

export function formatFechaHora(d: Date | string | null | undefined): string {
  if (!d) return '—';
  const date = typeof d === 'string' ? new Date(d) : d;
  let hours = date.getHours();
  const mins = String(date.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'pm' : 'am';
  hours = hours % 12 || 12;
  return `${formatFecha(date)} ${String(hours).padStart(2, '0')}:${mins} ${ampm}`;
}

export function formatDateInput(d: Date | string | null | undefined): string {
  const date = d ? (typeof d === 'string' ? new Date(d) : d) : new Date();
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function escapeHtml(str: string | null | undefined): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function nl2brEscaped(str: string | null | undefined): string {
  return escapeHtml(str).replace(/\r?\n/g, '<br>');
}

export function primerNombre(nombre: string | null | undefined): string {
  return String(nombre ?? '').trim().split(/\s+/)[0] || '';
}

/** Regla de la empresa: solo se aceptan correos de Gmail y Hotmail. */
export function esCorreoValido(correo: string | null | undefined): boolean {
  return /^[^\s@]+@(gmail|hotmail)\.com$/i.test(String(correo ?? '').trim());
}

export function normalizarTelefonoVe(telefono: string | null | undefined): string | null {
  let digitos = String(telefono ?? '').replace(/\D/g, '');
  if (digitos.startsWith('0')) {
    digitos = '58' + digitos.slice(1);
  }
  return digitos.length === 12 ? digitos : null;
}

export function whatsappUrl(telefonoEmpresa: string | null | undefined, mensaje = ''): string | null {
  const num = normalizarTelefonoVe(telefonoEmpresa);
  if (!num) return null;
  return `https://wa.me/${num}${mensaje ? '?text=' + encodeURIComponent(mensaje) : ''}`;
}

export function whatsappClienteUrl(telefonoCliente: string | null | undefined, mensaje = ''): string | null {
  const num = normalizarTelefonoVe(telefonoCliente);
  if (!num) return null;
  return `https://wa.me/${num}${mensaje ? '?text=' + encodeURIComponent(mensaje) : ''}`;
}

export function telefonoVisible(telefono: string | null | undefined): string | null {
  const num = normalizarTelefonoVe(telefono);
  if (!num) return null;
  return '0' + num.slice(2, 5) + '-' + num.slice(5);
}

export function llamadaUrl(telefono: string | null | undefined): string | null {
  const num = normalizarTelefonoVe(telefono);
  return num ? `tel:+${num}` : null;
}

export function compartirWhatsapp(mensaje: string): string {
  return `https://wa.me/?text=${encodeURIComponent(mensaje)}`;
}

export function categoriaIcono(nombreCategoria: string | null | undefined): string {
  const n = (nombreCategoria || '').toLowerCase();
  if (n.includes('cuchilla') || n.includes('disco')) return 'img/categorias/disco.svg';
  if (n.includes('transmisi') || n.includes('card')) return 'img/categorias/correa.svg';
  if (n.includes('implement')) return 'img/categorias/maquinaria.svg';
  if (n.includes('abonador')) return 'img/categorias/bomba.svg';
  if (n.includes('filtro')) return 'img/categorias/filtro.svg';
  return 'img/categorias/generico.svg';
}

export function productoImagenUrl(p: Pick<Producto, 'imagen'>, categoriaNombre?: string): string {
  if (p.imagen) {
    return '/' + p.imagen.replace(/^\/+/, '');
  }
  return '/' + (categoriaNombre ? categoriaIcono(categoriaNombre) : 'img/producto-generico.svg');
}

export function logoPath(conRif = false): string | null {
  const publicDir = path.resolve(process.cwd(), 'public');
  if (conRif && fs.existsSync(path.join(publicDir, 'img/logo-rif.png'))) {
    return '/img/logo-rif.png';
  }
  for (const ext of ['png', 'webp', 'jpg', 'jpeg', 'svg']) {
    if (fs.existsSync(path.join(publicDir, `img/logo.${ext}`))) {
      return `/img/logo.${ext}`;
    }
  }
  return null;
}

export function signPath(routePath: string, ttlDays = 30): string {
  const exp = Math.floor(Date.now() / 1000) + ttlDays * 86400;
  const sig = crypto
    .createHmac('sha256', SIGNING_SECRET)
    .update(`${routePath}|${exp}`)
    .digest('hex')
    .slice(0, 32);
  const sep = routePath.includes('?') ? '&' : '?';
  return `${routePath}${sep}exp=${exp}&sig=${sig}`;
}

export function verifySignedPath(routePath: string, expParam: unknown, sigParam: unknown): boolean {
  const exp = Number(expParam);
  const sig = String(sigParam ?? '');
  if (!exp || !sig || exp < Math.floor(Date.now() / 1000)) {
    return false;
  }
  const expected = crypto
    .createHmac('sha256', SIGNING_SECRET)
    .update(`${routePath}|${exp}`)
    .digest('hex')
    .slice(0, 32);
  if (sig.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

export function iconSvg(nombre: string, className = 'size-5 shrink-0'): string {
  const trazos: Record<string, string> = {
    buscar: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    cotizacion: '<path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
    camion: '<path d="M3 6h11v10H3zM14 10h4l3 3v3h-7"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>',
    caja: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',
    'usuario-check': '<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6 7-6s7 2 7 6"/><path d="m16 11 2 2 4-4"/>',
    grafico: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 6-7"/>',
    reporte: '<path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6M10 18v-4M14 18v-6M18 18v-2"/>',
    ajustes: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7 7 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z"/>',
    salir: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    whatsapp: '<path d="M3 21l1.6-4.7A8.5 8.5 0 1 1 7.8 19.6z"/><path d="M9 8.5c0 3.5 3 6.5 6.5 6.5l1.2-1.6-2.2-1-1 1a5 5 0 0 1-2.9-2.9l1-1-1-2.2z"/>',
    telefono: '<path d="M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2z"/>',
    check: '<path d="m5 12 5 5L20 7"/>',
    'check-circulo': '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    alerta: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17.5v.5"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.5"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    mas: '<path d="M12 5v14M5 12h14"/>',
    menos: '<path d="M5 12h14"/>',
    papelera: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    flecha: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    'flecha-izq': '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    deslizadores: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
    descarga: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
    pdf: '<path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6M9 13h1.5a1.5 1.5 0 0 1 0 3H9v-3zm0 3v2"/>',
    excel: '<path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6M9 12l5 6M14 12l-5 6"/>',
    tabla: '<path d="M3 5h18v14H3zM3 10h18M3 15h18M9 5v14"/>',
    ojo: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    lapiz: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
    restaurar: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
    rejilla: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
    enviar: '<path d="M21 3 3 10l7 3 3 7z"/><path d="m10 13 4-4"/>',
    abajo: '<path d="m6 9 6 6 6-6"/>',
    usuarios: '<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6 7-6s7 2 7 6M16 4a4 4 0 0 1 0 8M22 21c0-3-1.5-5-4-5.7"/>',
    etiqueta: '<path d="M3 3h8l10 10-8 8L3 11z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
    moneda: '<circle cx="12" cy="12" r="9"/><path d="M15 9.5c-.5-1-1.6-1.5-3-1.5-1.7 0-3 .9-3 2s1.3 1.7 3 2 3 .9 3 2-1.3 2-3 2c-1.4 0-2.5-.5-3-1.5M12 6v2M12 16v2"/>',
    escudo: '<path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
    ubicacion: '<path d="M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z"/><circle cx="12" cy="9" r="2.5"/>',
  };
  return `<svg class="${escapeHtml(className)}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${trazos[nombre] ?? ''}</svg>`;
}

const ALFABETO_CODIGO = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export function generarCodigosRespaldo(cantidad = 8): { planos: string[]; hashes: string[] } {
  const planos: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < cantidad; i++) {
    let raw = '';
    for (let j = 0; j < 8; j++) {
      raw += ALFABETO_CODIGO[crypto.randomInt(ALFABETO_CODIGO.length)];
    }
    planos.push(`${raw.slice(0, 4)}-${raw.slice(4)}`);
    hashes.push(bcrypt.hashSync(raw, 8));
  }
  return { planos, hashes };
}
