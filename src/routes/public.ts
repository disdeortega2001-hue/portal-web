import { Router, type NextFunction, type Request, type Response } from 'express';
import { db } from '../store/db.ts';
import { guardarAhora } from '../store/persistencia.ts';
import * as h from '../services/helpers.ts';
import {
  clienteDeInvitado,
  flashRedirect,
  getCartLineas,
  getCartResumen,
  leerArchivo,
  parseClienteForm,
  resolvePublicOrigin,
  uploadMemory,
} from '../middleware/context.ts';
import { errorDeArchivo, guardarArchivo } from '../services/archivos.ts';
import type { ContactoDocumento } from '../types.ts';
import { calcularComercial } from '../services/calculadora.ts';

export const publicRouter = Router();

// Inicio
publicRouter.get('/', (_req, res) => {
  const activos = db.productosActivos();
  const marcas = Object.entries(h.MARCAS_EXCLUSIVAS).map(([nombre, logo]) => ({
    nombre,
    logo,
    productos: activos.filter((p) => p.marca.toLowerCase() === nombre.toLowerCase()).length,
  }));

  const categorias = db.categorias
    .filter((c) => !c.deletedAt)
    .map((categoria) => {
      const prods = activos.filter((p) => p.id_categoria === categoria.id);
      const foto = prods.find((p) => p.imagen) || prods[0] || null;
      return { categoria, productos: prods.length, foto };
    })
    .filter((c) => c.productos > 0);

  const destacados = activos.filter((p) => db.disponibleDeProducto(p) > 0).slice(0, 8);
  const cfgTasa = db.config.get('tasa_cambio');

  res.render('inicio', {
    marcas,
    categorias,
    destacados,
    tasa: db.tasaCambio(),
    tasaActualizada: cfgTasa?.updatedAt || null,
    anios: Math.max(63, new Date().getFullYear() - 1963),
  });
});

// Catálogo
publicRouter.get('/catalogo', (req, res) => {
  const q = String(req.query.q || '').trim();
  const categoria = String(req.query.categoria || '').trim();
  const marca = String(req.query.marca || '').trim();
  const modelo = String(req.query.modelo || '').trim();
  const disponibles = String(req.query.disponibles || '').trim();
  const orden = String(req.query.orden || 'disponibles').trim();
  const page = Math.max(1, Number(req.query.page || 1));
  const perPage = 12;

  const activos = db.productosActivos();
  const categorias = db.categorias
    .filter((c) => !c.deletedAt)
    .map((c) => ({
      ...c,
      productos_count: activos.filter((p) => p.id_categoria === c.id).length,
    }))
    .filter((c) => c.productos_count > 0);

  const marcas = Array.from(new Set(activos.map((p) => p.marca))).sort();

  let lista = activos.filter((p) => {
    if (categoria && p.id_categoria !== Number(categoria)) return false;
    if (marca && p.marca.toLowerCase() !== marca.toLowerCase()) return false;
    if (modelo && !(p.compatibilidad || '').toLowerCase().includes(modelo.toLowerCase())) return false;
    if (disponibles === '1' && db.disponibleDeProducto(p) <= 0) return false;
    if (q) {
      const needle = q.toLowerCase();
      const hay = [p.codigo_fabrica, p.nombre, p.marca, p.compatibilidad || '', p.descripcion || '']
        .join(' ')
        .toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });

  if (orden === 'precio_asc') lista.sort((a, b) => a.precio - b.precio);
  else if (orden === 'precio_desc') lista.sort((a, b) => b.precio - a.precio);
  else if (orden === 'nombre') lista.sort((a, b) => a.nombre.localeCompare(b.nombre));
  else {
    lista.sort((a, b) => {
      const da = db.disponibleDeProducto(a) > 0 ? 1 : 0;
      const dbb = db.disponibleDeProducto(b) > 0 ? 1 : 0;
      return dbb - da || a.nombre.localeCompare(b.nombre);
    });
  }

  const total = lista.length;
  const totalPaginas = Math.max(1, Math.ceil(total / perPage));
  const pagina = Math.min(page, totalPaginas);
  const productos = lista.slice((pagina - 1) * perPage, pagina * perPage);

  res.render('catalogo/index', {
    productos,
    total,
    pagina,
    totalPaginas,
    categorias,
    marcas,
    filtros: { q, categoria, marca, modelo, disponibles, orden },
    ordenes: {
      disponibles: 'Disponibles primero',
      precio_asc: 'Menor precio',
      precio_desc: 'Mayor precio',
      nombre: 'Nombre A–Z',
    },
  });
});

publicRouter.get('/catalogo/sugerencias', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  if (q.length < 2) {
    res.json([]);
    return;
  }
  const hits = db
    .productosActivos()
    .filter((p) => [p.codigo_fabrica, p.nombre, p.marca, p.compatibilidad || ''].join(' ').toLowerCase().includes(q))
    .slice(0, 6)
    .map((p) => {
      const cat = db.categorias.find((c) => c.id === p.id_categoria);
      return {
        codigo: p.codigo_fabrica,
        nombre: p.nombre,
        precio: h.formatUsd(p.precio),
        stock: db.disponibleDeProducto(p),
        imagen: h.productoImagenUrl(p, cat?.nombre),
        url: `/productos/${p.id}`,
      };
    });
  res.json(hits);
});

publicRouter.get('/productos/:id', (req, res) => {
  const prod = db.productos.find((p) => p.id === Number(req.params.id) && !p.deletedAt && p.activo);
  if (!prod) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Producto no encontrado.' });
    return;
  }
  const categoria = db.categorias.find((c) => c.id === prod.id_categoria) || { id: 0, nombre: 'Repuestos', deletedAt: null };
  const relacionados = db
    .productosActivos()
    .filter((p) => p.id !== prod.id && p.id_categoria === prod.id_categoria)
    .slice(0, 4);

  res.render('catalogo/show', { producto: prod, categoria, relacionados });
});

publicRouter.get('/productos/:id/stock', (req, res) => {
  const prod = db.productos.find((p) => p.id === Number(req.params.id) && !p.deletedAt);
  if (!prod) {
    res.status(404).json({ error: 'No encontrado' });
    return;
  }
  const stock = db.disponibleDeProducto(prod);
  res.json({ stock, estado: db.estadoStock(stock) });
});

// Institucional & Legal
publicRouter.get('/nosotros', (_req, res) => {
  const activos = db.productosActivos();
  const marcas = Object.entries(h.MARCAS_EXCLUSIVAS).map(([nombre, logo]) => {
    const prods = activos.filter((p) => p.marca.toLowerCase() === nombre.toLowerCase());
    const catIds = Array.from(new Set(prods.map((p) => p.id_categoria)));
    const categorias = catIds
      .map((id) => db.categorias.find((c) => c.id === id)?.nombre)
      .filter((x): x is string => Boolean(x));
    return { nombre, logo, productos: prods.length, categorias };
  });
  res.render('nosotros', { anios: Math.max(63, new Date().getFullYear() - 1963), marcas });
});
publicRouter.get('/contacto', (_req, res) => res.render('contacto'));
publicRouter.get('/contacto/whatsapp', (req, res) => {
  const nombre = String(req.query.nombre || '').trim();
  const codigo = String(req.query.codigo || '').trim();
  const mensaje = String(req.query.mensaje || '').trim();
  const partes = [
    nombre ? `Hola, soy ${nombre}.` : 'Hola,',
    codigo ? `Consulto por: ${codigo}.` : '',
    mensaje || (!nombre && !codigo ? 'quiero consultar un repuesto.' : ''),
  ].filter(Boolean);
  const url = h.whatsappUrl(db.telefonoWhatsapp(), partes.join(' '));
  res.redirect(url || '/contacto');
});
publicRouter.get('/privacidad', (_req, res) =>
  res.render('legal', { tipo: 'privacidad', titulo: 'Política de privacidad' })
);
publicRouter.get('/terminos', (_req, res) =>
  res.render('legal', { tipo: 'terminos', titulo: 'Términos de venta' })
);
publicRouter.get('/robots.txt', (_req, res) => {
  res.type('text/plain').send('User-agent: *\nAllow: /\nDisallow: /gestion\nDisallow: /admin\n');
});
publicRouter.get('/sitemap.xml', (req, res) => {
  const base = `${req.protocol}://${req.get('host')}`;
  const urls = ['/', '/catalogo', '/nosotros', '/contacto', ...db.productosActivos().map((p) => `/productos/${p.id}`)];
  const xml = `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls
    .map((u) => `<url><loc>${base}${u}</loc></url>`)
    .join('')}</urlset>`;
  res.type('application/xml').send(xml);
});

// Carrito / Mi cotización
publicRouter.get('/carrito', (req, res) => {
  res.render('carrito/index', { resumen: getCartResumen(req) });
});

publicRouter.post('/carrito/moneda', (req, res) => {
  req.session.moneda = req.body.moneda === 'VES' ? 'VES' : 'USD';
  req.session.save(() => res.redirect('/carrito'));
});

publicRouter.post('/carrito/:id', uploadMemory.none(), (req, res) => {
  const prod = db.productos.find((p) => p.id === Number(req.params.id) && !p.deletedAt && p.activo);
  if (!prod) {
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      res.status(404).json({ message: 'Producto no disponible.' });
      return;
    }
    res.redirect('/catalogo');
    return;
  }
  const disp = db.disponibleDeProducto(prod);
  const cantRaw = String(req.body?.cantidad ?? '1').trim();
  const sumar = /^\d+$/.test(cantRaw) ? Math.max(1, Number(cantRaw)) : 1;
  req.session.cart = req.session.cart || {};
  const actual = req.session.cart[String(prod.id)] || 0;
  const nuevo = Math.min(disp, actual + sumar);

  if (disp <= 0) {
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      res.status(422).json({ message: 'Este producto está agotado.' });
      return;
    }
    flashRedirect(req, res, `/productos/${prod.id}`, { error: 'Este producto está agotado.' });
    return;
  }

  req.session.cart[String(prod.id)] = nuevo;
  const items = Object.values(req.session.cart).reduce((a, b) => a + b, 0);

  if (req.xhr || req.headers.accept?.includes('application/json')) {
    const payload = {
      items,
      codigo: prod.codigo_fabrica,
      llevas: `${nuevo} ${nuevo === 1 ? 'unidad' : 'unidades'}`,
      enlace: '/carrito',
    };
    req.session.save(() => {
      res.json(payload);
    });
    return;
  }
  flashRedirect(req, res, req.get('Referer') || '/catalogo', { exito: `Agregaste ${prod.codigo_fabrica} a tu cotización.` });
});

publicRouter.patch('/carrito/:id', (req, res) => {
  const prod = db.productos.find((p) => p.id === Number(req.params.id) && !p.deletedAt);
  req.session.cart = req.session.cart || {};
  const key = String(req.params.id);
  const actual = req.session.cart[key] || 0;
  const ajuste = Number(req.body.ajuste || 0);
  const cantInput = String(req.body.cantidad ?? '').replace(/\D/g, '');
  const cant = ajuste ? actual + ajuste : Math.floor(Number(cantInput || 0));

  const disp = prod ? db.disponibleDeProducto(prod) : 0;
  if (!prod || disp <= 0 || cant <= 0) {
    delete req.session.cart[key];
    if (prod && disp <= 0) {
      flashRedirect(req, res, '/carrito', {
        error: `${prod.codigo_fabrica} se quedó sin existencias disponibles y fue retirado.`,
      });
      return;
    }
  } else {
    req.session.cart[key] = Math.min(disp, cant);
    if (cant > disp) {
      flashRedirect(req, res, '/carrito', {
        error: `Solo hay ${disp} unidades disponibles de ${prod.codigo_fabrica}. Ajustamos tu cantidad.`,
      });
      return;
    }
  }
  req.session.save(() => res.redirect('/carrito'));
});

publicRouter.delete('/carrito/:id', (req, res) => {
  if (req.session.cart) delete req.session.cart[String(req.params.id)];
  req.session.save(() => res.redirect('/carrito'));
});

publicRouter.delete('/carrito', (req, res) => {
  req.session.cart = {};
  req.session.save(() => res.redirect('/carrito'));
});

publicRouter.delete('/mis-datos', (req, res) => {
  delete req.session.recordado;
  flashRedirect(req, res, '/carrito', { exito: 'Borramos tus datos guardados de este navegador.' });
});

// Cotizaciones públicas
publicRouter.post('/cotizaciones', async (req, res) => {
  const lineas = getCartLineas(req);
  if (lineas.length === 0) {
    flashRedirect(req, res, '/carrito', { error: 'Agrega al menos un producto antes de enviar.' });
    return;
  }
  try {
    db.validarStockDisponible(
      lineas.map((l) => ({ id_producto: l.producto.id, cantidad: l.cantidad })),
      { exigirActivo: true }
    );
  } catch (err) {
    flashRedirect(req, res, '/carrito', { error: (err as Error).message });
    return;
  }

  let cli = req.cliente;
  let contacto: ContactoDocumento | null = null;
  if (!cli) {
    const parsed = parseClienteForm(req.body, false);
    if (parsed.errors || !parsed.datos) {
      flashRedirect(req, res, '/carrito', { old: req.body, errors: parsed.errors });
      return;
    }
    ({ cliente: cli, contacto } = clienteDeInvitado(parsed.datos));
    if (req.body.recordar) {
      req.session.recordado = {
        tipo_identificacion: parsed.datos.tipo_identificacion,
        numero_identificacion: parsed.datos.numero_identificacion,
        nombre: parsed.datos.nombre,
        telefono: parsed.datos.telefono,
        correo: parsed.datos.correo,
        direccion: parsed.datos.direccion,
      };
    }
  }

  const cot = db.crearCotizacion(
    cli,
    lineas,
    String(req.body.observaciones || '').trim() || null,
    req.session.moneda || 'USD'
  );
  cot.contacto = contacto;
  req.session.cart = {};
  db.registrarCambio(
    req.usuario || `Cliente: ${contacto?.nombre || cli.nombre}`,
    'Creación',
    'Cotización',
    `${cot.codigo} (${cot.moneda_pago} ${cot.total.toFixed(2)}) · ${cli.identificacion}`
  );
  await guardarAhora();

  const dest = req.cliente ? `/cotizaciones/${cot.id}` : h.signPath(`/cotizaciones/${cot.id}`);
  req.session.save(() => {
    res.redirect(dest);
  });
});

function puedeVerCotizacion(req: Express.Request & { query: Record<string, unknown>; path: string }, cotId: number): boolean {
  const cot = db.cotizaciones.find((c) => c.id === cotId);
  if (!cot) return false;
  if (db.esPersonal(req.usuario)) return true;
  if (req.cliente && cot.id_cliente === req.cliente.id) return true;
  return h.verifySignedPath(`/cotizaciones/${cotId}`, req.query.exp, req.query.sig) ||
    h.verifySignedPath(`/cotizaciones/${cotId}/pdf`, req.query.exp, req.query.sig);
}

publicRouter.get('/cotizaciones/:id', (req, res) => {
  const id = Number(req.params.id);
  const cot = db.cotizaciones.find((c) => c.id === id);
  if (!cot || !puedeVerCotizacion(req, id)) {
    res.status(403).render('error', { codigo: 403, mensaje: 'No tienes acceso a esta cotización o el enlace venció.' });
    return;
  }
  const cliente = db.clienteDelDocumento(cot);
  const rutaFirmada = req.query.sig ? h.signPath(`/cotizaciones/${cot.id}`) : `/cotizaciones/${cot.id}`;
  const fullUrl = `${resolvePublicOrigin(req)}${rutaFirmada}`;
  const urlPdf = req.query.sig ? h.signPath(`/cotizaciones/${cot.id}/pdf`) : `/cotizaciones/${cot.id}/pdf`;

  res.render('cotizaciones/show', {
    cotizacion: cot,
    cliente,
    detalles: db.detallesDeCotizacion(cot.id),
    fullUrl,
    rutaFirmada,
    urlPdf,
  });
});

publicRouter.get('/cotizaciones/:id/pdf', (req, res) => {
  const id = Number(req.params.id);
  const cot = db.cotizaciones.find((c) => c.id === id);
  if (!cot || !puedeVerCotizacion(req, id)) {
    res.status(403).render('error', { codigo: 403, mensaje: 'Enlace inválido o vencido.' });
    return;
  }
  const cliente = db.clienteDelDocumento(cot);
  res.render('cotizaciones/documento', {
    tipo: 'cotizacion',
    cotizacion: cot,
    cliente,
    detalles: db.detallesDeCotizacion(cot.id),
    volverUrl: req.query.sig ? h.signPath(`/cotizaciones/${cot.id}`) : `/cotizaciones/${cot.id}`,
  });
});

// Checkout en línea
function buildCreditoInfo(req: Express.Request, totalUsd: number, totalConIvaUsd: number) {
  if (!req.cliente || !req.cliente.credito_habilitado) return null;
  const deuda = db.deudaCreditoUsd(req.cliente.id);
  const disponible = db.creditoDisponibleUsd(req.cliente);
  const vencido = db.creditoTieneVencido(req.cliente.id);
  const opciones: Record<string, (typeof h.OPCIONES_CREDITO)[keyof typeof h.OPCIONES_CREDITO] & { alcanza: boolean }> = {};
  for (const [k, def] of Object.entries(h.OPCIONES_CREDITO)) {
    const monto = def.moneda === 'USD' ? totalUsd : totalConIvaUsd;
    opciones[k] = { ...def, alcanza: db.creditoPermite(req.cliente, monto) };
  }
  return { deuda, disponible, vencido, opciones };
}

publicRouter.get('/comprar', (req, res) => {
  if (db.esPersonal(req.usuario)) {
    res.redirect('/gestion/pedidos/nuevo');
    return;
  }
  const lineas = getCartLineas(req);
  if (lineas.length === 0) {
    flashRedirect(req, res, '/carrito', { error: 'Tu cotización está vacía.' });
    return;
  }
  const resUsd = calcularComercial(lineas, 'USD', {
    tasaCambio: db.tasaCambio(),
    porcentajeIva: db.porcentajeIva(),
    porcentajeIgtf: db.porcentajeIgtf(),
  });
  const resVes = calcularComercial(lineas, 'VES', {
    tasaCambio: db.tasaCambio(),
    porcentajeIva: db.porcentajeIva(),
    porcentajeIgtf: db.porcentajeIgtf(),
  });
  res.render('compra/create', {
    metodos: db.metodosDisponibles(),
    resumenes: { USD: resUsd, VES: resVes },
    credito: buildCreditoInfo(req, resUsd.total, resVes.total),
  });
});

publicRouter.post('/comprar', (req, res) => {
  const lineas = getCartLineas(req);
  if (lineas.length === 0) {
    flashRedirect(req, res, '/carrito', { error: 'Tu cotización está vacía.' });
    return;
  }
  const metodo = String(req.body.metodo_pago || '');
  const entrega = req.body.entrega === 'envio' ? 'envio' : 'retiro';
  const metodosDisp = db.metodosDisponibles();
  const esCredito = metodo === 'credito_usd' || metodo === 'credito_ves';

  if (!metodosDisp[metodo] && !esCredito) {
    flashRedirect(req, res, '/comprar', { old: req.body, errors: { metodo_pago: 'Elige un método de pago válido.' } });
    return;
  }

  if (esCredito) {
    const credito = req.cliente
      ? buildCreditoInfo(
          req,
          ...(['USD', 'VES'] as const).map((m) => getCartResumen(req, m).total) as [number, number]
        )
      : null;
    if (!credito?.opciones[metodo].alcanza) {
      flashRedirect(req, res, '/comprar', { old: req.body, errors: { metodo_pago: 'No tienes crédito disponible para esta compra.' } });
      return;
    }
  }

  let cli = req.cliente;
  let contacto: ContactoDocumento | null = null;
  if (!cli) {
    const parsed = parseClienteForm(req.body, false);
    if (parsed.errors || !parsed.datos) {
      flashRedirect(req, res, '/comprar', { old: req.body, errors: parsed.errors });
      return;
    }
    ({ cliente: cli, contacto } = clienteDeInvitado(parsed.datos));
    if (req.body.recordar) {
      req.session.recordado = {
        tipo_identificacion: parsed.datos.tipo_identificacion,
        numero_identificacion: parsed.datos.numero_identificacion,
        nombre: parsed.datos.nombre,
        telefono: parsed.datos.telefono,
        direccion: parsed.datos.direccion,
      };
    }
  }

  try {
    const ped = db.crearPedidoEnLinea(
      cli,
      lineas,
      metodo,
      entrega,
      String(req.body.observaciones || '').trim() || null
    );
    ped.contacto = contacto;
    req.session.cart = {};
    db.registrarCambio(
      req.usuario || `Cliente: ${contacto?.nombre || cli.nombre}`,
      'Creación',
      'Pedido en línea',
      `${ped.codigo} (${ped.moneda_pago} ${ped.total.toFixed(2)}, ${metodo}) · ${cli.identificacion}`
    );
    if (req.cliente && cli.id === req.cliente.id) {
      flashRedirect(req, res, `/mi-cuenta/pedidos/${ped.id}`, { exito: `¡Pedido ${ped.codigo} registrado!` });
    } else {
      flashRedirect(req, res, h.signPath(`/pedido/${ped.id}`), { exito: `¡Pedido ${ped.codigo} registrado!` });
    }
  } catch (err) {
    flashRedirect(req, res, '/comprar', { error: (err as Error).message });
  }
});

// Seguimiento firmado para compras sin cuenta + acciones compartidas de pago/devolución
function autorizarPedidoAcceso(req: Express.Request & { query: Record<string, unknown>; path: string }, pedId: number): boolean {
  const ped = db.pedidos.find((p) => !p.deletedAt && p.id === pedId);
  if (!ped) return false;
  if (req.cliente && ped.id_cliente === req.cliente.id) return true;
  return h.verifySignedPath(`/pedido/${pedId}`, req.query.exp, req.query.sig) ||
    h.verifySignedPath(`/pedido/${pedId}/comprobante`, req.query.exp, req.query.sig);
}

publicRouter.get('/pedido/:id', (req, res) => {
  const id = Number(req.params.id);
  const ped = db.pedidos.find((p) => !p.deletedAt && p.id === id);
  if (!ped || !autorizarPedidoAcceso(req, id)) {
    res.status(403).render('error', { codigo: 403, mensaje: 'No tienes acceso a este pedido o el enlace venció.' });
    return;
  }
  const cli = db.clienteDelDocumento(ped);
  const metodosDisp = db.metodosDisponibles();
  const metodosAbono = Object.fromEntries(Object.entries(metodosDisp).filter(([, m]) => m.en_linea));
  const firmado = h.signPath(`/pedido/${ped.id}`);
  const qsFirmado = firmado.includes('?') ? firmado.split('?')[1] : '';
  res.render('cuenta/pedido', {
    pedido: ped,
    cliente: cli,
    detalles: db.detallesDePedido(ped.id),
    pagos: db.pagosDePedido(ped.id),
    metodosAbono,
    sinCuenta: !req.cliente,
    rutaPedido: firmado,
    urlPedido: `${resolvePublicOrigin(req)}${firmado}`,
    urlPago: `/pedido/${ped.id}/pago?${qsFirmado}`,
    urlDevolucion: `/pedido/${ped.id}/devolucion?${qsFirmado}`,
    urlComprobante: h.signPath(`/pedido/${ped.id}/comprobante`),
  });
});

publicRouter.get('/pedido/:id/comprobante', (req, res) => {
  const id = Number(req.params.id);
  const ped = db.pedidos.find((p) => !p.deletedAt && p.id === id);
  if (!ped || !autorizarPedidoAcceso(req, id)) {
    res.status(403).render('error', { codigo: 403, mensaje: 'Enlace inválido o vencido.' });
    return;
  }
  const cli = db.clienteDelDocumento(ped);
  res.render('cotizaciones/documento', {
    tipo: 'pedido',
    pedido: ped,
    cliente: cli,
    detalles: db.detallesDePedido(ped.id),
    pagos: db.pagosDePedido(ped.id),
    volverUrl: req.cliente ? `/mi-cuenta/pedidos/${ped.id}` : h.signPath(`/pedido/${ped.id}`),
  });
});

/** Se comprueba el permiso antes de leer el archivo adjunto. */
export function exigirAccesoPedido(req: Request, res: Response, next: NextFunction): void {
  if (!autorizarPedidoAcceso(req, Number(req.params.id))) {
    res.status(403).render('error', { codigo: 403, mensaje: 'No autorizado.' });
    return;
  }
  next();
}

export function handlePedidoPago(req: Request, res: Response): void {
  const id = Number(req.params.id);
  const ped = db.pedidos.find((p) => !p.deletedAt && p.id === id);
  if (!ped || !autorizarPedidoAcceso(req, id)) {
    res.status(403).render('error', { codigo: 403, mensaje: 'No autorizado.' });
    return;
  }
  const backUrl = req.cliente ? `/mi-cuenta/pedidos/${ped.id}` : h.signPath(`/pedido/${ped.id}`);
  const cli = db.clientes.find((c) => c.id === ped.id_cliente);
  const actor = req.usuario || `Cliente: ${cli?.nombre || '#' + ped.id_cliente}`;
  try {
    const errorArchivo = req.errorArchivo || (req.file && errorDeArchivo(req.file.buffer, 'comprobante'));
    if (errorArchivo) throw new Error(errorArchivo);
    const pago = db.reportarPago(ped, {
      metodo: String(req.body?.metodo || ''),
      referencia: String(req.body?.referencia || '').trim(),
      fecha_pago: req.body?.fecha_pago ? new Date(`${String(req.body.fecha_pago)}T12:00:00`) : new Date(),
      monto: Number(String(req.body?.monto || 0).replace(',', '.')),
    });
    if (req.file) pago.comprobante = guardarArchivo(req.file.buffer, 'comprobante');
    db.registrarCambio(actor, 'Reporte de pago', 'Pago', `${ped.codigo} · Pago #${pago.id} (${pago.moneda} ${pago.monto}) · Ref. ${pago.referencia}`);
    flashRedirect(req, res, backUrl, { exito: 'Pago reportado. Lo verificamos pronto y te avisamos.' });
  } catch (err) {
    const { metodo = '', referencia = '', fecha_pago = '', monto = '' } = (req.body ?? {}) as Record<string, string>;
    flashRedirect(req, res, backUrl, { error: (err as Error).message, old: { metodo, referencia, fecha_pago, monto } });
  }
}

export function handlePedidoDevolucion(req: Request, res: Response): void {
  const id = Number(req.params.id);
  const ped = db.pedidos.find((p) => !p.deletedAt && p.id === id);
  if (!ped || !autorizarPedidoAcceso(req, id)) {
    res.status(403).render('error', { codigo: 403, mensaje: 'No autorizado.' });
    return;
  }
  const backUrl = req.cliente ? `/mi-cuenta/pedidos/${ped.id}` : h.signPath(`/pedido/${ped.id}`);
  const motivo = String(req.body?.motivo || '').trim();
  if (motivo.length < 5) {
    flashRedirect(req, res, backUrl, { error: 'Indica un motivo de al menos 5 caracteres.' });
    return;
  }
  const cli = db.clientes.find((c) => c.id === ped.id_cliente);
  const actor = req.usuario || `Cliente: ${cli?.nombre || '#' + ped.id_cliente}`;
  const abonado = db.abonadoUsd(ped);
  if (ped.estado === 'pendiente' && abonado === 0 && ped.estado_pago !== 'por_verificar') {
    db.anularPedido(ped, null, `Cancelado por el cliente: ${motivo}`);
    db.registrarCambio(actor, 'Cancelación', 'Pedido', `${ped.codigo}: ${motivo}`);
    flashRedirect(req, res, backUrl, { exito: `Pedido ${ped.codigo} cancelado.` });
  } else {
    ped.devolucion_motivo = motivo;
    ped.devolucion_solicitada_en = new Date();
    db.registrarCambio(actor, 'Solicitud devolución', 'Pedido', `${ped.codigo}: ${motivo}`);
    flashRedirect(req, res, backUrl, { exito: 'Solicitud registrada. Te contactaremos pronto.' });
  }
}

publicRouter.post('/pedido/:id/pago', exigirAccesoPedido, leerArchivo('comprobante'), handlePedidoPago);
publicRouter.post('/pedido/:id/devolucion', handlePedidoDevolucion);
