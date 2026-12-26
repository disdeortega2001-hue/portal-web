import { db } from '../store/db.ts';
import type { Usuario } from '../types.ts';
import { abrirTransaccion } from '../store/persistencia.ts';

const VIGENCIA_MS = 4 * 60 * 60 * 1000;
const PAUSA_REINTENTO_MS = 10 * 60 * 1000;
let ultimoIntento = 0;

export interface ResultadoBcv {
  ok: boolean;
  tasa?: number;
  fuente?: string;
  fechaActualizacion?: string;
  error?: string;
}

async function fetchJson(url: string, timeoutMs: number): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'Rialto7Portal/1.0' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function consultarTasaBcv(timeoutMs = 8000): Promise<ResultadoBcv> {
  try {
    const data = (await fetchJson('https://ve.dolarapi.com/v1/dolares/oficial', timeoutMs)) as {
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
    const list = (await fetchJson('https://ve.dolarapi.com/v1/dolares', timeoutMs)) as Array<{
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
  if (resultado.ok && resultado.tasa) aplicarTasa(resultado, actor);
  return resultado;
}

/** Sin un servidor siempre encendido no hay temporizador: la tasa se renueva con la primera visita cada 4 horas. */
export async function actualizarTasaSiVencio(): Promise<void> {
  const vencida = () => !(Date.now() - new Date(db.config.get('tasa_consultada_en')?.valor || 0).getTime() < VIGENCIA_MS);
  if (!vencida() || Date.now() - ultimoIntento < PAUSA_REINTENTO_MS) return;
  ultimoIntento = Date.now();
  const resultado = await consultarTasaBcv(3000);
  if (!resultado.ok) return;
  const tx = await abrirTransaccion();
  if (vencida()) aplicarTasa(resultado, 'Sistema');
  await tx.confirmar();
}

function aplicarTasa(resultado: ResultadoBcv, actor?: Usuario | string | null): void {
  const ahora = new Date();
  const val = resultado.tasa!.toFixed(2);
  db.setConfig('tasa_cambio', val, 'Tasa oficial USD → Bs. (BCV)', ahora);
  db.setConfig('tasa_fuente', 'BCV', 'Origen de la tasa', ahora);
  db.setConfig('tasa_fecha_valor', resultado.fechaActualizacion || ahora.toISOString(), 'Fecha valor BCV', ahora);
  db.setConfig('tasa_consultada_en', ahora.toISOString(), 'Última actualización', ahora);

  if (actor) {
    db.registrarCambio(actor, 'Consulta BCV', 'Tasa BCV', `Bs. ${val}`, ahora);
  }
}
