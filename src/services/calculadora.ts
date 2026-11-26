import type { Producto } from '../types.ts';

export interface LineaEntrada {
  producto: Producto;
  precio: number | string;
  cantidad: number;
  exento?: boolean;
}

export interface LineaCalculada extends LineaEntrada {
  exento: boolean;
  precio_unitario: number;
  subtotal: number;
}

export interface CalculoResultado {
  lineas: LineaCalculada[];
  subtotal: number;
  monto_exento: number;
  descuento: number;
  moneda_pago: 'USD' | 'VES';
  tipo_impuesto: 'IGTF' | 'IVA';
  porcentaje_impuesto: number;
  impuesto: number;
  total: number;
  tasa_cambio: number;
  total_bs: number;
}

function aCentavos(monto: string | number): number {
  return Math.round(Number(monto) * 100);
}

function aDecimal(centavos: number): number {
  return Math.round(centavos) / 100;
}

export function calcularComercial(
  lineas: LineaEntrada[],
  moneda: 'USD' | 'VES' = 'USD',
  opts: { tasaCambio: number; porcentajeIva: number; porcentajeIgtf: number }
): CalculoResultado {
  const monedaPago: 'USD' | 'VES' = moneda === 'VES' ? 'VES' : 'USD';
  const tipo: 'IGTF' | 'IVA' = monedaPago === 'VES' ? 'IVA' : 'IGTF';
  const porcentaje = monedaPago === 'VES' ? opts.porcentajeIva : opts.porcentajeIgtf;
  const tasa = opts.tasaCambio;

  let subtotalCents = 0;
  let exentoCents = 0;
  const calculadas: LineaCalculada[] = [];

  for (const linea of lineas) {
    const precioCents = aCentavos(linea.precio);
    const cantidad = Math.max(0, Math.floor(Number(linea.cantidad)));
    const importeCents = precioCents * cantidad;
    subtotalCents += importeCents;

    const esExento = Boolean(linea.exento ?? linea.producto.exento_iva ?? false);
    if (esExento) {
      exentoCents += importeCents;
    }

    calculadas.push({
      ...linea,
      exento: esExento,
      precio_unitario: aDecimal(precioCents),
      subtotal: aDecimal(importeCents),
    });
  }

  const baseCents = tipo === 'IVA' ? subtotalCents - exentoCents : subtotalCents;
  const impuestoCents = Math.round((baseCents * porcentaje) / 100);
  const totalCents = subtotalCents + impuestoCents;
  const totalBsCents = Math.round(totalCents * tasa);

  return {
    lineas: calculadas,
    subtotal: aDecimal(subtotalCents),
    monto_exento: aDecimal(exentoCents),
    descuento: 0,
    moneda_pago: monedaPago,
    tipo_impuesto: tipo,
    porcentaje_impuesto: porcentaje,
    impuesto: aDecimal(impuestoCents),
    total: aDecimal(totalCents),
    tasa_cambio: tasa,
    total_bs: aDecimal(totalBsCents),
  };
}
