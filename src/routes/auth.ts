import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { db } from '../store/db.ts';
import { guardarAhora } from '../store/persistencia.ts';
import * as h from '../services/helpers.ts';
import { agregarHojaTabla, crearLibroExcel, enviarExcel } from '../services/excel.ts';
import { flashRedirect, iniciarSesion, leerArchivo, parseClienteForm, parseTelefonoOpcional, requireAuth, requireRole, resolvePublicOrigin } from '../middleware/context.ts';
import { esClavePublica, LimitadorIntentos } from '../services/acceso.ts';
import { exigirAccesoPedido, handlePedidoDevolucion, handlePedidoPago } from './public.ts';
import type { Usuario } from '../types.ts';

export const authRouter = Router();

const MENSAJE_BLOQUEO = 'Demasiados intentos fallidos. Espera 15 minutos antes de intentar de nuevo.';
const intentosIngreso = new LimitadorIntentos('ingreso', () => db.intentos);
const intentosRecuperacion = new LimitadorIntentos('codigo', () => db.intentos);

function normalizarIdentificacion(input: string): string {
  const s = input.trim().toUpperCase().replace(/\s+/g, '');
  const m = s.match(/^([VEJGP])[- ]?(\d{6,10})$/);
  if (m) return `${m[1]}-${m[2]}`;
  return s;
}

function buscarUsuarioPorIdentificador(entrada: string): Usuario | undefined {
  const limpio = entrada.trim();
  if (!limpio) return undefined;
  if (limpio.toLowerCase() === 'admin') {
    return db.usuarios.find((u) => u.rol === 'admin' || u.correo.toLowerCase() === 'admin@gmail.com');
  }
  if (limpio.includes('@')) {
    return db.usuarios.find((u) => u.correo.toLowerCase() === limpio.toLowerCase());
  }
  const idNorm = normalizarIdentificacion(limpio);
  const soloDigitos = /^\d{6,10}$/.test(limpio) ? limpio : null;
  const porCedula = db.usuarios.find((u) => {
    if (!u.cedula) return false;
    const norm = normalizarIdentificacion(u.cedula);
    if (norm === idNorm) return true;
    return soloDigitos ? norm.endsWith(`-${soloDigitos}`) : false;
  });
  if (porCedula) return porCedula;
  const cli = db.clientes.find((c) => {
    const norm = c.identificacion.toUpperCase();
    if (norm === idNorm) return true;
    return soloDigitos ? norm.endsWith(`-${soloDigitos}`) : false;
  });
  if (cli?.id_usuario) {
    return db.usuarios.find((u) => u.id === cli.id_usuario);
  }
  if (cli?.id_usuario_solicitante) {
    return db.usuarios.find((u) => u.id === cli.id_usuario_solicitante);
  }
  return undefined;
}

authRouter.get('/ingresar', (req, res) => {
  if (req.usuario) {
    res.redirect(db.esPersonal(req.usuario) ? '/gestion/tablero' : '/mi-cuenta/pedidos');
    return;
  }
  res.render('auth/login', { intended: req.session?.intended || '' });
});

authRouter.post('/ingresar', async (req, res) => {
  const entrada = String(req.body.usuario || '').trim();
  const pass = String(req.body.contrasena || '');
  const usuario = buscarUsuarioPorIdentificador(entrada);

  const cuenta = usuario ? `#${usuario.id}` : entrada.toLowerCase().slice(0, 100);
  const ip = req.ip || 'local';
  if (intentosIngreso.bloqueado(cuenta, ip)) {
    flashRedirect(req, res, '/ingresar', { old: { usuario: entrada }, errors: { usuario: MENSAJE_BLOQUEO } });
    return;
  }

  if (!usuario || !bcrypt.compareSync(pass, usuario.contrasenaHash)) {
    intentosIngreso.fallo(cuenta, ip);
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

  if (esClavePublica(pass)) {
    db.registrarCambio(usuario, 'Intento bloqueado', 'Acceso', `Clave de demostración: ${usuario.correo}`);
    flashRedirect(req, res, '/ingresar', {
      old: { usuario: entrada },
      errors: { usuario: 'Esa clave de demostración está desactivada. Pide a Dirección que te asigne una nueva.' },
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
  intentosIngreso.exito(cuenta, ip);
  await iniciarSesion(req, usuario.id);
  db.registrarCambio(usuario, 'Inicio de sesión', 'Acceso', `${usuario.correo} (${db.nombreRol(usuario.rol)})`);
  await guardarAhora();

  const destinoPorDefecto = db.esPersonal(usuario) ? '/gestion/tablero' : '/mi-cuenta/pedidos';
  let destino = destinoPorDefecto;
  if (
    intended &&
    intended.startsWith('/') &&
    !intended.startsWith('//') &&
    !intended.includes('/ingresar') &&
    !/\/(datos|sugerencias|stock)(\?|$)/i.test(intended)
  ) {
    const soloDir = ['/admin/configuracion', '/admin/usuarios', '/admin/registro-de-cambios', '/admin/respaldos'].some(
      (p) => intended.startsWith(p)
    );
    const esAreaGestion = intended.startsWith('/gestion') || intended.startsWith('/admin');
    if (esAreaGestion && !db.esPersonal(usuario)) {
      destino = destinoPorDefecto;
    } else if (soloDir && !db.esDirectivo(usuario)) {
      destino = destinoPorDefecto;
    } else {
      destino = intended;
    }
  }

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

authRouter.post('/registro', async (req, res) => {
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
  const ahora = new Date();
  if (existente && !existente.id_usuario) {
    existente.id_usuario_solicitante = nuevoUsuario.id;
    existente.solicitud_vinculacion_en = ahora;
    existente.updatedAt = ahora;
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
      notas: [],
      createdAt: ahora,
      updatedAt: ahora,
    });
  }

  await iniciarSesion(req, nuevoUsuario.id);
  db.registrarCambio(nuevoUsuario, 'Registro', 'Cuenta', `${d.identificacion} · ${d.nombre}${existente ? ' (solicitud de vínculo)' : ''}`);
  flashRedirect(req, res, '/mi-cuenta/pedidos', {
    exito: '¡Cuenta creada! Bienvenido al portal de Rialto 7.',
  });
});

authRouter.get('/recuperar-contrasena', (_req, res) => {
  res.render('auth/recuperar');
});

authRouter.post('/recuperar-contrasena', async (req, res) => {
  const dato = String(req.body.usuario || req.body.correo || '').trim() || 'sin dato';
  db.registrarCambio(`Visitante (${dato})`, 'Recuperación', 'Acceso', `Solicitud de recuperación para ${dato}`);
  await guardarAhora();
  flashRedirect(req, res, '/ingresar', {
    exito: 'Solicitud registrada. Si eres personal de la empresa, el Directivo puede habilitar tu acceso y asignarte una nueva contraseña desde Administración → Usuarios. Si eres cliente, te contactaremos por tus canales registrados.',
  });
});

authRouter.post('/recuperar-contrasena/codigo', async (req, res) => {
  const entrada = String(req.body.usuario || '').trim();
  const codigoRaw = String(req.body.codigo || '');
  const codigoNorm = codigoRaw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const nueva = String(req.body.nueva_contrasena || '');
  const confirmacion = String(req.body.nueva_contrasena_confirmacion || '');

  const usr = buscarUsuarioPorIdentificador(entrada);
  const cuenta = usr ? `#${usr.id}` : entrada.toLowerCase().slice(0, 100);
  const ip = req.ip || 'local';
  if (intentosRecuperacion.bloqueado(cuenta, ip)) {
    flashRedirect(req, res, '/recuperar-contrasena', {
      error: MENSAJE_BLOQUEO,
      old: { usuario: entrada, modo: 'codigo' },
      errors: { codigo: MENSAJE_BLOQUEO },
    });
    return;
  }

  const errors: Record<string, string> = {};
  if (!entrada) errors.usuario = 'Ingresa tu cédula, RIF o correo.';
  if (codigoNorm.length < 6) errors.codigo = 'Ingresa un código de respaldo válido (ej. ABCD-1234).';
  if (nueva.length < 8) errors.nueva_contrasena = 'La nueva contraseña debe tener al menos 8 caracteres.';
  if (nueva !== confirmacion) errors.nueva_contrasena_confirmacion = 'Las contraseñas nuevas no coinciden.';

  if (Object.keys(errors).length > 0) {
    flashRedirect(req, res, '/recuperar-contrasena', {
      old: { usuario: entrada, modo: 'codigo' },
      errors,
    });
    return;
  }

  const hashes = usr?.codigosRespaldoHashes || [];
  const idx =
    usr && usr.estado === 'activo'
      ? hashes.findIndex((hash) => bcrypt.compareSync(codigoNorm, hash))
      : -1;

  if (!usr || usr.estado !== 'activo' || idx === -1) {
    intentosRecuperacion.fallo(cuenta, ip);
    db.registrarCambio(
      usr ?? `Visitante (${entrada || 'sin usuario'})`,
      'Código inválido',
      'Acceso',
      `Intento de recuperación fallido para «${entrada}»`
    );
    flashRedirect(req, res, '/recuperar-contrasena', {
      old: { usuario: entrada, modo: 'codigo' },
      errors: { codigo: 'Usuario o código de respaldo inválido.' },
    });
    return;
  }

  intentosRecuperacion.exito(cuenta, ip);
  hashes.splice(idx, 1);
  usr.codigosRespaldoHashes = hashes;
  usr.contrasenaHash = bcrypt.hashSync(nueva, 8);
  db.registrarCambio(
    usr,
    'Recuperación con código',
    'Acceso',
    `${usr.correo} (${hashes.length} códigos restantes)`
  );
  await guardarAhora();
  flashRedirect(req, res, '/ingresar', {
    old: { usuario: usr.correo },
    exito:
      hashes.length > 0
        ? `¡Acceso recuperado! Tu contraseña se actualizó con tu código de respaldo (te quedan ${hashes.length}).`
        : '¡Acceso recuperado! Tu contraseña se actualizó y tu código de respaldo fue consumido. Genera uno nuevo en «Cambiar contraseña».',
  });
});

// Cada persona cambia aquí solo sus datos de contacto; el resto de la ficha lo maneja Dirección
authRouter.get('/mi-perfil', requireAuth, (req, res) => {
  res.render('auth/mi-perfil', { ficha: req.usuario!, clienteFicha: req.cliente });
});

authRouter.put('/mi-perfil', requireAuth, (req, res) => {
  const usr = req.usuario!;
  const esCliente = usr.rol === 'cliente';
  const correo = String(req.body.correo || '').trim().toLowerCase();
  const telefono = parseTelefonoOpcional(req.body.telefono);
  const direccion = String(req.body.direccion || '').trim().slice(0, 255);
  const actual = String(req.body.contrasena_actual || '');
  const cambiaCorreo = correo !== usr.correo.toLowerCase();

  const errors: Record<string, string> = {};
  if (telefono.error) errors.telefono = telefono.error;
  else if (esCliente && !telefono.valor) errors.telefono = 'Escribe tu teléfono para poder avisarte de tus pedidos.';
  if (esCliente && direccion.length < 5) errors.direccion = 'Escribe la dirección completa.';
  if (cambiaCorreo) {
    const cuenta = `#${usr.id}`;
    const ip = req.ip || 'local';
    if (!h.esCorreoValido(correo)) errors.correo = 'Usa un correo de Gmail o Hotmail.';
    else if (intentosIngreso.bloqueado(cuenta, ip)) errors.contrasena_actual = MENSAJE_BLOQUEO;
    else if (!actual || !bcrypt.compareSync(actual, usr.contrasenaHash)) {
      if (actual) intentosIngreso.fallo(cuenta, ip);
      errors.contrasena_actual = 'Para cambiar el correo, escribe tu contraseña actual.';
    } else if (db.usuarios.some((u) => u.id !== usr.id && u.correo.toLowerCase() === correo)) {
      errors.correo = 'Otra cuenta ya usa ese correo.';
    }
  }
  if (Object.keys(errors).length > 0) {
    flashRedirect(req, res, '/mi-perfil', {
      old: { correo, telefono: String(req.body.telefono || ''), direccion },
      errors,
    });
    return;
  }

  usr.correo = cambiaCorreo ? correo : usr.correo;
  usr.telefono = telefono.valor || null;
  usr.direccion = direccion || null;
  if (req.cliente) {
    req.cliente.telefono = telefono.valor;
    req.cliente.direccion = direccion;
    if (cambiaCorreo) req.cliente.correo = correo;
    req.cliente.updatedAt = new Date();
  }
  db.registrarCambio(usr, 'Perfil propio', 'Usuario', `${usr.nombre} actualizó sus datos de contacto`);
  flashRedirect(req, res, '/mi-perfil', { exito: 'Tus datos quedaron guardados.' });
});

authRouter.get('/cambiar-contrasena', requireAuth, (req, res) => {
  const codigosNuevos = req.session?.codigosRespaldoGenerados || null;
  if (req.session?.codigosRespaldoGenerados) {
    delete req.session.codigosRespaldoGenerados;
  }
  const codigosDisponibles = (req.usuario!.codigosRespaldoHashes || []).length;
  res.render('auth/cambiar-contrasena', {
    destinoVolver: db.esPersonal(req.usuario) ? '/gestion/tablero' : '/mi-cuenta/pedidos',
    codigosDisponibles,
    codigosNuevos,
  });
});

authRouter.post('/cambiar-contrasena/codigos', requireAuth, async (req, res) => {
  const usr = req.usuario!;
  const { planos, hashes } = h.generarCodigosRespaldo(1);
  usr.codigosRespaldoHashes = hashes;
  if (req.session) {
    req.session.codigosRespaldoGenerados = planos;
  }
  db.registrarCambio(usr, 'Código de respaldo', 'Acceso', `${usr.correo} (1 código generado)`);
  await guardarAhora();
  flashRedirect(req, res, '/cambiar-contrasena', {
    exito: 'Generamos tu código único de respaldo. Guárdalo o imprímelo ahora.',
  });
});

authRouter.post('/cambiar-contrasena', requireAuth, async (req, res) => {
  const actual = String(req.body.contrasena_actual || '');
  const nueva = String(req.body.nueva_contrasena || '');
  const confirmacion = String(req.body.nueva_contrasena_confirmacion || '');
  const usr = req.usuario!;

  const errors: Record<string, string> = {};
  if (!actual || !bcrypt.compareSync(actual, usr.contrasenaHash)) {
    errors.contrasena_actual = 'La contraseña actual no es correcta.';
  }
  if (nueva.length < 8) {
    errors.nueva_contrasena = 'La nueva contraseña debe tener al menos 8 caracteres.';
  } else if (nueva === actual) {
    errors.nueva_contrasena = 'La nueva contraseña debe ser distinta a la actual.';
  }
  if (nueva !== confirmacion) {
    errors.nueva_contrasena_confirmacion = 'Las contraseñas nuevas no coinciden.';
  }

  if (Object.keys(errors).length > 0) {
    flashRedirect(req, res, '/cambiar-contrasena', { errors });
    return;
  }

  usr.contrasenaHash = bcrypt.hashSync(nueva, 8);
  db.registrarCambio(usr, 'Cambio de clave', 'Acceso', usr.correo);
  await guardarAhora();
  const destino = db.esPersonal(usr) ? '/gestion/tablero' : '/mi-cuenta/pedidos';
  flashRedirect(req, res, destino, { exito: 'Tu contraseña se actualizó correctamente.' });
});

authRouter.post('/salir', requireAuth, (req, res) => {
  const usr = req.usuario!;
  db.registrarCambio(usr, 'Cierre de sesión', 'Acceso', usr.correo);
  delete req.session.userId;
  delete req.session.intended;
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

authRouter.post('/mi-cuenta/pedidos/:id/pago', requireRole('cliente'), exigirAccesoPedido, leerArchivo('comprobante'), handlePedidoPago);

authRouter.post('/mi-cuenta/pedidos/:id/devolucion', requireRole('cliente'), handlePedidoDevolucion);
