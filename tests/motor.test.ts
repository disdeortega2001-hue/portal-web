import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';

// El motor de Wasmer no conoce zonas horarias ni formatos regionales. Se compara lo que hace Node en Caracas
// con lo que hace un motor en UTC al que solo lo ayuda src/services/motor.ts.
const MOTOR = path.resolve(import.meta.dirname, '../src/services/motor.ts');
const GUION = `
const s = [];
for (const n of [0, 5, 999.5, 1234.5, 1234567.5, -1234.5, 1.005, 0.125, 2.675, 0.1 + 0.2, 1e15, 1e-7, -0.001, 948.97, 99999.995, NaN])
  for (const op of [undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }, { minimumFractionDigits: 1, maximumFractionDigits: 1 }, { minimumFractionDigits: 0, maximumFractionDigits: 0 }])
    s.push(n.toLocaleString('es-VE', op));
let x = 1790000000000;
for (let i = 0; i < 300; i++) { x += 86400000 / 7 + i * 1000; const n = (x % 98765432) / 1000; s.push(n.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const d = new Date(x); s.push([d.getFullYear(), d.getMonth(), d.getDate(), d.getDay(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds(), d.getTimezoneOffset()].join());
  s.push(new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString(), new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999).getTime());
  for (const f of [(e) => e.setHours(0, 0, 0, 0), (e) => e.setDate(1), (e) => e.setDate(e.getDate() - 31), (e) => e.setMonth(e.getMonth() - 1), (e) => e.setFullYear(2027), (e) => e.setMinutes(75), (e) => e.setSeconds(5, 3), (e) => e.setMilliseconds(1500)]) { const e = new Date(x); s.push(f(e) === e.getTime(), e.toISOString()); }
}
for (const t of ['2026-12-28', '2026-12-28T02:30', '2026-12-28T02:30:00.5', '2026-12-28T02:30:00Z', '2026-12-28T02:30:00-04:00', 'Mon, 28 Dec 2026 02:30:00 GMT', 'Dec 28, 2026 10:00', 'nada'])
  s.push(new Date(t).getTime(), Date.parse(t));
s.push(new Date(2026, 0).getTime(), new Date(5).getTime(), new Date(new Date(7)).getTime(), new Date() instanceof Date, typeof Date(), Date.UTC(2026, 0, 1), Math.abs(Date.now() - new Date().getTime()) < 50);
s.push(['Ñame', 'Oso', 'Árbol', 'bala', 'Nuez', 'arbol', 'Arbol', 'Tornillo 10', 'Tornillo 2', 'Cinta', 'cinta', '3/4 Llave', 'Aceite 20W-50', 'Aceite'].sort((a, b) => a.localeCompare(b)).join('|'));
console.log(JSON.stringify(s));
`;
const correr = (tz: string, previo = '') =>
  JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', previo + GUION], { env: { ...process.env, TZ: tz }, encoding: 'utf8' }));

test('16. fechas, montos y orden alfabético salen igual en un motor sin zona horaria ni idiomas', () => {
  const real = correr('America/Caracas');
  const sinAyuda = `Number.prototype.toLocaleString = function () { return String(this); }; String.prototype.localeCompare = function (b) { return this < b ? -1 : this > b ? 1 : 0; };`;
  const ayudado = correr('UTC', `${sinAyuda} (await import(${JSON.stringify('file://' + MOTOR)})).completarMotor();`);
  assert.deepEqual(ayudado, real);
});

test('16. en una computadora normal no se toca nada', () => {
  const r = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
    `const D = Date, n = Number.prototype.toLocaleString, c = String.prototype.localeCompare, h = Date.prototype.getHours;
     (await import(${JSON.stringify('file://' + MOTOR)})).completarMotor();
     console.log(D === Date && n === Number.prototype.toLocaleString && c === String.prototype.localeCompare && h === Date.prototype.getHours);`],
    { env: { ...process.env, TZ: 'America/Caracas' }, encoding: 'utf8' });
  assert.equal(r.trim(), 'true');
});
