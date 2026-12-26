// Arma .vercel/output (Build Output API v3): los archivos públicos y una función con todo el portal.
import fs from 'node:fs';
import path from 'node:path';
import { build as empaquetar } from 'esbuild'; // viene con vite
import { build as compilarVistas } from 'vite';

const raiz = path.resolve(import.meta.dirname, '..');
const salida = path.join(raiz, '.vercel', 'output');
const funcion = path.join(salida, 'functions', 'index.func');

await compilarVistas({ root: raiz });

fs.rmSync(salida, { recursive: true, force: true });
fs.mkdirSync(funcion, { recursive: true });
fs.cpSync(path.join(raiz, 'public'), path.join(salida, 'static'), {
  recursive: true,
  filter: (f) => !/public[\\/](uploads|assets)$/.test(f), // fotos subidas y reportes de prueba
});
fs.cpSync(path.join(raiz, 'views'), path.join(funcion, 'views'), { recursive: true });
fs.mkdirSync(path.join(funcion, 'public', 'img'), { recursive: true });
for (const f of fs.readdirSync(path.join(raiz, 'public', 'img'))) {
  if (f.startsWith('logo')) fs.copyFileSync(path.join(raiz, 'public', 'img', f), path.join(funcion, 'public', 'img', f));
}

await empaquetar({
  entryPoints: [path.join(raiz, 'src', 'vercel.ts')],
  outfile: path.join(funcion, 'index.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['pg-native'],
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);",
  },
  logLevel: 'warning',
});

fs.writeFileSync(
  path.join(funcion, '.vc-config.json'),
  JSON.stringify({ runtime: 'nodejs24.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, maxDuration: 60 })
);
fs.writeFileSync(
  path.join(salida, 'config.json'),
  JSON.stringify({ version: 3, routes: [{ handle: 'filesystem' }, { src: '/(.*)', dest: '/index' }] })
);
console.log('Paquete para Vercel listo.');
