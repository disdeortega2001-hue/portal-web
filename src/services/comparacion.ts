import { formatNumVe } from './helpers.ts';

export interface Comparacion { tono: 'sube' | 'baja' | 'igual'; cambio: string; nota: string }

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** El mes va a medias: se compara con el mes anterior hasta el mismo día y hora, no con el mes completo. */
export function corteMesAnterior(ahora: Date) {
  const inicio = new Date(ahora.getFullYear(), ahora.getMonth() - 1, 1);
  const inicioMes = new Date(ahora.getFullYear(), ahora.getMonth(), 1);
  const diasMes = new Date(ahora.getFullYear(), ahora.getMonth(), 0).getDate();
  const dia = Math.min(ahora.getDate(), diasMes);
  const fin = ahora.getDate() > diasMes
    ? inicioMes
    : new Date(inicio.getFullYear(), inicio.getMonth(), dia, ahora.getHours(), ahora.getMinutes(), ahora.getSeconds(), ahora.getMilliseconds());
  return { inicio, fin, periodo: `${dia === 1 ? '1' : `1–${dia}`} ${MESES[inicio.getMonth()]}` };
}

function describir(diferencia: number, unidad: string, periodo: string): Comparacion {
  const d = Math.round(diferencia * 10) / 10;
  return {
    tono: d > 0 ? 'sube' : d < 0 ? 'baja' : 'igual',
    cambio: d === 0 ? 'Igual' : `${d > 0 ? '▲' : '▼'} ${formatNumVe(Math.abs(d), 1)} ${unidad}`,
    nota: `frente a ${periodo}`,
  };
}

export function compararPorcentaje(actual: number, anterior: number, periodo: string): Comparacion {
  if (anterior <= 0) return { tono: 'igual', cambio: '', nota: `Sin ventas en ${periodo}` };
  return describir(((actual - anterior) / anterior) * 100, '%', periodo);
}

/** null = no hubo cotizaciones en ese período */
export function compararPuntos(actual: number | null, anterior: number | null, periodo: string): Comparacion {
  if (actual === null) return { tono: 'igual', cambio: '', nota: 'Sin cotizaciones este mes' };
  if (anterior === null) return { tono: 'igual', cambio: '', nota: `Sin cotizaciones en ${periodo}` };
  return describir(actual - anterior, 'puntos', periodo);
}
