import { db } from '../store/db.ts';
import { compararPorcentaje, compararPuntos, corteMesAnterior } from './comparacion.ts';
import { formatDateInput, formatFecha, formatFechaHora, METODOS_PAGO } from './helpers.ts';

export function metricasTablero() {
  const ahora = new Date();
  const hoyInicio = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
  const mesInicio = new Date(ahora.getFullYear(), ahora.getMonth(), 1);
  const umbral = db.umbralStockBajo();

  const confirmados = db.pedidos.filter((p) => !p.deletedAt && p.estado === 'confirmado' && p.fecha_confirmacion);

  const ventasDesde = (desde: Date, antesDe?: Date) => {
    const lista = confirmados.filter((p) => p.fecha_confirmacion! >= desde && (!antesDe || p.fecha_confirmacion! < antesDe));
    const total = lista.reduce((s, p) => s + p.total, 0);
    return { pedidos: lista.length, total: Math.round(total * 100) / 100 };
  };

  const cotPendientes = db.cotizaciones.filter((c) => c.estado === 'pendiente');
  const hace24h = new Date(ahora.getTime() - 86400000);
  const cotAtrasadas = cotPendientes.filter((c) => c.fecha < hace24h).length;

  const conversion = (cots: typeof db.cotizaciones) =>
    cots.length === 0 ? null : Math.round((cots.filter((c) => c.estado === 'convertida').length * 1000) / cots.length) / 10;
  const conversionMes = conversion(db.cotizaciones.filter((c) => c.fecha >= mesInicio));

  const previo = corteMesAnterior(ahora);
  const conversionPrevia = conversion(db.cotizaciones.filter((c) => c.fecha >= previo.inicio && c.fecha < previo.fin));
  const ventasMes = ventasDesde(mesInicio);

  const activos = db.productosActivos();
  const bajo = activos.filter((p) => p.stock >= 1 && p.stock <= umbral).length;
  const agotados = activos.filter((p) => p.stock === 0).length;
  const alertas = activos
    .filter((p) => p.stock <= umbral)
    .sort((a, b) => a.stock - b.stock || a.nombre.localeCompare(b.nombre))
    .slice(0, 8)
    .map((p) => ({
      id: p.id,
      codigo_fabrica: p.codigo_fabrica,
      nombre: p.nombre,
      stock: p.stock,
    }));

  // Más vendidos del mes
  const prodTotals = new Map<number, { codigo: string; nombre: string; unidades: number; monto: number }>();
  for (const ped of confirmados) {
    if (ped.fecha_confirmacion! < mesInicio) continue;
    for (const det of db.detallesDePedido(ped.id)) {
      const prev = prodTotals.get(det.id_producto) || {
        codigo: det.producto.codigo_fabrica,
        nombre: det.producto.nombre,
        unidades: 0,
        monto: 0,
      };
      prev.unidades += det.cantidad;
      prev.monto = Math.round((prev.monto + det.subtotal) * 100) / 100;
      prodTotals.set(det.id_producto, prev);
    }
  }
  const masVendidos = Array.from(prodTotals.values())
    .sort((a, b) => b.unidades - a.unidades)
    .slice(0, 5);

  // Serie ventas 30 días + detalle diario enriquecido
  const DIAS = 30;
  const desde30 = new Date(hoyInicio.getTime() - (DIAS - 1) * 86400000);
  const pedidosPorDia = new Map<string, typeof confirmados>();
  for (const ped of confirmados) {
    if (ped.fecha_confirmacion! < desde30) continue;
    const key = formatDateInput(ped.fecha_confirmacion!);
    const lista = pedidosPorDia.get(key) || [];
    lista.push(ped);
    pedidosPorDia.set(key, lista);
  }

  const etiquetas: string[] = [];
  const valores: number[] = [];
  const detalleDias: Array<{
    fecha: string;
    etiqueta: string;
    pedidos: number;
    pedidos_codigos: string[];
    clientes: string[];
    vendedores: string[];
    productos: string[];
    unidades: number;
    metodos: string[];
    total_bs: number;
    total_usd: number;
  }> = [];

  const etiquetaMetodo = (clave: string | null, aCredito: boolean): string => {
    if (aCredito) return 'Crédito';
    if (!clave) return 'Por definir';
    if (clave === 'efectivo') return 'Efectivo USD';
    if (clave === 'punto_venta') return 'Punto de venta';
    if (clave === 'transferencia') return 'Transferencia';
    return METODOS_PAGO[clave]?.nombre || clave;
  };

  for (let i = 0; i < DIAS; i++) {
    const d = new Date(desde30.getTime() + i * 86400000);
    const key = formatDateInput(d);
    const etiqueta = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
    const lista = pedidosPorDia.get(key) || [];

    const totalUsd = Math.round(lista.reduce((s, p) => s + p.total, 0) * 100) / 100;
    const totalBs = Math.round(lista.reduce((s, p) => s + p.total_bs, 0) * 100) / 100;

    const codigos = lista.map((p) => p.codigo);
    const clientesSet = new Set<string>();
    const vendedoresSet = new Set<string>();
    const metodosSet = new Set<string>();
    const prodsDia = new Map<number, { nombre: string; cantidad: number }>();
    let unidades = 0;

    for (const ped of lista) {
      clientesSet.add(db.clienteSeguro(ped.id_cliente).nombre);
      const vend = ped.id_usuario ? db.usuarios.find((u) => u.id === ped.id_usuario)?.nombre : null;
      vendedoresSet.add(vend || (ped.origen === 'portal' ? 'Portal' : 'Tienda'));

      const pagosVerif = db.pagosDePedido(ped.id).filter((pg) => pg.estado === 'verificado');
      if (pagosVerif.length > 0) {
        for (const pg of pagosVerif) {
          metodosSet.add(etiquetaMetodo(pg.metodo, false));
        }
      } else {
        metodosSet.add(etiquetaMetodo(ped.metodo_pago, ped.a_credito));
      }

      for (const det of db.detallesDePedido(ped.id)) {
        unidades += det.cantidad;
        const prev = prodsDia.get(det.id_producto) || { nombre: det.producto.nombre, cantidad: 0 };
        prev.cantidad += det.cantidad;
        prodsDia.set(det.id_producto, prev);
      }
    }

    const productosResumen = Array.from(prodsDia.values()).map((x) => `${x.cantidad}× ${x.nombre}`);

    etiquetas.push(etiqueta);
    valores.push(totalUsd);
    detalleDias.push({
      fecha: formatFecha(d),
      etiqueta,
      pedidos: lista.length,
      pedidos_codigos: codigos,
      clientes: Array.from(clientesSet),
      vendedores: Array.from(vendedoresSet),
      productos: productosResumen,
      unidades,
      metodos: Array.from(metodosSet),
      total_bs: totalBs,
      total_usd: totalUsd,
    });
  }

  return {
    ventas_hoy: ventasDesde(hoyInicio),
    ventas_mes: ventasMes,
    comparacion: {
      ventas: compararPorcentaje(ventasMes.total, ventasDesde(previo.inicio, previo.fin).total, previo.periodo),
      conversion: compararPuntos(conversionMes, conversionPrevia, previo.periodo),
    },
    cotizaciones: {
      pendientes: cotPendientes.length,
      atrasadas: cotAtrasadas,
      conversion_mes: conversionMes ?? 0,
    },
    stock: {
      umbral,
      bajo,
      agotados,
      alertas,
    },
    mas_vendidos: masVendidos,
    serie_ventas: { etiquetas, valores },
    detalle_dias: detalleDias,
    actualizado: formatFechaHora(ahora),
  };
}

export function generarReporteVentas(filtros: {
  desde: string;
  hasta: string;
  id_producto?: number | null;
  id_vendedor?: number | null;
  id_categoria?: number | null;
}) {
  const desde = new Date(filtros.desde + 'T00:00:00');
  const hasta = new Date(filtros.hasta + 'T23:59:59');

  const pedidosConfirmados = db.pedidos.filter((p) => {
    if (p.deletedAt || p.estado !== 'confirmado' || !p.fecha_confirmacion) return false;
    if (p.fecha_confirmacion < desde || p.fecha_confirmacion > hasta) return false;
    if (filtros.id_vendedor && p.id_usuario !== filtros.id_vendedor) return false;
    return true;
  });

  const filas: {
    fecha_confirmacion: Date;
    pedido: string;
    cliente: string;
    vendedor: string;
    codigo_fabrica: string;
    producto: string;
    cantidad: number;
    precio_unitario: number;
    subtotal: number;
  }[] = [];

  const pedidosIncluidos = new Set<number>();
  const vendMap = new Map<number, { nombre: string; pedidos: Set<number>; total_vendido: number }>();
  const topMap = new Map<number, { codigo_fabrica: string; nombre: string; unidades: number; monto: number }>();
  let unidades = 0;
  let montoLineas = 0;

  for (const ped of pedidosConfirmados) {
    const cliente = db.clientes.find((c) => c.id === ped.id_cliente);
    const vend = db.usuarios.find((u) => u.id === ped.id_usuario);
    const dets = db.detallesDePedido(ped.id).filter((d) =>
      (!filtros.id_producto || d.id_producto === filtros.id_producto) &&
      (!filtros.id_categoria || d.producto.id_categoria === filtros.id_categoria)
    );
    if (dets.length === 0) continue;

    pedidosIncluidos.add(ped.id);
    if (vend) {
      const vEntry = vendMap.get(vend.id) || { nombre: vend.nombre, pedidos: new Set(), total_vendido: 0 };
      if (!vEntry.pedidos.has(ped.id)) {
        vEntry.pedidos.add(ped.id);
        vEntry.total_vendido = Math.round((vEntry.total_vendido + ped.total) * 100) / 100;
      }
      vendMap.set(vend.id, vEntry);
    }

    for (const d of dets) {
      unidades += d.cantidad;
      montoLineas = Math.round((montoLineas + d.subtotal) * 100) / 100;
      filas.push({
        fecha_confirmacion: ped.fecha_confirmacion!,
        pedido: ped.codigo,
        cliente: cliente?.nombre ?? '—',
        vendedor: vend?.nombre ?? 'Portal',
        codigo_fabrica: d.producto.codigo_fabrica,
        producto: d.producto.nombre,
        cantidad: d.cantidad,
        precio_unitario: d.precio_unitario,
        subtotal: d.subtotal,
      });

      const tEntry = topMap.get(d.id_producto) || {
        codigo_fabrica: d.producto.codigo_fabrica,
        nombre: d.producto.nombre,
        unidades: 0,
        monto: 0,
      };
      tEntry.unidades += d.cantidad;
      tEntry.monto = Math.round((tEntry.monto + d.subtotal) * 100) / 100;
      topMap.set(d.id_producto, tEntry);
    }
  }

  let impTotal = 0;
  let iva = 0;
  let igtf = 0;
  let totalFact = 0;
  let totalBs = 0;

  for (const pid of pedidosIncluidos) {
    const p = db.pedidos.find((x) => x.id === pid)!;
    impTotal += p.impuesto;
    if (p.tipo_impuesto === 'IVA') iva += p.impuesto;
    else igtf += p.impuesto;
    totalFact += p.total;
    totalBs += p.total_bs;
  }

  filas.sort((a, b) => b.fecha_confirmacion.getTime() - a.fecha_confirmacion.getTime());

  // Cierre de caja por método de pago en el período (filtrado opcionalmente por vendedor/producto/categoría)
  const metMap = new Map<
    string,
    {
      metodo: string;
      nombre: string;
      moneda: string;
      verificados: number;
      monto_orig_verificado: number;
      monto_usd_verificado: number;
      por_verificar: number;
      monto_usd_por_verificar: number;
    }
  >();
  for (const [clave, def] of Object.entries(METODOS_PAGO)) {
    metMap.set(clave, {
      metodo: clave,
      nombre: def.nombre,
      moneda: def.moneda,
      verificados: 0,
      monto_orig_verificado: 0,
      monto_usd_verificado: 0,
      por_verificar: 0,
      monto_usd_por_verificar: 0,
    });
  }

  let totalCobradoUsd = 0;
  let totalPorVerificarUsd = 0;
  const hayFiltroCatalogo = Boolean(filtros.id_producto || filtros.id_categoria);

  for (const pago of db.pagos) {
    if (pago.estado === 'rechazado') continue;
    if (pago.fecha_pago < desde || pago.fecha_pago > hasta) continue;
    const ped = db.pedidos.find((p) => p.id === pago.id_pedido && !p.deletedAt);
    if (!ped || ped.estado === 'anulado') continue;
    if (filtros.id_vendedor) {
      const esDelVendedor = ped.id_usuario === filtros.id_vendedor || pago.id_usuario_registro === filtros.id_vendedor;
      if (!esDelVendedor) continue;
    }
    if (hayFiltroCatalogo && !pedidosIncluidos.has(ped.id)) continue;

    const def = METODOS_PAGO[pago.metodo];
    const entry = metMap.get(pago.metodo) || {
      metodo: pago.metodo,
      nombre: def?.nombre || pago.metodo,
      moneda: pago.moneda,
      verificados: 0,
      monto_orig_verificado: 0,
      monto_usd_verificado: 0,
      por_verificar: 0,
      monto_usd_por_verificar: 0,
    };

    if (pago.estado === 'verificado') {
      entry.verificados += 1;
      entry.monto_orig_verificado = Math.round((entry.monto_orig_verificado + pago.monto) * 100) / 100;
      entry.monto_usd_verificado = Math.round((entry.monto_usd_verificado + pago.monto_usd) * 100) / 100;
      totalCobradoUsd = Math.round((totalCobradoUsd + pago.monto_usd) * 100) / 100;
    } else if (pago.estado === 'por_verificar') {
      entry.por_verificar += 1;
      entry.monto_usd_por_verificar = Math.round((entry.monto_usd_por_verificar + pago.monto_usd) * 100) / 100;
      totalPorVerificarUsd = Math.round((totalPorVerificarUsd + pago.monto_usd) * 100) / 100;
    }
    metMap.set(pago.metodo, entry);
  }

  const cierreMetodos = Array.from(metMap.values()).filter(
    (m) => m.verificados > 0 || m.por_verificar > 0
  );

  return {
    tipo: 'ventas' as const,
    filas,
    resumen: {
      pedidos: pedidosIncluidos.size,
      unidades,
      monto_lineas: montoLineas,
      filtrado_por_producto: Boolean(filtros.id_producto || filtros.id_categoria),
      facturado: {
        impuesto: Math.round(impTotal * 100) / 100,
        iva: Math.round(iva * 100) / 100,
        igtf: Math.round(igtf * 100) / 100,
        total: Math.round(totalFact * 100) / 100,
        total_bs: Math.round(totalBs * 100) / 100,
      },
      cierre_metodos: cierreMetodos,
      total_cobrado_usd: totalCobradoUsd,
      total_por_verificar_usd: totalPorVerificarUsd,
      por_vendedor: Array.from(vendMap.values())
        .map((v) => ({ nombre: v.nombre, pedidos: v.pedidos.size, total_vendido: v.total_vendido }))
        .sort((a, b) => b.total_vendido - a.total_vendido),
      mas_vendidos: Array.from(topMap.values())
        .sort((a, b) => b.unidades - a.unidades)
        .slice(0, 5),
    },
  };
}

export function generarReporteInventario(filtros: {
  desde: string;
  hasta: string;
  id_producto?: number | null;
  id_vendedor?: number | null;
  id_categoria?: number | null;
}) {
  const desde = new Date(filtros.desde + 'T00:00:00');
  const hasta = new Date(filtros.hasta + 'T23:59:59');
  const umbral = db.umbralStockBajo();

  const existencias = db.productos
    .filter((p) => !p.deletedAt)
    .filter((p) => !filtros.id_producto || p.id === filtros.id_producto)
    .filter((p) => !filtros.id_categoria || p.id_categoria === filtros.id_categoria)
    .sort((a, b) => a.stock - b.stock || a.nombre.localeCompare(b.nombre));

  const movimientos = db.movimientos
    .filter((m) => m.fecha >= desde && m.fecha <= hasta)
    .filter((m) => !filtros.id_producto || m.id_producto === filtros.id_producto)
    .filter((m) => !filtros.id_vendedor || m.id_usuario === filtros.id_vendedor)
    .filter((m) => {
      if (!filtros.id_categoria) return true;
      const p = db.productos.find((x) => x.id === m.id_producto);
      return p?.id_categoria === filtros.id_categoria;
    })
    .sort((a, b) => b.fecha.getTime() - a.fecha.getTime());

  const vendidosPeriodo = new Set<number>();
  for (const ped of db.pedidos) {
    if (ped.deletedAt || ped.estado !== 'confirmado' || !ped.fecha_confirmacion) continue;
    if (ped.fecha_confirmacion < desde || ped.fecha_confirmacion > hasta) continue;
    for (const d of db.detallesDePedido(ped.id)) {
      vendidosPeriodo.add(d.id_producto);
    }
  }

  const bajaRotacion = existencias.filter((p) => p.stock > 0 && !vendidosPeriodo.has(p.id));

  let unidades = 0;
  let valorVenta = 0;
  let bajo = 0;
  let agotados = 0;
  for (const p of existencias) {
    unidades += p.stock;
    valorVenta += p.stock * p.precio;
    if (p.stock === 0) agotados++;
    else if (p.stock <= umbral) bajo++;
  }

  let entradas = 0;
  let salidas = 0;
  let ajusteNeto = 0;
  for (const m of movimientos) {
    if (m.tipo === 'entrada') entradas += m.cantidad;
    else if (m.tipo === 'salida') salidas += m.cantidad;
    else ajusteNeto += m.stock_nuevo - m.stock_anterior;
  }

  return {
    tipo: 'inventario' as const,
    umbral,
    existencias,
    movimientos,
    resumen: {
      productos: existencias.length,
      unidades,
      valor_venta: Math.round(valorVenta * 100) / 100,
      bajo,
      agotados,
      movimientos: movimientos.length,
      entradas,
      salidas,
      ajuste_neto: ajusteNeto,
      baja_rotacion: bajaRotacion,
    },
  };
}

export function generarReporteCompras(filtros: {
  desde: string;
  hasta: string;
  id_producto?: number | null;
  id_vendedor?: number | null;
  id_categoria?: number | null;
}) {
  const desde = new Date(filtros.desde + 'T00:00:00');
  const hasta = new Date(filtros.hasta + 'T23:59:59');

  const entradasMov = db.movimientos
    .filter((m) => m.tipo === 'entrada' && m.fecha >= desde && m.fecha <= hasta)
    .filter((m) => !filtros.id_producto || m.id_producto === filtros.id_producto)
    .filter((m) => !filtros.id_vendedor || m.id_usuario === filtros.id_vendedor)
    .filter((m) => {
      if (!filtros.id_categoria) return true;
      const p = db.productos.find((x) => x.id === m.id_producto);
      return p?.id_categoria === filtros.id_categoria;
    })
    .sort((a, b) => b.fecha.getTime() - a.fecha.getTime());

  let unidadesIngresadas = 0;
  let valorEntradasUsd = 0;

  const entradas = entradasMov.map((m) => {
    const prod = db.productos.find((p) => p.id === m.id_producto);
    const cat = prod ? db.categorias.find((c) => c.id === prod.id_categoria)?.nombre ?? '—' : '—';
    const usr = m.id_usuario ? db.usuarios.find((u) => u.id === m.id_usuario)?.nombre ?? 'Sistema' : 'Sistema';
    const costoRef = prod ? Number(prod.costo ?? prod.precio) : 0;
    const subtotalEst = Math.round(costoRef * m.cantidad * 100) / 100;
    unidadesIngresadas += m.cantidad;
    valorEntradasUsd = Math.round((valorEntradasUsd + subtotalEst) * 100) / 100;
    return {
      fecha: m.fecha,
      codigo_fabrica: prod?.codigo_fabrica ?? '—',
      producto: prod?.nombre ?? `#${m.id_producto}`,
      categoria: cat,
      cantidad: m.cantidad,
      stock_anterior: m.stock_anterior,
      stock_nuevo: m.stock_nuevo,
      precio_ref: costoRef,
      valor_estimado: subtotalEst,
      responsable: usr,
      motivo: m.motivo,
    };
  });

  const pedidosPortal = db.pedidos
    .filter((p) => !p.deletedAt && p.origen === 'portal' && p.estado !== 'anulado')
    .filter((p) => p.fecha >= desde && p.fecha <= hasta)
    .filter((p) => !filtros.id_vendedor || p.id_usuario === filtros.id_vendedor)
    .filter((p) => {
      if (!filtros.id_producto && !filtros.id_categoria) return true;
      return db.detallesDePedido(p.id).some(
        (d) =>
          (!filtros.id_producto || d.id_producto === filtros.id_producto) &&
          (!filtros.id_categoria || d.producto.id_categoria === filtros.id_categoria)
      );
    })
    .sort((a, b) => b.fecha.getTime() - a.fecha.getTime());

  let totalPortalUsd = 0;
  let totalPortalBs = 0;
  let totalCobradoPortalUsd = 0;

  const comprasEnLinea = pedidosPortal.map((p) => {
    const cli = db.clientes.find((c) => c.id === p.id_cliente);
    const dets = db.detallesDePedido(p.id);
    const abonado = db.abonadoUsd(p);
    totalPortalUsd = Math.round((totalPortalUsd + p.total) * 100) / 100;
    totalPortalBs = Math.round((totalPortalBs + p.total_bs) * 100) / 100;
    totalCobradoPortalUsd = Math.round((totalCobradoPortalUsd + abonado) * 100) / 100;
    return {
      fecha: p.fecha,
      codigo: p.codigo,
      cliente: cli?.nombre ?? '—',
      identificacion: cli?.identificacion ?? '—',
      items: dets.reduce((s, d) => s + d.cantidad, 0),
      moneda: p.moneda_pago,
      total_usd: p.total,
      total_bs: p.total_bs,
      abonado_usd: abonado,
      estado: p.estado,
      estado_pago: p.estado_pago,
    };
  });

  return {
    tipo: 'compras' as const,
    entradas,
    comprasEnLinea,
    resumen: {
      recepciones: entradas.length,
      unidades_ingresadas: unidadesIngresadas,
      valor_entradas_usd: valorEntradasUsd,
      compras_linea: comprasEnLinea.length,
      total_linea_usd: totalPortalUsd,
      total_linea_bs: totalPortalBs,
      cobrado_linea_usd: totalCobradoPortalUsd,
    },
  };
}

