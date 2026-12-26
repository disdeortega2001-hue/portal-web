import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { abrir, cerrarTodo, CLAVE_ADMIN, datos, Navegador, type Portal } from './ayudas.ts';

after(cerrarTodo);
async function admin(p: Portal) {
  const n = new Navegador(p);
  assert.equal((await n.ingresar('admin', CLAVE_ADMIN)).destino, '/gestion/tablero');
  return n;
}
const enlaceDe = (t: string) => new URL(t.match(/https?:\/\/[^"'\s]+\/enlace\/[A-Za-z0-9_-]+/)![0]).pathname;
const privado = (a: Navegador, modo = '1') => a.pedir('/admin/configuracion/privacidad', { metodo: 'PUT', datos: { portal_privado: modo } });

test('14. en modo privado solo entra quien abre el enlace', async () => {
  const p = await abrir();
  assert.equal((await new Navegador(p).pedir('/catalogo')).estado, 200, 'por defecto en esta computadora está abierto');
  const a = await admin(p);
  await privado(a);
  for (const r of ['/', '/catalogo', '/productos/3', '/registro', '/carrito', '/productos/3/stock']) {
    const x = await new Navegador(p).pedir(r);
    assert.equal(x.estado, 403, r);
    assert.doesNotMatch(x.texto, /USD|0503060210R/, r);
    assert.match(x.cab.get('x-robots-tag') ?? '', /noindex/);
  }
  assert.equal((await new Navegador(p).pedir('/ingresar')).estado, 200, 'el personal puede entrar');
  const enlace = enlaceDe((await a.pedir('/admin/configuracion')).texto);
  const v = new Navegador(p);
  assert.equal((await v.pedir(enlace)).destino, '/');
  assert.equal((await v.pedir('/catalogo')).estado, 200);
  assert.equal((await v.pedir('/carrito/3', { datos: { cantidad: '1' } })).estado < 400, true);
  assert.equal((await new Navegador(p).pedir('/enlace/inventado')).estado, 403);
  assert.match((await v.pedir('/gestion/tablero')).destino, /ingresar/, 'el enlace no abre el panel');
});

test('14. al cambiar el enlace, el anterior deja de servir', async () => {
  const p = await abrir();
  const a = await admin(p);
  await privado(a);
  const viejo = enlaceDe((await a.pedir('/admin/configuracion')).texto);
  const v = new Navegador(p);
  await v.pedir(viejo);
  await a.pedir('/admin/configuracion/enlace', { datos: {} });
  assert.equal((await v.pedir('/catalogo')).estado, 403);
  assert.equal((await v.pedir(viejo)).estado, 403);
  await v.pedir(enlaceDe((await a.pedir('/admin/configuracion')).texto));
  assert.equal((await v.pedir('/catalogo')).estado, 200);
  await privado(a, '0');
  assert.equal((await new Navegador(p).pedir('/catalogo')).estado, 200);
});

test('14. restaurar un respaldo no vuelve público un portal privado', async () => {
  const p = await abrir();
  const a = await admin(p);
  const json = (await a.pedir('/admin/respaldos/actual.json')).texto;
  await privado(a);
  const f = new FormData();
  f.set('archivo_respaldo', new Blob([json]), 'r.json');
  await a.pedir('/admin/respaldos/subir', { datos: f });
  assert.equal((await new Navegador(p).pedir('/catalogo')).estado, 403);
  assert.equal(new Map<string, any>((await datos(p)).config).get('portal_privado').valor, '1');
});

test('14. un vendedor no puede abrir ni cerrar el portal', async () => {
  const p = await abrir();
  const n = new Navegador(p);
  await n.ingresar('vendedor@rialto7.test', 'Rialto7*2024');
  await privado(n);
  assert.equal((await new Navegador(p).pedir('/catalogo')).estado, 200);
});
