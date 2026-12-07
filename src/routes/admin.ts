import { Router } from 'express';
import bcrypt from 'bcryptjs';
import * as XLSX from 'xlsx';
import { db } from '../store/db.ts';
import { guardarAhora, type PersistedSnapshot } from '../store/persistencia.ts';
import * as h from '../services/helpers.ts';
import { agregarHojaTabla, crearLibroExcel, enviarExcel } from '../services/excel.ts';
import {
  flashRedirect,
  parseTelefonoOpcional,
  requireRole,
  uploadArchivo,
  uploadMemory,
} from '../middleware/context.ts';
import { sincronizarTasaBcv } from '../services/bcv.ts';
import type { Producto, RolUsuario } from '../types.ts';

export const adminRouter = Router();
const adminGuard = requireRole('administrativo', 'directivo');
const directivoGuard = requireRole('directivo');

const respaldosEnMemoria: { nombre: string; fecha: Date; resumen: string; json: string }[] = [];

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

adminRouter.post('/productos', adminGuard, uploadArchivo.single('imagen'), (req, res) => {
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
    imagen: req.file ? `uploads/${req.file.filename}` : null,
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

adminRouter.put('/productos/:id', adminGuard, uploadArchivo.single('imagen'), (req, res) => {
  const prod = db.productos.find((p) => p.id === Number(req.params.id));
  if (!prod) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Producto no encontrado.' });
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
  if (req.file) prod.imagen = `uploads/${req.file.filename}`;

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
adminRouter.get('/configuracion', directivoGuard, (_req, res) => {
  res.render('admin/configuracion', {
    cfg: (k: string, def = '') => db.configValor(k, def),
  });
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

  if (!nombre || !correo.includes('@') || pass.length < 8) {
    flashRedirect(req, res, '/admin/usuarios', { error: 'Completa nombre, correo válido y contraseña (mín. 8 caracteres).' });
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
  if (usr && usr.id !== req.usuario!.id) {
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

  if (usr.id !== req.usuario!.id) {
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
  db.registrarCambio(req.usuario!, 'Restablecimiento de clave', 'Usuario', usr.correo);
  await guardarAhora();
  flashRedirect(req, res, volverUrl, {
    exito: `Contraseña de ${usr.nombre} restablecida. Indícale ingresar con su nueva clave y cambiarla desde su menú.`,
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

adminRouter.get('/respaldos', directivoGuard, (_req, res) => {
  res.render('admin/respaldos', { respaldos: respaldosEnMemoria });
});

adminRouter.post('/respaldos', directivoGuard, async (req, res) => {
  const fecha = new Date();
  const nombre = `respaldo-rialto7-${fecha.toISOString().replace(/[:.]/g, '-')}.json`;
  const snapshot = {
    fecha: fecha.toISOString(),
    ...db.exportarEstado(),
  };
  respaldosEnMemoria.unshift({
    nombre,
    fecha,
    resumen: `${db.productos.length} productos · ${db.pedidos.length} pedidos · ${db.registros.length} eventos`,
    json: JSON.stringify(snapshot, null, 2),
  });
  db.registrarCambio(req.usuario!, 'Respaldo', 'Sistema', nombre);
  await guardarAhora();
  flashRedirect(req, res, '/admin/respaldos', { exito: `Respaldo ${nombre} generado.` });
});

adminRouter.get('/respaldos/:nombre', directivoGuard, (req, res) => {
  const r = respaldosEnMemoria.find((x) => x.nombre === req.params.nombre);
  if (!r) {
    res.status(404).render('error', { codigo: 404, mensaje: 'Respaldo no encontrado.' });
    return;
  }
  res.setHeader('Content-Disposition', `attachment; filename="${r.nombre}"`);
  res.setHeader('Content-Type', 'application/json');
  res.send(r.json);
});

adminRouter.post('/respaldos/:nombre/restaurar', directivoGuard, async (req, res) => {
  const r = respaldosEnMemoria.find((x) => x.nombre === req.params.nombre);
  if (!r) {
    flashRedirect(req, res, '/admin/respaldos', { error: 'Respaldo no encontrado.' });
    return;
  }
  try {
    const snap = JSON.parse(r.json) as PersistedSnapshot;
    db.importarEstado(snap);
    db.registrarCambio(req.usuario!, 'Restauración', 'Sistema', r.nombre);
    await guardarAhora();
    flashRedirect(req, res, '/admin/respaldos', { exito: `Respaldo ${r.nombre} restaurado correctamente.` });
  } catch {
    flashRedirect(req, res, '/admin/respaldos', { error: 'No se pudo leer el respaldo.' });
  }
});
