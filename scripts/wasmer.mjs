// Arma .paquete-wasmer: el portal ya compilado, sin nada que instalar ni construir. Ese es el contenido de la rama «wasmer».
import fs from 'node:fs';
import path from 'node:path';
import { build as empaquetar } from 'esbuild'; // viene con vite
import { build as compilarVistas } from 'vite';

const raiz = path.resolve(import.meta.dirname, '..');
const salida = path.join(raiz, '.paquete-wasmer');

await compilarVistas({ root: raiz });

fs.rmSync(salida, { recursive: true, force: true });
fs.mkdirSync(salida, { recursive: true });
fs.cpSync(path.join(raiz, 'views'), path.join(salida, 'views'), { recursive: true });
fs.cpSync(path.join(raiz, 'public'), path.join(salida, 'public'), {
  recursive: true,
  filter: (f) => !/public[\\/](uploads|assets)$/.test(f), // fotos subidas y reportes de prueba
});

await empaquetar({
  entryPoints: [path.join(raiz, 'src', 'wasmer.ts')],
  outfile: path.join(salida, 'server.mjs'),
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

const { dependencies } = JSON.parse(fs.readFileSync(path.join(raiz, 'package.json'), 'utf8'));
fs.writeFileSync(
  path.join(salida, 'package.json'),
  JSON.stringify(
    // express va dentro de server.mjs; se declara para que Wasmer reconozca un servidor y no una página fija
    { name: 'rialto7', private: true, type: 'module', scripts: { start: 'node server.mjs' }, dependencies: { express: dependencies.express } },
    null,
    2
  ) + '\n'
);
fs.writeFileSync(
  path.join(salida, 'app.yaml'),
  `kind: wasmer.io/App.v0
# La base de datos de Wasmer solo existe en esta región
locality:
  regions:
    - fr-roub1
capabilities:
  database:
    engine: postgres
env:
  NODE_ENV: production
  TRUST_PROXY: "1"
`
);
fs.writeFileSync(
  path.join(salida, 'README.md'),
  'Portal Rialto 7 compilado para Wasmer. No se edita a mano: sale de la rama `main` con `npm run wasmer`.\n'
);
console.log('Paquete para Wasmer listo en .paquete-wasmer');
