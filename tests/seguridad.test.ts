import net from 'node:net';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import bcrypt from 'bcryptjs';
import { abrir, AJENO, archivos, cerrarTodo, CLAVE_ADMIN, CLAVE_DEMO, comprar, datos, formPago, INVITADO, Navegador, PNG, urlPago } from './ayudas.ts';

after(cerrarTodo);

test('1. admin/admin no entra y la clave de ADMIN_PASSWORD sí', async () => {
  const p = await abrir();
  assert.equal((await new Navegador(p).ingresar('admin', 'admin')).destino, '/ingresar');
  assert.equal((await new Navegador(p).ingresar('admin', CLAVE_ADMIN)).destino, '/gestion/tablero');
});

test('1. sin ADMIN_PASSWORD se genera una clave propia, se muestra una vez y sigue sirviendo al reiniciar', async () => {
  const p = await abrir({ ADMIN_PASSWORD: '' });
  const clave = p.log().match(/Clave inicial de admin: (\S+)/)?.[1];
  assert.ok(clave && clave.length >= 12, p.log());
  await datos(p);
  await p.cerrar();
  const p2 = await abrir({ ADMIN_PASSWORD: '' }, p.dir);
  assert.doesNotMatch(p2.log(), /Clave inicial/);
  assert.equal((await new Navegador(p2).ingresar('admin', clave)).destino, '/gestion/tablero');
});

test('1. una base que ya tenía admin/admin queda corregida al arrancar y al restaurar un respaldo viejo', async () => {
  const p = await abrir();
  const viejo = await datos(p);
  await p.cerrar();
  viejo.usuarios.find((u: any) => u.rol === 'admin').contrasenaHash = bcrypt.hashSync('admin', 4);
  fs.writeFileSync(path.join(p.dir, 'data/rialto7-db.json'), JSON.stringify(viejo));
  const p2 = await abrir({}, p.dir);
  const adm = new Navegador(p2);
  assert.equal((await adm.ingresar('admin', CLAVE_ADMIN)).destino, '/gestion/tablero');
  const f = new FormData();
  f.set('archivo_respaldo', new Blob([JSON.stringify(viejo)]), 'viejo.json');
  await adm.pedir('/admin/respaldos/subir', { datos: f });
  assert.equal((await new Navegador(p2).ingresar('admin', 'admin')).destino, '/ingresar');
  assert.equal((await new Navegador(p2).ingresar('admin', CLAVE_ADMIN)).destino, '/gestion/tablero');
});

test('1. las claves de demostración solo sirven si CLAVES_DEMO=1', async () => {
  const cerrado = await abrir({ CLAVES_DEMO: '' });
  assert.equal((await new Navegador(cerrado).ingresar('directivo@rialto7.test', CLAVE_DEMO)).destino, '/ingresar');
  const demo = await abrir();
  assert.equal((await new Navegador(demo).ingresar('directivo@rialto7.test', CLAVE_DEMO)).destino, '/gestion/tablero');
});

test('1. un enlace firmado con la clave publicada en GitHub no abre pedidos', async () => {
  const p = await abrir();
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const sig = crypto.createHmac('sha256', 'rialto7-dev-signing-key-local').update(`/pedido/1|${exp}`).digest('hex').slice(0, 32);
  assert.equal((await new Navegador(p).pedir(`/pedido/1?exp=${exp}&sig=${sig}`)).estado, 403);
});

test('2. al quinto fallo se bloquea la cuenta, aunque se falsifique la IP, sin afectar a otras', async () => {
  const p = await abrir();
  const n = new Navegador(p);
  for (let i = 0; i < 5; i++) await n.ingresar('directivo@rialto7.test', 'mala', { 'x-forwarded-for': `10.0.0.${i}, 200.1.1.1` });
  const r = await n.ingresar('directivo@rialto7.test', CLAVE_DEMO, { 'x-forwarded-for': '10.0.0.99, 200.1.1.1' });
  assert.equal(r.destino, '/ingresar');
  assert.match((await n.pedir('/ingresar')).texto, /Demasiados intentos/);
  // La misma cuenta escrita como cédula comparte el bloqueo
  assert.equal((await n.ingresar('V-11420315', CLAVE_DEMO, { 'x-forwarded-for': '200.1.1.1' })).destino, '/ingresar');
  assert.equal((await new Navegador(p).ingresar('vendedor@rialto7.test', CLAVE_DEMO, { 'x-forwarded-for': '200.1.1.1' })).destino, '/gestion/tablero');
});

test('2. al ingresar cambia la sesión y se conserva el carrito', async () => {
  const p = await abrir();
  const n = new Navegador(p);
  await n.pedir('/carrito/3', { datos: { cantidad: '1' } });
  const antes = n.cookie;
  await n.ingresar('cliente@rialto7.test', CLAVE_DEMO);
  assert.notEqual(n.cookie, antes);
  assert.match((await n.pedir('/carrito')).texto, /0503060210R/);
});

test('3. comprar o cotizar sin cuenta con el RIF de otro no cambia ni muestra sus datos', async () => {
  const p = await abrir();
  const original = (await datos(p)).clientes[0];
  const n = new Navegador(p);
  const compra = await comprar(n, AJENO);
  assert.match(compra.destino, /^\/pedido\//);
  const pagina = (await n.pedir(compra.destino.replace('?', '/comprobante?'))).texto;
  assert.doesNotMatch(pagina, /Finca El Samán|0414-4561230/);
  await n.pedir('/carrito/3', { datos: { cantidad: '1' } });
  const cot = await n.pedir('/cotizaciones', { datos: AJENO });
  const vista = (await n.pedir(cot.destino)).texto;
  assert.match(vista, /0414-0000000/);
  assert.doesNotMatch(vista, /Finca El Samán|0414-4561230/);
  const c = (await datos(p)).clientes[0];
  for (const k of ['nombre', 'telefono', 'correo', 'direccion']) assert.equal(c[k], original[k]);
  // El personal ve los datos que escribió el comprador para poder contactarlo
  const v = new Navegador(p);
  await v.ingresar('vendedor@rialto7.test', CLAVE_DEMO);
  const idPed = compra.destino.match(/\d+/)![0];
  const idCot = cot.destino.match(/\d+/)![0];
  assert.match((await v.pedir(`/gestion/pedidos/${idPed}`)).texto, /0414-0000000/);
  assert.match((await v.pedir(`/gestion/cotizaciones/${idCot}`)).texto, /0414-0000000/);
});

test('3. sin cuenta no se puede comprar a crédito', async () => {
  const p = await abrir();
  const antes = (await datos(p)).pedidos.length;
  assert.equal((await comprar(new Navegador(p), AJENO, 'credito_usd')).destino, '/comprar');
  assert.equal((await datos(p)).pedidos.length, antes);
});

test('3. un cliente con cuenta y crédito disponible sigue comprando a crédito', async () => {
  const p = await abrir();
  const n = new Navegador(p);
  await n.ingresar('cliente@rialto7.test', CLAVE_DEMO);
  assert.match((await comprar(n, {}, 'credito_usd')).destino, /^\/mi-cuenta\/pedidos\//);
  assert.equal((await datos(p)).pedidos.at(-1).a_credito, true);
});

test('3. un cliente nuevo sin cuenta sigue pudiendo comprar', async () => {
  const p = await abrir();
  assert.match((await comprar(new Navegador(p), INVITADO)).destino, /^\/pedido\//);
  assert.ok((await datos(p)).clientes.some((c: any) => c.identificacion === 'V-9876543' && c.nombre === 'Ana Prueba'));
});

test('4. nadie sube archivos a un pedido ajeno', async () => {
  const p = await abrir();
  const r = await new Navegador(p).pedir('/pedido/1/pago', { datos: formPago('10', { nombre: 'x.png', tipo: 'image/png', datos: PNG }) });
  assert.equal(r.estado, 403);
  assert.deepEqual([...archivos(path.join(p.dir, 'public/uploads')), ...archivos(path.join(p.dir, 'data/comprobantes'))], []);
});

test('4. una página web disfrazada de imagen se rechaza', async () => {
  const p = await abrir();
  const n = new Navegador(p);
  const { destino } = await comprar(n, INVITADO);
  const antes = (await datos(p)).pagos.length;
  await n.pedir(urlPago(destino), { datos: formPago('10', { nombre: 'x.png', tipo: 'image/png', datos: '<script>1</script>' }) });
  assert.match((await n.pedir(destino)).texto, /JPG, PNG, WEBP o PDF/);
  assert.equal((await datos(p)).pagos.length, antes);
  assert.deepEqual([...archivos(path.join(p.dir, 'public/uploads')), ...archivos(path.join(p.dir, 'data/comprobantes'))], []);
});

test('4. un archivo de más de 4 MB da un aviso claro', async () => {
  const p = await abrir();
  const n = new Navegador(p);
  const { destino } = await comprar(n, INVITADO);
  const r = await n.pedir(urlPago(destino), { datos: formPago('10', { nombre: 'x.png', tipo: 'image/png', datos: Buffer.alloc(6 * 1024 * 1024) }) });
  assert.equal(r.estado, 302);
  assert.match((await n.pedir(destino)).texto, /4 MB/);
});

test('4. el comprobante válido solo lo abre Administración', async () => {
  const p = await abrir();
  const n = new Navegador(p);
  const { destino } = await comprar(n, INVITADO);
  await n.pedir(urlPago(destino), { datos: formPago('10', { nombre: 'recibo.html', tipo: 'text/html', datos: PNG }) });
  const pago = (await datos(p)).pagos.at(-1);
  const nombre = path.basename(pago.comprobante);
  assert.match(nombre, /\.png$/);
  assert.equal((await n.pedir('/uploads/' + nombre)).estado, 404);
  const ruta = `/gestion/pagos/${pago.id}/comprobante`;
  assert.equal((await n.pedir(ruta)).destino, '/ingresar');
  const a = new Navegador(p);
  await a.ingresar('administrativo@rialto7.test', CLAVE_DEMO);
  assert.match((await a.pedir('/gestion/pagos')).texto, new RegExp(ruta));
  const r = await a.pedir(ruta);
  assert.equal(r.estado, 200);
  assert.equal(r.cab.get('content-type'), 'image/png');
  assert.equal(r.cab.get('x-content-type-options'), 'nosniff');
});

test('4. los archivos viejos de uploads que no son fotos de producto dejan de ser públicos', async () => {
  const p = await abrir();
  fs.mkdirSync(path.join(p.dir, 'public/uploads'), { recursive: true });
  fs.writeFileSync(path.join(p.dir, 'public/uploads/viejo.html'), '<script>1</script>');
  const n = new Navegador(p);
  for (const r of ['/uploads/viejo.html', '/%75ploads/viejo.html', '//uploads/viejo.html', '/img/%2e%2e/uploads/viejo.html']) {
    assert.doesNotMatch((await n.pedir(p.url + r)).texto, /<script>1/, r);
  }
});

test('4. la foto de un producto se sube y se ve en público', async () => {
  const p = await abrir();
  const a = new Navegador(p);
  await a.ingresar('administrativo@rialto7.test', CLAVE_DEMO);
  const f = new FormData();
  for (const [k, v] of Object.entries({ codigo_fabrica: 'T-1', nombre: 'Prueba', marca: 'Vicon', precio: '5', stock: '1', id_categoria: '1', activo: '1' })) f.set(k, v);
  f.set('imagen', new Blob([PNG as any], { type: 'image/png' }), 'foto.png');
  assert.equal((await a.pedir('/admin/productos', { datos: f })).destino, '/admin/productos');
  const prod = (await datos(p)).productos.at(-1);
  assert.equal((await new Navegador(p).pedir('/' + prod.imagen)).estado, 200);
});

test('5. otra página no puede enviar acciones al panel y la propia sí', async () => {
  const p = await abrir();
  const a = new Navegador(p);
  await a.ingresar('administrativo@rialto7.test', CLAVE_DEMO);
  const crear = (nombre: string, cab: Record<string, string>) => a.pedir('/admin/categorias', { datos: { nombre }, cab });
  assert.equal((await crear('Ajena 1', { origin: 'https://malo.example' })).estado, 403);
  assert.equal((await crear('Ajena 2', { 'sec-fetch-site': 'cross-site', origin: 'null' })).estado, 403);
  assert.equal((await crear('Ajena 3', { referer: 'https://malo.example/x' })).estado, 403);
  assert.equal((await crear('Propia', { origin: p.url })).estado, 302);
  const nombres = (await datos(p)).categorias.map((c: any) => c.nombre);
  assert.ok(nombres.includes('Propia'));
  assert.ok(!nombres.some((x: string) => x.startsWith('Ajena')));
});

test('5. abrir un enlace no puede borrar nada', async () => {
  const p = await abrir();
  const a = new Navegador(p);
  await a.ingresar('administrativo@rialto7.test', CLAVE_DEMO);
  await a.pedir('/admin/productos/3?_method=DELETE');
  assert.equal((await datos(p)).productos.find((x: any) => x.id === 3).deletedAt, null);
});

test('6. solo se aceptan pagos con monto mayor que cero', async () => {
  const p = await abrir();
  const n = new Navegador(p);
  const { destino } = await comprar(n, INVITADO);
  const antes = (await datos(p)).pagos.length;
  for (const m of ['-500', '0', 'abc', 'Infinity', '0.001']) {
    await n.pedir(urlPago(destino), { datos: formPago(m) });
    assert.match((await n.pedir(destino)).texto, /mayor que cero/, m);
  }
  assert.equal((await datos(p)).pagos.length, antes);
  await n.pedir(urlPago(destino), { datos: formPago('10,50') });
  assert.equal((await datos(p)).pagos.at(-1).monto, 10.5);
});

test('6. un pago negativo ya guardado no se puede verificar', async () => {
  const p = await abrir();
  const d = await datos(p);
  await p.cerrar();
  const pago = d.pagos.find((x: any) => x.estado === 'por_verificar');
  pago.monto = pago.monto_usd = -500;
  fs.writeFileSync(path.join(p.dir, 'data/rialto7-db.json'), JSON.stringify(d));
  const p2 = await abrir({}, p.dir);
  const a = new Navegador(p2);
  await a.ingresar('administrativo@rialto7.test', CLAVE_DEMO);
  await a.pedir(`/gestion/pagos/${pago.id}/verificar`, { metodo: 'POST' });
  assert.equal((await datos(p2)).pagos.find((x: any) => x.id === pago.id).estado, 'por_verificar');
});

test('2. los códigos de recuperación también se bloquean y un código correcto funciona', async () => {
  const p = await abrir();
  const n = new Navegador(p);
  await n.ingresar('cliente@rialto7.test', CLAVE_DEMO);
  await n.pedir('/cambiar-contrasena/codigos', { metodo: 'POST' });
  const codigo = (await n.pedir('/cambiar-contrasena')).texto.match(/\b[2-9A-Z]{4}-[2-9A-Z]{4}\b/)![0];
  const recuperar = (usuario: string, c: string) => new Navegador(p).pedir('/recuperar-contrasena/codigo', {
    datos: { usuario, codigo: c, nueva_contrasena: 'NuevaClave-55', nueva_contrasena_confirmacion: 'NuevaClave-55' } });
  assert.equal((await recuperar('cliente@rialto7.test', codigo)).destino, '/ingresar');
  assert.equal((await new Navegador(p).ingresar('cliente@rialto7.test', 'NuevaClave-55')).destino, '/mi-cuenta/pedidos');
  await n.pedir('/cambiar-contrasena/codigos', { metodo: 'POST' });
  const otro = (await n.pedir('/cambiar-contrasena')).texto.match(/\b[2-9A-Z]{4}-[2-9A-Z]{4}\b/)![0];
  for (let i = 0; i < 5; i++) await recuperar('cliente@rialto7.test', 'AAAA-AAAA');
  assert.equal((await recuperar('cliente@rialto7.test', otro)).destino, '/recuperar-contrasena');
});

test('3. los formularios envían el tipo de documento elegido', async () => {
  const p = await abrir();
  const n = new Navegador(p);
  await n.pedir('/carrito/3', { datos: { cantidad: '1' } });
  for (const ruta of ['/carrito', '/comprar', '/registro']) {
    assert.match((await n.pedir(ruta)).texto, /<select[^>]* name="tipo_identificacion"/, ruta);
  }
});

test('7. todos los documentos del panel muestran el RIF de la empresa', async () => {
  const p = await abrir();
  const a = new Navegador(p);
  await a.ingresar('directivo@rialto7.test', CLAVE_DEMO);
  for (const ruta of ['/gestion/pedidos/1/comprobante', '/gestion/pedidos/pdf', '/gestion/reportes/pdf']) {
    let r = await a.pedir(ruta);
    if (r.estado === 302) r = await a.pedir(r.destino);
    const { estado, texto } = r;
    assert.equal(estado, 200, ruta);
    assert.match(texto, /RIF J-50668510-8/, ruta);
    assert.doesNotMatch(texto, /RIF J-30294462-1/, ruta);
  }
});

test('7. el Excel lleva el RIF de la empresa', async () => {
  const { default: ExcelJS } = await import('exceljs');
  const p = await abrir();
  const a = new Navegador(p);
  await a.ingresar('directivo@rialto7.test', CLAVE_DEMO);
  const r = await fetch(p.url + '/gestion/pedidos/1/excel', { headers: { cookie: a.cookie } });
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.load(await r.arrayBuffer());
  const textos: string[] = [];
  libro.eachSheet((s) => s.eachRow((f) => f.eachCell((c) => { textos.push(c.text); })));
  assert.match(textos.join('\n'), /RIF J-50668510-8/);
  assert.doesNotMatch(textos.join('\n'), /RIF J-30294462-1/);
});

test('8. el portal usa la hora de Venezuela aunque el servidor esté en otra zona', async () => {
  const p = await abrir({ TZ: 'Asia/Tokyo' });
  const a = new Navegador(p);
  await a.ingresar('directivo@rialto7.test', CLAVE_DEMO);
  const m = (await a.pedir('/gestion/tablero')).texto.match(/Actualizado:\D*(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d) (am|pm)/)!;
  const hora = (Number(m[4]) % 12) + (m[6] === 'pm' ? 12 : 0);
  const mostrada = Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]), hora + 4, Number(m[5]));
  assert.ok(Math.abs(Date.now() - mostrada) < 3 * 60_000, m[0]);
});

test('8. la fecha del pago es la que escribió el cliente', async () => {
  const p = await abrir({ TZ: 'America/Caracas' });
  const n = new Navegador(p);
  const { destino } = await comprar(n, INVITADO);
  const f = formPago('10');
  f.set('fecha_pago', '2026-12-20');
  await n.pedir(urlPago(destino), { datos: f });
  assert.match((await n.pedir(destino)).texto, /20\/12\/2026/);
});

test('9. con el puerto ocupado el portal avisa y se cierra, sin decir que está corriendo', async () => {
  const ocupado = net.createServer();
  await new Promise<void>((ok) => ocupado.listen(0, '0.0.0.0', ok));
  const puerto = String((ocupado.address() as net.AddressInfo).port);
  try {
    await assert.rejects(abrir({ PORT: puerto }), /ya está en uso/);
  } finally { ocupado.close(); }
});
