import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { db } from '../store/db.ts';
import * as h from '../services/helpers.ts';
import { agregarHojaTabla, crearLibroExcel, enviarExcel } from '../services/excel.ts';
import { flashRedirect, parseClienteForm, requireAuth, requireRole, resolvePublicOrigin, uploadArchivo } from '../middleware/context.ts';
import { handlePedidoDevolucion, handlePedidoPago } from './public.ts';
import type { Usuario } from '../types.ts';

export const authRouter = Router();

function normalizarIdentificacion(input: string): string {
  const s = input.trim().toUpperCase().replace(/\s+/g, '');
  const m = s.match(/^([VEJGP])[- ]?(\d{6,10})$/);
  if (m) return `${m[1]}-${m[2]}`;
  return s;
}

authRouter.get('/ingresar', (req, res) => {
  if (req.usuario) {
    res.redirect(db.esPersonal(req.usuario) ? '/gestion/tablero' : '/mi-cuenta/pedidos');
    return;
  }
  res.render('auth/login', { intended: req.session?.intended || '' });
});

authRouter.post('/ingresar', (req, res) => {
  const entrada = String(req.body.usuario || '').trim();
  const pass = String(req.body.contrasena || '');

  let usuario: Usuario | undefined;
  if (entrada.includes('@')) {
    usuario = db.usuarios.find((u) => u.correo.toLowerCase() === entrada.toLowerCase());
  } else {
    const idNorm = normalizarIdentificacion(entrada);
    const cli = db.clientes.find((c) => c.identificacion.toUpperCase() === idNorm);
    if (cli?.id_usuario) {
      usuario = db.usuarios.find((u) => u.id === cli.id_usuario);
    } else if (cli?.id_usuario_solicitante) {
      usuario = db.usuarios.find((u) => u.id === cli.id_usuario_solicitante);
    }
  }

  if (!usuario || !bcrypt.compareSync(pass, usuario.contrasenaHash)) {
    db.registrarCambio(
      usuario ?? `Visitante (${entrada || 'sin usuario'})`,
      'Intento fallido',
      'Acceso',
      `Credenciales incorrectas para «${entrada || 'sin usuario'}»`
    );
    flashRedirect(req, res, '/ingresar', {
      old: { usuario: entrada },
      errors: { usuario: 'Credenciales incorrectas. Verifica tu usuario y contraseña.' },
    });
    return;
  }

  if (usuario.estado !== 'activo') {
    db.registrarCambio(usuario, 'Intento bloqueado', 'Acceso', `Cuenta desactivada: ${usuario.correo}`);
    flashRedirect(req, res, '/ingresar', {
      old: { usuario: entrada },
      errors: { usuario: 'Esta cuenta está desactivada.' },
    });
    return;
  }

  const intended = req.session.intended;
  delete req.session.intended;
  req.session.userId = usuario.id;
  db.registrarCambio(usuario, 'Inicio de sesión', 'Acceso', `${usuario.correo} (${db.nombreRol(usuario.rol)})`);

  const destino =
    intended && !intended.includes('/ingresar')
      ? intended
      : db.esPersonal(usuario)
        ? '/gestion/tablero'
        : '/mi-cuenta/pedidos';

  req.session.save(() => {
    res.redirect(destino);
  });
});

authRouter.get('/registro', (req, res) => {
  if (req.usuario) {
    res.redirect('/mi-cuenta/pedidos');
    return;
  }
  res.render('auth/registro');
});

authRouter.post('/registro', (req, res) => {
  const parsed = parseClienteForm(req.body, true);
  const pass = String(req.body.contrasena || '');
  const passConf = String(req.body.contrasena_confirmacion || '');

  const errors = { ...(parsed.errors || {}) };
  if (pass.length < 8) errors.contrasena = 'La contraseña debe tener al menos 8 caracteres.';
  else if (pass !== passConf) errors.contrasena = 'Las contraseñas no coinciden.';

  const correo = parsed.datos?.correo || '';
  if (correo && db.usuarios.some((u) => u.correo.toLowerCase() === correo.toLowerCase())) {
    errors.correo = 'Ya existe una cuenta registrada con ese correo.';
  }

  if (Object.keys(errors).length > 0 || !parsed.datos) {
    flashRedirect(req, res, '/registro', {
      old: req.body,
      errors,
    });
    return;
  }

  const d = parsed.datos;
  const newUserId = Math.max(0, ...db.usuarios.map((u) => u.id)) + 1;
  const nuevoUsuario: Usuario = {
    id: newUserId,
    nombre: d.nombre,
    correo: d.correo!,
    contrasenaHash: bcrypt.hashSync(pass, 8),
    rol: 'cliente',
    estado: 'activo',
    createdAt: new Date(),
  };
  db.usuarios.push(nuevoUsuario);

  const existente = db.clientes.find((c) => c.identificacion.toUpperCase() === d.identificacion);
  if (existente && !existente.id_usuario) {
    existente.id_usuario_solicitante = nuevoUsuario.id;
    existente.solicitud_vinculacion_en = new Date();
  } else if (!existente) {
    const newCliId = Math.max(0, ...db.clientes.map((c) => c.id)) + 1;
    db.clientes.push({
      id: newCliId,
      id_usuario: nuevoUsuario.id,
      id_usuario_solicitante: null,
      solicitud_vinculacion_en: null,
      identificacion: d.identificacion,
      nombre: d.nombre,
      telefono: d.telefono,
      correo: d.correo || null,
      direccion: d.direccion,
      credito_habilitado: false,
      limite_credito: null,
      plazo_credito_dias: 30,
    });
  }

  req.session.userId = nuevoUsuario.id;
  db.registrarCambio(nuevoUsuario, 'Registro', 'Cuenta', `${d.identificacion} · ${d.nombre}${existente ? ' (solicitud de vínculo)' : ''}`);
  flashRedirect(req, res, '/mi-cuenta/pedidos', {
    exito: '¡Cuenta creada! Bienvenido al portal de Rialto 7.',
  });
});

authRouter.get('/recuperar-contrasena', (_req, res) => {
  res.render('auth/recuperar');
});

authRouter.post('/recuperar-contrasena', (req, res) => {
  const dato = String(req.body.usuario || req.body.correo || '').trim() || 'sin dato';
  db.registrarCambio(`Visitante (${dato})`, 'Recuperación', 'Acceso', `Solicitud de recuperación para ${dato}`);
  flashRedirect(req, res, '/ingresar', {
    exito: 'Si existe una cuenta asociada, te contactaremos por tu correo o teléfono registrado para restablecer el acceso.',
  });
});

authRouter.post('/salir', requireAuth, (req, res) => {
  const usr = req.usuario!;
  db.registrarCambio(usr, 'Cierre de sesión', 'Acceso', usr.correo);
  delete req.session.userId;
  flashRedirect(req, res, '/', { exito: 'Cerraste sesión correctamente.' });
});

authRouter.get('/panel', (req, res) => {
  if (!req.usuario) {
    if (req.session) {
      req.session.intended = '/gestion/tablero';
      req.session.save(() => res.redirect('/ingresar'));
      return;
    }
    res.redirect('/ingresar');
    return;
  }
  res.redirect(req.usuario.rol === 'cliente' ? '/mi-cuenta/pedidos' : '/gestion/tablero');
});

authRouter.get('/gestion', (_req, res) => res.redirect('/gestion/tablero'));
authRouter.get('/admin', (_req, res) => res.redirect('/gestion/tablero'));

// Área del cliente
authRouter.get('/mi-cuenta/cotizaciones', requireRole('cliente'), (req, res) => {
  const cli = req.cliente;
  const pendienteVerificacion = !cli && db.clientes.some((c) => c.id_usuario_solicitante === req.usuario!.id);
  const cotizaciones = cli
    ? db.cotizaciones.filter((c) => c.id_cliente === cli.id).sort((a, b) => b.fecha.getTime() - a.fecha.getTime())
    : [];
  res.render('cuenta/cotizaciones', { cotizaciones, pendienteVerificacion });
});

authRouter.post('/mi-cuenta/cotizaciones/:id/repetir', requireRole('cliente'), (req, res) => {
  const cot = db.cotizaciones.find((c) => c.id === Number(req.params.id));
  if (!cot || !req.cliente || cot.id_cliente !== req.cliente.id) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Cotización no encontrada.' });
    return;
  }
  req.session.cart = req.session.cart || {};
  for (const d of db.detallesDeCotizacion(cot.id)) {
    const prod = d.producto;
    if (!prod.deletedAt && prod.activo && db.disponibleDeProducto(prod) > 0) {
      const disp = db.disponibleDeProducto(prod);
      req.session.cart[String(prod.id)] = Math.min(disp, (req.session.cart[String(prod.id)] || 0) + d.cantidad);
    }
  }
  req.session.moneda = cot.moneda_pago;
  db.registrarCambio(req.usuario!, 'Repetición', 'Cotización', `${cot.codigo} cargada al carrito`);
  flashRedirect(req, res, '/carrito', { exito: `Cargamos los productos disponibles de ${cot.codigo} en tu cotización.` });
});

authRouter.get('/mi-cuenta/pedidos', requireRole('cliente'), (req, res) => {
  const cli = req.cliente;
  const pendienteVerificacion = !cli && db.clientes.some((c) => c.id_usuario_solicitante === req.usuario!.id);
  const pedidos = cli
    ? db.pedidos.filter((p) => !p.deletedAt && p.id_cliente === cli.id).sort((a, b) => b.fecha.getTime() - a.fecha.getTime())
    : [];
  const deudaCredito = cli ? db.deudaCreditoUsd(cli.id) : 0;
  res.render('cuenta/pedidos', { pedidos, deudaCredito, pendienteVerificacion });
});

authRouter.get('/mi-cuenta/pedidos/exportar', requireRole('cliente'), async (req, res) => {
  const cli = req.cliente;
  const pedidos = cli
    ? db.pedidos.filter((p) => !p.deletedAt && p.id_cliente === cli.id).sort((a, b) => b.fecha.getTime() - a.fecha.getTime())
    : [];
  const wb = crearLibroExcel();
  agregarHojaTabla(
    wb,
    {
      nombre: 'Mis compras',
      titulo: 'Historial de Compras y Pedidos',
      subtitulo: `Cliente: ${cli?.nombre || req.usuario!.nombre} (${cli?.identificacion || '—'})`,
      columnas: [
        { header: 'Código', formato: 'texto' },
        { header: 'Fecha', formato: 'fecha' },
        { header: 'Entrega', formato: 'texto' },
        { header: 'Moneda', formato: 'texto' },
        { header: 'Subtotal USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Impuesto USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Total USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Total Bs.', formato: 'bs', totalsRowFunction: 'sum' },
        { header: 'Abonado USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Saldo USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Estado', formato: 'texto' },
        { header: 'Estado pago', formato: 'texto' },
      ],
      filas: pedidos.map((ped) => [
        ped.codigo,
        ped.fecha,
        ped.entrega === 'envio' ? 'Envío' : 'Retiro en tienda',
        ped.moneda_pago,
        ped.subtotal,
        ped.impuesto,
        ped.total,
        ped.total_bs,
        db.abonadoUsd(ped),
        db.saldoUsd(ped),
        ped.estado.toUpperCase(),
        ped.estado_pago.replace('_', ' ').toUpperCase(),
      ]),
      mostrarTotales: true,
      tablaNombre: 'Tabla_Mis_Compras',
    },
    1
  );
  await enviarExcel(res, `mis-compras-${h.formatDateInput(new Date())}.xlsx`, wb);
});

authRouter.get('/mi-cuenta/pedidos/pdf', requireRole('cliente'), (req, res) => {
  const cli = req.cliente;
  const pedidos = cli
    ? db.pedidos.filter((p) => !p.deletedAt && p.id_cliente === cli.id).sort((a, b) => b.fecha.getTime() - a.fecha.getTime())
    : [];
  const totalUsd = Math.round(pedidos.reduce((s, p) => s + p.total, 0) * 100) / 100;
  const saldoUsd = Math.round(pedidos.reduce((s, p) => s + db.saldoUsd(p), 0) * 100) / 100;
  res.render('gestion/documento-tabla', {
    titulo: 'Historial de Mis Compras',
    categoriaDoc: 'Portal del Cliente · Mis Compras',
    volverUrl: '/mi-cuenta/pedidos',
    excelUrl: '/mi-cuenta/pedidos/exportar',
    autoImprimir: req.query.auto === '1',
    generadoEn: new Date(),
    filtrosLista: [
      ['Cliente', cli?.nombre || req.usuario!.nombre],
      ['Identificación', cli?.identificacion || '—'],
      ['Pedidos', String(pedidos.length)],
    ],
    kpis: [
      { etiqueta: 'Compras realizadas', valor: String(pedidos.length) },
      { etiqueta: 'Total USD', valor: h.formatUsd(totalUsd), destacado: true },
      { etiqueta: 'Saldo pendiente', valor: h.formatUsd(saldoUsd) },
    ],
    secciones: [
      {
        titulo: `Detalle de compras (${pedidos.length})`,
        columnas: [
          { titulo: 'Código', negrita: true },
          { titulo: 'Fecha' },
          { titulo: 'Entrega' },
          { titulo: 'Estado' },
          { titulo: 'Pago' },
          { titulo: 'Total USD', derecha: true, negrita: true },
          { titulo: 'Saldo USD', derecha: true },
        ],
        filas: pedidos.map((p) => [
          p.codigo,
          h.formatFechaHora(p.fecha),
          p.entrega === 'envio' ? 'Envío' : 'Retiro en tienda',
          p.estado.toUpperCase(),
          p.estado_pago.replace('_', ' ').toUpperCase(),
          h.formatUsd(p.total),
          h.formatUsd(db.saldoUsd(p)),
        ]),
        totales: pedidos.length > 0 ? ['TOTAL', '', '', '', '', h.formatUsd(totalUsd), h.formatUsd(saldoUsd)] : [],
      },
    ],
  });
});

authRouter.get('/mi-cuenta/estado-de-cuenta', requireRole('cliente'), (req, res) => {
  if (!req.cliente) {
    res.redirect('/mi-cuenta/pedidos');
    return;
  }
  const pedidosCredito = db.pedidos
    .filter((p) => !p.deletedAt && p.id_cliente === req.cliente!.id && p.a_credito && p.estado !== 'anulado')
    .sort((a, b) => b.fecha.getTime() - a.fecha.getTime());
  res.render('cuenta/estado-cuenta', {
    cliente: req.cliente,
    pedidosCredito,
    deudaTotal: db.deudaCreditoUsd(req.cliente.id),
  });
});

authRouter.get('/mi-cuenta/pedidos/:id', requireRole('cliente'), (req, res) => {
  const ped = db.pedidos.find((p) => !p.deletedAt && p.id === Number(req.params.id));
  if (!ped || !req.cliente || ped.id_cliente !== req.cliente.id) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Pedido no encontrado.' });
    return;
  }
  const metodosDisp = db.metodosDisponibles();
  const metodosAbono = Object.fromEntries(Object.entries(metodosDisp).filter(([, m]) => m.en_linea));
  res.render('cuenta/pedido', {
    pedido: ped,
    cliente: req.cliente,
    detalles: db.detallesDePedido(ped.id),
    pagos: db.pagosDePedido(ped.id),
    metodosAbono,
    sinCuenta: false,
    rutaPedido: `/mi-cuenta/pedidos/${ped.id}`,
    urlPedido: `${resolvePublicOrigin(req)}/mi-cuenta/pedidos/${ped.id}`,
    urlPago: `/mi-cuenta/pedidos/${ped.id}/pago`,
    urlDevolucion: `/mi-cuenta/pedidos/${ped.id}/devolucion`,
    urlComprobante: `/mi-cuenta/pedidos/${ped.id}/comprobante`,
  });
});

authRouter.get('/mi-cuenta/pedidos/:id/comprobante', requireRole('cliente'), (req, res) => {
  const ped = db.pedidos.find((p) => !p.deletedAt && p.id === Number(req.params.id));
  if (!ped || !req.cliente || ped.id_cliente !== req.cliente.id) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Pedido no encontrado.' });
    return;
  }
  res.render('cotizaciones/documento', {
    tipo: 'pedido',
    pedido: ped,
    cliente: req.cliente,
    detalles: db.detallesDePedido(ped.id),
    pagos: db.pagosDePedido(ped.id),
    volverUrl: `/mi-cuenta/pedidos/${ped.id}`,
  });
});

authRouter.post('/mi-cuenta/pedidos/:id/pago', requireRole('cliente'), uploadArchivo.single('comprobante'), handlePedidoPago);

authRouter.post('/mi-cuenta/pedidos/:id/devolucion', requireRole('cliente'), handlePedidoDevolucion);
