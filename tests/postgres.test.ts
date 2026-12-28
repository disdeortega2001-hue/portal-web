// Necesita un Postgres vacío: PRUEBAS_DATABASE_URL=postgres://usuario@localhost:5432/postgres npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import pg from 'pg';
import { abrir, cerrarTodo, CLAVE_ADMIN, CLAVE_DEMO, comprar, formPago, INVITADO, Navegador, PNG, urlPago } from './ayudas.ts';

const RAIZ_BD = process.env.PRUEBAS_DATABASE_URL;
const op = { skip: !RAIZ_BD && 'falta PRUEBAS_DATABASE_URL' };
let n = 0;
async function bdNueva(): Promise<string> {
  const nombre = `rialto_prueba_${process.pid}_${n++}`;
  const c = new pg.Client({ connectionString: RAIZ_BD });
  await c.connect();
  await c.query(`CREATE DATABASE ${nombre}`);
  await c.end();
  const u = new URL(RAIZ_BD!);
  u.pathname = `/${nombre}`;
  return u.href;
}
async function consultar(url: string, sql: string): Promise<any[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const r = await c.query(sql);
  await c.end();
  return r.rows;
}
const estado = async (url: string) => (await consultar(url, 'SELECT datos FROM rialto7_estado WHERE id = 1'))[0].datos;
after(cerrarTodo);

test('9. lo que se hace en una copia del portal se ve enseguida en la otra', op, async () => {
  const url = await bdNueva();
  const [a, b] = await Promise.all([abrir({ DATABASE_URL: url }), abrir({ DATABASE_URL: url })]);
  const admin = new Navegador(a);
  assert.equal((await admin.ingresar('admin', CLAVE_ADMIN)).destino, '/gestion/tablero');
  await admin.pedir('/admin/categorias', { datos: { nombre: 'Rolineras' } });
  const mismoEnB = new Navegador(b);
  mismoEnB.cookie = admin.cookie;
  assert.match((await mismoEnB.pedir('/admin/categorias')).texto, /Rolineras/);
});

test('9. compras simultáneas en dos copias no se pierden ni repiten número', op, async () => {
  const url = await bdNueva();
  const copias = await Promise.all([abrir({ DATABASE_URL: url }), abrir({ DATABASE_URL: url })]);
  const antes = (await estado(url)).pedidos.length;
  const r = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    comprar(new Navegador(copias[i % 2]), { ...INVITADO, numero_identificacion: String(9000000 + i) }, 'efectivo', '5')));
  for (const x of r) assert.match(x.destino, /^\/pedido\//);
  const d = await estado(url);
  assert.equal(d.pedidos.length, antes + 12);
  assert.equal(new Set(d.pedidos.map((p: any) => p.codigo)).size, d.pedidos.length);
  assert.equal(d.clientes.filter((c: any) => c.identificacion.startsWith('V-90000')).length, 12);
});

test('9. dos compradores no se llevan la misma última unidad', op, async () => {
  const url = await bdNueva();
  const copias = await Promise.all([abrir({ DATABASE_URL: url }), abrir({ DATABASE_URL: url })]);
  const prod = (await estado(url)).productos.find((p: any) => p.id === 5);
  const r = await Promise.all([0, 1].map((i) =>
    comprar(new Navegador(copias[i]), { ...INVITADO, numero_identificacion: String(9100000 + i) }, 'efectivo', '5', String(prod.stock))));
  assert.equal(r.filter((x) => /^\/pedido\//.test(x.destino)).length, 1);
});

test('9. la respuesta llega cuando el dato ya está guardado, aunque el servidor muera después', op, async () => {
  const url = await bdNueva();
  const p = await abrir({ DATABASE_URL: url });
  const c = await comprar(new Navegador(p), INVITADO);
  await p.cerrar();
  const id = Number(c.destino.match(/\d+/)![0]);
  assert.ok((await estado(url)).pedidos.some((x: any) => x.id === id));
});

test('9. fotos, comprobantes y respaldos quedan en la base de datos, no en el disco', op, async () => {
  const url = await bdNueva();
  const a = await abrir({ DATABASE_URL: url });
  const inv = new Navegador(a);
  const { destino } = await comprar(inv, INVITADO);
  await inv.pedir(urlPago(destino), { datos: formPago('10', { nombre: 'r.png', tipo: 'image/png', datos: PNG }) });
  const adm = new Navegador(a);
  await adm.ingresar('admin', CLAVE_ADMIN);
  const f = new FormData();
  for (const [k, v] of Object.entries({ codigo_fabrica: 'T-1', nombre: 'Prueba', marca: 'Vicon', precio: '5', stock: '1', id_categoria: '1', activo: '1' })) f.set(k, v);
  f.set('imagen', new Blob([PNG as any]), 'foto.png');
  await adm.pedir('/admin/productos', { datos: f });
  await adm.pedir('/admin/respaldos', { metodo: 'POST' });
  const d = await estado(url);
  assert.ok(!fs.existsSync(path.join(a.dir, 'data')));
  assert.ok(!fs.existsSync(path.join(a.dir, 'public/uploads')));

  const b = await abrir({ DATABASE_URL: url });
  const enB = new Navegador(b);
  enB.cookie = adm.cookie;
  const foto = await new Navegador(b).pedir('/' + d.productos.at(-1).imagen);
  assert.equal(foto.estado, 200);
  assert.equal(foto.cab.get('content-type'), 'image/png');
  const comp = await enB.pedir(`/gestion/pagos/${d.pagos.at(-1).id}/comprobante`);
  assert.equal(comp.estado, 200);
  assert.equal((await new Navegador(b).pedir('/' + d.pagos.at(-1).comprobante)).estado, 404);
  const nombre = (await enB.pedir('/admin/respaldos')).texto.match(/respaldo-rialto7-[\w-]+\.json/)![0];
  assert.ok(JSON.parse((await enB.pedir(`/admin/respaldos/${nombre}`)).texto).productos.length > 10);
});

test('9. los reportes y el bloqueo de intentos también quedan guardados para todas las copias', op, async () => {
  const url = await bdNueva();
  const [a, b] = await Promise.all([abrir({ DATABASE_URL: url, DATOS_DEMO: '1' }), abrir({ DATABASE_URL: url, DATOS_DEMO: '1' })]);
  const dir = new Navegador(a);
  await dir.ingresar('directivo@rialto7.test', CLAVE_DEMO);
  const antes = (await estado(url)).reportes.length;
  assert.equal((await dir.pedir('/gestion/reportes')).estado, 200);
  assert.equal((await estado(url)).reportes.length, antes + 1);
  for (let i = 0; i < 5; i++) await new Navegador(i % 2 ? a : b).ingresar('vendedor@rialto7.test', 'mala');
  assert.equal((await new Navegador(b).ingresar('vendedor@rialto7.test', CLAVE_DEMO)).destino, '/ingresar');
});

test('9. la primera publicación trae el catálogo sin clientes ni ventas inventadas', op, async () => {
  const url = await bdNueva();
  const p = await abrir({ DATABASE_URL: url });
  const d = await estado(url);
  assert.equal(d.productos.length, 17);
  for (const k of ['clientes', 'cotizaciones', 'pedidos', 'pagos', 'movimientos', 'reportes']) assert.equal(d[k].length, 0, k);
  assert.ok(!d.usuarios.some((u: any) => u.rol === 'cliente'));
  const c = await comprar(new Navegador(p), INVITADO);
  assert.match(c.destino, /^\/pedido\/1\?/);
});

test('14. un portal recién publicado en la nube nace privado', op, async () => {
  const p = await abrir({ DATABASE_URL: await bdNueva(), PORTAL_ABIERTO: '' });
  assert.equal((await new Navegador(p).pedir('/catalogo')).estado, 403);
  const a = new Navegador(p);
  assert.equal((await a.ingresar('admin', CLAVE_ADMIN)).destino, '/gestion/tablero');
  assert.match((await a.pedir('/admin/configuracion')).texto, /\/enlace\/[A-Za-z0-9_-]{16,}/);
});

test('14. las tablas no se pueden leer desde la API pública de Supabase', op, async () => {
  const url = await bdNueva();
  await abrir({ DATABASE_URL: url });
  const filas = await consultar(url, "SELECT relname, relrowsecurity FROM pg_class WHERE relkind = 'r' AND relname LIKE 'rialto7_%'");
  assert.equal(filas.length, 3);
  for (const t of filas) assert.equal(t.relrowsecurity, true, t.relname);
});

test('15. usa la base que Wasmer entrega en partes (DB_HOST, DB_NAME...)', op, async () => {
  const url = new URL(await bdNueva());
  const p = await abrir({
    DB_HOST: url.hostname, DB_PORT: url.port, DB_NAME: url.pathname.slice(1),
    DB_USERNAME: decodeURIComponent(url.username), DB_PASSWORD: 'cl@ve:/?#%', PORTAL_ABIERTO: '',
  });
  assert.match(p.log(), /persistencia: postgres/);
  assert.equal((await estado(url.href)).productos.length, 17);
});
