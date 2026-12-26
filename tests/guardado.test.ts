import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { abrir, archivos, cerrarTodo, CLAVE_ADMIN, comprar, formPago, INVITADO, Navegador, PNG, urlPago, type Portal } from './ayudas.ts';

after(cerrarTodo);
const ruta = (p: Portal) => path.join(p.dir, 'data/rialto7-db.json');
/** Lo que hay en el disco en este instante, sin esperar: si no está aquí, un apagón lo perdería. */
const disco = (p: Portal): any => JSON.parse(fs.readFileSync(ruta(p), 'utf8'));
const conArchivo = (campos: Record<string, string>, nombre: string) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(campos)) f.set(k, v);
  f.set(nombre, new Blob([PNG as any], { type: 'image/png' }), 'foto.png');
  return f;
};
async function comoAdmin(p: Portal, clave = CLAVE_ADMIN) {
  const n = new Navegador(p);
  assert.equal((await n.ingresar('admin', clave)).destino, '/gestion/tablero');
  return n;
}

test('10. cada acción queda en el disco antes de responder y sigue ahí tras un apagón', async () => {
  const p = await abrir();
  const a = await comoAdmin(p);
  const hacer = async (metodo: string, url: string, datos: Record<string, string> | FormData, ver: (d: any) => unknown) => {
    const r = await a.pedir(url, { metodo, datos });
    assert.ok(r.estado < 400, `${metodo} ${url} → ${r.estado}`);
    assert.ok(ver(disco(p)), `no se guardó: ${metodo} ${url}`);
    return r;
  };
  const por = (l: any[], k: string, v: unknown) => l.find((x) => x[k] === v);

  // Perfiles
  await hacer('POST', '/admin/usuarios', { nombre: 'Luisa Prueba', correo: 'luisa@gmail.com', contrasena: 'Clave-Luisa-1', rol: 'vendedor', cedula: 'V-20111222', telefono: '04141112233', cargo: 'Caja', departamento: 'Ventas' }, (d) => por(d.usuarios, 'correo', 'luisa@gmail.com'));
  const luisa = por(disco(p).usuarios, 'correo', 'luisa@gmail.com').id;
  const ficha = { nombre: 'Luisa Cambiada', correo: 'luisa2@gmail.com', cedula: 'V-20111333', telefono: '04149998877', cargo: 'Gerente', departamento: 'Mostrador', direccion: 'Calle 5', fecha_ingreso: '2025-03-04', notas: 'Turno de la mañana', rol: 'administrativo', estado: 'activo' };
  await hacer('PUT', `/admin/usuarios/${luisa}/perfil`, ficha, (d) => {
    const u = por(d.usuarios, 'id', luisa);
    return Object.entries({ ...ficha, telefono: '0414-9998877' }).every(([k, v]) => k === 'fecha_ingreso' ? u[k].startsWith(v) : k === 'telefono' ? u[k].replace(/\D/g, '') === '04149998877' : u[k] === v);
  });
  await hacer('PUT', `/admin/usuarios/${luisa}`, { rol: 'directivo', estado: 'activo' }, (d) => por(d.usuarios, 'id', luisa).rol === 'directivo');
  const antes = por(disco(p).usuarios, 'id', luisa).contrasenaHash;
  await hacer('POST', `/admin/usuarios/${luisa}/contrasena`, { nueva_contrasena: 'Clave-Luisa-2' }, (d) => por(d.usuarios, 'id', luisa).contrasenaHash !== antes);
  await hacer('POST', `/admin/usuarios/${luisa}/codigos-respaldo`, {}, (d) => por(d.usuarios, 'id', luisa).codigosRespaldoHashes.length === 1);
  const yo = por(disco(p).usuarios, 'rol', 'admin').id;
  await hacer('PUT', `/admin/usuarios/${yo}/perfil`, { nombre: 'Disney Prueba', correo: 'duena@gmail.com', cedula: 'V-11222333', cargo: 'Dirección', telefono: '' }, (d) => por(d.usuarios, 'id', yo).nombre === 'Disney Prueba');
  await hacer('POST', '/cambiar-contrasena', { contrasena_actual: CLAVE_ADMIN, nueva_contrasena: 'Clave-Nueva-55', nueva_contrasena_confirmacion: 'Clave-Nueva-55' }, () => true);

  // Clientes
  await hacer('POST', '/gestion/clientes', INVITADO, (d) => por(d.clientes, 'identificacion', 'V-9876543'));
  const cli = por(disco(p).clientes, 'identificacion', 'V-9876543').id;
  await hacer('PUT', `/gestion/clientes/${cli}`, { ...INVITADO, nombre: 'Ana Cambiada' }, (d) => por(d.clientes, 'id', cli).nombre === 'Ana Cambiada');
  await hacer('POST', `/gestion/clientes/${cli}/notas`, { categoria: 'general', texto: 'Paga puntual' }, (d) => por(d.clientes, 'id', cli).notas.length === 1);
  await hacer('PUT', `/gestion/clientes/${cli}/credito`, { credito_habilitado: '1', limite_credito: '900', plazo_credito_dias: '20' }, (d) => por(d.clientes, 'id', cli).limite_credito === 900);

  // Catálogo, tasa y configuración
  await hacer('POST', '/admin/categorias', { nombre: 'Rolineras' }, (d) => por(d.categorias, 'nombre', 'Rolineras'));
  const cat = por(disco(p).categorias, 'nombre', 'Rolineras').id;
  await hacer('PUT', `/admin/categorias/${cat}`, { nombre: 'Rolineras y sellos' }, (d) => por(d.categorias, 'id', cat).nombre === 'Rolineras y sellos');
  const prodDatos = { codigo_fabrica: 'ZZ-1', nombre: 'Rolinera', marca: 'SKF', id_categoria: String(cat), precio: '12.5', stock: '9', activo: '1' };
  await hacer('POST', '/admin/productos', conArchivo(prodDatos, 'imagen'), (d) => por(d.productos, 'codigo_fabrica', 'ZZ-1')?.stock === 9);
  const prod = por(disco(p).productos, 'codigo_fabrica', 'ZZ-1');
  assert.ok(fs.existsSync(path.join(p.dir, 'public', prod.imagen)), 'la foto del producto');
  await hacer('PUT', `/admin/productos/${prod.id}`, conArchivo({ ...prodDatos, precio: '15' }, 'imagen'), (d) => por(d.productos, 'id', prod.id).precio === 15);
  await hacer('POST', '/gestion/inventario/movimientos', { id_producto: String(prod.id), tipo: 'entrada', cantidad: '4', motivo: 'Compra' }, (d) => por(d.productos, 'id', prod.id).stock === 13);
  await hacer('PUT', '/admin/tasa', { tasa_cambio: '321.45' }, (d) => d.config.find((x: any) => x[0] === 'tasa_cambio')[1].valor === '321.45');
  await hacer('PUT', '/admin/configuracion', { porcentaje_iva: '16', porcentaje_igtf: '3', umbral_stock_bajo: '7', telefono_whatsapp: '04141234567', efectivo_activo: '1', pago_movil_activo: '1', pago_movil_banco: 'Mercantil', pago_movil_telefono: '04141234567', pago_movil_documento: 'J-12345678-9' }, (d) => d.config.find((x: any) => x[0] === 'pago_movil_documento')[1].valor === 'J-12345678-9');

  // Venta de mostrador completa
  const v = await hacer('POST', '/gestion/pedidos', { id_cliente: String(cli), moneda_pago: 'USD', 'items[0][id_producto]': String(prod.id), 'items[0][cantidad]': '2' }, (d) => d.pedidos.some((x: any) => x.id_cliente === cli));
  const ped = Number(v.destino.split('/').pop());
  await hacer('POST', `/gestion/pedidos/${ped}/pagos`, { metodo: 'efectivo', monto: '10' }, (d) => d.pagos.some((x: any) => x.id_pedido === ped));
  await hacer('POST', `/gestion/pedidos/${ped}/confirmar`, {}, (d) => por(d.pedidos, 'id', ped).estado === 'confirmado' && por(d.productos, 'id', prod.id).stock === 11);
  await hacer('POST', `/gestion/pedidos/${ped}/entregar`, { recibido_por: 'Pedro' }, (d) => por(d.pedidos, 'id', ped).recibido_por === 'Pedro');
  await hacer('POST', '/admin/respaldos', {}, (d) => d.registros.some((x: any) => x.accion === 'Respaldo'));

  // Portal público: compra con comprobante y cuenta nueva
  const n = new Navegador(p);
  const { destino } = await comprar(n, { ...INVITADO, numero_identificacion: '7654321' });
  assert.match(destino, /^\/pedido\//);
  const web = Number(destino.match(/\d+/)![0]);
  assert.ok(por(disco(p).pedidos, 'id', web), 'la compra en línea');
  await n.pedir(urlPago(destino), { datos: formPago('5', { nombre: 'c.png', tipo: 'image/png', datos: PNG }) });
  const pago = disco(p).pagos.find((x: any) => x.id_pedido === web);
  assert.ok(pago && archivos(path.join(p.dir, 'data/comprobantes')).includes(path.basename(pago.comprobante)), 'el comprobante');
  await hacer('POST', `/gestion/pagos/${pago.id}/verificar`, {}, (d) => por(d.pagos, 'id', pago.id).estado === 'verificado');
  const c = new Navegador(p);
  assert.equal((await c.pedir('/registro', { datos: { ...INVITADO, numero_identificacion: '5554443', correo: 'cliente9@gmail.com', contrasena: 'Clave-Cliente-1', contrasena_confirmacion: 'Clave-Cliente-1' } })).destino, '/mi-cuenta/pedidos');
  assert.ok(por(disco(p).usuarios, 'correo', 'cliente9@gmail.com'), 'la cuenta del cliente');

  // Apagón: el proceso muere sin avisar
  const final = disco(p);
  // Al leer, los campos que faltaban quedan vacíos: no cuenta como diferencia
  const sinVacios = (l: any[]) => l.map((x) => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== null && !(Array.isArray(v) && v.length === 0))));
  await p.cerrar();
  const q = await abrir({}, p.dir);
  const b = await comoAdmin(q, 'Clave-Nueva-55');
  const vuelto = JSON.parse((await b.pedir('/admin/respaldos/actual.json')).texto);
  for (const k of ['usuarios', 'categorias', 'productos', 'clientes', 'cotizaciones', 'pedidos', 'detallePedidos', 'pagos', 'movimientos']) assert.deepEqual(sinVacios(vuelto[k]), sinVacios(final[k]), k);
  const sinTasa = (l: any[]) => l.filter(([k]) => !k.startsWith('tasa_'));
  assert.deepEqual(sinTasa(vuelto.config), sinTasa(final.config));
  assert.match((await b.pedir('/admin/respaldos')).texto, /respaldo-rialto7-/);
  assert.equal((await new Navegador(q).ingresar('luisa2@gmail.com', 'Clave-Luisa-2')).destino, '/gestion/tablero');
  assert.equal((await new Navegador(q).ingresar('admin', CLAVE_ADMIN)).destino, '/ingresar', 'la clave vieja no vuelve al reiniciar');
});

for (const [caso, danar] of [
  ['vacío', (f: string) => fs.writeFileSync(f, '')],
  ['cortado', (f: string) => fs.writeFileSync(f, fs.readFileSync(f, 'utf8').slice(0, 5000))],
  ['borrado', (f: string) => fs.rmSync(f)],
] as const) {
  test(`10. si un apagón deja el archivo de datos ${caso}, se recupera la copia anterior`, async () => {
    const p = await abrir();
    const a = await comoAdmin(p);
    await a.pedir('/admin/categorias', { datos: { nombre: 'Rolineras' } });
    await a.pedir('/admin/categorias', { datos: { nombre: 'Correas' } });
    await p.cerrar();
    danar(ruta(p));
    const q = await abrir({}, p.dir);
    assert.match((await (await comoAdmin(q)).pedir('/admin/categorias')).texto, /Rolineras/);
  });
}

test('10. si no queda ninguna copia legible, el portal no arranca ni pisa el archivo dañado', async () => {
  const p = await abrir();
  await p.cerrar();
  for (const f of fs.readdirSync(path.join(p.dir, 'data'), { recursive: true }) as string[]) {
    const completo = path.join(p.dir, 'data', f);
    if (f.includes('rialto7-db') || f.includes('copias')) fs.statSync(completo).isFile() && fs.writeFileSync(completo, '{"usuarios":[');
  }
  await assert.rejects(abrir({}, p.dir), /No se pudo leer/);
  assert.equal(fs.readFileSync(ruta(p), 'utf8'), '{"usuarios":[');
});

test('10. si el disco falla, el portal lo dice en vez de responder «guardado»', async () => {
  const p = await abrir();
  const a = await comoAdmin(p);
  // Una carpeta con el nombre del temporal impide escribir (los permisos no frenan a root)
  fs.mkdirSync(ruta(p) + '.tmp');
  const r = await a.pedir('/admin/categorias', { datos: { nombre: 'Rolineras' } });
  assert.equal(r.estado, 503);
  assert.match(r.texto, /No se pudo guardar/);
  fs.rmdirSync(ruta(p) + '.tmp');
  await a.pedir('/admin/categorias', { datos: { nombre: 'Correas' } });
  assert.deepEqual(disco(p).categorias.slice(-2).map((c: any) => c.nombre), ['Rolineras', 'Correas']);
});

test('10. cada día se guarda una copia aparte y se conservan las 30 últimas', async () => {
  const p = await abrir();
  const copias = path.join(p.dir, 'data/copias');
  assert.equal(archivos(copias).length, 1);
  await p.cerrar();
  for (let i = 1; i <= 35; i++) fs.copyFileSync(path.join(copias, archivos(copias)[0]), path.join(copias, `rialto7-2020-01-${String(i).padStart(2, '0')}.json`));
  fs.rmSync(path.join(copias, archivos(copias).at(-1)!));
  await abrir({}, p.dir);
  assert.equal(archivos(copias).length, 30);
});
