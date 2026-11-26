import { Router } from 'express';
import * as XLSX from 'xlsx';
import { db } from '../store/db.ts';
import * as h from '../services/helpers.ts';
import { metricasTablero, generarReporteInventario, generarReporteVentas } from '../services/tablero.ts';
import {
  flashRedirect,
  parseClienteForm,
  parseIdentificacionOpcional,
  requireRole,
  resolveOrCreateCliente,
} from '../middleware/context.ts';

export const gestionRouter = Router();

const staffGuard = requireRole('vendedor', 'administrativo', 'directivo');
const adminGuard = requireRole('administrativo', 'directivo');

gestionRouter.use(staffGuard);

// Tablero
gestionRouter.get('/tablero', (_req, res) => {
  res.render('gestion/tablero', { metricas: metricasTablero() });
});

gestionRouter.get('/tablero/datos', (_req, res) => {
  res.json(metricasTablero());
});

// Cotizaciones
gestionRouter.get('/cotizaciones', (req, res) => {
  const estado = String(req.query.estado || 'pendiente');
  const q = String(req.query.q || '').trim().toLowerCase();

  const conteos = {
    pendiente: db.cotizaciones.filter((c) => c.estado === 'pendiente').length,
    convertida: db.cotizaciones.filter((c) => c.estado === 'convertida').length,
    rechazada: db.cotizaciones.filter((c) => c.estado === 'rechazada').length,
    todas: db.cotizaciones.length,
  };

  const cotizaciones = db.cotizaciones
    .filter((c) => estado === 'todas' || c.estado === estado)
    .filter((c) => {
      if (!q) return true;
      const cli = db.clientes.find((x) => x.id === c.id_cliente);
      return c.codigo.toLowerCase().includes(q) || (cli?.nombre.toLowerCase().includes(q) ?? false);
    })
    .sort((a, b) => b.fecha.getTime() - a.fecha.getTime());

  res.render('gestion/cotizaciones/index', { cotizaciones, estado, q, conteos });
});

gestionRouter.get('/cotizaciones/:id', (req, res) => {
  const cot = db.cotizaciones.find((c) => c.id === Number(req.params.id));
  if (!cot) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Cotización no encontrada.' });
    return;
  }
  const cliente = db.clientes.find((c) => c.id === cot.id_cliente)!;
  res.render('gestion/cotizaciones/show', {
    cotizacion: cot,
    cliente,
    detalles: db.detallesDeCotizacion(cot.id),
  });
});

gestionRouter.post('/cotizaciones/:id/convertir', (req, res) => {
  const cot = db.cotizaciones.find((c) => c.id === Number(req.params.id));
  if (!cot) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Cotización no encontrada.' });
    return;
  }
  try {
    const ped = db.crearPedidoDesdeCotizacion(cot, req.usuario!);
    db.registrarCambio(req.usuario!, 'Conversión', 'Cotización', `${cot.codigo} → ${ped.codigo}`);
    flashRedirect(req, res, `/gestion/pedidos/${ped.id}`, { exito: `Cotización ${cot.codigo} convertida al pedido ${ped.codigo}.` });
  } catch (err) {
    flashRedirect(req, res, `/gestion/cotizaciones/${cot.id}`, { error: (err as Error).message });
  }
});

gestionRouter.post('/cotizaciones/:id/rechazar', (req, res) => {
  const cot = db.cotizaciones.find((c) => c.id === Number(req.params.id));
  if (!cot) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Cotización no encontrada.' });
    return;
  }
  cot.estado = 'rechazada';
  cot.motivo_rechazo = String(req.body.motivo || '').trim() || null;
  cot.id_usuario = req.usuario!.id;
  db.registrarCambio(req.usuario!, 'Rechazo', 'Cotización', cot.codigo);
  flashRedirect(req, res, '/gestion/cotizaciones', { exito: `Cotización ${cot.codigo} marcada como rechazada.` });
});

// Pedidos
gestionRouter.get('/pedidos', (req, res) => {
  const estado = String(req.query.estado || 'pendiente');
  const q = String(req.query.q || '').trim().toLowerCase();

  const activos = db.pedidos.filter((p) => !p.deletedAt);
  const conteos = {
    pendiente: activos.filter((p) => p.estado === 'pendiente').length,
    confirmado: activos.filter((p) => p.estado === 'confirmado').length,
    devolucion: activos.filter((p) => p.devolucion_solicitada_en && p.estado !== 'anulado').length,
    anulado: activos.filter((p) => p.estado === 'anulado').length,
    todos: activos.length,
  };

  const pedidos = activos
    .filter((p) => {
      if (estado === 'todos') return true;
      if (estado === 'devolucion') return Boolean(p.devolucion_solicitada_en && p.estado !== 'anulado');
      return p.estado === estado;
    })
    .filter((p) => {
      if (!q) return true;
      const cli = db.clientes.find((c) => c.id === p.id_cliente);
      return p.codigo.toLowerCase().includes(q) || (cli?.nombre.toLowerCase().includes(q) ?? false);
    })
    .sort((a, b) => b.fecha.getTime() - a.fecha.getTime());

  res.render('gestion/pedidos/index', { pedidos, estado, q, conteos });
});

gestionRouter.get('/pedidos/nuevo', (_req, res) => {
  res.render('gestion/pedidos/create', {
    clientes: db.clientes,
    productos: db.productosActivos(),
  });
});

gestionRouter.post('/pedidos', (req, res) => {
  const cli = db.clientes.find((c) => c.id === Number(req.body.id_cliente));
  if (!cli) {
    flashRedirect(req, res, '/gestion/pedidos/nuevo', { error: 'Selecciona un cliente válido.' });
    return;
  }

  const rawItems = Array.isArray(req.body.items) ? req.body.items : Object.values(req.body.items || {});
  const items = (rawItems as { id_producto?: string; cantidad?: string }[])
    .map((x) => ({ id_producto: Number(x.id_producto), cantidad: Math.max(1, Math.floor(Number(x.cantidad || 0))) }))
    .filter((x) => x.id_producto > 0 && x.cantidad > 0);

  if (items.length === 0) {
    flashRedirect(req, res, '/gestion/pedidos/nuevo', { error: 'Agrega al menos un producto.' });
    return;
  }

  try {
    const moneda = req.body.moneda_pago === 'VES' ? 'VES' : 'USD';
    const aCredito = Boolean(req.body.a_credito);
    const ped = db.crearPedidoDirecto(cli, items, req.usuario!, moneda, aCredito);
    db.registrarCambio(req.usuario!, 'Creación', 'Pedido', `${ped.codigo} para ${cli.nombre}`);
    flashRedirect(req, res, `/gestion/pedidos/${ped.id}`, { exito: `Pedido ${ped.codigo} creado.` });
  } catch (err) {
    flashRedirect(req, res, '/gestion/pedidos/nuevo', { error: (err as Error).message });
  }
});

gestionRouter.get('/pedidos/:id', (req, res) => {
  const ped = db.pedidos.find((p) => !p.deletedAt && p.id === Number(req.params.id));
  if (!ped) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Pedido no encontrado.' });
    return;
  }
  const cliente = db.clientes.find((c) => c.id === ped.id_cliente)!;
  res.render('gestion/pedidos/show', {
    pedido: ped,
    cliente,
    detalles: db.detallesDePedido(ped.id),
    pagos: db.pagosDePedido(ped.id),
  });
});

gestionRouter.post('/pedidos/:id/confirmar', (req, res) => {
  const ped = db.pedidos.find((p) => !p.deletedAt && p.id === Number(req.params.id));
  if (!ped) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Pedido no encontrado.' });
    return;
  }
  try {
    db.confirmarVenta(ped, req.usuario!);
    db.registrarCambio(req.usuario!, 'Confirmación', 'Pedido', ped.codigo);
    flashRedirect(req, res, `/gestion/pedidos/${ped.id}`, { exito: `Venta ${ped.codigo} confirmada e inventario descontado.` });
  } catch (err) {
    flashRedirect(req, res, `/gestion/pedidos/${ped.id}`, { error: (err as Error).message });
  }
});

gestionRouter.post('/pedidos/:id/anular', (req, res) => {
  const ped = db.pedidos.find((p) => !p.deletedAt && p.id === Number(req.params.id));
  if (!ped) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Pedido no encontrado.' });
    return;
  }
  try {
    db.anularPedido(ped, req.usuario!, String(req.body.motivo || '').trim() || 'Anulado por el personal');
    db.registrarCambio(req.usuario!, 'Anulación', 'Pedido', ped.codigo);
    flashRedirect(req, res, `/gestion/pedidos/${ped.id}`, { exito: `Pedido ${ped.codigo} anulado.` });
  } catch (err) {
    flashRedirect(req, res, `/gestion/pedidos/${ped.id}`, { error: (err as Error).message });
  }
});

gestionRouter.post('/pedidos/:id/entregar', (req, res) => {
  const ped = db.pedidos.find((p) => !p.deletedAt && p.id === Number(req.params.id));
  if (!ped) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Pedido no encontrado.' });
    return;
  }
  const idParsed = parseIdentificacionOpcional(
    req.body.recibido_por_identificacion_tipo,
    req.body.recibido_por_identificacion_num,
    req.body.recibido_por_identificacion
  );
  if (idParsed.error) {
    flashRedirect(req, res, `/gestion/pedidos/${ped.id}`, { error: idParsed.error });
    return;
  }
  ped.entregado_en = new Date();
  ped.entregado_por = req.usuario!.id;
  ped.recibido_por = String(req.body.recibido_por || '').trim() || 'Cliente';
  ped.recibido_por_identificacion = idParsed.valor;
  db.registrarCambio(req.usuario!, 'Entrega', 'Pedido', `${ped.codigo} recibido por ${ped.recibido_por}`);
  flashRedirect(req, res, `/gestion/pedidos/${ped.id}`, { exito: `Entrega registrada para ${ped.codigo}.` });
});

gestionRouter.get('/pedidos/:id/comprobante', (req, res) => {
  const ped = db.pedidos.find((p) => !p.deletedAt && p.id === Number(req.params.id));
  if (!ped) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Pedido no encontrado.' });
    return;
  }
  const cliente = db.clientes.find((c) => c.id === ped.id_cliente)!;
  res.render('cotizaciones/documento', {
    tipo: 'pedido',
    pedido: ped,
    cliente,
    detalles: db.detallesDePedido(ped.id),
    pagos: db.pagosDePedido(ped.id),
    volverUrl: `/gestion/pedidos/${ped.id}`,
  });
});

// Clientes
gestionRouter.get('/clientes', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const clientes = db.clientes.filter((c) => !q || c.nombre.toLowerCase().includes(q) || c.identificacion.toLowerCase().includes(q));
  res.render('gestion/clientes/index', { clientes, q });
});

gestionRouter.get('/clientes/nuevo', (_req, res) => {
  res.render('gestion/clientes/form', { cliente: null });
});

gestionRouter.post('/clientes', (req, res) => {
  const parsed = parseClienteForm(req.body, false);
  if (parsed.errors || !parsed.datos) {
    flashRedirect(req, res, '/gestion/clientes/nuevo', { old: req.body, errors: parsed.errors });
    return;
  }
  const cli = resolveOrCreateCliente(parsed.datos);
  db.registrarCambio(req.usuario!, 'Registro', 'Cliente', `${cli.identificacion} ${cli.nombre}`);
  flashRedirect(req, res, `/gestion/clientes/${cli.id}`, { exito: `Cliente ${cli.nombre} guardado.` });
});

gestionRouter.get('/clientes/:id', (req, res) => {
  const cli = db.clientes.find((c) => c.id === Number(req.params.id));
  if (!cli) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Cliente no encontrado.' });
    return;
  }
  const pedidos = db.pedidos.filter((p) => !p.deletedAt && p.id_cliente === cli.id).sort((a, b) => b.fecha.getTime() - a.fecha.getTime());
  res.render('gestion/clientes/show', { cliente: cli, pedidos });
});

gestionRouter.get('/clientes/:id/editar', (req, res) => {
  const cli = db.clientes.find((c) => c.id === Number(req.params.id));
  if (!cli) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Cliente no encontrado.' });
    return;
  }
  res.render('gestion/clientes/form', { cliente: cli });
});

gestionRouter.put('/clientes/:id', (req, res) => {
  const cli = db.clientes.find((c) => c.id === Number(req.params.id));
  if (!cli) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Cliente no encontrado.' });
    return;
  }
  const parsed = parseClienteForm(req.body, false);
  if (parsed.errors || !parsed.datos) {
    flashRedirect(req, res, `/gestion/clientes/${cli.id}/editar`, { old: req.body, errors: parsed.errors });
    return;
  }
  cli.identificacion = parsed.datos.identificacion;
  cli.nombre = parsed.datos.nombre;
  cli.telefono = parsed.datos.telefono;
  cli.correo = parsed.datos.correo || null;
  cli.direccion = parsed.datos.direccion;
  db.registrarCambio(req.usuario!, 'Edición', 'Cliente', `${cli.identificacion} ${cli.nombre}`);
  flashRedirect(req, res, `/gestion/clientes/${cli.id}`, { exito: 'Cliente actualizado.' });
});

// Verificaciones de cuentas
gestionRouter.get('/verificaciones', (_req, res) => {
  const solicitudes = db.clientes.filter((c) => c.id_usuario_solicitante !== null);
  res.render('gestion/verificaciones/index', { solicitudes });
});

gestionRouter.post('/verificaciones/:id/aprobar', (req, res) => {
  const cli = db.clientes.find((c) => c.id === Number(req.params.id));
  if (cli && cli.id_usuario_solicitante) {
    cli.id_usuario = cli.id_usuario_solicitante;
    cli.id_usuario_solicitante = null;
    cli.solicitud_vinculacion_en = null;
    db.registrarCambio(req.usuario!, 'Verificación', 'Cliente', `Aprobó vínculo para ${cli.nombre}`);
  }
  flashRedirect(req, res, '/gestion/verificaciones', { exito: 'Cuenta verificada y vinculada.' });
});

gestionRouter.post('/verificaciones/:id/rechazar', (req, res) => {
  const cli = db.clientes.find((c) => c.id === Number(req.params.id));
  if (cli) {
    cli.id_usuario_solicitante = null;
    cli.solicitud_vinculacion_en = null;
    db.registrarCambio(req.usuario!, 'Rechazo', 'Verificación', `Rechazó vínculo para ${cli.nombre}`);
  }
  flashRedirect(req, res, '/gestion/verificaciones', { exito: 'Solicitud rechazada.' });
});

// Inventario
gestionRouter.get('/inventario', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const soloBajo = req.query.bajo_stock === '1';
  const umbral = db.umbralStockBajo();

  const todosProductos = db.productos.filter((p) => !p.deletedAt);
  const productos = todosProductos
    .filter((p) => !q || p.codigo_fabrica.toLowerCase().includes(q) || p.nombre.toLowerCase().includes(q))
    .filter((p) => !soloBajo || p.stock <= umbral)
    .sort((a, b) => a.stock - b.stock || a.nombre.localeCompare(b.nombre));

  const movimientos = [...db.movimientos].sort((a, b) => b.fecha.getTime() - a.fecha.getTime());
  res.render('gestion/inventario/index', { productos, todosProductos, movimientos, q, soloBajo });
});

gestionRouter.post('/inventario/movimientos', adminGuard, (req, res) => {
  const prod = db.productos.find((p) => p.id === Number(req.body.id_producto) && !p.deletedAt);
  if (!prod) {
    flashRedirect(req, res, '/gestion/inventario', { error: 'Producto no encontrado.' });
    return;
  }
  const tipo = ['entrada', 'salida', 'ajuste'].includes(String(req.body.tipo))
    ? (String(req.body.tipo) as 'entrada' | 'salida' | 'ajuste')
    : 'entrada';
  const rawCant = String(req.body.cantidad || '').trim();
  if (!/^\d+$/.test(rawCant)) {
    flashRedirect(req, res, '/gestion/inventario', { error: 'La cantidad debe ser un número entero válido.' });
    return;
  }
  const cantidad = Math.floor(Number(rawCant));
  if ((tipo === 'entrada' || tipo === 'salida') && cantidad < 1) {
    flashRedirect(req, res, '/gestion/inventario', { error: 'La cantidad para entrada o salida debe ser mayor que cero.' });
    return;
  }
  const motivo = String(req.body.motivo || '').trim() || 'Ajuste manual';

  try {
    db.registrarMovimiento(prod, tipo, cantidad, motivo, req.usuario!);
    db.registrarCambio(req.usuario!, 'Inventario', prod.codigo_fabrica, `${tipo} (${cantidad}): ${motivo}`);
    flashRedirect(req, res, '/gestion/inventario', { exito: `Movimiento registrado en ${prod.codigo_fabrica}.` });
  } catch (err) {
    flashRedirect(req, res, '/gestion/inventario', { error: (err as Error).message });
  }
});

// Pagos (Admin + Directivo)
gestionRouter.get('/pagos', adminGuard, (req, res) => {
  const estado = String(req.query.estado || 'por_verificar');
  const conteos = {
    por_verificar: db.pagos.filter((p) => p.estado === 'por_verificar').length,
    verificado: db.pagos.filter((p) => p.estado === 'verificado').length,
    rechazado: db.pagos.filter((p) => p.estado === 'rechazado').length,
    todos: db.pagos.length,
  };
  const pagos = db.pagos
    .filter((p) => estado === 'todos' || p.estado === estado)
    .sort((a, b) => b.fecha_pago.getTime() - a.fecha_pago.getTime());
  res.render('gestion/pagos/index', { pagos, estado, conteos });
});

gestionRouter.post('/pagos/:id/verificar', adminGuard, (req, res) => {
  const pago = db.pagos.find((p) => p.id === Number(req.params.id));
  if (!pago) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Pago no encontrado.' });
    return;
  }
  try {
    db.verificarPago(pago, req.usuario!);
    db.registrarCambio(req.usuario!, 'Verificación', 'Pago', `Pago #${pago.id} verificado`);
    flashRedirect(req, res, req.get('Referer') || '/gestion/pagos', { exito: 'Pago verificado correctamente.' });
  } catch (err) {
    flashRedirect(req, res, req.get('Referer') || '/gestion/pagos', { error: (err as Error).message });
  }
});

gestionRouter.post('/pagos/:id/rechazar', adminGuard, (req, res) => {
  const pago = db.pagos.find((p) => p.id === Number(req.params.id));
  if (!pago) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Pago no encontrado.' });
    return;
  }
  try {
    const motivo = String(req.body.motivo || '').trim() || 'Referencia no encontrada';
    db.rechazarPago(pago, req.usuario!, motivo);
    db.registrarCambio(req.usuario!, 'Rechazo', 'Pago', `Pago #${pago.id}: ${motivo}`);
    flashRedirect(req, res, req.get('Referer') || '/gestion/pagos', { exito: 'Pago marcado como rechazado.' });
  } catch (err) {
    flashRedirect(req, res, req.get('Referer') || '/gestion/pagos', { error: (err as Error).message });
  }
});

gestionRouter.post('/pedidos/:id/pagos', adminGuard, (req, res) => {
  const ped = db.pedidos.find((p) => !p.deletedAt && p.id === Number(req.params.id));
  if (!ped) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Pedido no encontrado.' });
    return;
  }
  try {
    db.registrarPagoEnTienda(
      ped,
      {
        metodo: String(req.body.metodo || 'efectivo'),
        monto: Number(req.body.monto || 0),
        referencia: String(req.body.referencia || '').trim() || null,
      },
      req.usuario!
    );
    db.registrarCambio(req.usuario!, 'Cobro', 'Pedido', `${ped.codigo}`);
    flashRedirect(req, res, `/gestion/pedidos/${ped.id}`, { exito: `Pago registrado en ${ped.codigo}.` });
  } catch (err) {
    flashRedirect(req, res, `/gestion/pedidos/${ped.id}`, { error: (err as Error).message });
  }
});

// Créditos
gestionRouter.get('/creditos', adminGuard, (req, res) => {
  const estado = String(req.query.estado || 'todos');
  const hoy = new Date();
  const pedidosCredito = db.pedidos
    .filter((p) => !p.deletedAt && p.a_credito && p.estado === 'confirmado' && p.estado_pago !== 'pagado')
    .filter((p) => estado !== 'por_recordar' || (p.credito_vence_en && p.credito_vence_en < hoy));

  res.render('gestion/creditos/index', {
    estado,
    pedidosCredito,
    clientes: db.clientes,
  });
});

gestionRouter.put('/clientes/:id/credito', adminGuard, (req, res) => {
  const cli = db.clientes.find((c) => c.id === Number(req.params.id));
  if (!cli) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Cliente no encontrado.' });
    return;
  }
  const rawLim = String(req.body.limite_credito || '').trim();
  const limite = rawLim ? Number(rawLim) : null;
  if (limite !== null && (Number.isNaN(limite) || limite < 0)) {
    flashRedirect(req, res, '/gestion/creditos', { error: 'El límite de crédito debe ser un monto válido.' });
    return;
  }
  const plazo = Math.floor(Number(req.body.plazo_credito_dias || 30));
  if (Number.isNaN(plazo) || plazo < 1 || plazo > 180) {
    flashRedirect(req, res, '/gestion/creditos', { error: 'El plazo de crédito debe estar entre 1 y 180 días.' });
    return;
  }
  cli.credito_habilitado = Boolean(req.body.credito_habilitado);
  cli.limite_credito = limite;
  cli.plazo_credito_dias = plazo;
  db.registrarCambio(req.usuario!, 'Crédito', cli.nombre, `Habilitado: ${cli.credito_habilitado}`);
  flashRedirect(req, res, '/gestion/creditos', { exito: `Crédito actualizado para ${cli.nombre}.` });
});

// Reportes
function buildFiltrosReporte(query: Record<string, unknown>) {
  const hoy = new Date();
  const inicioMes = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
  return {
    tipo: query.tipo === 'inventario' ? ('inventario' as const) : ('ventas' as const),
    desde: String(query.desde || h.formatDateInput(inicioMes)),
    hasta: String(query.hasta || h.formatDateInput(hoy)),
    id_producto: query.id_producto ? Number(query.id_producto) : null,
    id_vendedor: query.id_vendedor ? Number(query.id_vendedor) : null,
    id_categoria: query.id_categoria ? Number(query.id_categoria) : null,
  };
}

gestionRouter.get('/reportes', adminGuard, (req, res) => {
  const filtros = buildFiltrosReporte(req.query);
  const datos = filtros.tipo === 'inventario' ? generarReporteInventario(filtros) : generarReporteVentas(filtros);
  const regCount = datos.tipo === 'ventas' ? datos.filas.length : datos.existencias.length;
  db.registrarReporte(req.usuario!, filtros.tipo, 'pantalla', filtros, regCount);
  db.registrarCambio(
    req.usuario!,
    'Consulta',
    'Reporte',
    `${filtros.tipo} (${filtros.desde} a ${filtros.hasta}, ${regCount} filas)`
  );

  res.render('gestion/reportes/index', {
    filtros,
    datos,
    productos: db.productos.filter((p) => !p.deletedAt),
  });
});

gestionRouter.get('/reportes/exportar', adminGuard, (req, res) => {
  const filtros = buildFiltrosReporte(req.query);
  const wb = XLSX.utils.book_new();

  if (filtros.tipo === 'ventas') {
    const datos = generarReporteVentas(filtros);
    db.registrarReporte(req.usuario!, 'ventas', 'excel', filtros, datos.filas.length);
    db.registrarCambio(req.usuario!, 'Exportación', 'Reporte', `Excel de ventas (${filtros.desde} a ${filtros.hasta})`);
    const rows = datos.filas.map((f) => ({
      Fecha: h.formatFechaHora(f.fecha_confirmacion),
      Pedido: f.pedido,
      Cliente: f.cliente,
      Vendedor: f.vendedor,
      Codigo: f.codigo_fabrica,
      Producto: f.producto,
      Cantidad: f.cantidad,
      'Precio USD': f.precio_unitario,
      'Subtotal USD': f.subtotal,
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, 'Ventas');
  } else {
    const datos = generarReporteInventario(filtros);
    db.registrarReporte(req.usuario!, 'inventario', 'excel', filtros, datos.existencias.length);
    db.registrarCambio(req.usuario!, 'Exportación', 'Reporte', `Excel de inventario (${filtros.desde} a ${filtros.hasta})`);
    const ws1 = XLSX.utils.json_to_sheet(
      datos.existencias.map((p) => ({
        Codigo: p.codigo_fabrica,
        Producto: p.nombre,
        Marca: p.marca,
        Stock: p.stock,
        'Precio USD': p.precio,
        'Valorizacion USD': Math.round(p.stock * p.precio * 100) / 100,
      }))
    );
    XLSX.utils.book_append_sheet(wb, ws1, 'Existencias');
  }

  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  res.setHeader('Content-Disposition', `attachment; filename="reporte-${filtros.tipo}-${filtros.hasta}.xlsx"`);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(buf);
});
