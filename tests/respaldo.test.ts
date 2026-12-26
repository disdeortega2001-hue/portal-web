import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import JSZip from 'jszip';
import { abrir, archivos, cerrarTodo, CLAVE_ADMIN, comprar, datos, formPago, INVITADO, Navegador, PNG, urlPago, type Portal } from './ayudas.ts';

after(cerrarTodo);
async function admin(p: Portal) {
  const n = new Navegador(p);
  assert.equal((await n.ingresar('admin', CLAVE_ADMIN)).destino, '/gestion/tablero');
  return n;
}
async function descargar(p: Portal, n: Navegador, ruta: string) {
  const r = await fetch(p.url + ruta, { headers: { cookie: n.cookie } });
  assert.equal(r.status, 200);
  return Buffer.from(await r.arrayBuffer());
}
const subir = (n: Navegador, b: Buffer, nombre: string) => {
  const f = new FormData();
  f.set('archivo_respaldo', new Blob([b as any]), nombre);
  return n.pedir('/admin/respaldos/subir', { datos: f });
};

test('12. el respaldo completo lleva fotos y comprobantes, y otro portal los recupera', async () => {
  const p = await abrir();
  const a = await admin(p);
  const f = new FormData();
  for (const [k, v] of Object.entries({ codigo_fabrica: 'ZZ-1', nombre: 'Rolinera', marca: 'SKF', id_categoria: '1', precio: '12', activo: '1' })) f.set(k, v);
  f.set('imagen', new Blob([PNG as any], { type: 'image/png' }), 'a.png');
  await a.pedir('/admin/productos', { datos: f });
  const n = new Navegador(p);
  const { destino } = await comprar(n, INVITADO);
  await n.pedir(urlPago(destino), { datos: formPago('5', { nombre: 'c.png', tipo: 'image/png', datos: PNG }) });
  const d = await datos(p);
  const foto = d.productos.find((x: any) => x.codigo_fabrica === 'ZZ-1').imagen;
  const comp = d.pagos.at(-1).comprobante;
  const zip = await descargar(p, a, '/admin/respaldos/completo.zip');
  assert.deepEqual(Object.keys((await JSZip.loadAsync(zip)).files).filter((x) => !x.endsWith('/')).sort(), ['datos.json', `archivos/${foto}`, `archivos/${comp}`].sort());

  const q = await abrir();
  const b = await admin(q);
  assert.equal((await subir(b, zip, 'respaldo.zip')).destino, '/admin/respaldos');
  assert.match((await b.pedir('/admin/respaldos')).texto, /antes-de-restaurar/, 'se guarda lo que había');
  assert.ok((await datos(q)).productos.some((x: any) => x.codigo_fabrica === 'ZZ-1'));
  assert.deepEqual(fs.readFileSync(path.join(q.dir, 'public', foto)), PNG);
  assert.deepEqual(archivos(path.join(q.dir, 'data/comprobantes')), [path.basename(comp)]);
});

test('12. un respaldo .zip preparado con mala intención no escribe fuera de sus carpetas', async () => {
  const p = await abrir();
  const a = await admin(p);
  const z = await JSZip.loadAsync(await descargar(p, a, '/admin/respaldos/completo.zip'));
  z.file('archivos/uploads/../../server.png', PNG);
  z.file('archivos/otra/x.png', PNG);
  z.file('archivos/uploads/x.html', '<script>1</script>');
  z.file('archivos/uploads/y.png', '<script>1</script>');
  await subir(a, await z.generateAsync({ type: 'nodebuffer' }), 'r.zip');
  assert.deepEqual(archivos(path.join(p.dir, 'public/uploads')), []);
  assert.ok(!fs.existsSync(path.join(p.dir, 'server.png')));
});

test('12. un archivo que no es respaldo se rechaza sin tocar los datos', async () => {
  const p = await abrir();
  const a = await admin(p);
  const antes = (await datos(p)).productos.length;
  await subir(a, Buffer.from('no soy un zip'), 'r.zip');
  assert.match((await a.pedir('/admin/respaldos')).texto, /No se pudo leer/);
  assert.equal((await datos(p)).productos.length, antes);
});

test('13. solo se aceptan correos de Gmail y Hotmail', async () => {
  const p = await abrir();
  let i = 0;
  const registrar = (correo: string) => new Navegador(p).pedir('/registro', { datos: { ...INVITADO, numero_identificacion: String(7000000 + i++), correo, contrasena: 'Clave-Ana-11', contrasena_confirmacion: 'Clave-Ana-11' } });
  for (const c of ['ana@hotmail.com', 'Ana.Perez+1@gmail.com']) assert.equal((await registrar(c)).destino, '/mi-cuenta/pedidos', c);
  for (const c of ['ana@outlook.com', 'ventas@agro-llanos.com.ve', 'ana', 'ana@gmail', 'ana@@gmail.com', 'ana @gmail.com', 'ana@.com', '']) assert.equal((await registrar(c)).destino, '/registro', c);
});

test('13. si el pago no se puede reportar, no se pierde lo que el cliente escribió', async () => {
  const p = await abrir();
  const n = new Navegador(p);
  const { destino } = await comprar(n, INVITADO, 'pago_movil');
  const f = formPago('77.5', { nombre: 'c.heic', tipo: 'image/heic', datos: 'x' });
  f.set('referencia', '99887766');
  await n.pedir(urlPago(destino), { datos: f });
  const t = (await n.pedir(destino)).texto;
  assert.match(t, /value="99887766"/);
  assert.match(t, /value="77.5"/);
});
