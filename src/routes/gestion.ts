import { Router } from 'express';
import { db } from '../store/db.ts';
import * as h from '../services/helpers.ts';
import {
  metricasTablero,
  generarReporteInventario,
  generarReporteVentas,
  generarReporteCompras,
} from '../services/tablero.ts';
import { agregarHojaTabla, crearLibroExcel, enviarExcel } from '../services/excel.ts';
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

function filtrarCotizacionesLista(query: Record<string, unknown>) {
  const estado = String(query.estado || 'todas');
  const q = String(query.q || '').trim().toLowerCase();
  const cotizaciones = db.cotizaciones
    .filter((c) => estado === 'todas' || c.estado === estado)
    .filter((c) => {
      if (!q) return true;
      const cli = db.clientes.find((x) => x.id === c.id_cliente);
      return c.codigo.toLowerCase().includes(q) || (cli?.nombre.toLowerCase().includes(q) ?? false);
    })
    .sort((a, b) => b.fecha.getTime() - a.fecha.getTime());
  return { estado, q, cotizaciones };
}

gestionRouter.get('/cotizaciones/exportar', async (req, res) => {
  const { estado, q, cotizaciones } = filtrarCotizacionesLista(req.query);
  const wb = crearLibroExcel();
  agregarHojaTabla(
    wb,
    {
      nombre: 'Cotizaciones',
      titulo: 'Listado de Cotizaciones',
      subtitulo: `Generado el ${h.formatFechaHora(new Date())} por ${req.usuario!.nombre}`,
      filtros: [
        ['Estado', estado],
        ['Búsqueda', q || 'Todas'],
      ],
      columnas: [
        { header: 'Código', formato: 'texto' },
        { header: 'Fecha', formato: 'fecha' },
        { header: 'Cliente', formato: 'texto' },
        { header: 'Identificación', formato: 'texto' },
        { header: 'Teléfono', formato: 'texto' },
        { header: 'Moneda', formato: 'texto' },
        { header: 'Subtotal USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Impuesto USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Total USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Total Bs.', formato: 'bs', totalsRowFunction: 'sum' },
        { header: 'Estado', formato: 'texto' },
      ],
      filas: cotizaciones.map((cot) => {
        const cli = db.clientes.find((c) => c.id === cot.id_cliente);
        return [
          cot.codigo,
          cot.fecha,
          cli?.nombre ?? '—',
          cli?.identificacion ?? '—',
          cli?.telefono ?? '—',
          cot.moneda_pago,
          cot.subtotal,
          cot.impuesto,
          cot.total,
          cot.total_bs,
          cot.estado.toUpperCase(),
        ];
      }),
      mostrarTotales: true,
      tablaNombre: 'Tabla_Cotizaciones',
    },
    1
  );
  db.registrarCambio(req.usuario!, 'Exportación', 'Cotizaciones', `Excel (${cotizaciones.length} registros)`);
  await enviarExcel(res, `cotizaciones-${h.formatDateInput(new Date())}.xlsx`, wb);
});

gestionRouter.get('/cotizaciones/pdf', (req, res) => {
  const { estado, q, cotizaciones } = filtrarCotizacionesLista(req.query);
  const totalUsd = Math.round(cotizaciones.reduce((s, c) => s + c.total, 0) * 100) / 100;
  const totalBs = Math.round(cotizaciones.reduce((s, c) => s + c.total_bs, 0) * 100) / 100;
  const qs = new URLSearchParams({ estado, ...(q ? { q } : {}) }).toString();
  db.registrarCambio(req.usuario!, 'Exportación', 'Cotizaciones', `PDF (${cotizaciones.length} registros)`);
  res.render('gestion/documento-tabla', {
    titulo: 'Listado de Cotizaciones',
    categoriaDoc: 'Gestión comercial · Cotizaciones',
    volverUrl: `/gestion/cotizaciones?${qs}`,
    excelUrl: `/gestion/cotizaciones/exportar?${qs}`,
    autoImprimir: req.query.auto === '1',
    generadoEn: new Date(),
    filtrosLista: [
      ['Estado', estado],
      ['Búsqueda', q || 'Todas'],
      ['Cantidad', String(cotizaciones.length)],
    ],
    kpis: [
      { etiqueta: 'Cotizaciones', valor: String(cotizaciones.length) },
      { etiqueta: 'Total USD', valor: h.formatUsd(totalUsd), destacado: true },
      { etiqueta: 'Total Bs.', valor: h.formatBs(totalBs) },
    ],
    secciones: [
      {
        titulo: `Detalle de cotizaciones (${cotizaciones.length})`,
        columnas: [
          { titulo: 'Código', negrita: true },
          { titulo: 'Fecha' },
          { titulo: 'Cliente' },
          { titulo: 'Identificación' },
          { titulo: 'Estado' },
          { titulo: 'Total USD', derecha: true, negrita: true },
          { titulo: 'Total Bs.', derecha: true },
        ],
        filas: cotizaciones.map((c) => {
          const cli = db.clientes.find((x) => x.id === c.id_cliente);
          return [
            c.codigo,
            h.formatFechaHora(c.fecha),
            cli?.nombre ?? '—',
            cli?.identificacion ?? '—',
            c.estado.toUpperCase(),
            h.formatUsd(c.total),
            h.formatBs(c.total_bs),
          ];
        }),
        totales:
          cotizaciones.length > 0
            ? ['TOTAL', '', '', '', '', h.formatUsd(totalUsd), h.formatBs(totalBs)]
            : [],
      },
    ],
  });
});

gestionRouter.get('/cotizaciones/:id/excel', async (req, res) => {
  const cot = db.cotizaciones.find((c) => c.id === Number(req.params.id));
  if (!cot) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Cotización no encontrada.' });
    return;
  }
  const cliente = db.clientes.find((c) => c.id === cot.id_cliente)!;
  const dets = db.detallesDeCotizacion(cot.id);
  const wb = crearLibroExcel();
  agregarHojaTabla(
    wb,
    {
      nombre: cot.codigo,
      titulo: `Cotización ${cot.codigo}`,
      subtitulo: `Cliente: ${cliente.nombre} (${cliente.identificacion}) · Fecha: ${h.formatFechaHora(cot.fecha)}`,
      filtros: [
        ['Moneda', `${cot.moneda_pago} (${cot.tipo_impuesto} ${cot.porcentaje_impuesto}%)`],
        ['Tasa BCV', `${cot.tasa_cambio.toFixed(2)} Bs/USD`],
        ['Estado', cot.estado.toUpperCase()],
      ],
      columnas: [
        { header: 'Código', formato: 'texto' },
        { header: 'Producto', formato: 'texto' },
        { header: 'Cantidad', formato: 'entero', totalsRowFunction: 'sum' },
        { header: 'Precio Unit. USD', formato: 'usd' },
        { header: 'Subtotal USD', formato: 'usd', totalsRowFunction: 'sum' },
      ],
      filas: dets.map((d) => [d.producto.codigo_fabrica, d.producto.nombre, d.cantidad, d.precio_unitario, d.subtotal]),
      mostrarTotales: true,
      tablaNombre: `Tabla_${cot.codigo}`,
    },
    1
  );
  await enviarExcel(res, `${cot.codigo}.xlsx`, wb);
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

function filtrarPedidosLista(query: Record<string, unknown>) {
  const estado = String(query.estado || 'todos');
  const q = String(query.q || '').trim().toLowerCase();
  const activos = db.pedidos.filter((p) => !p.deletedAt);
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
  return { estado, q, pedidos };
}

gestionRouter.get('/pedidos/exportar', async (req, res) => {
  const { estado, q, pedidos } = filtrarPedidosLista(req.query);
  const wb = crearLibroExcel();
  agregarHojaTabla(
    wb,
    {
      nombre: 'Ventas y pedidos',
      titulo: 'Listado de Ventas y Pedidos',
      subtitulo: `Generado el ${h.formatFechaHora(new Date())} por ${req.usuario!.nombre}`,
      filtros: [
        ['Filtro estado', estado],
        ['Búsqueda', q || 'Todos'],
      ],
      columnas: [
        { header: 'Código', formato: 'texto' },
        { header: 'Fecha', formato: 'fecha' },
        { header: 'Cliente', formato: 'texto' },
        { header: 'Identificación', formato: 'texto' },
        { header: 'Origen', formato: 'texto' },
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
      filas: pedidos.map((ped) => {
        const cli = db.clientes.find((c) => c.id === ped.id_cliente);
        return [
          ped.codigo,
          ped.fecha,
          cli?.nombre ?? '—',
          cli?.identificacion ?? '—',
          ped.origen,
          ped.entrega === 'envio' ? 'Envío' : 'Retiro',
          ped.moneda_pago,
          ped.subtotal,
          ped.impuesto,
          ped.total,
          ped.total_bs,
          db.abonadoUsd(ped),
          db.saldoUsd(ped),
          ped.estado.toUpperCase(),
          ped.estado_pago.replace('_', ' ').toUpperCase(),
        ];
      }),
      mostrarTotales: true,
      tablaNombre: 'Tabla_Pedidos_Ventas',
    },
    1
  );

  const lineasFilas: Array<Array<string | number | Date>> = [];
  for (const ped of pedidos) {
    const cli = db.clientes.find((c) => c.id === ped.id_cliente);
    for (const d of db.detallesDePedido(ped.id)) {
      lineasFilas.push([
        ped.codigo,
        ped.fecha,
        cli?.nombre ?? '—',
        d.producto.codigo_fabrica,
        d.producto.nombre,
        d.cantidad,
        d.precio_unitario,
        d.subtotal,
      ]);
    }
  }
  agregarHojaTabla(
    wb,
    {
      nombre: 'Detalle por pieza',
      titulo: 'Detalle de Productos por Venta / Pedido',
      columnas: [
        { header: 'Pedido', formato: 'texto' },
        { header: 'Fecha', formato: 'fecha' },
        { header: 'Cliente', formato: 'texto' },
        { header: 'Código', formato: 'texto' },
        { header: 'Producto', formato: 'texto' },
        { header: 'Cantidad', formato: 'entero', totalsRowFunction: 'sum' },
        { header: 'P. Unit. USD', formato: 'usd' },
        { header: 'Subtotal USD', formato: 'usd', totalsRowFunction: 'sum' },
      ],
      filas: lineasFilas,
      mostrarTotales: true,
      tablaNombre: 'Tabla_Pedidos_Detalle',
    },
    2
  );

  db.registrarCambio(req.usuario!, 'Exportación', 'Pedidos', `Excel (${pedidos.length} pedidos)`);
  await enviarExcel(res, `ventas-pedidos-${h.formatDateInput(new Date())}.xlsx`, wb);
});

gestionRouter.get('/pedidos/pdf', (req, res) => {
  const { estado, q, pedidos } = filtrarPedidosLista(req.query);
  const totalUsd = Math.round(pedidos.reduce((s, p) => s + p.total, 0) * 100) / 100;
  const totalAbonado = Math.round(pedidos.reduce((s, p) => s + db.abonadoUsd(p), 0) * 100) / 100;
  const totalSaldo = Math.round(pedidos.reduce((s, p) => s + db.saldoUsd(p), 0) * 100) / 100;
  const qs = new URLSearchParams({ estado, ...(q ? { q } : {}) }).toString();
  db.registrarCambio(req.usuario!, 'Exportación', 'Pedidos', `PDF (${pedidos.length} pedidos)`);
  res.render('gestion/documento-tabla', {
    titulo: 'Listado de Ventas y Pedidos',
    categoriaDoc: 'Gestión comercial · Ventas y Pedidos',
    volverUrl: `/gestion/pedidos?${qs}`,
    excelUrl: `/gestion/pedidos/exportar?${qs}`,
    autoImprimir: req.query.auto === '1',
    generadoEn: new Date(),
    filtrosLista: [
      ['Estado', estado],
      ['Búsqueda', q || 'Todos'],
      ['Registros', String(pedidos.length)],
    ],
    kpis: [
      { etiqueta: 'Pedidos', valor: String(pedidos.length) },
      { etiqueta: 'Total facturado', valor: h.formatUsd(totalUsd), destacado: true },
      { etiqueta: 'Total abonado', valor: h.formatUsd(totalAbonado) },
      { etiqueta: 'Saldo pendiente', valor: h.formatUsd(totalSaldo) },
    ],
    secciones: [
      {
        titulo: `Ventas y pedidos (${pedidos.length})`,
        columnas: [
          { titulo: 'Código', negrita: true },
          { titulo: 'Fecha' },
          { titulo: 'Cliente' },
          { titulo: 'Origen' },
          { titulo: 'Estado' },
          { titulo: 'Pago' },
          { titulo: 'Total USD', derecha: true, negrita: true },
          { titulo: 'Saldo USD', derecha: true },
        ],
        filas: pedidos.map((p) => {
          const cli = db.clientes.find((c) => c.id === p.id_cliente);
          return [
            p.codigo,
            h.formatFechaHora(p.fecha),
            cli?.nombre ?? '—',
            p.origen,
            p.estado.toUpperCase(),
            p.estado_pago.replace('_', ' ').toUpperCase(),
            h.formatUsd(p.total),
            h.formatUsd(db.saldoUsd(p)),
          ];
        }),
        totales:
          pedidos.length > 0
            ? ['TOTAL', '', '', '', '', '', h.formatUsd(totalUsd), h.formatUsd(totalSaldo)]
            : [],
      },
    ],
  });
});

gestionRouter.get('/pedidos/nuevo', (req, res) => {
  const clienteSeleccionado = Number(req.query.cliente_id || 0) || null;
  res.render('gestion/pedidos/create', {
    clientes: [...db.clientes].sort((a, b) => b.id - a.id),
    productos: db.productosActivos(),
    clienteSeleccionado,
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

gestionRouter.get('/pedidos/:id/excel', async (req, res) => {
  const ped = db.pedidos.find((p) => !p.deletedAt && p.id === Number(req.params.id));
  if (!ped) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Pedido no encontrado.' });
    return;
  }
  const cliente = db.clientes.find((c) => c.id === ped.id_cliente)!;
  const dets = db.detallesDePedido(ped.id);
  const pagos = db.pagosDePedido(ped.id);
  const wb = crearLibroExcel();
  agregarHojaTabla(
    wb,
    {
      nombre: 'Productos',
      titulo: `Venta / Pedido ${ped.codigo}`,
      subtitulo: `Cliente: ${cliente.nombre} (${cliente.identificacion}) · Fecha: ${h.formatFechaHora(ped.fecha)}`,
      filtros: [
        ['Estado', `${ped.estado.toUpperCase()} · Pago: ${ped.estado_pago.replace('_', ' ').toUpperCase()}`],
        ['Moneda / Impuesto', `${ped.moneda_pago} (${ped.tipo_impuesto} ${ped.porcentaje_impuesto}% = USD ${ped.impuesto.toFixed(2)})`],
        ['Total Facturado', `USD ${ped.total.toFixed(2)} / Bs. ${ped.total_bs.toFixed(2)} · Abonado: USD ${db.abonadoUsd(ped).toFixed(2)}`],
      ],
      columnas: [
        { header: 'Código', formato: 'texto' },
        { header: 'Producto', formato: 'texto' },
        { header: 'Cantidad', formato: 'entero', totalsRowFunction: 'sum' },
        { header: 'Precio Unit. USD', formato: 'usd' },
        { header: 'Subtotal USD', formato: 'usd', totalsRowFunction: 'sum' },
      ],
      filas: dets.map((d) => [d.producto.codigo_fabrica, d.producto.nombre, d.cantidad, d.precio_unitario, d.subtotal]),
      mostrarTotales: true,
      tablaNombre: `Tabla_${ped.codigo}_Prod`,
    },
    1
  );
  agregarHojaTabla(
    wb,
    {
      nombre: 'Pagos',
      titulo: `Pagos del Pedido ${ped.codigo}`,
      columnas: [
        { header: 'Fecha', formato: 'fecha' },
        { header: 'Método', formato: 'texto' },
        { header: 'Referencia', formato: 'texto' },
        { header: 'Moneda', formato: 'texto' },
        { header: 'Monto original', formato: 'entero' },
        { header: 'Equiv. USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Estado', formato: 'texto' },
      ],
      filas: pagos.map((p) => [
        p.fecha_pago,
        h.METODOS_PAGO[p.metodo]?.nombre || p.metodo,
        p.referencia ?? '—',
        p.moneda,
        p.monto,
        p.monto_usd,
        p.estado.replace('_', ' ').toUpperCase(),
      ]),
      mostrarTotales: true,
      tablaNombre: `Tabla_${ped.codigo}_Pagos`,
    },
    2
  );
  await enviarExcel(res, `${ped.codigo}.xlsx`, wb);
});

// Clientes
function safeGestionVolver(raw: unknown): string {
  const s = String(raw || '').trim();
  return s.startsWith('/gestion/') && !s.startsWith('//') ? s : '';
}

gestionRouter.get('/clientes', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const clientes = [...db.clientes]
    .sort((a, b) => b.id - a.id)
    .filter((c) => !q || c.nombre.toLowerCase().includes(q) || c.identificacion.toLowerCase().includes(q));
  res.render('gestion/clientes/index', { clientes, q });
});

gestionRouter.get('/clientes/nuevo', (req, res) => {
  const volver = safeGestionVolver(req.query.volver);
  res.render('gestion/clientes/form', { cliente: null, volver });
});

gestionRouter.post('/clientes', (req, res) => {
  const volver = safeGestionVolver(req.body.volver);
  const parsed = parseClienteForm(req.body, false);
  if (parsed.errors || !parsed.datos) {
    const dest = volver ? `/gestion/clientes/nuevo?volver=${encodeURIComponent(volver)}` : '/gestion/clientes/nuevo';
    flashRedirect(req, res, dest, { old: req.body, errors: parsed.errors });
    return;
  }
  const cli = resolveOrCreateCliente(parsed.datos);
  db.registrarCambio(req.usuario!, 'Registro', 'Cliente', `${cli.identificacion} ${cli.nombre}`);
  if (volver === '/gestion/pedidos/nuevo') {
    flashRedirect(req, res, `/gestion/pedidos/nuevo?cliente_id=${cli.id}`, {
      exito: `Cliente ${cli.nombre} guardado y seleccionado.`,
    });
    return;
  }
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

function filtrarInventarioLista(query: Record<string, unknown>) {
  const q = String(query.q || '').trim().toLowerCase();
  const soloBajo = query.bajo_stock === '1';
  const umbral = db.umbralStockBajo();
  const productos = db.productos
    .filter((p) => !p.deletedAt)
    .filter((p) => !q || p.codigo_fabrica.toLowerCase().includes(q) || p.nombre.toLowerCase().includes(q))
    .filter((p) => !soloBajo || p.stock <= umbral)
    .sort((a, b) => a.stock - b.stock || a.nombre.localeCompare(b.nombre));
  const ids = new Set(productos.map((p) => p.id));
  const movimientos = [...db.movimientos]
    .filter((m) => !q || ids.has(m.id_producto))
    .sort((a, b) => b.fecha.getTime() - a.fecha.getTime());
  return { q, soloBajo, umbral, productos, movimientos };
}

gestionRouter.get('/inventario/exportar', async (req, res) => {
  const { q, soloBajo, umbral, productos, movimientos } = filtrarInventarioLista(req.query);
  const wb = crearLibroExcel();
  agregarHojaTabla(
    wb,
    {
      nombre: 'Existencias',
      titulo: 'Inventario Actual de Productos',
      subtitulo: `Generado el ${h.formatFechaHora(new Date())} por ${req.usuario!.nombre}`,
      filtros: [
        ['Filtro bajo stock', soloBajo ? `Sí (<= ${umbral})` : 'No'],
        ['Búsqueda', q || 'Todos'],
      ],
      columnas: [
        { header: 'Código', formato: 'texto' },
        { header: 'Producto', formato: 'texto' },
        { header: 'Categoría', formato: 'texto' },
        { header: 'Marca', formato: 'texto' },
        { header: 'Stock físico', formato: 'entero', totalsRowFunction: 'sum' },
        { header: 'Reservado', formato: 'entero', totalsRowFunction: 'sum' },
        { header: 'Disponible', formato: 'entero', totalsRowFunction: 'sum' },
        { header: 'Precio USD', formato: 'usd' },
        { header: 'Valorización USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Estado', formato: 'texto' },
      ],
      filas: productos.map((p) => {
        const cat = db.categorias.find((c) => c.id === p.id_categoria)?.nombre ?? '—';
        const reservado = db.reservadoDeProducto(p.id);
        const disponible = db.disponibleDeProducto(p);
        const est = p.stock === 0 ? 'Agotado' : p.stock <= umbral ? 'Bajo stock' : 'Disponible';
        return [
          p.codigo_fabrica,
          p.nombre,
          cat,
          p.marca,
          p.stock,
          reservado,
          disponible,
          p.precio,
          Math.round(p.stock * p.precio * 100) / 100,
          est,
        ];
      }),
      mostrarTotales: true,
      tablaNombre: 'Tabla_Inventario_Existencias',
    },
    1
  );

  agregarHojaTabla(
    wb,
    {
      nombre: 'Movimientos',
      titulo: 'Movimientos de Inventario',
      columnas: [
        { header: 'Fecha', formato: 'fecha' },
        { header: 'Tipo', formato: 'texto' },
        { header: 'Código', formato: 'texto' },
        { header: 'Producto', formato: 'texto' },
        { header: 'Cantidad', formato: 'entero', totalsRowFunction: 'sum' },
        { header: 'Stock anterior', formato: 'entero' },
        { header: 'Stock nuevo', formato: 'entero' },
        { header: 'Responsable', formato: 'texto' },
        { header: 'Motivo', formato: 'texto' },
      ],
      filas: movimientos.map((m) => {
        const prod = db.productos.find((p) => p.id === m.id_producto);
        const usr = m.id_usuario ? db.usuarios.find((u) => u.id === m.id_usuario)?.nombre ?? 'Sistema' : 'Sistema';
        return [
          m.fecha,
          m.tipo.toUpperCase(),
          prod?.codigo_fabrica ?? '—',
          prod?.nombre ?? `#${m.id_producto}`,
          m.cantidad,
          m.stock_anterior,
          m.stock_nuevo,
          usr,
          m.motivo,
        ];
      }),
      mostrarTotales: true,
      tablaNombre: 'Tabla_Inventario_Movimientos',
    },
    2
  );

  db.registrarCambio(req.usuario!, 'Exportación', 'Inventario', `Excel (${productos.length} productos)`);
  await enviarExcel(res, `inventario-${h.formatDateInput(new Date())}.xlsx`, wb);
});

gestionRouter.get('/inventario/pdf', (req, res) => {
  const { q, soloBajo, umbral, productos, movimientos } = filtrarInventarioLista(req.query);
  const unidades = productos.reduce((s, p) => s + p.stock, 0);
  const reservadas = productos.reduce((s, p) => s + db.reservadoDeProducto(p.id), 0);
  const valorTotal = Math.round(productos.reduce((s, p) => s + p.stock * p.precio, 0) * 100) / 100;
  const qs = new URLSearchParams({ ...(q ? { q } : {}), ...(soloBajo ? { bajo_stock: '1' } : {}) }).toString();
  db.registrarCambio(req.usuario!, 'Exportación', 'Inventario', `PDF (${productos.length} productos)`);
  res.render('gestion/documento-tabla', {
    titulo: 'Inventario de Mercancía',
    categoriaDoc: 'Control de existencias · Almacén',
    volverUrl: `/gestion/inventario${qs ? '?' + qs : ''}`,
    excelUrl: `/gestion/inventario/exportar${qs ? '?' + qs : ''}`,
    autoImprimir: req.query.auto === '1',
    generadoEn: new Date(),
    filtrosLista: [
      ['Umbral bajo stock', `${umbral} und.`],
      ['Solo bajo/agotado', soloBajo ? 'Sí' : 'No'],
      ['Búsqueda', q || 'Todos'],
    ],
    kpis: [
      { etiqueta: 'Productos', valor: String(productos.length) },
      { etiqueta: 'Stock físico', valor: String(unidades) },
      { etiqueta: 'Reservado', valor: String(reservadas) },
      { etiqueta: 'Valorización USD', valor: h.formatUsd(valorTotal), destacado: true },
    ],
    secciones: [
      {
        titulo: `Existencias actuales (${productos.length} productos)`,
        columnas: [
          { titulo: 'Código', negrita: true },
          { titulo: 'Producto' },
          { titulo: 'Categoría' },
          { titulo: 'Marca' },
          { titulo: 'Estado' },
          { titulo: 'Stock', derecha: true, negrita: true },
          { titulo: 'Reservado', derecha: true },
          { titulo: 'Valorización', derecha: true, negrita: true },
        ],
        filas: productos.map((p) => {
          const cat = db.categorias.find((c) => c.id === p.id_categoria)?.nombre ?? '—';
          const est = p.stock === 0 ? 'Agotado' : p.stock <= umbral ? 'Bajo stock' : 'Disponible';
          return [
            p.codigo_fabrica,
            p.nombre,
            cat,
            p.marca,
            est,
            String(p.stock),
            String(db.reservadoDeProducto(p.id)),
            h.formatUsd(p.stock * p.precio),
          ];
        }),
        totales:
          productos.length > 0
            ? ['TOTAL', '', '', '', '', String(unidades), String(reservadas), h.formatUsd(valorTotal)]
            : [],
      },
      {
        titulo: `Últimos movimientos registrados (${Math.min(30, movimientos.length)})`,
        columnas: [
          { titulo: 'Fecha' },
          { titulo: 'Tipo' },
          { titulo: 'Producto' },
          { titulo: 'Cantidad', derecha: true, negrita: true },
          { titulo: 'Stock', derecha: true },
          { titulo: 'Motivo' },
        ],
        filas: movimientos.slice(0, 30).map((m) => {
          const prod = db.productos.find((p) => p.id === m.id_producto);
          return [
            h.formatFechaHora(m.fecha),
            m.tipo.toUpperCase(),
            `${prod?.codigo_fabrica ?? '—'} · ${prod?.nombre ?? ''}`,
            String(m.cantidad),
            `${m.stock_anterior} → ${m.stock_nuevo}`,
            m.motivo,
          ];
        }),
      },
    ],
  });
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

gestionRouter.get('/pagos/exportar', adminGuard, async (req, res) => {
  const estado = String(req.query.estado || 'todos');
  const pagos = db.pagos
    .filter((p) => estado === 'todos' || p.estado === estado)
    .sort((a, b) => b.fecha_pago.getTime() - a.fecha_pago.getTime());
  const wb = crearLibroExcel();
  agregarHojaTabla(
    wb,
    {
      nombre: 'Pagos y cobros',
      titulo: 'Registro de Pagos y Abonos',
      subtitulo: `Generado el ${h.formatFechaHora(new Date())} por ${req.usuario!.nombre}`,
      filtros: [['Estado', estado.replace('_', ' ')]],
      columnas: [
        { header: 'Fecha', formato: 'fecha' },
        { header: 'Pedido', formato: 'texto' },
        { header: 'Cliente', formato: 'texto' },
        { header: 'Método', formato: 'texto' },
        { header: 'Referencia', formato: 'texto' },
        { header: 'Moneda', formato: 'texto' },
        { header: 'Monto original', formato: 'entero' },
        { header: 'Equivalente USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Estado', formato: 'texto' },
      ],
      filas: pagos.map((p) => {
        const ped = db.pedidos.find((x) => x.id === p.id_pedido);
        const cli = ped ? db.clientes.find((c) => c.id === ped.id_cliente) : null;
        return [
          p.fecha_pago,
          ped?.codigo ?? '—',
          cli?.nombre ?? '—',
          h.METODOS_PAGO[p.metodo]?.nombre || p.metodo,
          p.referencia ?? '—',
          p.moneda,
          p.monto,
          p.monto_usd,
          p.estado.replace('_', ' ').toUpperCase(),
        ];
      }),
      mostrarTotales: true,
      tablaNombre: 'Tabla_Pagos',
    },
    1
  );
  db.registrarCambio(req.usuario!, 'Exportación', 'Pagos', `Excel (${pagos.length} pagos)`);
  await enviarExcel(res, `pagos-${h.formatDateInput(new Date())}.xlsx`, wb);
});

gestionRouter.get('/pagos/pdf', adminGuard, (req, res) => {
  const estado = String(req.query.estado || 'todos');
  const pagos = db.pagos
    .filter((p) => estado === 'todos' || p.estado === estado)
    .sort((a, b) => b.fecha_pago.getTime() - a.fecha_pago.getTime());
  const totalUsd = Math.round(pagos.reduce((s, p) => s + p.monto_usd, 0) * 100) / 100;
  const verifUsd = Math.round(pagos.filter((p) => p.estado === 'verificado').reduce((s, p) => s + p.monto_usd, 0) * 100) / 100;
  db.registrarCambio(req.usuario!, 'Exportación', 'Pagos', `PDF (${pagos.length} pagos)`);
  res.render('gestion/documento-tabla', {
    titulo: 'Registro de Pagos y Abonos',
    categoriaDoc: 'Tesorería · Pagos',
    volverUrl: `/gestion/pagos?estado=${encodeURIComponent(estado)}`,
    excelUrl: `/gestion/pagos/exportar?estado=${encodeURIComponent(estado)}`,
    autoImprimir: req.query.auto === '1',
    generadoEn: new Date(),
    filtrosLista: [
      ['Estado', estado.replace('_', ' ')],
      ['Cantidad', String(pagos.length)],
    ],
    kpis: [
      { etiqueta: 'Pagos listados', valor: String(pagos.length) },
      { etiqueta: 'Verificados USD', valor: h.formatUsd(verifUsd), destacado: true },
      { etiqueta: 'Total listado USD', valor: h.formatUsd(totalUsd) },
    ],
    secciones: [
      {
        titulo: `Pagos (${pagos.length})`,
        columnas: [
          { titulo: 'Fecha' },
          { titulo: 'Pedido', negrita: true },
          { titulo: 'Cliente' },
          { titulo: 'Método' },
          { titulo: 'Referencia' },
          { titulo: 'Estado' },
          { titulo: 'Monto orig.', derecha: true },
          { titulo: 'Equiv. USD', derecha: true, negrita: true },
        ],
        filas: pagos.map((p) => {
          const ped = db.pedidos.find((x) => x.id === p.id_pedido);
          const cli = ped ? db.clientes.find((c) => c.id === ped.id_cliente) : null;
          return [
            h.formatFechaHora(p.fecha_pago),
            ped?.codigo ?? '—',
            cli?.nombre ?? '—',
            h.METODOS_PAGO[p.metodo]?.nombre || p.metodo,
            p.referencia ?? '—',
            p.estado.replace('_', ' ').toUpperCase(),
            p.moneda === 'USD' ? h.formatUsd(p.monto) : h.formatBs(p.monto),
            h.formatUsd(p.monto_usd),
          ];
        }),
        totales: pagos.length > 0 ? ['TOTAL', '', '', '', '', '', '', h.formatUsd(totalUsd)] : [],
      },
    ],
  });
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
  const tipoRaw = String(query.tipo || 'ventas');
  const tipo = tipoRaw === 'inventario' ? ('inventario' as const) : tipoRaw === 'compras' ? ('compras' as const) : ('ventas' as const);
  return {
    tipo,
    desde: String(query.desde || h.formatDateInput(inicioMes)),
    hasta: String(query.hasta || h.formatDateInput(hoy)),
    id_producto: query.id_producto ? Number(query.id_producto) : null,
    id_vendedor: query.id_vendedor ? Number(query.id_vendedor) : null,
    id_categoria: query.id_categoria ? Number(query.id_categoria) : null,
  };
}

function buildEtiquetasFiltros(filtros: ReturnType<typeof buildFiltrosReporte>) {
  const prod = filtros.id_producto ? db.productos.find((p) => p.id === filtros.id_producto) : null;
  const vend = filtros.id_vendedor ? db.usuarios.find((u) => u.id === filtros.id_vendedor) : null;
  const cat = filtros.id_categoria ? db.categorias.find((c) => c.id === filtros.id_categoria) : null;
  return {
    producto: prod ? `${prod.codigo_fabrica} · ${prod.nombre}` : 'Todos',
    vendedor: vend ? vend.nombre : 'Todos',
    categoria: cat ? cat.nombre : 'Todas',
  };
}

function buildReporteQueryString(filtros: ReturnType<typeof buildFiltrosReporte>, extra: Record<string, string> = {}) {
  const params = new URLSearchParams({
    tipo: filtros.tipo,
    desde: filtros.desde,
    hasta: filtros.hasta,
    ...(filtros.id_producto ? { id_producto: String(filtros.id_producto) } : {}),
    ...(filtros.id_vendedor ? { id_vendedor: String(filtros.id_vendedor) } : {}),
    ...(filtros.id_categoria ? { id_categoria: String(filtros.id_categoria) } : {}),
    ...extra,
  });
  return params.toString();
}

function generarDatosReportePorTipo(filtros: ReturnType<typeof buildFiltrosReporte>) {
  if (filtros.tipo === 'inventario') return generarReporteInventario(filtros);
  if (filtros.tipo === 'compras') return generarReporteCompras(filtros);
  return generarReporteVentas(filtros);
}

gestionRouter.get('/reportes', adminGuard, (req, res) => {
  const filtros = buildFiltrosReporte(req.query);
  const datos = generarDatosReportePorTipo(filtros);
  const regCount =
    datos.tipo === 'ventas'
      ? datos.filas.length
      : datos.tipo === 'compras'
        ? datos.entradas.length + datos.comprasEnLinea.length
        : datos.existencias.length;
  db.registrarReporte(req.usuario!, filtros.tipo, 'pantalla', filtros, regCount);
  db.registrarCambio(
    req.usuario!,
    'Consulta',
    'Reporte',
    `${filtros.tipo} (${filtros.desde} a ${filtros.hasta}, ${regCount} filas)`
  );

  res.render('gestion/reportes/index', {
    filtros,
    etiquetasFiltros: buildEtiquetasFiltros(filtros),
    queryReportes: buildReporteQueryString(filtros),
    datos,
    productos: db.productos.filter((p) => !p.deletedAt),
    vendedores: db.usuarios.filter((u) => db.esPersonal(u)),
    categorias: db.categorias.filter((c) => !c.deletedAt),
  });
});

gestionRouter.get('/reportes/pdf', adminGuard, (req, res) => {
  const filtros = buildFiltrosReporte(req.query);
  const datos = generarDatosReportePorTipo(filtros);
  const regCount =
    datos.tipo === 'ventas'
      ? datos.filas.length
      : datos.tipo === 'compras'
        ? datos.entradas.length + datos.comprasEnLinea.length
        : datos.existencias.length;
  db.registrarReporte(req.usuario!, filtros.tipo, 'pdf', filtros, regCount);
  db.registrarCambio(
    req.usuario!,
    'Exportación',
    'Reporte',
    `PDF/Impresión de ${filtros.tipo} (${filtros.desde} a ${filtros.hasta})`
  );

  res.render('gestion/reportes/documento', {
    filtros,
    etiquetasFiltros: buildEtiquetasFiltros(filtros),
    queryReportes: buildReporteQueryString(filtros),
    datos,
    autoImprimir: req.query.auto === '1',
    generadoEn: new Date(),
  });
});

gestionRouter.get('/reportes/exportar', adminGuard, async (req, res) => {
  const filtros = buildFiltrosReporte(req.query);
  const etiquetas = buildEtiquetasFiltros(filtros);
  const wb = crearLibroExcel();
  const ahoraStr = h.formatFechaHora(new Date());
  const filtrosTabla: Array<[string, string]> = [
    ['Período', `${filtros.desde} al ${filtros.hasta}`],
    ['Categoría', etiquetas.categoria],
    ['Producto', etiquetas.producto],
    [filtros.tipo === 'ventas' ? 'Vendedor' : 'Responsable', etiquetas.vendedor],
    ['Generado por', `${req.usuario!.nombre} (${ahoraStr})`],
  ];

  if (filtros.tipo === 'ventas') {
    const datos = generarReporteVentas(filtros);
    db.registrarReporte(req.usuario!, 'ventas', 'excel', filtros, datos.filas.length);
    db.registrarCambio(req.usuario!, 'Exportación', 'Reporte', `Excel de ventas (${filtros.desde} a ${filtros.hasta})`);

    agregarHojaTabla(
      wb,
      {
        nombre: 'Resumen',
        titulo: 'Reporte Completo de Ventas — Resumen',
        filtros: filtrosTabla,
        columnas: [
          { header: 'Indicador', formato: 'texto' },
          { header: 'Valor', formato: 'texto' },
        ],
        filas: [
          ['Pedidos confirmados', datos.resumen.pedidos],
          ['Unidades vendidas', datos.resumen.unidades],
          ['Subtotal neto líneas (USD)', h.formatUsd(datos.resumen.monto_lineas)],
          ['IVA recaudado (USD)', h.formatUsd(datos.resumen.facturado.iva)],
          ['IGTF recaudado (USD)', h.formatUsd(datos.resumen.facturado.igtf)],
          ['Total impuestos (USD)', h.formatUsd(datos.resumen.facturado.impuesto)],
          ['Total facturado (USD)', h.formatUsd(datos.resumen.facturado.total)],
          ['Total facturado (Bs.)', h.formatBs(datos.resumen.facturado.total_bs)],
        ],
        tablaNombre: 'Tabla_Ventas_Resumen',
      },
      1
    );

    agregarHojaTabla(
      wb,
      {
        nombre: 'Detalle ventas',
        titulo: 'Detalle Completo de Ventas',
        filtros: filtrosTabla,
        columnas: [
          { header: 'Fecha', formato: 'fecha' },
          { header: 'Pedido', formato: 'texto' },
          { header: 'Cliente', formato: 'texto' },
          { header: 'Vendedor', formato: 'texto' },
          { header: 'Código', formato: 'texto' },
          { header: 'Producto', formato: 'texto' },
          { header: 'Cantidad', formato: 'entero', totalsRowFunction: 'sum' },
          { header: 'Precio Unit. USD', formato: 'usd' },
          { header: 'Subtotal USD', formato: 'usd', totalsRowFunction: 'sum' },
        ],
        filas: datos.filas.map((f) => [
          f.fecha_confirmacion,
          f.pedido,
          f.cliente,
          f.vendedor,
          f.codigo_fabrica,
          f.producto,
          f.cantidad,
          f.precio_unitario,
          f.subtotal,
        ]),
        mostrarTotales: true,
        tablaNombre: 'Tabla_Ventas_Detalle',
      },
      2
    );

    agregarHojaTabla(
      wb,
      {
        nombre: 'Por vendedor',
        titulo: 'Ventas por Vendedor',
        columnas: [
          { header: 'Vendedor', formato: 'texto' },
          { header: 'Pedidos confirmados', formato: 'entero', totalsRowFunction: 'sum' },
          { header: 'Total vendido USD', formato: 'usd', totalsRowFunction: 'sum' },
        ],
        filas: datos.resumen.por_vendedor.map((v) => [v.nombre, v.pedidos, v.total_vendido]),
        mostrarTotales: true,
        tablaNombre: 'Tabla_Ventas_Vendedor',
      },
      3
    );

    agregarHojaTabla(
      wb,
      {
        nombre: 'Más vendidos',
        titulo: 'Productos Más Vendidos del Período',
        columnas: [
          { header: 'Código', formato: 'texto' },
          { header: 'Producto', formato: 'texto' },
          { header: 'Unidades vendidas', formato: 'entero', totalsRowFunction: 'sum' },
          { header: 'Monto USD', formato: 'usd', totalsRowFunction: 'sum' },
        ],
        filas: datos.resumen.mas_vendidos.map((m) => [m.codigo_fabrica, m.nombre, m.unidades, m.monto]),
        mostrarTotales: true,
        tablaNombre: 'Tabla_Ventas_Top',
      },
      4
    );
  } else if (filtros.tipo === 'compras') {
    const datos = generarReporteCompras(filtros);
    db.registrarReporte(req.usuario!, 'compras', 'excel', filtros, datos.entradas.length + datos.comprasEnLinea.length);
    db.registrarCambio(req.usuario!, 'Exportación', 'Reporte', `Excel de compras (${filtros.desde} a ${filtros.hasta})`);

    agregarHojaTabla(
      wb,
      {
        nombre: 'Resumen',
        titulo: 'Reporte Completo de Compras — Resumen',
        filtros: filtrosTabla,
        columnas: [
          { header: 'Indicador', formato: 'texto' },
          { header: 'Valor', formato: 'texto' },
        ],
        filas: [
          ['Recepciones / entradas de mercancía', datos.resumen.recepciones],
          ['Unidades ingresadas al inventario', datos.resumen.unidades_ingresadas],
          ['Valor estimado de reposición (USD)', h.formatUsd(datos.resumen.valor_entradas_usd)],
          ['Compras realizadas en línea (portal)', datos.resumen.compras_linea],
          ['Total comprado en línea (USD)', h.formatUsd(datos.resumen.total_linea_usd)],
          ['Total comprado en línea (Bs.)', h.formatBs(datos.resumen.total_linea_bs)],
          ['Cobrado / verificado en línea (USD)', h.formatUsd(datos.resumen.cobrado_linea_usd)],
        ],
        tablaNombre: 'Tabla_Compras_Resumen',
      },
      1
    );

    agregarHojaTabla(
      wb,
      {
        nombre: 'Entradas mercancía',
        titulo: 'Entradas y Recepciones de Mercancía al Inventario',
        filtros: filtrosTabla,
        columnas: [
          { header: 'Fecha', formato: 'fecha' },
          { header: 'Código', formato: 'texto' },
          { header: 'Producto', formato: 'texto' },
          { header: 'Categoría', formato: 'texto' },
          { header: 'Cantidad', formato: 'entero', totalsRowFunction: 'sum' },
          { header: 'Stock anterior', formato: 'entero' },
          { header: 'Stock nuevo', formato: 'entero' },
          { header: 'Precio Ref. USD', formato: 'usd' },
          { header: 'Valor estimado USD', formato: 'usd', totalsRowFunction: 'sum' },
          { header: 'Responsable', formato: 'texto' },
          { header: 'Motivo / Factura', formato: 'texto' },
        ],
        filas: datos.entradas.map((e) => [
          e.fecha,
          e.codigo_fabrica,
          e.producto,
          e.categoria,
          e.cantidad,
          e.stock_anterior,
          e.stock_nuevo,
          e.precio_ref,
          e.valor_estimado,
          e.responsable,
          e.motivo,
        ]),
        mostrarTotales: true,
        tablaNombre: 'Tabla_Compras_Entradas',
      },
      2
    );

    agregarHojaTabla(
      wb,
      {
        nombre: 'Compras en línea',
        titulo: 'Compras Realizadas por Clientes en el Portal',
        columnas: [
          { header: 'Fecha', formato: 'fecha' },
          { header: 'Pedido', formato: 'texto' },
          { header: 'Cliente', formato: 'texto' },
          { header: 'Identificación', formato: 'texto' },
          { header: 'Piezas', formato: 'entero', totalsRowFunction: 'sum' },
          { header: 'Moneda', formato: 'texto' },
          { header: 'Estado', formato: 'texto' },
          { header: 'Pago', formato: 'texto' },
          { header: 'Abonado USD', formato: 'usd', totalsRowFunction: 'sum' },
          { header: 'Total USD', formato: 'usd', totalsRowFunction: 'sum' },
          { header: 'Total Bs.', formato: 'bs', totalsRowFunction: 'sum' },
        ],
        filas: datos.comprasEnLinea.map((c) => [
          c.fecha,
          c.codigo,
          c.cliente,
          c.identificacion,
          c.items,
          c.moneda,
          c.estado.toUpperCase(),
          c.estado_pago.replace('_', ' ').toUpperCase(),
          c.abonado_usd,
          c.total_usd,
          c.total_bs,
        ]),
        mostrarTotales: true,
        tablaNombre: 'Tabla_Compras_Portal',
      },
      3
    );
  } else {
    const datos = generarReporteInventario(filtros);
    db.registrarReporte(req.usuario!, 'inventario', 'excel', filtros, datos.existencias.length);
    db.registrarCambio(req.usuario!, 'Exportación', 'Reporte', `Excel de inventario (${filtros.desde} a ${filtros.hasta})`);

    agregarHojaTabla(
      wb,
      {
        nombre: 'Resumen',
        titulo: 'Reporte Completo de Inventario — Resumen',
        filtros: filtrosTabla,
        columnas: [
          { header: 'Indicador', formato: 'texto' },
          { header: 'Valor', formato: 'texto' },
        ],
        filas: [
          ['Productos activos', datos.resumen.productos],
          ['Unidades totales en stock', datos.resumen.unidades],
          ['Valorización total (USD)', h.formatUsd(datos.resumen.valor_venta)],
          [`Productos con bajo stock (<= ${datos.umbral})`, datos.resumen.bajo],
          ['Productos agotados', datos.resumen.agotados],
          ['Movimientos en el período', datos.resumen.movimientos],
          ['Entradas (unidades)', datos.resumen.entradas],
          ['Salidas (unidades)', datos.resumen.salidas],
          ['Ajuste neto (unidades)', datos.resumen.ajuste_neto],
          ['Productos de baja rotación', datos.resumen.baja_rotacion.length],
        ],
        tablaNombre: 'Tabla_Inv_Resumen',
      },
      1
    );

    agregarHojaTabla(
      wb,
      {
        nombre: 'Existencias',
        titulo: 'Existencias Actuales de Inventario',
        filtros: filtrosTabla,
        columnas: [
          { header: 'Código', formato: 'texto' },
          { header: 'Producto', formato: 'texto' },
          { header: 'Categoría', formato: 'texto' },
          { header: 'Marca', formato: 'texto' },
          { header: 'Estado', formato: 'texto' },
          { header: 'Stock', formato: 'entero', totalsRowFunction: 'sum' },
          { header: 'Precio USD', formato: 'usd' },
          { header: 'Valorización USD', formato: 'usd', totalsRowFunction: 'sum' },
        ],
        filas: datos.existencias.map((p) => {
          const cat = db.categorias.find((c) => c.id === p.id_categoria)?.nombre ?? '—';
          const estado = p.stock === 0 ? 'Agotado' : p.stock <= datos.umbral ? 'Bajo stock' : 'Disponible';
          return [
            p.codigo_fabrica,
            p.nombre,
            cat,
            p.marca,
            estado,
            p.stock,
            p.precio,
            Math.round(p.stock * p.precio * 100) / 100,
          ];
        }),
        mostrarTotales: true,
        tablaNombre: 'Tabla_Inv_Existencias',
      },
      2
    );

    agregarHojaTabla(
      wb,
      {
        nombre: 'Movimientos',
        titulo: 'Movimientos de Inventario del Período',
        columnas: [
          { header: 'Fecha', formato: 'fecha' },
          { header: 'Tipo', formato: 'texto' },
          { header: 'Código', formato: 'texto' },
          { header: 'Producto', formato: 'texto' },
          { header: 'Cantidad', formato: 'entero', totalsRowFunction: 'sum' },
          { header: 'Stock anterior', formato: 'entero' },
          { header: 'Stock nuevo', formato: 'entero' },
          { header: 'Responsable', formato: 'texto' },
          { header: 'Motivo', formato: 'texto' },
        ],
        filas: datos.movimientos.map((m) => {
          const prod = db.productos.find((p) => p.id === m.id_producto);
          const usr = m.id_usuario ? db.usuarios.find((u) => u.id === m.id_usuario)?.nombre ?? 'Sistema' : 'Sistema';
          return [
            m.fecha,
            m.tipo.charAt(0).toUpperCase() + m.tipo.slice(1),
            prod?.codigo_fabrica ?? '—',
            prod?.nombre ?? `#${m.id_producto}`,
            m.cantidad,
            m.stock_anterior,
            m.stock_nuevo,
            usr,
            m.motivo,
          ];
        }),
        mostrarTotales: true,
        tablaNombre: 'Tabla_Inv_Movimientos',
      },
      3
    );

    agregarHojaTabla(
      wb,
      {
        nombre: 'Baja rotación',
        titulo: 'Productos de Baja Rotación en el Período',
        columnas: [
          { header: 'Código', formato: 'texto' },
          { header: 'Producto', formato: 'texto' },
          { header: 'Categoría', formato: 'texto' },
          { header: 'Stock actual', formato: 'entero', totalsRowFunction: 'sum' },
          { header: 'Precio USD', formato: 'usd' },
          { header: 'Valor inmovilizado USD', formato: 'usd', totalsRowFunction: 'sum' },
        ],
        filas: datos.resumen.baja_rotacion.map((p) => {
          const cat = db.categorias.find((c) => c.id === p.id_categoria)?.nombre ?? '—';
          return [
            p.codigo_fabrica,
            p.nombre,
            cat,
            p.stock,
            p.precio,
            Math.round(p.stock * p.precio * 100) / 100,
          ];
        }),
        mostrarTotales: true,
        tablaNombre: 'Tabla_Inv_BajaRot',
      },
      4
    );
  }

  await enviarExcel(res, `reporte-${filtros.tipo}-${filtros.hasta}.xlsx`, wb);
});
