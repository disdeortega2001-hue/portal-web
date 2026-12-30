import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { abrir, cerrarTodo, CLAVE_ADMIN, comprar, datos, INVITADO, Navegador, type Portal } from './ayudas.ts';

after(cerrarTodo);
const enlaceAviso = (html: string) => {
  const m = html.match(/href="(https:\/\/wa\.me\/[^"]+)"[^>]*data-aviso-pedido/);
  return m ? new URL(m[1].replace(/&amp;/g, '&')) : null;
};
const ajustar = async (p: Portal, telefono: string) => {
  const a = new Navegador(p);
  await a.ingresar('admin', CLAVE_ADMIN);
  await a.pedir('/admin/configuracion', { metodo: 'PUT', datos: { porcentaje_iva: '16', porcentaje_igtf: '3', umbral_stock_bajo: '5', telefono_whatsapp: telefono, efectivo_activo: '1' } });
  return a;
};

test('17. al comprar se puede avisar a la tienda por WhatsApp con el pedido escrito', async () => {
  const p = await abrir();
  const a = await ajustar(p, '0414-1234567');
  const n = new Navegador(p);
  const r = await comprar(n, INVITADO, 'efectivo', '3', '2');
  const pagina = (await n.pedir(r.destino!)).texto;
  const ped = (await datos(p)).pedidos.at(-1);
  const url = enlaceAviso(pagina);
  assert.ok(url, 'aparece el botón');
  assert.equal(url.pathname, '/584141234567');
  const mensaje = url.searchParams.get('text')!;
  assert.match(mensaje, new RegExp(`pedido ${ped.codigo}`));
  assert.match(mensaje, /^• 2 × Conjunto piñón y corona \(0503060210R\)$/m);
  assert.match(mensaje, /^Total: USD [\d.]+,\d\d \(Bs\. [\d.]+,\d\d\)$/m);
  assert.match(mensaje, /^Pago: Efectivo/m);
  assert.match(mensaje, /^Entrega: Retiro en la tienda$/m);
  assert.match(mensaje, /^Nombre: Ana Prueba$/m);
  assert.ok(!mensaje.includes(INVITADO.numero_identificacion), 'la cédula no viaja en el mensaje');

  await a.pedir(`/gestion/pedidos/${ped.id}/anular`, { datos: { motivo: 'Prueba de anulación' } });
  assert.equal((await datos(p)).pedidos.at(-1).estado, 'anulado');
  assert.equal(enlaceAviso((await n.pedir(r.destino!)).texto), null, 'un pedido anulado no se avisa');
});

test('17. sin WhatsApp configurado el botón no aparece y se compra igual', async () => {
  const p = await abrir();
  await ajustar(p, '');
  const n = new Navegador(p);
  const r = await comprar(n, INVITADO);
  const pagina = await n.pedir(r.destino!);
  assert.match(pagina.texto, /PED-0000/);
  assert.equal(enlaceAviso(pagina.texto), null);
});
