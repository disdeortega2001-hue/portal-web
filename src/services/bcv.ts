import { db } from '../store/db.ts';
import type { Usuario } from '../types.ts';

export interface ResultadoBcv {
  ok: boolean;
  tasa?: number;
  fuente?: string;
  fechaActualizacion?: string;
  error?: string;
}

async function fetchJson(url: string, timeoutMs = 8000): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'Rialto7Portal/1.0' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function consultarTasaBcv(): Promise<ResultadoBcv> {
  try {
    const data = (await fetchJson('https://ve.dolarapi.com/v1/dolares/oficial')) as {
      promedio?: number;
      fechaActualizacion?: string;
    };
    const tasa = Number(data?.promedio || 0);
    if (tasa > 0 && Number.isFinite(tasa)) {
      return {
        ok: true,
        tasa: Math.round(tasa * 100) / 100,
        fuente: 'BCV',
        fechaActualizacion: data.fechaActualizacion || new Date().toISOString(),
      };
    }
  } catch {
    // Fallback al listado completo por fuente oficial
  }

  try {
    const list = (await fetchJson('https://ve.dolarapi.com/v1/dolares')) as Array<{
      fuente?: string;
      promedio?: number;
      fechaActualizacion?: string;
    }>;
    const oficial = Array.isArray(list) ? list.find((d) => d.fuente === 'oficial') : undefined;
    const tasa = Number(oficial?.promedio || 0);
    if (tasa > 0 && Number.isFinite(tasa)) {
      return {
        ok: true,
        tasa: Math.round(tasa * 100) / 100,
        fuente: 'BCV',
        fechaActualizacion: oficial?.fechaActualizacion || new Date().toISOString(),
      };
    }
  } catch {
    // Sin conexión externa
  }

  return {
    ok: false,
    error: 'No se pudo obtener respuesta automática del BCV en este momento; ajústala manualmente.',
  };
}

export async function sincronizarTasaBcv(actor?: Usuario | string | null): Promise<ResultadoBcv> {
  const resultado = await consultarTasaBcv();
  if (!resultado.ok || !resultado.tasa) return resultado;

  const ahora = new Date();
  const val = resultado.tasa.toFixed(2);
  db.setConfig('tasa_cambio', val, 'Tasa oficial USD → Bs. (BCV)', ahora);
  db.setConfig('tasa_fuente', 'BCV', 'Origen de la tasa', ahora);
  db.setConfig('tasa_fecha_valor', resultado.fechaActualizacion || ahora.toISOString(), 'Fecha valor BCV', ahora);
  db.setConfig('tasa_consultada_en', ahora.toISOString(), 'Última actualización', ahora);

  if (actor) {
    db.registrarCambio(actor, 'Consulta BCV', 'Tasa BCV', `Bs. ${val}`, ahora);
  }
  return resultado;
}
