import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { db } from '../store/db.ts';
import {
  encolarArchivo,
  guardarAhora,
  leerArchivoBd,
  listarArchivosBd,
  usaPostgres,
  type PersistedSnapshot,
} from '../store/persistencia.ts';
import * as h from '../services/helpers.ts';
import { agregarHojaTabla, crearLibroExcel, enviarExcel } from '../services/excel.ts';
import {
  flashRedirect,
  leerArchivo,
  parseTelefonoOpcional,
  requireRole,
  resolvePublicOrigin,
  uploadMemory,
} from '../middleware/context.ts';
import { errorDeArchivo, guardarArchivo, leerArchivoGuardado, restaurarArchivo } from '../services/archivos.ts';
import { cambiarEnlace, conservarPrivacidad, hacerPrivado, portalPrivado } from '../services/privacidad.ts';
import { sincronizarTasaBcv } from '../services/bcv.ts';
import type { Producto, RolUsuario } from '../types.ts';

export const adminRouter = Router();
const adminGuard = requireRole('administrativo', 'directivo', 'admin');
const directivoGuard = requireRole('directivo', 'admin');

interface RespaldoItem {
  nombre: string;
  fecha: Date;
  resumen: string;
  json: string;
}

const RESPALDOS_DIR = path.resolve(process.cwd(), 'data', 'respaldos');
const respaldosEnMemoria: RespaldoItem[] = [];

function resumenDeSnapshot(snap: PersistedSnapshot): string {
  const prods = Array.isArray(snap.productos) ? snap.productos.length : 0;
  const peds = Array.isArray(snap.pedidos) ? snap.pedidos.length : 0;
  const regs = Array.isArray(snap.registros) ? snap.registros.length : 0;
  return `${prods} productos · ${peds} pedidos · ${regs} eventos`;
}

function esSnapshotValido(snap: unknown): snap is PersistedSnapshot {
  if (!snap || typeof snap !== 'object') return false;
  const s = snap as PersistedSnapshot;
  return (
    Array.isArray(s.productos) &&
    Array.isArray(s.usuarios) &&
    Array.isArray(s.clientes) &&
    Array.isArray(s.categorias)
  );
}

function guardarArchivoRespaldo(nombre: string, json: string): void {
  if (usaPostgres()) {
    encolarArchivo(`respaldos/${path.basename(nombre)}`, Buffer.from(json, 'utf8'));
    return;
  }
  try {
    fs.mkdirSync(RESPALDOS_DIR, { recursive: true });
    const destino = path.resolve(RESPALDOS_DIR, path.basename(nombre));
    if (destino.startsWith(RESPALDOS_DIR + path.sep)) {
      fs.writeFileSync(destino, json, 'utf8');
    }
  } catch (err) {
    console.error('No se pudo escribir archivo de respaldo en disco:', err);
  }
}

async function listarRespaldos(): Promise<RespaldoItem[]> {
  if (usaPostgres()) {
    const filas = await listarArchivosBd('respaldos/');
    return filas
      .map((f) => {
        const json = f.datos.toString('utf8');
        return { nombre: path.basename(f.ruta), fecha: f.creado_en, resumen: resumenDeSnapshot(JSON.parse(json) as PersistedSnapshot), json };
      })
      .sort((a, b) => b.fecha.getTime() - a.fecha.getTime());
  }
  const porNombre = new Map<string, RespaldoItem>();
  for (const r of respaldosEnMemoria) {
    porNombre.set(r.nombre, r);
  }
  try {
    if (fs.existsSync(RESPALDOS_DIR)) {
      const archivos = fs.readdirSync(RESPALDOS_DIR).filter((f) => /^[a-zA-Z0-9._-]+\.json$/.test(f));
      for (const arch of archivos) {
        if (porNombre.has(arch)) continue;
        const full = path.resolve(RESPALDOS_DIR, arch);
        if (!full.startsWith(RESPALDOS_DIR + path.sep)) continue;
        const stat = fs.statSync(full);
        const raw = fs.readFileSync(full, 'utf8');
        let fecha = stat.mtime;
        let resumen = 'Respaldo en disco';
        try {
          const parsed = JSON.parse(raw) as PersistedSnapshot & { fecha?: string };
          if (parsed.fecha) {
            const d = new Date(parsed.fecha);
            if (!Number.isNaN(d.getTime())) fecha = d;
          }
          resumen = resumenDeSnapshot(parsed);
        } catch {
          // Mantener metadata del archivo
        }
        porNombre.set(arch, { nombre: arch, fecha, resumen, json: raw });
      }
    }
  } catch (err) {
    console.error('No se pudieron listar respaldos en disco:', err);
  }
  return Array.from(porNombre.values()).sort((a, b) => b.fecha.getTime() - a.fecha.getTime());
}

async function leerRespaldoPorNombre(nombreRaw: string): Promise<RespaldoItem | null> {
  const safe = path.basename(nombreRaw);
  if (!/^[a-zA-Z0-9._-]+\.json$/.test(safe)) return null;
  if (usaPostgres()) {
    const datos = await leerArchivoBd(`respaldos/${safe}`);
    return datos && { nombre: safe, fecha: new Date(), resumen: '', json: datos.toString('utf8') };
  }
  const enMem = respaldosEnMemoria.find((x) => x.nombre === safe);
  if (enMem) return enMem;
  try {
    const full = path.resolve(RESPALDOS_DIR, safe);
    if (!full.startsWith(RESPALDOS_DIR + path.sep) || !fs.existsSync(full)) return null;
    const raw = fs.readFileSync(full, 'utf8');
    const stat = fs.statSync(full);
    return {
      nombre: safe,
      fecha: stat.mtime,
      resumen: 'Respaldo en disco',
      json: raw,
    };
  } catch {
    return null;
  }
}

// ---- Productos (Administrativo + Directivo) ----
adminRouter.get('/productos', adminGuard, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const productos = db.productos.filter(
    (p) => !q || p.codigo_fabrica.toLowerCase().includes(q) || p.nombre.toLowerCase().includes(q) || p.marca.toLowerCase().includes(q)
  );
  res.render('admin/productos/index', { productos, q });
});

adminRouter.get('/productos/cargar-excel', adminGuard, (_req, res) => {
  res.render('admin/importacion');
});

adminRouter.get('/productos/cargar-excel/plantilla', adminGuard, (_req, res) => {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet([
    {
      codigo_fabrica: 'EJ-001',
      nombre: 'Filtro hidráulico',
      marca: 'Marchesan Tatu',
      categoria: 'Implementos',
      precio: 45,
      stock: 10,
      compatibilidad: 'Rastras Tatu',
      descripcion: 'Repuesto original.',
    },
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Catalogo');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  res.setHeader('Content-Disposition', 'attachment; filename="plantilla-catalogo-rialto7.xlsx"');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(buf);
});

adminRouter.post('/productos/cargar-excel', adminGuard, uploadMemory.single('archivo'), (req, res) => {
  if (!req.file) {
    flashRedirect(req, res, '/admin/productos/cargar-excel', { error: 'Selecciona un archivo Excel válido.' });
    return;
  }
  try {
    const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet);
    let creados = 0;
    let actualizados = 0;

    for (const r of rows) {
      const codigo = String(r.codigo_fabrica || r.codigo || '').trim();
      const nombre = String(r.nombre || '').trim();
      if (!codigo || !nombre) continue;

      const marca = String(r.marca || 'Genérico').trim();
      const catNombre = String(r.categoria || 'Implementos').trim();
      let cat = db.categorias.find((c) => c.nombre.toLowerCase() === catNombre.toLowerCase() && !c.deletedAt);
      if (!cat) {
        cat = { id: Math.max(0, ...db.categorias.map((c) => c.id)) + 1, nombre: catNombre, deletedAt: null };
        db.categorias.push(cat);
      }

      const precio = Math.max(0.01, Number(r.precio || 1));
      const stock = Math.max(0, Math.floor(Number(r.stock || 0)));
      const existe = db.productos.find((p) => p.codigo_fabrica.toLowerCase() === codigo.toLowerCase() && !p.deletedAt);
      if (existe) {
        existe.nombre = nombre;
        existe.marca = marca;
        existe.precio = precio;
        existe.id_categoria = cat.id;
        actualizados++;
      } else {
        const prod: Producto = {
          id: Math.max(0, ...db.productos.map((p) => p.id)) + 1,
          codigo_fabrica: codigo,
          nombre,
          descripcion: String(r.descripcion || '').trim() || null,
          compatibilidad: String(r.compatibilidad || '').trim() || null,
          marca,
          precio,
          costo: null,
          stock: 0,
          id_categoria: cat.id,
          imagen: null,
          activo: true,
          exento_iva: marca.toLowerCase().includes('tatu'),
          deletedAt: null,
        };
        db.productos.push(prod);
        if (stock > 0) {
          db.registrarMovimiento(prod, 'entrada', stock, 'Importación desde Excel', req.usuario!);
        }
        creados++;
      }
    }

    db.registrarCambio(req.usuario!, 'Importación', 'Catálogo', `Excel: ${creados} nuevos, ${actualizados} actualizados`);
    flashRedirect(req, res, '/admin/productos', { exito: `Importación lista: ${creados} creados y ${actualizados} actualizados.` });
  } catch {
    flashRedirect(req, res, '/admin/productos/cargar-excel', { error: 'No se pudo leer el archivo Excel.' });
  }
});

adminRouter.get('/productos/nuevo', adminGuard, (_req, res) => {
  res.render('admin/productos/form', {
    producto: null,
    categorias: db.categorias.filter((c) => !c.deletedAt),
  });
});

adminRouter.post('/productos', adminGuard, leerArchivo('imagen'), (req, res) => {
  const codigo = String(req.body.codigo_fabrica || '').trim();
  const nombre = String(req.body.nombre || '').trim();
  const marca = String(req.body.marca || '').trim();
  const idCat = Number(req.body.id_categoria || 0);
  const precio = Number(req.body.precio || 0);
  const stockInicial = Math.max(0, Math.floor(Number(req.body.stock || 0)));

  if (!codigo || !nombre || !marca || precio <= 0) {
    flashRedirect(req, res, '/admin/productos/nuevo', { error: 'Completa todos los campos obligatorios.' });
    return;
  }
  const errorFoto = req.errorArchivo || (req.file && errorDeArchivo(req.file.buffer, 'foto'));
  if (errorFoto) {
    flashRedirect(req, res, '/admin/productos/nuevo', { error: errorFoto });
    return;
  }

  const prod: Producto = {
    id: Math.max(0, ...db.productos.map((p) => p.id)) + 1,
    codigo_fabrica: codigo,
    nombre,
    descripcion: String(req.body.descripcion || '').trim() || null,
    compatibilidad: String(req.body.compatibilidad || '').trim() || null,
    marca,
    precio,
    costo: null,
    stock: 0,
    id_categoria: idCat || db.categorias[0]?.id || 1,
    imagen: req.file ? guardarArchivo(req.file.buffer, 'foto') : null,
    activo: Boolean(req.body.activo),
    exento_iva: Boolean(req.body.exento_iva),
    deletedAt: null,
  };
  db.productos.push(prod);
  if (stockInicial > 0) {
    db.registrarMovimiento(prod, 'entrada', stockInicial, 'Existencia inicial al crear producto', req.usuario!);
  }
  db.registrarCambio(req.usuario!, 'Creación', 'Producto', `${prod.codigo_fabrica} ${prod.nombre}`);
  flashRedirect(req, res, '/admin/productos', { exito: `Producto ${prod.codigo_fabrica} creado.` });
});

adminRouter.get('/productos/:id/editar', adminGuard, (req, res) => {
  const prod = db.productos.find((p) => p.id === Number(req.params.id));
  if (!prod) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Producto no encontrado.' });
    return;
  }
  res.render('admin/productos/form', {
    producto: prod,
    categorias: db.categorias.filter((c) => !c.deletedAt),
  });
});

adminRouter.put('/productos/:id', adminGuard, leerArchivo('imagen'), (req, res) => {
  const prod = db.productos.find((p) => p.id === Number(req.params.id));
  if (!prod) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Producto no encontrado.' });
    return;
  }
  const errorFoto = req.errorArchivo || (req.file && errorDeArchivo(req.file.buffer, 'foto'));
  if (errorFoto) {
    flashRedirect(req, res, `/admin/productos/${prod.id}/editar`, { error: errorFoto });
    return;
  }
  prod.codigo_fabrica = String(req.body.codigo_fabrica || prod.codigo_fabrica).trim();
  prod.nombre = String(req.body.nombre || prod.nombre).trim();
  prod.marca = String(req.body.marca || prod.marca).trim();
  prod.id_categoria = Number(req.body.id_categoria || prod.id_categoria);
  prod.precio = Math.max(0.01, Number(req.body.precio || prod.precio));
  prod.compatibilidad = String(req.body.compatibilidad || '').trim() || null;
  prod.descripcion = String(req.body.descripcion || '').trim() || null;
  prod.activo = Boolean(req.body.activo);
  prod.exento_iva = Boolean(req.body.exento_iva);
  if (req.file) prod.imagen = guardarArchivo(req.file.buffer, 'foto');

  db.registrarCambio(req.usuario!, 'Edición', 'Producto', prod.codigo_fabrica);
  flashRedirect(req, res, '/admin/productos', { exito: `Producto ${prod.codigo_fabrica} actualizado.` });
});

adminRouter.delete('/productos/:id', adminGuard, (req, res) => {
  const prod = db.productos.find((p) => p.id === Number(req.params.id));
  if (prod) {
    prod.deletedAt = new Date();
    db.registrarCambio(req.usuario!, 'Archivo', 'Producto', prod.codigo_fabrica);
  }
  flashRedirect(req, res, '/admin/productos', { exito: 'Producto archivado.' });
});

adminRouter.post('/productos/:id/restaurar', adminGuard, (req, res) => {
  const prod = db.productos.find((p) => p.id === Number(req.params.id));
  if (prod) {
    prod.deletedAt = null;
    db.registrarCambio(req.usuario!, 'Restauración', 'Producto', prod.codigo_fabrica);
  }
  flashRedirect(req, res, '/admin/productos', { exito: 'Producto restaurado.' });
});

// ---- Categorías (Administrativo + Directivo) ----
adminRouter.get('/categorias', adminGuard, (_req, res) => {
  res.render('admin/categorias/index', { categorias: db.categorias.filter((c) => !c.deletedAt) });
});

adminRouter.get('/categorias/exportar', adminGuard, async (req, res) => {
  const categorias = db.categorias.filter((c) => !c.deletedAt);
  const wb = crearLibroExcel();
  agregarHojaTabla(
    wb,
    {
      nombre: 'Categorías',
      titulo: 'Categorías de Productos',
      subtitulo: `Generado el ${h.formatFechaHora(new Date())} por ${req.usuario!.nombre}`,
      columnas: [
        { header: 'ID', formato: 'entero' },
        { header: 'Categoría', formato: 'texto' },
        { header: 'Productos activos', formato: 'entero', totalsRowFunction: 'sum' },
      ],
      filas: categorias.map((cat) => [
        cat.id,
        cat.nombre,
        db.productos.filter((p) => !p.deletedAt && p.id_categoria === cat.id).length,
      ]),
      mostrarTotales: true,
      tablaNombre: 'Tabla_Categorias',
    },
    1
  );
  db.registrarCambio(req.usuario!, 'Exportación', 'Categorías', `Excel (${categorias.length} categorías)`);
  await enviarExcel(res, `categorias-${h.formatDateInput(new Date())}.xlsx`, wb);
});

adminRouter.get('/categorias/pdf', adminGuard, (req, res) => {
  const categorias = db.categorias.filter((c) => !c.deletedAt);
  const totalProds = categorias.reduce(
    (s, cat) => s + db.productos.filter((p) => !p.deletedAt && p.id_categoria === cat.id).length,
    0
  );
  db.registrarCambio(req.usuario!, 'Exportación', 'Categorías', `PDF (${categorias.length} categorías)`);
  res.render('gestion/documento-tabla', {
    titulo: 'Categorías de Productos',
    categoriaDoc: 'Administración · Catálogo',
    volverUrl: '/admin/categorias',
    excelUrl: '/admin/categorias/exportar',
    autoImprimir: req.query.auto === '1',
    generadoEn: new Date(),
    filtrosLista: [['Categorías activas', String(categorias.length)]],
    kpis: [
      { etiqueta: 'Categorías', valor: String(categorias.length) },
      { etiqueta: 'Productos asignados', valor: String(totalProds), destacado: true },
    ],
    secciones: [
      {
        titulo: `Listado de categorías (${categorias.length})`,
        columnas: [
          { titulo: 'ID', negrita: true },
          { titulo: 'Nombre' },
          { titulo: 'Productos asignados', derecha: true, negrita: true },
        ],
        filas: categorias.map((cat) => [
          String(cat.id),
          cat.nombre,
          String(db.productos.filter((p) => !p.deletedAt && p.id_categoria === cat.id).length),
        ]),
        totales: categorias.length > 0 ? ['TOTAL', '', String(totalProds)] : [],
      },
    ],
  });
});

adminRouter.post('/categorias', adminGuard, (req, res) => {
  const nombre = String(req.body.nombre || '').trim();
  if (nombre.length < 3) {
    flashRedirect(req, res, '/admin/categorias', { error: 'Nombre inválido.' });
    return;
  }
  db.categorias.push({ id: Math.max(0, ...db.categorias.map((c) => c.id)) + 1, nombre, deletedAt: null });
  db.registrarCambio(req.usuario!, 'Creación', 'Categoría', nombre);
  flashRedirect(req, res, '/admin/categorias', { exito: `Categoría «${nombre}» creada.` });
});

adminRouter.put('/categorias/:id', adminGuard, (req, res) => {
  const cat = db.categorias.find((c) => c.id === Number(req.params.id) && !c.deletedAt);
  if (cat && String(req.body.nombre || '').trim().length >= 3) {
    cat.nombre = String(req.body.nombre).trim();
    db.registrarCambio(req.usuario!, 'Edición', 'Categoría', cat.nombre);
  }
  flashRedirect(req, res, '/admin/categorias', { exito: 'Categoría actualizada.' });
});

adminRouter.delete('/categorias/:id', adminGuard, (req, res) => {
  const cat = db.categorias.find((c) => c.id === Number(req.params.id));
  if (cat) {
    if (db.productos.some((p) => !p.deletedAt && p.id_categoria === cat.id)) {
      flashRedirect(req, res, '/admin/categorias', { error: 'No puedes eliminar una categoría con productos asignados.' });
      return;
    }
    cat.deletedAt = new Date();
    db.registrarCambio(req.usuario!, 'Eliminación', 'Categoría', cat.nombre);
  }
  flashRedirect(req, res, '/admin/categorias', { exito: 'Categoría eliminada.' });
});

// ---- Tasa del día (Administrativo + Directivo) ----
adminRouter.get('/tasa', adminGuard, (_req, res) => {
  const entry = db.config.get('tasa_cambio');
  res.render('admin/tasa', {
    tasa: db.tasaCambio(),
    actualizadaEn: entry?.updatedAt || new Date(),
    fuente: db.configValor('tasa_fuente', 'Manual'),
    fechaValor: db.configValor('tasa_fecha_valor', ''),
  });
});

adminRouter.put('/tasa', adminGuard, (req, res) => {
  const tasa = Number(req.body.tasa_cambio || 0);
  if (Number.isNaN(tasa) || tasa <= 0 || tasa > 99999999) {
    flashRedirect(req, res, '/admin/tasa', { error: 'Ingresa una tasa válida mayor que cero.' });
    return;
  }
  const ahora = new Date();
  db.setConfig('tasa_cambio', tasa.toFixed(2), 'Tasa oficial USD → Bs. (BCV)', ahora);
  db.setConfig('tasa_fuente', 'Manual', 'Origen de la tasa', ahora);
  db.setConfig('tasa_consultada_en', ahora.toISOString(), 'Última actualización', ahora);
  db.registrarCambio(req.usuario!, 'Actualización', 'Tasa BCV', `Bs. ${tasa.toFixed(2)}`);
  flashRedirect(req, res, '/admin/tasa', { exito: `Tasa actualizada a Bs. ${tasa.toFixed(2)}.` });
});

adminRouter.post('/configuracion/tasa-bcv', adminGuard, async (req, res) => {
  const r = await sincronizarTasaBcv(req.usuario!);
  if (r.ok && r.tasa) {
    flashRedirect(req, res, '/admin/tasa', { exito: `Tasa BCV consultada y aplicada: Bs. ${r.tasa.toFixed(2)}.` });
    return;
  }
  flashRedirect(req, res, '/admin/tasa', {
    error: r.error || 'No se pudo obtener respuesta automática del BCV en este momento; ajústala manualmente.',
  });
});

// ---- Solo Directivo ----
adminRouter.get('/configuracion', directivoGuard, (req, res) => {
  res.render('admin/configuracion', {
    privado: portalPrivado(),
    enlaceCompartir: `${resolvePublicOrigin(req)}/enlace/${db.configValor('clave_enlace')}`,
    cfg: (k: string, def = '') => db.configValor(k, def),
  });
});

adminRouter.put('/configuracion/privacidad', directivoGuard, (req, res) => {
  const privado = req.body.portal_privado === '1';
  hacerPrivado(privado);
  db.registrarCambio(req.usuario!, 'Configuración', 'Portal', privado ? 'Portal privado: solo con enlace' : 'Portal abierto a todos');
  flashRedirect(req, res, '/admin/configuracion', {
    exito: privado ? 'Ahora solo entra quien tenga el enlace.' : 'El portal quedó abierto: cualquiera puede verlo.',
  });
});

adminRouter.post('/configuracion/enlace', directivoGuard, (req, res) => {
  cambiarEnlace();
  db.registrarCambio(req.usuario!, 'Configuración', 'Portal', 'Enlace para compartir cambiado');
  flashRedirect(req, res, '/admin/configuracion', { exito: 'Enlace nuevo listo. El anterior ya no abre el portal.' });
});

adminRouter.put('/configuracion', directivoGuard, (req, res) => {
  const iva = Number(req.body.porcentaje_iva ?? 16);
  const igtf = Number(req.body.porcentaje_igtf ?? 3);
  const umbral = Math.floor(Number(req.body.umbral_stock_bajo ?? 5));
  if (Number.isNaN(iva) || iva < 0 || iva > 100 || Number.isNaN(igtf) || igtf < 0 || igtf > 100) {
    flashRedirect(req, res, '/admin/configuracion', { error: 'Los porcentajes de IVA e IGTF deben estar entre 0 y 100.' });
    return;
  }
  if (Number.isNaN(umbral) || umbral < 1) {
    flashRedirect(req, res, '/admin/configuracion', { error: 'El umbral de bajo stock debe ser al menos 1.' });
    return;
  }

  const telWa = parseTelefonoOpcional(req.body.telefono_whatsapp);
  if (telWa.error) {
    flashRedirect(req, res, '/admin/configuracion', { error: `WhatsApp: ${telWa.error}` });
    return;
  }
  const telPm = parseTelefonoOpcional(req.body.pago_movil_telefono);
  if (telPm.error) {
    flashRedirect(req, res, '/admin/configuracion', { error: `Pago Móvil (teléfono): ${telPm.error}` });
    return;
  }
  const cuentaTxt = String(req.body.transferencia_cuenta ?? '').trim();
  const cuentaDigits = cuentaTxt.replace(/\D/g, '');
  if (cuentaTxt && (!/^[0-9-]+$/.test(cuentaTxt) || cuentaDigits.length !== 20)) {
    flashRedirect(req, res, '/admin/configuracion', { error: 'El número de cuenta bancaria debe tener exactamente 20 dígitos.' });
    return;
  }

  db.setConfig('porcentaje_iva', String(iva));
  db.setConfig('porcentaje_igtf', String(igtf));
  db.setConfig('umbral_stock_bajo', String(umbral));
  db.setConfig('telefono_whatsapp', telWa.valor);

  for (const [clave, def] of Object.entries(h.METODOS_PAGO)) {
    db.setConfig(`${clave}_activo`, req.body[`${clave}_activo`] ? '1' : '0');
    for (const cKey of Object.keys(def.campos)) {
      if (cKey === 'pago_movil_telefono') {
        db.setConfig(cKey, telPm.valor);
      } else if (cKey === 'transferencia_cuenta') {
        db.setConfig(cKey, cuentaDigits);
      } else {
        db.setConfig(cKey, String(req.body[cKey] ?? '').trim());
      }
    }
  }
  db.registrarCambio(req.usuario!, 'Configuración', 'Portal', 'Parámetros comerciales y métodos de pago actualizados');
  flashRedirect(req, res, '/admin/configuracion', { exito: 'Configuración guardada.' });
});

adminRouter.get('/usuarios', directivoGuard, (_req, res) => {
  const solicitudesRecuperacion = db.registros
    .filter((r) => r.accion === 'Recuperación')
    .slice(0, 8);
  res.render('admin/usuarios/index', { usuarios: db.usuarios, solicitudesRecuperacion });
});

adminRouter.get('/usuarios/exportar', directivoGuard, async (req, res) => {
  const wb = crearLibroExcel();
  agregarHojaTabla(
    wb,
    {
      nombre: 'Usuarios',
      titulo: 'Personal y Usuarios del Portal',
      subtitulo: `Generado el ${h.formatFechaHora(new Date())} por ${req.usuario!.nombre}`,
      columnas: [
        { header: 'Nombre', formato: 'texto' },
        { header: 'Correo', formato: 'texto' },
        { header: 'Rol', formato: 'texto' },
        { header: 'Estado', formato: 'texto' },
        { header: 'Cédula', formato: 'texto' },
        { header: 'Teléfono', formato: 'texto' },
        { header: 'Cargo', formato: 'texto' },
        { header: 'Departamento', formato: 'texto' },
        { header: 'Fecha ingreso', formato: 'fecha' },
      ],
      filas: db.usuarios.map((u) => [
        u.nombre,
        u.correo,
        db.nombreRol(u.rol),
        u.estado.toUpperCase(),
        u.cedula || '—',
        u.telefono || '—',
        u.cargo || '—',
        u.departamento || '—',
        u.fecha_ingreso ?? u.createdAt,
      ]),
      tablaNombre: 'Tabla_Usuarios',
    },
    1
  );
  db.registrarCambio(req.usuario!, 'Exportación', 'Usuarios', `Excel (${db.usuarios.length} cuentas)`);
  await enviarExcel(res, `usuarios-${h.formatDateInput(new Date())}.xlsx`, wb);
});

adminRouter.get('/usuarios/pdf', directivoGuard, (req, res) => {
  const activos = db.usuarios.filter((u) => u.estado === 'activo').length;
  db.registrarCambio(req.usuario!, 'Exportación', 'Usuarios', `PDF (${db.usuarios.length} cuentas)`);
  res.render('gestion/documento-tabla', {
    titulo: 'Personal y Usuarios del Portal',
    categoriaDoc: 'Dirección · Usuarios',
    volverUrl: '/admin/usuarios',
    excelUrl: '/admin/usuarios/exportar',
    autoImprimir: req.query.auto === '1',
    generadoEn: new Date(),
    filtrosLista: [
      ['Total cuentas', String(db.usuarios.length)],
      ['Activas', String(activos)],
    ],
    kpis: [
      { etiqueta: 'Total cuentas', valor: String(db.usuarios.length) },
      { etiqueta: 'Cuentas activas', valor: String(activos), destacado: true },
      { etiqueta: 'Personal interno', valor: String(db.usuarios.filter((u) => db.esPersonal(u)).length) },
    ],
    secciones: [
      {
        titulo: `Cuentas registradas (${db.usuarios.length})`,
        columnas: [
          { titulo: 'Nombre', negrita: true },
          { titulo: 'Correo' },
          { titulo: 'Rol' },
          { titulo: 'Estado' },
          { titulo: 'Teléfono' },
          { titulo: 'Cargo' },
        ],
        filas: db.usuarios.map((u) => [
          u.nombre,
          u.correo,
          db.nombreRol(u.rol),
          u.estado.toUpperCase(),
          u.telefono || '—',
          u.cargo || '—',
        ]),
      },
    ],
  });
});

const ROLES_VALIDOS: RolUsuario[] = ['vendedor', 'administrativo', 'directivo', 'cliente'];

adminRouter.post('/usuarios', directivoGuard, async (req, res) => {
  const nombre = String(req.body.nombre || '').trim();
  const correo = String(req.body.correo || '').trim().toLowerCase();
  const rolReq = String(req.body.rol || 'vendedor') as RolUsuario;
  const rol: RolUsuario = ROLES_VALIDOS.includes(rolReq) ? rolReq : 'vendedor';
  const pass = String(req.body.contrasena || '');
  const cedula = String(req.body.cedula || '').trim().toUpperCase() || null;
  const telefono = parseTelefonoOpcional(req.body.telefono);
  const cargo = String(req.body.cargo || '').trim() || null;
  const departamento = String(req.body.departamento || '').trim() || null;

  if (!nombre || !h.esCorreoValido(correo) || pass.length < 8) {
    flashRedirect(req, res, '/admin/usuarios', {
      error: 'Completa nombre, correo de Gmail o Hotmail y contraseña (mín. 8 caracteres).',
    });
    return;
  }
  if (telefono.error) {
    flashRedirect(req, res, '/admin/usuarios', { error: telefono.error });
    return;
  }
  if (db.usuarios.some((u) => u.correo.toLowerCase() === correo)) {
    flashRedirect(req, res, '/admin/usuarios', { error: 'Ya existe un usuario con ese correo.' });
    return;
  }
  const nuevoId = Math.max(0, ...db.usuarios.map((u) => u.id)) + 1;
  db.usuarios.push({
    id: nuevoId,
    nombre,
    correo,
    contrasenaHash: bcrypt.hashSync(pass, 8),
    rol,
    estado: 'activo',
    cedula,
    telefono: telefono.valor || null,
    cargo,
    departamento,
    fecha_ingreso: new Date(),
    createdAt: new Date(),
  });
  db.registrarCambio(req.usuario!, 'Creación', 'Usuario', `${nombre} (${rol})`);
  await guardarAhora();
  flashRedirect(req, res, `/admin/usuarios/${nuevoId}`, { exito: `Usuario ${nombre} creado.` });
});

adminRouter.get('/usuarios/:id', directivoGuard, (req, res) => {
  const usr = db.usuarios.find((u) => u.id === Number(req.params.id));
  if (!usr) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Usuario no encontrado.' });
    return;
  }

  let codigosNuevos: string[] | null = null;
  if (req.session?.codigosRespaldoAdmin?.userId === usr.id) {
    codigosNuevos = req.session.codigosRespaldoAdmin.codigos;
    delete req.session.codigosRespaldoAdmin;
  }

  const pedidosAtendidos = db.pedidos.filter((p) => !p.deletedAt && p.id_usuario === usr.id);
  const ventasConfirmadasUsd =
    Math.round(
      pedidosAtendidos
        .filter((p) => p.estado === 'confirmado')
        .reduce((s, p) => s + p.total, 0) * 100
    ) / 100;
  const cotizacionesAtendidas = db.cotizaciones.filter((c) => c.id_usuario === usr.id).length;
  const pagosGestionados = db.pagos.filter(
    (p) => p.id_usuario_registro === usr.id || p.id_usuario_verifico === usr.id
  ).length;
  const movimientosInventario = db.movimientos.filter((m) => m.id_usuario === usr.id).length;
  const actividadReciente = db.registros
    .filter((r) => r.id_usuario === usr.id || r.usuario_nombre === usr.nombre)
    .slice(0, 20);
  const clienteVinculado = db.clientes.find((c) => c.id_usuario === usr.id) || null;

  res.render('admin/usuarios/perfil', {
    usr,
    codigosDisponibles: (usr.codigosRespaldoHashes || []).length,
    codigosNuevos,
    clienteVinculado,
    resumen: {
      pedidos: pedidosAtendidos.length,
      ventasConfirmadasUsd,
      cotizaciones: cotizacionesAtendidas,
      pagos: pagosGestionados,
      movimientos: movimientosInventario,
    },
    actividadReciente,
  });
});

adminRouter.put('/usuarios/:id', directivoGuard, async (req, res) => {
  const usr = db.usuarios.find((u) => u.id === Number(req.params.id));
  if (!usr) {
    flashRedirect(req, res, '/admin/usuarios', { error: 'Usuario no encontrado.' });
    return;
  }
  if (usr.rol === 'admin') {
    flashRedirect(req, res, '/admin/usuarios', {
      error: 'La cuenta de Administrador Maestro (admin) no puede desactivarse ni cambiar de rol.',
    });
    return;
  }
  if (usr.id !== req.usuario!.id) {
    usr.estado = req.body.estado === 'inactivo' ? 'inactivo' : 'activo';
    const rolReq = String(req.body.rol || '') as RolUsuario;
    if (ROLES_VALIDOS.includes(rolReq)) {
      usr.rol = rolReq;
    }
    db.registrarCambio(
      req.usuario!,
      'Actualización',
      'Usuario',
      `${usr.correo} → ${db.nombreRol(usr.rol)}, ${usr.estado}`
    );
    await guardarAhora();
  }
  flashRedirect(req, res, '/admin/usuarios', { exito: 'Usuario actualizado.' });
});

adminRouter.put('/usuarios/:id/perfil', directivoGuard, async (req, res) => {
  const usr = db.usuarios.find((u) => u.id === Number(req.params.id));
  if (!usr) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Usuario no encontrado.' });
    return;
  }

  if (usr.rol === 'admin' && req.usuario!.rol !== 'admin') {
    flashRedirect(req, res, `/admin/usuarios/${usr.id}`, {
      error: 'Solo el Administrador Maestro (admin) puede editar su propia ficha.',
    });
    return;
  }

  const nombre = String(req.body.nombre || '').trim();
  const correo = String(req.body.correo || '').trim().toLowerCase();
  const telefono = parseTelefonoOpcional(req.body.telefono);
  const cedula = String(req.body.cedula || '').trim().toUpperCase() || null;
  const cargo = String(req.body.cargo || '').trim() || null;
  const departamento = String(req.body.departamento || '').trim() || null;
  const direccion = String(req.body.direccion || '').trim() || null;
  const notas = String(req.body.notas || '').trim() || null;
  const fechaStr = String(req.body.fecha_ingreso || '').trim();

  if (!nombre || !correo.includes('@')) {
    flashRedirect(req, res, `/admin/usuarios/${usr.id}`, {
      error: 'Nombre y correo válido son obligatorios.',
    });
    return;
  }
  if (correo !== usr.correo.toLowerCase() && !h.esCorreoValido(correo)) {
    flashRedirect(req, res, `/admin/usuarios/${usr.id}`, {
      error: 'Usa un correo de Gmail o Hotmail.',
    });
    return;
  }
  if (telefono.error) {
    flashRedirect(req, res, `/admin/usuarios/${usr.id}`, {
      error: telefono.error,
    });
    return;
  }
  if (db.usuarios.some((u) => u.id !== usr.id && u.correo.toLowerCase() === correo)) {
    flashRedirect(req, res, `/admin/usuarios/${usr.id}`, {
      error: 'Otro usuario ya utiliza ese correo electrónico.',
    });
    return;
  }

  usr.nombre = nombre;
  usr.correo = correo;
  usr.cedula = cedula;
  usr.telefono = telefono.valor || null;
  usr.cargo = cargo;
  usr.departamento = departamento;
  usr.direccion = direccion;
  usr.notas = notas;
  if (fechaStr) {
    const parsedDate = new Date(`${fechaStr}T08:00:00`);
    if (!Number.isNaN(parsedDate.getTime())) {
      usr.fecha_ingreso = parsedDate;
    }
  } else {
    usr.fecha_ingreso = null;
  }

  if (usr.id !== req.usuario!.id && usr.rol !== 'admin') {
    usr.estado = req.body.estado === 'inactivo' ? 'inactivo' : 'activo';
    const rolReq = String(req.body.rol || '') as RolUsuario;
    if (ROLES_VALIDOS.includes(rolReq)) {
      usr.rol = rolReq;
    }
  }

  db.registrarCambio(
    req.usuario!,
    'Perfil actualizado',
    'Usuario',
    `${usr.nombre} (${usr.correo} · ${db.nombreRol(usr.rol)})`
  );
  await guardarAhora();
  flashRedirect(req, res, `/admin/usuarios/${usr.id}`, {
    exito: `Ficha de ${usr.nombre} actualizada correctamente.`,
  });
});

adminRouter.post('/usuarios/:id/codigos-respaldo', directivoGuard, async (req, res) => {
  const usr = db.usuarios.find((u) => u.id === Number(req.params.id));
  if (!usr) {
    flashRedirect(req, res, '/admin/usuarios', { error: 'Usuario no encontrado.' });
    return;
  }
  if (usr.rol === 'admin' && req.usuario!.rol !== 'admin') {
    flashRedirect(req, res, `/admin/usuarios/${usr.id}`, {
      error: 'Solo el Administrador Maestro (admin) puede generar sus propios códigos de respaldo.',
    });
    return;
  }
  const { planos, hashes } = h.generarCodigosRespaldo(1);
  usr.codigosRespaldoHashes = hashes;
  if (req.session) {
    req.session.codigosRespaldoAdmin = { userId: usr.id, codigos: planos };
  }
  db.registrarCambio(
    req.usuario!,
    'Código de respaldo (Directivo)',
    'Usuario',
    `${usr.correo} (1 código emitido)`
  );
  await guardarAhora();
  flashRedirect(req, res, `/admin/usuarios/${usr.id}`, {
    exito: `Se generó el código único de respaldo para ${usr.nombre}. Imprímelo o entrégalo ahora; por seguridad no se volverá a mostrar.`,
  });
});

adminRouter.post('/usuarios/:id/contrasena', directivoGuard, async (req, res) => {
  const usr = db.usuarios.find((u) => u.id === Number(req.params.id));
  const volverUrl = req.body.volver_perfil === '1' && usr ? `/admin/usuarios/${usr.id}` : '/admin/usuarios';
  if (!usr) {
    flashRedirect(req, res, '/admin/usuarios', { error: 'Usuario no encontrado.' });
    return;
  }
  if (usr.rol === 'admin' && req.usuario!.rol !== 'admin') {
    flashRedirect(req, res, volverUrl, {
      error: 'Solo el Administrador Maestro (admin) puede modificar su propia contraseña.',
    });
    return;
  }
  if (usr.id === req.usuario!.id) {
    flashRedirect(req, res, '/cambiar-contrasena', {
      error: 'Para cambiar tu propia contraseña, ingresa tu clave actual aquí.',
    });
    return;
  }
  const nueva = String(req.body.nueva_contrasena || '');
  if (nueva.length < 8) {
    flashRedirect(req, res, volverUrl, {
      error: `La nueva contraseña para ${usr.nombre} debe tener al menos 8 caracteres.`,
    });
    return;
  }
  usr.contrasenaHash = bcrypt.hashSync(nueva, 8);
  const reactivar = req.body.activar_cuenta === '1' && usr.estado !== 'activo';
  if (reactivar) {
    usr.estado = 'activo';
  }
  db.registrarCambio(
    req.usuario!,
    'Restablecimiento de clave',
    'Usuario',
    `${usr.correo}${reactivar ? ' (cuenta reactivada)' : ''}`
  );
  await guardarAhora();
  flashRedirect(req, res, volverUrl, {
    exito: reactivar
      ? `Contraseña de ${usr.nombre} restablecida y acceso reactivado. Indícale ingresar con su nueva clave y cambiarla desde su menú.`
      : `Contraseña de ${usr.nombre} restablecida. Indícale ingresar con su nueva clave y cambiarla desde su menú.`,
  });
});

function filtrarRegistros(query: Record<string, unknown>) {
  const q = String(query.q || '').trim().toLowerCase();
  const usuario = String(query.usuario || '').trim();
  const accion = String(query.accion || '').trim();
  const entidad = String(query.entidad || '').trim();
  const desde = String(query.desde || '').trim();
  const hasta = String(query.hasta || '').trim();

  const desdeDate = desde ? new Date(`${desde}T00:00:00`) : null;
  const hastaDate = hasta ? new Date(`${hasta}T23:59:59.999`) : null;

  const filtrados = db.registros.filter((r) => {
    if (usuario && r.usuario_nombre !== usuario) return false;
    if (accion && r.accion !== accion) return false;
    if (entidad && r.entidad !== entidad) return false;
    if (desdeDate && !Number.isNaN(desdeDate.getTime()) && r.fecha < desdeDate) return false;
    if (hastaDate && !Number.isNaN(hastaDate.getTime()) && r.fecha > hastaDate) return false;
    if (q) {
      const hay = `${r.usuario_nombre} ${r.accion} ${r.entidad} ${r.detalle}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return {
    filtros: { q, usuario, accion, entidad, desde, hasta },
    filtrados,
  };
}

adminRouter.get('/registro-de-cambios', directivoGuard, (req, res) => {
  const { filtros, filtrados } = filtrarRegistros(req.query);
  const usuariosFiltro = Array.from(new Set(db.registros.map((r) => r.usuario_nombre))).sort();
  const accionesFiltro = Array.from(new Set(db.registros.map((r) => r.accion))).sort();
  const entidadesFiltro = Array.from(new Set(db.registros.map((r) => r.entidad))).sort();

  res.render('admin/registro', {
    registros: filtrados,
    totalRegistros: db.registros.length,
    filtros,
    usuariosFiltro,
    accionesFiltro,
    entidadesFiltro,
  });
});

adminRouter.get('/registro-de-cambios/exportar', directivoGuard, async (req, res) => {
  const { filtros, filtrados } = filtrarRegistros(req.query);
  db.registrarCambio(
    req.usuario!,
    'Exportación',
    'Registro de cambios',
    `Excel con ${filtrados.length} eventos`
  );
  const wb = crearLibroExcel();
  agregarHojaTabla(
    wb,
    {
      nombre: 'Bitacora',
      titulo: 'Registro de Cambios y Auditoría',
      subtitulo: `Generado el ${h.formatFechaHora(new Date())} por ${req.usuario!.nombre}`,
      filtros: [
        ['Usuario', filtros.usuario || 'Todos'],
        ['Acción', filtros.accion || 'Todas'],
        ['Módulo', filtros.entidad || 'Todos'],
        ['Búsqueda', filtros.q || 'Todas'],
      ],
      columnas: [
        { header: 'Fecha', formato: 'fecha' },
        { header: 'Usuario', formato: 'texto' },
        { header: 'Acción', formato: 'texto' },
        { header: 'Módulo / Entidad', formato: 'texto' },
        { header: 'Detalle', formato: 'texto' },
      ],
      filas: filtrados.map((r) => [r.fecha, r.usuario_nombre, r.accion, r.entidad, r.detalle]),
      tablaNombre: 'Tabla_Bitacora_Sistema',
    },
    1
  );
  const tag = filtros.hasta || h.formatDateInput(new Date());
  await enviarExcel(res, `registro-de-cambios-${tag}.xlsx`, wb);
});

adminRouter.get('/registro-de-cambios/pdf', directivoGuard, (req, res) => {
  const { filtros, filtrados } = filtrarRegistros(req.query);
  const qs = new URLSearchParams(Object.entries(filtros).filter(([, v]) => Boolean(v))).toString();
  db.registrarCambio(req.usuario!, 'Exportación', 'Registro de cambios', `PDF con ${filtrados.length} eventos`);
  res.render('gestion/documento-tabla', {
    titulo: 'Registro de Cambios y Auditoría',
    categoriaDoc: 'Dirección · Bitácora del sistema',
    volverUrl: `/admin/registro-de-cambios${qs ? '?' + qs : ''}`,
    excelUrl: `/admin/registro-de-cambios/exportar${qs ? '?' + qs : ''}`,
    autoImprimir: req.query.auto === '1',
    generadoEn: new Date(),
    filtrosLista: [
      ['Usuario', filtros.usuario || 'Todos'],
      ['Acción', filtros.accion || 'Todas'],
      ['Módulo', filtros.entidad || 'Todos'],
      ['Eventos', String(filtrados.length)],
    ],
    kpis: [{ etiqueta: 'Eventos registrados', valor: String(filtrados.length), destacado: true }],
    secciones: [
      {
        titulo: `Eventos de auditoría (${filtrados.length})`,
        columnas: [
          { titulo: 'Fecha' },
          { titulo: 'Usuario' },
          { titulo: 'Acción', negrita: true },
          { titulo: 'Entidad' },
          { titulo: 'Detalle' },
        ],
        filas: filtrados.map((r) => [
          h.formatFechaHora(r.fecha),
          r.usuario_nombre,
          r.accion,
          r.entidad,
          r.detalle,
        ]),
      },
    ],
  });
});

adminRouter.get('/respaldos', directivoGuard, async (_req, res) => {
  res.render('admin/respaldos', {
    respaldos: await listarRespaldos(),
    modoPersistencia: usaPostgres() ? 'PostgreSQL en la nube (permanente)' : 'Archivo local (data/rialto7-db.json)',
    conteoActual: {
      productos: db.productos.filter((p) => !p.deletedAt).length,
      clientes: db.clientes.length,
      pedidos: db.pedidos.filter((p) => !p.deletedAt).length,
      cotizaciones: db.cotizaciones.length,
      pagos: db.pagos.length,
      usuarios: db.usuarios.length,
      registros: db.registros.length,
    },
  });
});

adminRouter.post('/respaldos', directivoGuard, async (req, res) => {
  const fecha = new Date();
  const nombre = `respaldo-rialto7-${fecha.toISOString().replace(/[:.]/g, '-')}.json`;
  const estado = db.exportarEstado();
  const snapshot = {
    fecha: fecha.toISOString(),
    ...estado,
  };
  const json = JSON.stringify(snapshot, null, 2);
  if (!usaPostgres()) respaldosEnMemoria.unshift({
    nombre,
    fecha,
    resumen: resumenDeSnapshot(estado),
    json,
  });
  guardarArchivoRespaldo(nombre, json);
  if (!usaPostgres() && !fs.existsSync(path.join(RESPALDOS_DIR, nombre))) {
    respaldosEnMemoria.shift();
    flashRedirect(req, res, '/admin/respaldos', { error: 'No se pudo escribir el respaldo en el disco. Revisa que haya espacio libre.' });
    return;
  }
  db.registrarCambio(req.usuario!, 'Respaldo', 'Sistema', nombre);
  await guardarAhora();
  flashRedirect(req, res, '/admin/respaldos', { exito: `Respaldo ${nombre} generado y guardado.` });
});

adminRouter.get('/respaldos/actual.json', directivoGuard, async (req, res) => {
  const fecha = new Date();
  const nombre = `respaldo-rialto7-${h.formatDateInput(fecha)}.json`;
  const snapshot = {
    fecha: fecha.toISOString(),
    ...db.exportarEstado(),
  };
  db.registrarCambio(req.usuario!, 'Descarga respaldo', 'Sistema', nombre);
  await guardarAhora();
  res.setHeader('Content-Disposition', `attachment; filename="${nombre}"`);
  res.setHeader('Content-Type', 'application/json');
  res.send(JSON.stringify(snapshot, null, 2));
});

// Un .zip con los datos, las fotos subidas y los comprobantes: sirve para mudar el portal entero
adminRouter.get('/respaldos/completo.zip', directivoGuard, async (req, res) => {
  const fecha = new Date();
  const zip = new JSZip();
  const estado = db.exportarEstado();
  const rutas = new Set(
    [...db.productos.map((p) => p.imagen), ...db.pagos.map((p) => p.comprobante)].filter(
      (r): r is string => Boolean(r) && /^(uploads|comprobantes)\//.test(String(r))
    )
  );
  let incluidos = 0;
  for (const ruta of rutas) {
    const datos = await leerArchivoGuardado(ruta);
    if (!datos) continue;
    zip.file(`archivos/${ruta}`, datos, { compression: 'STORE' });
    incluidos++;
  }
  zip.file('datos.json', JSON.stringify({ fecha: fecha.toISOString(), ...estado }, null, 2));
  const contenido = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const nombre = `respaldo-completo-rialto7-${h.formatDateInput(fecha)}.zip`;
  db.registrarCambio(req.usuario!, 'Descarga respaldo', 'Sistema', `${nombre} (${incluidos} de ${rutas.size} fotos y comprobantes)`);
  await guardarAhora();
  res.setHeader('Content-Disposition', `attachment; filename="${nombre}"`);
  res.type('application/zip').send(contenido);
});

/** Restaurar reemplaza todo: antes se guarda cómo estaba el portal, por si hay que volver atrás. */
function respaldarAntesDeRestaurar(): void {
  const fecha = new Date();
  guardarArchivoRespaldo(
    `antes-de-restaurar-${fecha.toISOString().replace(/[:.]/g, '-')}.json`,
    JSON.stringify({ fecha: fecha.toISOString(), ...db.exportarEstado() }, null, 2)
  );
}

adminRouter.get('/respaldos/excel-completo', directivoGuard, async (req, res) => {
  const ahora = new Date();
  const sub = `Copia de seguridad completa · Generado el ${h.formatFechaHora(ahora)} por ${req.usuario!.nombre}`;
  const wb = crearLibroExcel();

  agregarHojaTabla(
    wb,
    {
      nombre: 'Productos',
      titulo: 'Copia de Seguridad · Productos e Inventario',
      subtitulo: sub,
      columnas: [
        { header: 'Código', formato: 'texto' },
        { header: 'Nombre', formato: 'texto' },
        { header: 'Categoría', formato: 'texto' },
        { header: 'Marca', formato: 'texto' },
        { header: 'Precio USD', formato: 'usd' },
        { header: 'Costo USD', formato: 'usd' },
        { header: 'Stock', formato: 'entero', totalsRowFunction: 'sum' },
        { header: 'Exento IVA', formato: 'texto' },
        { header: 'Estado', formato: 'texto' },
      ],
      filas: db.productos.map((p) => [
        p.codigo_fabrica,
        p.nombre,
        db.categorias.find((c) => c.id === p.id_categoria)?.nombre ?? '—',
        p.marca,
        p.precio,
        p.costo ?? 0,
        p.stock,
        p.exento_iva ? 'Sí' : 'No',
        p.deletedAt ? 'Archivado' : p.activo ? 'Activo' : 'Inactivo',
      ]),
      mostrarTotales: true,
      tablaNombre: 'Tabla_Copia_Productos',
    },
    1
  );

  agregarHojaTabla(
    wb,
    {
      nombre: 'Clientes',
      titulo: 'Copia de Seguridad · Clientes',
      subtitulo: sub,
      columnas: [
        { header: 'Identificación', formato: 'texto' },
        { header: 'Nombre', formato: 'texto' },
        { header: 'Teléfono', formato: 'texto' },
        { header: 'Correo', formato: 'texto' },
        { header: 'Dirección', formato: 'texto' },
        { header: 'Crédito', formato: 'texto' },
        { header: 'Límite USD', formato: 'usd' },
        { header: 'Deuda USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Última actividad', formato: 'fecha' },
        { header: 'Notas internas', formato: 'texto' },
      ],
      filas: db.clientes.map((c) => [
        c.identificacion,
        c.nombre,
        c.telefono,
        c.correo || '—',
        c.direccion,
        c.credito_habilitado ? `Sí (${c.plazo_credito_dias} días)` : 'No',
        c.limite_credito ?? 0,
        db.deudaCreditoUsd(c.id),
        db.ultimaActividadCliente(c),
        (c.notas || [])
          .map((n) => `[${h.CATEGORIAS_NOTA_CLIENTE[n.categoria]?.etiqueta || n.categoria}] ${n.texto}`)
          .join(' | ') || '—',
      ]),
      mostrarTotales: true,
      tablaNombre: 'Tabla_Copia_Clientes',
    },
    2
  );

  agregarHojaTabla(
    wb,
    {
      nombre: 'Pedidos',
      titulo: 'Copia de Seguridad · Pedidos y Ventas',
      subtitulo: sub,
      columnas: [
        { header: 'Código', formato: 'texto' },
        { header: 'Fecha', formato: 'fecha' },
        { header: 'Cliente', formato: 'texto' },
        { header: 'Origen', formato: 'texto' },
        { header: 'Moneda', formato: 'texto' },
        { header: 'Total USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Total Bs.', formato: 'bs', totalsRowFunction: 'sum' },
        { header: 'Abonado USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Saldo USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Estado', formato: 'texto' },
        { header: 'Estado pago', formato: 'texto' },
      ],
      filas: db.pedidos.map((ped) => [
        ped.codigo,
        ped.fecha,
        db.clientes.find((c) => c.id === ped.id_cliente)?.nombre ?? '—',
        ped.origen,
        ped.moneda_pago,
        ped.total,
        ped.total_bs,
        db.abonadoUsd(ped),
        db.saldoUsd(ped),
        ped.deletedAt ? 'ARCHIVADO' : ped.estado.toUpperCase(),
        ped.estado_pago.replace('_', ' ').toUpperCase(),
      ]),
      mostrarTotales: true,
      tablaNombre: 'Tabla_Copia_Pedidos',
    },
    3
  );

  agregarHojaTabla(
    wb,
    {
      nombre: 'Cotizaciones',
      titulo: 'Copia de Seguridad · Cotizaciones',
      subtitulo: sub,
      columnas: [
        { header: 'Código', formato: 'texto' },
        { header: 'Fecha', formato: 'fecha' },
        { header: 'Cliente', formato: 'texto' },
        { header: 'Moneda', formato: 'texto' },
        { header: 'Total USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Estado', formato: 'texto' },
      ],
      filas: db.cotizaciones.map((cot) => [
        cot.codigo,
        cot.fecha,
        db.clientes.find((c) => c.id === cot.id_cliente)?.nombre ?? '—',
        cot.moneda_pago,
        cot.total,
        cot.estado.toUpperCase(),
      ]),
      mostrarTotales: true,
      tablaNombre: 'Tabla_Copia_Cotizaciones',
    },
    4
  );

  agregarHojaTabla(
    wb,
    {
      nombre: 'Pagos',
      titulo: 'Copia de Seguridad · Pagos',
      subtitulo: sub,
      columnas: [
        { header: 'Fecha', formato: 'fecha' },
        { header: 'Pedido', formato: 'texto' },
        { header: 'Método', formato: 'texto' },
        { header: 'Referencia', formato: 'texto' },
        { header: 'Moneda', formato: 'texto' },
        { header: 'Monto original', formato: 'bs' },
        { header: 'Equiv. USD', formato: 'usd', totalsRowFunction: 'sum' },
        { header: 'Estado', formato: 'texto' },
      ],
      filas: db.pagos.map((p) => [
        p.fecha_pago,
        db.pedidos.find((ped) => ped.id === p.id_pedido)?.codigo ?? '—',
        h.METODOS_PAGO[p.metodo]?.nombre || p.metodo,
        p.referencia ?? '—',
        p.moneda,
        p.monto,
        p.monto_usd,
        p.estado.replace('_', ' ').toUpperCase(),
      ]),
      mostrarTotales: true,
      tablaNombre: 'Tabla_Copia_Pagos',
    },
    5
  );

  agregarHojaTabla(
    wb,
    {
      nombre: 'Movimientos',
      titulo: 'Copia de Seguridad · Movimientos de Inventario',
      subtitulo: sub,
      columnas: [
        { header: 'Fecha', formato: 'fecha' },
        { header: 'Código', formato: 'texto' },
        { header: 'Producto', formato: 'texto' },
        { header: 'Tipo', formato: 'texto' },
        { header: 'Cantidad', formato: 'entero' },
        { header: 'Stock ant.', formato: 'entero' },
        { header: 'Stock nuevo', formato: 'entero' },
        { header: 'Motivo', formato: 'texto' },
      ],
      filas: db.movimientos.map((m) => {
        const prod = db.productos.find((p) => p.id === m.id_producto);
        return [
          m.fecha,
          prod?.codigo_fabrica ?? '—',
          prod?.nombre ?? '—',
          m.tipo.toUpperCase(),
          m.cantidad,
          m.stock_anterior,
          m.stock_nuevo,
          m.motivo,
        ];
      }),
      tablaNombre: 'Tabla_Copia_Movimientos',
    },
    6
  );

  agregarHojaTabla(
    wb,
    {
      nombre: 'Usuarios',
      titulo: 'Copia de Seguridad · Personal y Usuarios',
      subtitulo: sub,
      columnas: [
        { header: 'Nombre', formato: 'texto' },
        { header: 'Correo', formato: 'texto' },
        { header: 'Rol', formato: 'texto' },
        { header: 'Estado', formato: 'texto' },
        { header: 'Cédula', formato: 'texto' },
        { header: 'Teléfono', formato: 'texto' },
        { header: 'Cargo', formato: 'texto' },
        { header: 'Departamento', formato: 'texto' },
      ],
      filas: db.usuarios.map((u) => [
        u.nombre,
        u.correo,
        db.nombreRol(u.rol),
        u.estado,
        u.cedula || '—',
        u.telefono || '—',
        u.cargo || '—',
        u.departamento || '—',
      ]),
      tablaNombre: 'Tabla_Copia_Usuarios',
    },
    7
  );

  agregarHojaTabla(
    wb,
    {
      nombre: 'Bitacora',
      titulo: 'Copia de Seguridad · Registro de Cambios',
      subtitulo: sub,
      columnas: [
        { header: 'Fecha', formato: 'fecha' },
        { header: 'Usuario', formato: 'texto' },
        { header: 'Acción', formato: 'texto' },
        { header: 'Entidad', formato: 'texto' },
        { header: 'Detalle', formato: 'texto' },
      ],
      filas: db.registros.map((r) => [r.fecha, r.usuario_nombre, r.accion, r.entidad, r.detalle]),
      tablaNombre: 'Tabla_Copia_Bitacora',
    },
    8
  );

  db.registrarCambio(req.usuario!, 'Exportación', 'Copia completa', 'Excel integral (8 tablas)');
  await guardarAhora();
  await enviarExcel(res, `copia-completa-rialto7-${h.formatDateInput(ahora)}.xlsx`, wb);
});

adminRouter.post('/respaldos/subir', directivoGuard, leerArchivo('archivo_respaldo', 300), async (req, res) => {
  if (!req.file || !/\.(json|zip)$/i.test(req.file.originalname)) {
    flashRedirect(req, res, '/admin/respaldos', {
      error: req.errorArchivo || 'Selecciona un archivo de respaldo válido (.zip o .json).',
    });
    return;
  }
  try {
    const zip = /\.zip$/i.test(req.file.originalname) ? await JSZip.loadAsync(req.file.buffer) : null;
    const raw = zip ? ((await zip.file('datos.json')?.async('string')) ?? '') : req.file.buffer.toString('utf8');
    const snap = JSON.parse(raw) as unknown;
    if (!esSnapshotValido(snap)) {
      flashRedirect(req, res, '/admin/respaldos', {
        error: 'El archivo no corresponde a una copia de seguridad válida de Rialto 7.',
      });
      return;
    }
    const nombre = `subido-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    respaldarAntesDeRestaurar();
    let repuestos = 0;
    for (const entrada of Object.values(zip?.files ?? {})) {
      if (entrada.dir || !entrada.name.startsWith('archivos/')) continue;
      if (restaurarArchivo(entrada.name.slice('archivos/'.length), await entrada.async('nodebuffer'))) repuestos++;
    }
    conservarPrivacidad(() => db.importarEstado(snap));
    db.registrarCambio(req.usuario!, 'Restauración desde archivo', 'Sistema', req.file.originalname);
    guardarArchivoRespaldo(nombre, raw);
    if (!usaPostgres()) respaldosEnMemoria.unshift({
      nombre,
      fecha: new Date(),
      resumen: resumenDeSnapshot(snap),
      json: raw,
    });
    await guardarAhora();
    flashRedirect(req, res, '/admin/respaldos', {
      exito: `Copia «${req.file.originalname}» restaurada y guardada correctamente.${zip ? ` Fotos y comprobantes recuperados: ${repuestos}.` : ''}`,
    });
  } catch {
    flashRedirect(req, res, '/admin/respaldos', {
      error: 'No se pudo leer el archivo. Verifica que no esté dañado.',
    });
  }
});

adminRouter.get('/respaldos/:nombre', directivoGuard, async (req, res) => {
  const r = await leerRespaldoPorNombre(String(req.params.nombre || ''));
  if (!r) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Respaldo no encontrado.' });
    return;
  }
  res.setHeader('Content-Disposition', `attachment; filename="${r.nombre}"`);
  res.setHeader('Content-Type', 'application/json');
  res.send(r.json);
});

adminRouter.post('/respaldos/:nombre/restaurar', directivoGuard, async (req, res) => {
  const r = await leerRespaldoPorNombre(String(req.params.nombre || ''));
  if (!r) {
    flashRedirect(req, res, '/admin/respaldos', { error: 'Respaldo no encontrado.' });
    return;
  }
  try {
    const snap = JSON.parse(r.json) as unknown;
    if (!esSnapshotValido(snap)) {
      flashRedirect(req, res, '/admin/respaldos', { error: 'El respaldo no tiene una estructura válida.' });
      return;
    }
    respaldarAntesDeRestaurar();
    conservarPrivacidad(() => db.importarEstado(snap));
    db.registrarCambio(req.usuario!, 'Restauración', 'Sistema', r.nombre);
    await guardarAhora();
    flashRedirect(req, res, '/admin/respaldos', { exito: `Respaldo ${r.nombre} restaurado y guardado correctamente.` });
  } catch {
    flashRedirect(req, res, '/admin/respaldos', { error: 'No se pudo leer el respaldo.' });
  }
});
