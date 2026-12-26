import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { abrir, cerrarTodo, CLAVE_DEMO, datos, INVITADO, Navegador, type Portal } from './ayudas.ts';

after(cerrarTodo);
const guardar = (n: Navegador, d: Record<string, string>) => n.pedir('/mi-perfil', { metodo: 'PUT', datos: d });
const usuario = async (p: Portal, id: number) => (await datos(p)).usuarios.find((u: any) => u.id === id);

test('11. un vendedor cambia su teléfono y dirección, pero no su rol, cédula ni nombre', async () => {
  const p = await abrir();
  const n = new Navegador(p);
  await n.ingresar('vendedor@rialto7.test', CLAVE_DEMO);
  const antes = (await datos(p)).usuarios.find((u: any) => u.correo === 'vendedor@rialto7.test');
  assert.match((await n.pedir('/mi-perfil')).texto, /Mi perfil/);
  const r = await guardar(n, { telefono: '04145556677', direccion: 'Calle Nueva 12', correo: antes.correo, rol: 'directivo', nombre: 'Otro', cedula: 'V-1', cargo: 'Jefe', estado: 'activo' });
  assert.equal(r.destino, '/mi-perfil');
  const u = await usuario(p, antes.id);
  assert.equal(u.telefono, '0414-5556677');
  assert.equal(u.direccion, 'Calle Nueva 12');
  for (const k of ['rol', 'nombre', 'cedula', 'cargo', 'correo', 'contrasenaHash']) assert.equal(u[k], antes[k], k);
});

test('11. lo que cambia un cliente también actualiza su ficha en el panel', async () => {
  const p = await abrir();
  const n = new Navegador(p);
  await n.pedir('/registro', { datos: { ...INVITADO, correo: 'ana1@gmail.com', contrasena: 'Clave-Ana-11', contrasena_confirmacion: 'Clave-Ana-11' } });
  const r = await guardar(n, { telefono: '0424-7778899', direccion: 'Finca La Esperanza', correo: 'ana2@gmail.com', contrasena_actual: 'Clave-Ana-11' });
  assert.equal(r.destino, '/mi-perfil');
  const c = (await datos(p)).clientes.find((x: any) => x.identificacion === 'V-9876543');
  assert.deepEqual([c.telefono, c.direccion, c.correo, c.nombre], ['0424-7778899', 'Finca La Esperanza', 'ana2@gmail.com', INVITADO.nombre]);
  assert.equal((await new Navegador(p).ingresar('ana2@gmail.com', 'Clave-Ana-11')).destino, '/mi-cuenta/pedidos');
});

test('11. el correo solo cambia con la contraseña actual y si nadie más lo usa', async () => {
  const p = await abrir();
  const n = new Navegador(p);
  await n.pedir('/registro', { datos: { ...INVITADO, correo: 'ana1@gmail.com', contrasena: 'Clave-Ana-11', contrasena_confirmacion: 'Clave-Ana-11' } });
  const base = { telefono: '0424-7778899', direccion: 'Finca La Esperanza' };
  const correo = async () => (await datos(p)).clientes.find((x: any) => x.identificacion === 'V-9876543').correo;
  await guardar(n, { ...base, correo: 'ana2@gmail.com' });
  assert.equal(await correo(), 'ana1@gmail.com');
  assert.match((await n.pedir('/mi-perfil')).texto, /contraseña actual/i);
  await guardar(n, { ...base, correo: 'ana2@gmail.com', contrasena_actual: 'equivocada' });
  assert.equal(await correo(), 'ana1@gmail.com');
  await guardar(n, { ...base, correo: 'admin@gmail.com', contrasena_actual: 'Clave-Ana-11' });
  assert.equal(await correo(), 'ana1@gmail.com');
  await guardar(n, { ...base, correo: 'ana1@gmail.com', telefono: '123' });
  assert.equal((await datos(p)).clientes.find((x: any) => x.identificacion === 'V-9876543').telefono, '0414-1112233');
});

test('11. sin iniciar sesión no se abre el perfil', async () => {
  const p = await abrir();
  assert.match((await new Navegador(p).pedir('/mi-perfil')).destino, /ingresar/);
});
