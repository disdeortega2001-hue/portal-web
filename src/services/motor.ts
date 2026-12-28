// Wasmer ejecuta el portal en un motor sin zonas horarias ni formatos regionales: las horas saldrían en UTC y los
// montos sin puntos ni comas. Aquí se completa lo que falte; donde el motor ya lo hace bien no se cambia nada.

const DESFASE_MIN = 240; // Venezuela: UTC-4 todo el año
const DESFASE_MS = DESFASE_MIN * 60_000;

export function completarMotor(zona = 'America/Caracas'): void {
  if ((1234567.5).toLocaleString('es-VE', { minimumFractionDigits: 2 }) !== '1.234.567,50') completarNumeros();
  if ('Árbol'.localeCompare('bala') >= 0) completarOrden();
  if (zona === 'America/Caracas' && new Date(Date.UTC(2026, 0, 1)).getTimezoneOffset() !== DESFASE_MIN) completarFechas();
}

function completarNumeros(): void {
  const formato = (n: number, op: Intl.NumberFormatOptions = {}): string => {
    if (!Number.isFinite(n)) return Number.isNaN(n) ? 'NaN' : n < 0 ? '-∞' : '∞';
    const min = op.minimumFractionDigits ?? 0;
    const max = op.maximumFractionDigits ?? Math.max(min, 3);
    // Se redondea sobre los dígitos escritos (1,005 → 1,01), como hace Node
    const [base, exp = '0'] = String(Math.abs(n)).split('e');
    const [ent, dec = ''] = base.split('.');
    const punto = ent.length + Number(exp);
    const digitos = (ent + dec).padEnd(punto, '0');
    const izq = punto > 0 ? digitos.slice(0, punto) : '0';
    const der = (punto > 0 ? digitos.slice(punto) : '0'.repeat(-punto) + digitos).padEnd(max + 1, '0');
    let total = BigInt(izq + der.slice(0, max));
    if (der[max] >= '5') total += 1n;
    const texto = total.toString().padStart(max + 1, '0');
    const corte = texto.length - max;
    let decimales = texto.slice(corte);
    while (decimales.length > min && decimales.endsWith('0')) decimales = decimales.slice(0, -1);
    const signo = n < 0 || Object.is(n, -0) ? '-' : '';
    return signo + texto.slice(0, corte).replace(/\B(?=(\d{3})+$)/g, '.') + (decimales ? ',' + decimales : '');
  };
  Number.prototype.toLocaleString = function (_idioma?: unknown, op?: Intl.NumberFormatOptions) {
    return formato(Number(this), op);
  } as typeof Number.prototype.toLocaleString;
}

function completarOrden(): void {
  const menor = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const sinAcento = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  String.prototype.localeCompare = function (otro: string) {
    const [a, b] = [String(this), String(otro)];
    return (
      menor(sinAcento(a).toLowerCase(), sinAcento(b).toLowerCase()) ||
      menor(a.normalize('NFD').toLowerCase(), b.normalize('NFD').toLowerCase()) ||
      -menor(a, b) // a igualdad de letras, primero la minúscula
    );
  } as typeof String.prototype.localeCompare;
}

function completarFechas(): void {
  const Original = Date;
  const proto = Original.prototype as unknown as Record<string, (...a: number[]) => number>;
  const partes = ['FullYear', 'Month', 'Date', 'Day', 'Hours', 'Minutes', 'Seconds', 'Milliseconds'];
  const ms = proto.getTime;
  const fijar = proto.setTime;
  for (const p of partes) {
    const leer = proto[`getUTC${p}`];
    proto[`get${p}`] = function (this: Date) {
      return leer.call(new Original(ms.call(this) - DESFASE_MS));
    };
    const poner = proto[`setUTC${p}`];
    if (!poner) continue;
    proto[`set${p}`] = function (this: Date, ...a: number[]) {
      const d = new Original(ms.call(this) - DESFASE_MS);
      poner.apply(d, a);
      return fijar.call(this, d.getTime() + DESFASE_MS);
    };
  }
  proto.getTimezoneOffset = function (this: Date) {
    return Number.isNaN(ms.call(this)) ? NaN : DESFASE_MIN;
  };

  const leerTexto = (t: string): number => {
    const v = Original.parse(t);
    const conZona = /^\d{4}(-\d\d){0,2}$/.test(t.trim()) || /(Z|GMT|UTC|[+-]\d\d:?\d\d)\s*(\(.*\))?$/i.test(t.trim());
    return conZona ? v : v + DESFASE_MS;
  };
  const crear = (a: unknown[]): Date => {
    if (a.length === 0) return new Original();
    if (a.length === 1) {
      const v = a[0] instanceof Original ? a[0].getTime() : a[0];
      return new Original(typeof v === 'string' ? leerTexto(v) : (v as number));
    }
    return new Original(Original.UTC(...(a as [number, number])) + DESFASE_MS);
  };
  globalThis.Date = new Proxy(Original, {
    construct: (_o, a, nuevo) => {
      const d = crear(a);
      if (nuevo !== globalThis.Date) Object.setPrototypeOf(d, nuevo.prototype as object);
      return d;
    },
    get: (o, k) => (k === 'parse' ? (t: string) => leerTexto(String(t)) : Reflect.get(o, k)),
  });
}
