import '../src/services/zona.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { compararPorcentaje, compararPuntos, corteMesAnterior } from '../src/services/comparacion.ts';

test('el corte del mes anterior es el mismo día y hora', () => {
  const c = corteMesAnterior(new Date(2026, 11, 26, 16, 30));
  assert.equal(c.inicio.getTime(), new Date(2026, 10, 1).getTime());
  assert.equal(c.fin.getTime(), new Date(2026, 10, 26, 16, 30).getTime());
  assert.equal(c.periodo, '1–26 nov');
});
test('si el mes anterior es más corto se compara completo', () => {
  const c = corteMesAnterior(new Date(2026, 2, 31, 9));
  assert.equal(c.fin.getTime(), new Date(2026, 2, 1).getTime());
  assert.equal(c.periodo, '1–28 feb');
});
test('en enero se compara con diciembre del año pasado', () => {
  const c = corteMesAnterior(new Date(2027, 0, 1, 10));
  assert.equal(c.inicio.getTime(), new Date(2026, 11, 1).getTime());
  assert.equal(c.periodo, '1 dic');
});
test('la variación dice si subió, bajó o quedó igual, y no inventa un porcentaje sin base', () => {
  assert.deepEqual(compararPorcentaje(1125, 1000, '1–26 nov'), { tono: 'sube', cambio: '▲ 12,5 %', nota: 'frente a 1–26 nov' });
  assert.deepEqual(compararPorcentaje(500, 1000, '1–26 nov'), { tono: 'baja', cambio: '▼ 50,0 %', nota: 'frente a 1–26 nov' });
  assert.deepEqual(compararPorcentaje(1000, 1000, '1–26 nov'), { tono: 'igual', cambio: 'Igual', nota: 'frente a 1–26 nov' });
  assert.deepEqual(compararPorcentaje(500, 0, '1–26 nov'), { tono: 'igual', cambio: '', nota: 'Sin ventas en 1–26 nov' });
});
test('la conversión se compara en puntos y solo si hubo cotizaciones en los dos meses', () => {
  assert.deepEqual(compararPuntos(66.7, 60, '1–26 nov'), { tono: 'sube', cambio: '▲ 6,7 puntos', nota: 'frente a 1–26 nov' });
  assert.equal(compararPuntos(66.7, null, '1–26 nov').nota, 'Sin cotizaciones en 1–26 nov');
  assert.equal(compararPuntos(null, 60, '1–26 nov').nota, 'Sin cotizaciones este mes');
});
