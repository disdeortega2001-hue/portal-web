import http from 'node:http';
import { urlBaseDatos } from './store/persistencia.ts';

// Punto de entrada en Wasmer (ver scripts/wasmer.mjs). El disco de Wasmer se borra en cada reinicio:
// sin base de datos el portal no abre, para que nadie cargue ventas que después se perderían.
if (urlBaseDatos()) {
  await import('../server.ts');
} else {
  http
    .createServer((_req, res) => {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Falta conectar la base de datos. En Wasmer abre la aplicación, entra a Databases, crea una base PostgreSQL y vuelve a publicar.');
    })
    .listen(Number(process.env.PORT || 3000), '0.0.0.0');
}
