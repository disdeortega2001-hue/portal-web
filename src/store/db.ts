import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { tieneClavePorDefecto } from '../services/acceso.ts';
import { calcularComercial, type LineaEntrada } from '../services/calculadora.ts';
import { formatDateInput, METODOS_PAGO, OPCIONES_CREDITO } from '../services/helpers.ts';
import { programarGuardado, type PersistedSnapshot } from './persistencia.ts';
import type {
  Categoria,
  CategoriaNotaCliente,
  Cliente,
  ConfigEntry,
  ContactoDocumento,
  Cotizacion,
  DetalleCotizacion,
  DetallePedido,
  MovimientoInventario,
  NotaCliente,
  Pago,
  Pedido,
  Producto,
  RegistroCambio,
  Reporte,
  RolUsuario,
  Usuario,
} from '../types.ts';

class Store {
  usuarios: Usuario[] = [];
  categorias: Categoria[] = [];
  productos: Producto[] = [];
  clientes: Cliente[] = [];
  cotizaciones: Cotizacion[] = [];
  detalleCotizaciones: DetalleCotizacion[] = [];
  pedidos: Pedido[] = [];
  detallePedidos: DetallePedido[] = [];
  pagos: Pago[] = [];
  movimientos: MovimientoInventario[] = [];
  reportes: Reporte[] = [];
  registros: RegistroCambio[] = [];
  config: Map<string, ConfigEntry> = new Map();

  /** Ingresos fallidos por cuenta y conexión (ver LimitadorIntentos). */
  intentos: Record<string, { n: number; vence: number }> = {};

  private seq = {
    usuario: 1,
    categoria: 1,
    producto: 1,
    cliente: 1,
    notaCliente: 1,
    cotizacion: 1,
    detCot: 1,
    pedido: 1,
    detPed: 1,
    pago: 1,
    mov: 1,
    rep: 1,
    reg: 1,
  };

  private hidratado = false;

  constructor() {
    this.seed();
    this.hidratado = true;
  }

  exportarEstado(): PersistedSnapshot {
    return {
      version: 1,
      usuarios: this.usuarios,
      categorias: this.categorias,
      productos: this.productos,
      clientes: this.clientes,
      cotizaciones: this.cotizaciones,
      detalleCotizaciones: this.detalleCotizaciones,
      pedidos: this.pedidos,
      detallePedidos: this.detallePedidos,
      pagos: this.pagos,
      movimientos: this.movimientos,
      reportes: this.reportes,
      registros: this.registros,
      config: Array.from(this.config.entries()),
      seq: { ...this.seq },
      intentos: this.intentos,
    };
  }

  importarEstado(snap: PersistedSnapshot): void {
    const asDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v || Date.now())));
    const asOptDate = (v: unknown): Date | null => (v ? asDate(v) : null);
    const maxId = (arr: Array<{ id: number }>) => arr.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0);

    const claveAdminActual = this.usuarios.find((u) => u.rol === 'admin')?.contrasenaHash || '';
    if (Array.isArray(snap.usuarios)) {
      this.usuarios = (snap.usuarios as Usuario[]).map((u) => ({
        ...u,
        codigosRespaldoHashes: Array.isArray(u.codigosRespaldoHashes)
          ? u.codigosRespaldoHashes.filter((x) => typeof x === 'string')
          : [],
        fecha_ingreso: asOptDate(u.fecha_ingreso),
        createdAt: asDate(u.createdAt),
      }));
    }
    if (Array.isArray(snap.categorias)) {
      this.categorias = (snap.categorias as Categoria[]).map((c) => ({ ...c, deletedAt: asOptDate(c.deletedAt) }));
    }
    if (Array.isArray(snap.productos)) {
      this.productos = (snap.productos as Producto[]).map((p) => ({ ...p, deletedAt: asOptDate(p.deletedAt) }));
    }
    if (Array.isArray(snap.cotizaciones)) {
      this.cotizaciones = (snap.cotizaciones as Cotizacion[]).map((c) => ({ ...c, fecha: asDate(c.fecha) }));
    }
    if (Array.isArray(snap.detalleCotizaciones)) {
      this.detalleCotizaciones = snap.detalleCotizaciones as DetalleCotizacion[];
    }
    if (Array.isArray(snap.pedidos)) {
      this.pedidos = (snap.pedidos as Pedido[]).map((p) => ({
        ...p,
        fecha: asDate(p.fecha),
        fecha_confirmacion: asOptDate(p.fecha_confirmacion),
        credito_vence_en: asOptDate(p.credito_vence_en),
        ultimo_recordatorio_en: asOptDate(p.ultimo_recordatorio_en),
        entregado_en: asOptDate(p.entregado_en),
        devolucion_solicitada_en: asOptDate(p.devolucion_solicitada_en),
        deletedAt: asOptDate(p.deletedAt),
      }));
    }
    if (Array.isArray(snap.detallePedidos)) {
      this.detallePedidos = snap.detallePedidos as DetallePedido[];
    }
    if (Array.isArray(snap.pagos)) {
      this.pagos = (snap.pagos as Pago[]).map((p) => ({
        ...p,
        fecha_pago: asDate(p.fecha_pago),
        verificado_en: asOptDate(p.verificado_en),
      }));
    }
    if (Array.isArray(snap.clientes)) {
      this.clientes = (snap.clientes as Cliente[]).map((c) => {
        const notas: NotaCliente[] = Array.isArray(c.notas)
          ? c.notas.map((n) => ({
              ...n,
              fecha: asDate(n.fecha),
              categoria: (['general', 'impago', 'comportamiento', 'devoluciones'].includes(String(n.categoria))
                ? n.categoria
                : 'general') as CategoriaNotaCliente,
            }))
          : [];
        const fechasRelacionadas = [
          ...this.pedidos.filter((p) => p.id_cliente === c.id).map((p) => p.fecha.getTime()),
          ...this.cotizaciones.filter((q) => q.id_cliente === c.id).map((q) => q.fecha.getTime()),
        ];
        const minRel = fechasRelacionadas.length > 0 ? new Date(Math.min(...fechasRelacionadas)) : new Date();
        const maxRel = fechasRelacionadas.length > 0 ? new Date(Math.max(...fechasRelacionadas)) : minRel;
        return {
          ...c,
          solicitud_vinculacion_en: asOptDate(c.solicitud_vinculacion_en),
          notas,
          createdAt: c.createdAt ? asDate(c.createdAt) : minRel,
          updatedAt: c.updatedAt ? asDate(c.updatedAt) : maxRel,
        };
      });
    }
    if (Array.isArray(snap.movimientos)) {
      this.movimientos = (snap.movimientos as MovimientoInventario[]).map((m) => ({ ...m, fecha: asDate(m.fecha) }));
    }
    if (Array.isArray(snap.reportes)) {
      this.reportes = (snap.reportes as Reporte[]).map((r) => ({ ...r, fecha: asDate(r.fecha) }));
    }
    if (Array.isArray(snap.registros)) {
      this.registros = (snap.registros as RegistroCambio[]).map((r) => ({ ...r, fecha: asDate(r.fecha) }));
    }
    if (Array.isArray(snap.config)) {
      this.config = new Map(
        snap.config.map(([k, entry]) => {
          const e = entry as ConfigEntry;
          return [k, { ...e, updatedAt: asDate(e.updatedAt) }];
        })
      );
    }

    if (snap.intentos) this.intentos = snap.intentos;

    const s = snap.seq || {};
    const maxNotaId = this.clientes.reduce(
      (m, c) => Math.max(m, ...(c.notas || []).map((n) => Number(n.id) || 0)),
      0
    );
    this.seq = {
      usuario: Math.max(Number(s.usuario || 1), maxId(this.usuarios) + 1),
      categoria: Math.max(Number(s.categoria || 1), maxId(this.categorias) + 1),
      producto: Math.max(Number(s.producto || 1), maxId(this.productos) + 1),
      cliente: Math.max(Number(s.cliente || 1), maxId(this.clientes) + 1),
      notaCliente: Math.max(Number(s.notaCliente || 1), maxNotaId + 1),
      cotizacion: Math.max(Number(s.cotizacion || 1), maxId(this.cotizaciones) + 1),
      detCot: Math.max(Number(s.detCot || 1), maxId(this.detalleCotizaciones) + 1),
      pedido: Math.max(Number(s.pedido || 1), maxId(this.pedidos) + 1),
      detPed: Math.max(Number(s.detPed || 1), maxId(this.detallePedidos) + 1),
      pago: Math.max(Number(s.pago || 1), maxId(this.pagos) + 1),
      mov: Math.max(Number(s.mov || 1), maxId(this.movimientos) + 1),
      rep: Math.max(Number(s.rep || 1), maxId(this.reportes) + 1),
      reg: Math.max(Number(s.reg || 1), maxId(this.registros) + 1),
    };
    this.asegurarDatosPagoPorDefecto();
    this.asegurarUsuarioAdmin();
    // Un respaldo antiguo no puede devolver la clave «admin»
    const admin = this.usuarios.find((u) => u.rol === 'admin')!;
    if (tieneClavePorDefecto(admin.contrasenaHash)) admin.contrasenaHash = claveAdminActual;
  }

  /** Deja el catálogo, la configuración y el personal; quita los clientes y las ventas de ejemplo. */
  quitarDatosDemo(): void {
    this.usuarios = this.usuarios.filter((u) => u.rol !== 'cliente');
    this.clientes = [];
    this.cotizaciones = [];
    this.detalleCotizaciones = [];
    this.pedidos = [];
    this.detallePedidos = [];
    this.pagos = [];
    this.movimientos = [];
    this.reportes = [];
    this.registros = [];
    Object.assign(this.seq, { cliente: 1, cotizacion: 1, detCot: 1, pedido: 1, detPed: 1, pago: 1, mov: 1, rep: 1, reg: 1 });
  }

  /** Reemplaza la clave de fábrica del administrador por ADMIN_PASSWORD o, si no existe, por una al azar. */
  asegurarClaveAdmin(): { cambio: boolean; generada: string | null } {
    const admin = this.usuarios.find((u) => u.rol === 'admin')!;
    if (!tieneClavePorDefecto(admin.contrasenaHash)) return { cambio: false, generada: null };
    const delEntorno = String(process.env.ADMIN_PASSWORD || '').trim();
    if (delEntorno && delEntorno.length < 10) throw new Error('ADMIN_PASSWORD debe tener al menos 10 caracteres.');
    const clave = delEntorno || crypto.randomBytes(12).toString('base64url');
    admin.contrasenaHash = bcrypt.hashSync(clave, 10);
    return { cambio: true, generada: delEntorno ? null : clave };
  }

  private asegurarUsuarioAdmin(date = new Date()): void {
    const existente = this.usuarios.find(
      (u) => u.rol === 'admin' || u.correo.toLowerCase() === 'admin@gmail.com'
    );
    if (existente) {
      existente.rol = 'admin';
      existente.estado = 'activo';
      if (!existente.cedula) existente.cedula = 'admin';
      return;
    }
    const nuevoId = Math.max(0, ...this.usuarios.map((u) => u.id)) + 1;
    this.seq.usuario = Math.max(this.seq.usuario, nuevoId + 1);
    this.usuarios.unshift({
      id: nuevoId,
      nombre: 'Administrador Maestro',
      correo: 'admin@gmail.com',
      contrasenaHash: '',
      rol: 'admin',
      estado: 'activo',
      cedula: 'admin',
      cargo: 'Administrador Maestro de Respaldo',
      departamento: 'Sistemas / Dirección',
      fecha_ingreso: date,
      notas: 'Cuenta maestra de emergencia para recuperación de accesos y contraseñas del personal.',
      createdAt: date,
    });
  }

  private asegurarDatosPagoPorDefecto(date = new Date()): void {
    const defaults: Array<[string, string, string]> = [
      ['pago_movil_banco', 'Banco de Venezuela (0102)', 'Banco receptor Pago Móvil'],
      ['pago_movil_telefono', '0412-9477195', 'Teléfono Pago Móvil'],
      ['pago_movil_documento', 'J-30294462-1', 'RIF / Cédula Pago Móvil'],
      ['transferencia_banco', 'Banco de Venezuela (0102)', 'Banco receptor transferencia'],
      ['transferencia_cuenta', '01020312450000184920', 'Número de cuenta bancaria (20 dígitos)'],
      ['transferencia_titular', 'Inversiones Rialto 7 C.A.', 'Titular de la cuenta bancaria'],
      ['transferencia_documento', 'J-30294462-1', 'RIF de la cuenta bancaria'],
      ['zelle_correo', 'pagos@rialto7.com', 'Correo receptor Zelle'],
      ['zelle_titular', 'Inversiones Rialto 7 C.A.', 'Titular cuenta Zelle'],
    ];
    for (const [clave, valor, descripcion] of defaults) {
      if (!this.config.has(clave)) {
        this.config.set(clave, { clave, valor, descripcion, updatedAt: date });
      }
    }
  }

  // ---- Config helpers ----
  configValor(clave: string, def = ''): string {
    return this.config.get(clave)?.valor ?? def;
  }

  setConfig(clave: string, valor: string, descripcion = '', date = new Date()): void {
    const prev = this.config.get(clave);
    this.config.set(clave, {
      clave,
      valor: String(valor),
      descripcion: descripcion || prev?.descripcion || '',
      updatedAt: date,
    });
    if (this.hidratado) programarGuardado();
  }

  tasaCambio(): number {
    return Math.max(0.0001, Number(this.configValor('tasa_cambio', '36.50')) || 36.5);
  }

  porcentajeIva(): number {
    return Number(this.configValor('porcentaje_iva', '16')) || 16;
  }

  porcentajeIgtf(): number {
    return Number(this.configValor('porcentaje_igtf', '3')) || 3;
  }

  umbralStockBajo(): number {
    return Number(this.configValor('umbral_stock_bajo', '5')) || 5;
  }

  telefonoWhatsapp(): string {
    return this.configValor('telefono_whatsapp', '');
  }

  metodosDisponibles(): Record<
    string,
    (typeof METODOS_PAGO)[string] & { datos: Record<string, string> }
  > {
    const out: Record<string, (typeof METODOS_PAGO)[string] & { datos: Record<string, string> }> = {};
    for (const [clave, def] of Object.entries(METODOS_PAGO)) {
      if (this.configValor(`${clave}_activo`, '1') !== '1') continue;
      const datos: Record<string, string> = {};
      for (const [cKey, label] of Object.entries(def.campos)) {
        const val = this.configValor(cKey, '').trim();
        if (val !== '') datos[label] = val;
      }
      out[clave] = { ...def, datos };
    }
    return out;
  }

  // ---- Role & User helpers ----
  esPersonal(u?: Usuario | null): boolean {
    return Boolean(u && ['vendedor', 'administrativo', 'directivo', 'admin'].includes(u.rol));
  }

  puedeAdministrar(u?: Usuario | null): boolean {
    return Boolean(u && ['administrativo', 'directivo', 'admin'].includes(u.rol));
  }

  esDirectivo(u?: Usuario | null): boolean {
    return Boolean(u && ['directivo', 'admin'].includes(u.rol));
  }

  esAdminMaestro(u?: Usuario | null): boolean {
    return Boolean(u && u.rol === 'admin');
  }

  nombreRol(rol: RolUsuario): string {
    return (
      {
        admin: 'Admin (Maestro)',
        directivo: 'Directivo',
        administrativo: 'Administrativo',
        vendedor: 'Vendedor',
        cliente: 'Cliente',
      }[rol] || rol
    );
  }

  registrarCambio(
    actor: Usuario | string | null,
    accion: string,
    entidad: string,
    detalle: string,
    fecha = new Date()
  ): void {
    const id_usuario = typeof actor === 'object' && actor ? actor.id : null;
    const usuario_nombre =
      typeof actor === 'string'
        ? actor
        : actor
          ? actor.nombre
          : 'Sistema';
    this.registros.unshift({
      id: this.seq.reg++,
      fecha,
      id_usuario,
      usuario_nombre,
      accion,
      entidad,
      detalle,
    });
    if (this.hidratado) programarGuardado();
  }

  // ---- Product & Stock helpers ----
  productosActivos(): Producto[] {
    return this.productos.filter((p) => !p.deletedAt && p.activo);
  }

  reservadoDeProducto(idProducto: number): number {
    let total = 0;
    for (const ped of this.pedidos) {
      if (ped.deletedAt || ped.estado !== 'pendiente') continue;
      for (const det of this.detallePedidos) {
        if (det.id_pedido === ped.id && det.id_producto === idProducto) {
          total += det.cantidad;
        }
      }
    }
    return total;
  }

  disponibleDeProducto(p: Producto): number {
    return Math.max(0, p.stock - this.reservadoDeProducto(p.id));
  }

  validarStockDisponible(
    lineas: Array<{ id_producto: number; cantidad: number }>,
    opciones: { exigirActivo?: boolean } = {}
  ): void {
    const req = new Map<number, number>();
    for (const l of lineas) {
      const cant = Math.floor(Number(l.cantidad));
      if (!Number.isFinite(cant) || cant < 1) {
        throw new Error('La cantidad de cada producto debe ser al menos 1 unidad.');
      }
      req.set(l.id_producto, (req.get(l.id_producto) || 0) + cant);
    }
    const errores: string[] = [];
    for (const [idProd, cant] of req.entries()) {
      const prod = this.productos.find((p) => p.id === idProd && !p.deletedAt);
      if (!prod) {
        errores.push(`Producto #${idProd} no encontrado o eliminado`);
        continue;
      }
      if (opciones.exigirActivo && !prod.activo) {
        errores.push(`${prod.codigo_fabrica} (${prod.nombre}) está inactivo`);
        continue;
      }
      const disp = this.disponibleDeProducto(prod);
      if (cant > disp) {
        errores.push(
          disp <= 0
            ? `${prod.codigo_fabrica} (${prod.nombre}) está agotado o sin unidades disponibles (stock: ${prod.stock}, disponible: 0)`
            : `${prod.codigo_fabrica} (${prod.nombre}): solicitado ${cant}, disponible ${disp}`
        );
      }
    }
    if (errores.length > 0) {
      throw new Error('No se puede vender más de la existencia disponible. ' + errores.join('; ') + '.');
    }
  }

  estadoStock(cantidad: number): 'agotado' | 'bajo' | 'disponible' {
    if (cantidad <= 0) return 'agotado';
    if (cantidad <= this.umbralStockBajo()) return 'bajo';
    return 'disponible';
  }

  precioBolivares(precioUsd: number): number {
    return Math.round(precioUsd * this.tasaCambio() * 100) / 100;
  }

  // ---- Quote & Order helpers ----
  detallesDeCotizacion(idCot: number): (DetalleCotizacion & { producto: Producto })[] {
    return this.detalleCotizaciones
      .filter((d) => d.id_cotizacion === idCot)
      .map((d) => ({
        ...d,
        producto: this.productos.find((p) => p.id === d.id_producto)!,
      }))
      .filter((d) => Boolean(d.producto));
  }

  detallesDePedido(idPed: number): (DetallePedido & { producto: Producto })[] {
    return this.detallePedidos
      .filter((d) => d.id_pedido === idPed)
      .map((d) => ({
        ...d,
        producto: this.productos.find((p) => p.id === d.id_producto)!,
      }))
      .filter((d) => Boolean(d.producto));
  }

  pagosDePedido(idPed: number): Pago[] {
    return this.pagos.filter((p) => p.id_pedido === idPed);
  }

  abonadoUsd(ped: Pedido): number {
    const sum = this.pagos
      .filter((p) => p.id_pedido === ped.id && p.estado === 'verificado')
      .reduce((acc, p) => acc + p.monto_usd, 0);
    return Math.round(sum * 100) / 100;
  }

  saldoUsd(ped: Pedido): number {
    return Math.max(0, Math.round((ped.total - this.abonadoUsd(ped)) * 100) / 100);
  }

  saldoBs(ped: Pedido): number {
    return Math.round(this.saldoUsd(ped) * this.tasaCambio() * 100) / 100;
  }

  deudaCreditoUsd(clienteId: number): number {
    let sum = 0;
    for (const ped of this.pedidos) {
      if (
        !ped.deletedAt &&
        ped.a_credito &&
        ped.id_cliente === clienteId &&
        ped.estado !== 'anulado' &&
        ped.estado_pago !== 'pagado'
      ) {
        sum += this.saldoUsd(ped);
      }
    }
    return Math.round(sum * 100) / 100;
  }

  creditoTieneVencido(clienteId: number): boolean {
    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);
    return this.pedidos.some(
      (ped) =>
        !ped.deletedAt &&
        ped.a_credito &&
        ped.id_cliente === clienteId &&
        ped.estado === 'confirmado' &&
        ped.estado_pago !== 'pagado' &&
        ped.credito_vence_en &&
        ped.credito_vence_en < hoy
    );
  }

  creditoDisponibleUsd(cliente: Cliente): number | null {
    if (cliente.limite_credito === null) return null;
    return Math.max(0, Math.round((cliente.limite_credito - this.deudaCreditoUsd(cliente.id)) * 100) / 100);
  }

  creditoPermite(cliente: Cliente, montoUsd: number): boolean {
    if (!cliente.credito_habilitado) return false;
    if (this.creditoTieneVencido(cliente.id)) return false;
    const disp = this.creditoDisponibleUsd(cliente);
    if (disp === null) return true;
    return montoUsd <= disp + 0.005;
  }

  // ---- Client helpers, Notes & 5-month retention ----
  clienteSeguro(idCliente: number): {
    id: number;
    identificacion: string;
    nombre: string;
    telefono: string;
    correo: string | null;
    direccion: string;
    eliminado: boolean;
  } {
    const cli = this.clientes.find((c) => c.id === idCliente);
    if (cli) {
      return {
        id: cli.id,
        identificacion: cli.identificacion,
        nombre: cli.nombre,
        telefono: cli.telefono,
        correo: cli.correo,
        direccion: cli.direccion,
        eliminado: false,
      };
    }
    return {
      id: idCliente,
      identificacion: '—',
      nombre: 'Cliente eliminado',
      telefono: '—',
      correo: null,
      direccion: 'Datos personales depurados',
      eliminado: true,
    };
  }

  /** Datos para mostrar al comprador: los que él escribió, nunca los de la ficha registrada. */
  clienteDelDocumento(doc: { id_cliente: number; contacto?: ContactoDocumento | null }) {
    return { ...this.clienteSeguro(doc.id_cliente), ...(doc.contacto || {}) };
  }

  ultimaActividadCliente(cli: Cliente): Date {
    const timestamps: number[] = [];
    if (cli.createdAt) timestamps.push(new Date(cli.createdAt).getTime());
    if (cli.updatedAt) timestamps.push(new Date(cli.updatedAt).getTime());
    if (cli.solicitud_vinculacion_en) timestamps.push(new Date(cli.solicitud_vinculacion_en).getTime());

    for (const ped of this.pedidos) {
      if (ped.id_cliente !== cli.id) continue;
      timestamps.push(ped.fecha.getTime());
      if (ped.fecha_confirmacion) timestamps.push(ped.fecha_confirmacion.getTime());
      if (ped.entregado_en) timestamps.push(ped.entregado_en.getTime());
      if (ped.devolucion_solicitada_en) timestamps.push(ped.devolucion_solicitada_en.getTime());
      for (const pago of this.pagos) {
        if (pago.id_pedido !== ped.id) continue;
        timestamps.push(pago.fecha_pago.getTime());
        if (pago.verificado_en) timestamps.push(pago.verificado_en.getTime());
      }
    }
    for (const cot of this.cotizaciones) {
      if (cot.id_cliente === cli.id) timestamps.push(cot.fecha.getTime());
    }
    const maxTs = timestamps.length > 0 ? Math.max(...timestamps) : Date.now();
    return new Date(maxTs);
  }

  fechaCorte5Meses(ref = new Date()): Date {
    const d = new Date(ref);
    d.setMonth(d.getMonth() - 5);
    return d;
  }

  esClienteElegibleDepuracion5Meses(
    cli: Cliente,
    ref = new Date()
  ): { elegible: boolean; motivo?: string; ultimaActividad: Date } {
    const ultimaActividad = this.ultimaActividadCliente(cli);
    const corte = this.fechaCorte5Meses(ref);
    if (this.deudaCreditoUsd(cli.id) > 0) {
      return { elegible: false, motivo: 'Tiene deuda de crédito pendiente', ultimaActividad };
    }
    if (this.pedidos.some((p) => !p.deletedAt && p.id_cliente === cli.id && p.estado === 'pendiente')) {
      return { elegible: false, motivo: 'Tiene pedidos pendientes', ultimaActividad };
    }
    if (ultimaActividad >= corte) {
      return { elegible: false, motivo: 'Con actividad dentro de los últimos 5 meses', ultimaActividad };
    }
    return { elegible: true, ultimaActividad };
  }

  clientesElegiblesDepuracion(ref = new Date()): Cliente[] {
    return this.clientes.filter((c) => this.esClienteElegibleDepuracion5Meses(c, ref).elegible);
  }

  agregarNotaCliente(
    cli: Cliente,
    categoria: CategoriaNotaCliente,
    texto: string,
    usuario: Usuario,
    fecha = new Date()
  ): NotaCliente {
    const nota: NotaCliente = {
      id: this.seq.notaCliente++,
      fecha,
      categoria,
      texto: texto.trim(),
      id_usuario: usuario.id,
      autor_nombre: usuario.nombre,
    };
    cli.notas = Array.isArray(cli.notas) ? cli.notas : [];
    cli.notas.unshift(nota);
    cli.updatedAt = fecha;
    if (this.hidratado) programarGuardado();
    return nota;
  }

  eliminarNotaCliente(cli: Cliente, notaId: number): NotaCliente | null {
    if (!Array.isArray(cli.notas)) return null;
    const idx = cli.notas.findIndex((n) => n.id === notaId);
    if (idx === -1) return null;
    const [removed] = cli.notas.splice(idx, 1);
    if (this.hidratado) programarGuardado();
    return removed;
  }

  eliminarCliente(
    cli: Cliente,
    actor: Usuario | null = null,
    motivoAnulacion = 'Anulado al eliminar registro del cliente'
  ): { pedidosHistoricos: number; cotizacionesHistoricas: number; usuarioEliminado: string | null } {
    for (const ped of this.pedidos) {
      if (!ped.deletedAt && ped.id_cliente === cli.id && ped.estado === 'pendiente') {
        this.anularPedido(ped, actor, motivoAnulacion);
      }
    }

    let usuarioEliminado: string | null = null;
    const userIds = [cli.id_usuario, cli.id_usuario_solicitante].filter((x): x is number => x !== null);
    for (const uid of userIds) {
      const idxU = this.usuarios.findIndex((u) => u.id === uid && u.rol === 'cliente');
      if (idxU !== -1) {
        usuarioEliminado = this.usuarios[idxU].correo;
        this.usuarios.splice(idxU, 1);
      }
    }

    const pedidosHistoricos = this.pedidos.filter((p) => !p.deletedAt && p.id_cliente === cli.id).length;
    const cotizacionesHistoricas = this.cotizaciones.filter((c) => c.id_cliente === cli.id).length;

    for (const doc of [...this.pedidos, ...this.cotizaciones]) {
      if (doc.id_cliente === cli.id) doc.contacto = null;
    }

    const idxC = this.clientes.findIndex((c) => c.id === cli.id);
    if (idxC !== -1) {
      this.clientes.splice(idxC, 1);
    }
    if (this.hidratado) programarGuardado();
    return { pedidosHistoricos, cotizacionesHistoricas, usuarioEliminado };
  }

  depurarClientesAntiguos(actor: Usuario | null = null, ref = new Date()): Cliente[] {
    const elegibles = this.clientesElegiblesDepuracion(ref);
    for (const cli of elegibles) {
      this.eliminarCliente(cli, actor, 'Depuración automática por inactividad mayor a 5 meses');
    }
    if (elegibles.length > 0 && this.hidratado) programarGuardado();
    return elegibles;
  }

  // ---- Business Operations ----
  crearCotizacion(
    cliente: Cliente,
    lineas: LineaEntrada[],
    observaciones: string | null = null,
    moneda: 'USD' | 'VES' = 'USD',
    fecha = new Date()
  ): Cotizacion {
    const calculo = calcularComercial(lineas, moneda, {
      tasaCambio: this.tasaCambio(),
      porcentajeIva: this.porcentajeIva(),
      porcentajeIgtf: this.porcentajeIgtf(),
    });

    const id = this.seq.cotizacion++;
    const cot: Cotizacion = {
      id,
      codigo: 'COT-' + String(id).padStart(6, '0'),
      id_cliente: cliente.id,
      id_usuario: null,
      fecha,
      subtotal: calculo.subtotal,
      monto_exento: calculo.monto_exento,
      descuento: calculo.descuento,
      moneda_pago: calculo.moneda_pago,
      tipo_impuesto: calculo.tipo_impuesto,
      porcentaje_impuesto: calculo.porcentaje_impuesto,
      impuesto: calculo.impuesto,
      total: calculo.total,
      tasa_cambio: calculo.tasa_cambio,
      total_bs: calculo.total_bs,
      estado: 'pendiente',
      observaciones,
    };
    this.cotizaciones.push(cot);
    cliente.updatedAt = fecha;

    for (const l of calculo.lineas) {
      this.detalleCotizaciones.push({
        id: this.seq.detCot++,
        id_cotizacion: cot.id,
        id_producto: l.producto.id,
        cantidad: l.cantidad,
        precio_unitario: l.precio_unitario,
        exento_iva: l.exento,
        subtotal: l.subtotal,
      });
    }

    if (this.hidratado) programarGuardado();
    return cot;
  }

  private registrarPedido(
    idCliente: number,
    vendedor: Usuario | null,
    lineas: LineaEntrada[],
    idCotizacion: number | null,
    extra: Partial<Pedido>,
    moneda: 'USD' | 'VES',
    fecha = new Date()
  ): Pedido {
    const calculo = calcularComercial(lineas, moneda, {
      tasaCambio: this.tasaCambio(),
      porcentajeIva: this.porcentajeIva(),
      porcentajeIgtf: this.porcentajeIgtf(),
    });

    const id = this.seq.pedido++;
    const ped: Pedido = {
      id,
      codigo: 'PED-' + String(id).padStart(6, '0'),
      id_cliente: idCliente,
      id_usuario: vendedor?.id ?? null,
      id_cotizacion: idCotizacion,
      fecha,
      fecha_confirmacion: null,
      subtotal: calculo.subtotal,
      monto_exento: calculo.monto_exento,
      descuento: calculo.descuento,
      moneda_pago: calculo.moneda_pago,
      tipo_impuesto: calculo.tipo_impuesto,
      porcentaje_impuesto: calculo.porcentaje_impuesto,
      impuesto: calculo.impuesto,
      total: calculo.total,
      tasa_cambio: calculo.tasa_cambio,
      total_bs: calculo.total_bs,
      estado: 'pendiente',
      origen: 'mostrador',
      metodo_pago: null,
      a_credito: false,
      credito_vence_en: null,
      ultimo_recordatorio_en: null,
      estado_pago: 'sin_pago',
      entrega: 'retiro',
      entregado_en: null,
      entregado_por: null,
      recibido_por: null,
      recibido_por_identificacion: null,
      observaciones: null,
      motivo_anulacion: null,
      devolucion_motivo: null,
      devolucion_solicitada_en: null,
      deletedAt: null,
      ...extra,
    };
    this.pedidos.push(ped);
    const cli = this.clientes.find((c) => c.id === idCliente);
    if (cli) cli.updatedAt = fecha;

    for (const l of calculo.lineas) {
      this.detallePedidos.push({
        id: this.seq.detPed++,
        id_pedido: ped.id,
        id_producto: l.producto.id,
        cantidad: l.cantidad,
        precio_unitario: l.precio_unitario,
        exento_iva: l.exento,
        subtotal: l.subtotal,
      });
    }

    if (this.hidratado) programarGuardado();
    return ped;
  }

  crearPedidoDesdeCotizacion(cot: Cotizacion, vendedor: Usuario, fecha = new Date()): Pedido {
    if (cot.estado !== 'pendiente') {
      throw new Error(`La cotización ${cot.codigo} ya fue ${cot.estado}.`);
    }
    const dets = this.detallesDeCotizacion(cot.id);
    this.validarStockDisponible(
      dets.map((d) => ({ id_producto: d.id_producto, cantidad: d.cantidad })),
      { exigirActivo: true }
    );
    const lineas: LineaEntrada[] = dets.map((d) => ({
      producto: d.producto,
      precio: d.precio_unitario,
      cantidad: d.cantidad,
      exento: d.exento_iva,
    }));

    const ped = this.registrarPedido(
      cot.id_cliente,
      vendedor,
      lineas,
      cot.id,
      { origen: 'cotizacion', observaciones: cot.observaciones },
      cot.moneda_pago,
      fecha
    );

    cot.estado = 'convertida';
    cot.id_usuario = vendedor.id;
    if (this.hidratado) programarGuardado();
    return ped;
  }

  crearPedidoDirecto(
    cliente: Cliente,
    items: { id_producto: number; cantidad: number }[],
    vendedor: Usuario,
    moneda: 'USD' | 'VES' = 'USD',
    aCredito = false,
    fecha = new Date()
  ): Pedido {
    this.validarStockDisponible(items, { exigirActivo: true });
    const lineas: LineaEntrada[] = items.map((item) => {
      const prod = this.productos.find((p) => p.id === item.id_producto && !p.deletedAt);
      if (!prod) throw new Error('Producto no encontrado.');
      return {
        producto: prod,
        precio: prod.precio,
        cantidad: Math.floor(item.cantidad),
        exento: prod.exento_iva,
      };
    });

    if (aCredito) {
      const calc = calcularComercial(lineas, moneda, {
        tasaCambio: this.tasaCambio(),
        porcentajeIva: this.porcentajeIva(),
        porcentajeIgtf: this.porcentajeIgtf(),
      });
      if (!this.creditoPermite(cliente, calc.total)) {
        throw new Error(`${cliente.nombre} no puede comprar este monto a crédito.`);
      }
    }

    return this.registrarPedido(
      cliente.id,
      vendedor,
      lineas,
      null,
      { origen: 'mostrador', a_credito: aCredito },
      moneda,
      fecha
    );
  }

  crearPedidoEnLinea(
    cliente: Cliente,
    lineas: LineaEntrada[],
    metodoPago: string,
    entrega: 'retiro' | 'envio',
    observaciones: string | null,
    fecha = new Date()
  ): Pedido {
    this.validarStockDisponible(
      lineas.map((l) => ({ id_producto: l.producto.id, cantidad: l.cantidad })),
      { exigirActivo: true }
    );

    const esCredito = metodoPago === 'credito_usd' || metodoPago === 'credito_ves';
    const moneda: 'USD' | 'VES' = esCredito
      ? OPCIONES_CREDITO[metodoPago as keyof typeof OPCIONES_CREDITO].moneda
      : METODOS_PAGO[metodoPago]?.moneda || 'USD';

    return this.registrarPedido(
      cliente.id,
      null,
      lineas,
      null,
      {
        origen: 'portal',
        metodo_pago: esCredito ? null : metodoPago,
        a_credito: esCredito,
        entrega,
        observaciones,
      },
      moneda,
      fecha
    );
  }

  confirmarVenta(ped: Pedido, usuario: Usuario, fecha = new Date()): Pedido {
    if (ped.estado !== 'pendiente') {
      throw new Error(`El pedido ${ped.codigo} ya está ${ped.estado}.`);
    }

    const dets = this.detallesDePedido(ped.id);
    const req = new Map<number, number>();
    for (const d of dets) {
      req.set(d.id_producto, (req.get(d.id_producto) || 0) + d.cantidad);
    }

    const faltantes: string[] = [];
    for (const [idProd, cant] of req.entries()) {
      const prod = this.productos.find((p) => p.id === idProd);
      if (!prod || prod.stock < cant) {
        faltantes.push(`${prod?.codigo_fabrica ?? '#' + idProd}: pedido ${cant}, disponible ${prod?.stock ?? 0}`);
      }
    }
    if (faltantes.length > 0) {
      throw new Error('Stock insuficiente. ' + faltantes.join('; ') + '.');
    }

    for (const [idProd, cant] of req.entries()) {
      const prod = this.productos.find((p) => p.id === idProd)!;
      const anterior = prod.stock;
      prod.stock -= cant;
      this.movimientos.push({
        id: this.seq.mov++,
        id_producto: prod.id,
        tipo: 'salida',
        cantidad: cant,
        stock_anterior: anterior,
        stock_nuevo: prod.stock,
        motivo: `Venta del pedido ${ped.codigo}`,
        id_pedido: ped.id,
        fecha,
        id_usuario: usuario.id,
      });
    }

    ped.estado = 'confirmado';
    ped.fecha_confirmacion = fecha;
    ped.id_usuario = ped.id_usuario ?? usuario.id;
    if (ped.a_credito) {
      const cliente = this.clientes.find((c) => c.id === ped.id_cliente);
      const dias = cliente?.plazo_credito_dias || 30;
      const vence = new Date(fecha.getTime() + dias * 86400000);
      ped.credito_vence_en = vence;
    }

    if (this.hidratado) programarGuardado();
    return ped;
  }

  anularPedido(ped: Pedido, usuario: Usuario | null, motivo: string | null = null, fecha = new Date()): Pedido {
    if (ped.estado === 'anulado') {
      throw new Error(`El pedido ${ped.codigo} ya está anulado.`);
    }

    if (ped.estado === 'confirmado') {
      const dets = this.detallesDePedido(ped.id);
      const dev = new Map<number, number>();
      for (const d of dets) {
        dev.set(d.id_producto, (dev.get(d.id_producto) || 0) + d.cantidad);
      }
      for (const [idProd, cant] of dev.entries()) {
        const prod = this.productos.find((p) => p.id === idProd)!;
        const anterior = prod.stock;
        prod.stock += cant;
        this.movimientos.push({
          id: this.seq.mov++,
          id_producto: prod.id,
          tipo: 'entrada',
          cantidad: cant,
          stock_anterior: anterior,
          stock_nuevo: prod.stock,
          motivo: `Anulación del pedido ${ped.codigo}`,
          id_pedido: ped.id,
          fecha,
          id_usuario: usuario?.id ?? null,
        });
      }
    }

    ped.estado = 'anulado';
    ped.motivo_anulacion = motivo;
    if (ped.estado_pago === 'pagado') {
      ped.estado_pago = 'reembolsado';
    }
    if (this.hidratado) programarGuardado();
    return ped;
  }

  registrarMovimiento(
    prod: Producto,
    tipo: 'entrada' | 'salida' | 'ajuste',
    cantidad: number,
    motivo: string,
    usuario: Usuario | null,
    fecha = new Date()
  ): MovimientoInventario {
    const anterior = prod.stock;
    let nuevo = anterior;
    if (tipo === 'entrada') {
      if (!Number.isFinite(cantidad) || cantidad <= 0) {
        throw new Error(`La cantidad de entrada para ${prod.codigo_fabrica} debe ser mayor que cero.`);
      }
      nuevo = anterior + cantidad;
    } else if (tipo === 'salida') {
      if (!Number.isFinite(cantidad) || cantidad <= 0) {
        throw new Error(`La cantidad de salida para ${prod.codigo_fabrica} debe ser mayor que cero.`);
      }
      if (anterior < cantidad) throw new Error(`Stock insuficiente de ${prod.codigo_fabrica}.`);
      nuevo = anterior - cantidad;
    } else {
      if (!Number.isFinite(cantidad) || cantidad < 0) {
        throw new Error(`El ajuste de stock para ${prod.codigo_fabrica} no puede ser negativo.`);
      }
      nuevo = cantidad;
    }
    prod.stock = nuevo;
    const mov: MovimientoInventario = {
      id: this.seq.mov++,
      id_producto: prod.id,
      tipo,
      cantidad,
      stock_anterior: anterior,
      stock_nuevo: nuevo,
      motivo,
      id_pedido: null,
      fecha,
      id_usuario: usuario?.id ?? null,
    };
    this.movimientos.push(mov);
    if (this.hidratado) programarGuardado();
    return mov;
  }

  reportarPago(
    ped: Pedido,
    datos: { metodo?: string; referencia: string; fecha_pago: Date; monto: number; comprobante?: string | null },
    fecha = new Date()
  ): Pago {
    if (ped.estado === 'anulado') throw new Error('No puedes reportar un pago sobre un pedido anulado.');
    if (ped.estado_pago === 'pagado') throw new Error('Este pedido ya está pagado.');
    if (ped.estado_pago === 'por_verificar') throw new Error('Ya hay un pago esperando verificación.');
    if (!Number.isFinite(datos.monto) || Math.round(datos.monto * 100) <= 0) {
      throw new Error('El monto del pago debe ser mayor que cero.');
    }
    if (Number.isNaN(datos.fecha_pago.getTime())) throw new Error('La fecha del pago no es válida.');

    const metodo = ped.a_credito ? datos.metodo || 'pago_movil' : ped.metodo_pago || 'pago_movil';
    const moneda = METODOS_PAGO[metodo]?.moneda || 'USD';
    const tasa = ped.a_credito ? this.tasaCambio() : ped.tasa_cambio;
    const montoUsd = moneda === 'USD' ? datos.monto : Math.round((datos.monto / tasa) * 100) / 100;

    const pago: Pago = {
      id: this.seq.pago++,
      id_pedido: ped.id,
      metodo,
      moneda,
      monto: datos.monto,
      monto_usd: montoUsd,
      tasa_cambio: tasa,
      referencia: datos.referencia,
      fecha_pago: datos.fecha_pago || fecha,
      comprobante: datos.comprobante || null,
      estado: 'por_verificar',
      motivo_rechazo: null,
      id_usuario_registro: null,
      id_usuario_verifico: null,
      verificado_en: null,
    };
    this.pagos.push(pago);
    ped.estado_pago = 'por_verificar';
    if (this.hidratado) programarGuardado();
    return pago;
  }

  verificarPago(pago: Pago, usuario: Usuario, fecha = new Date()): void {
    if (pago.estado !== 'por_verificar') throw new Error('Este pago ya fue procesado.');
    if (!(pago.monto > 0 && pago.monto_usd > 0)) throw new Error('Este pago tiene un monto inválido. Recházalo.');
    pago.estado = 'verificado';
    pago.id_usuario_verifico = usuario.id;
    pago.verificado_en = fecha;

    const ped = this.pedidos.find((p) => p.id === pago.id_pedido)!;
    this.recalcularEstadoPago(ped);
    if (ped.estado === 'pendiente' && (ped.estado_pago === 'pagado' || ped.a_credito)) {
      this.confirmarVenta(ped, usuario, fecha);
    }
    if (this.hidratado) programarGuardado();
  }

  rechazarPago(pago: Pago, usuario: Usuario, motivo: string, fecha = new Date()): void {
    if (pago.estado !== 'por_verificar') throw new Error('Este pago ya fue procesado.');
    pago.estado = 'rechazado';
    pago.motivo_rechazo = motivo;
    pago.id_usuario_verifico = usuario.id;
    pago.verificado_en = fecha;

    const ped = this.pedidos.find((p) => p.id === pago.id_pedido)!;
    this.recalcularEstadoPago(ped);
    if (this.hidratado) programarGuardado();
  }

  registrarPagoEnTienda(
    ped: Pedido,
    datos: { metodo: string; monto: number; referencia: string | null },
    usuario: Usuario,
    fecha = new Date(),
    autoVerificar = true
  ): Pago {
    if (ped.estado === 'anulado') throw new Error('No puedes cobrar un pedido anulado.');
    if (!Number.isFinite(datos.monto) || Math.round(datos.monto * 100) <= 0) {
      throw new Error('El monto del pago debe ser mayor que cero.');
    }
    const moneda = METODOS_PAGO[datos.metodo]?.moneda || 'USD';
    const tasa = ped.a_credito ? this.tasaCambio() : ped.tasa_cambio;
    const montoUsd = moneda === 'USD' ? datos.monto : Math.round((datos.monto / tasa) * 100) / 100;

    const pago: Pago = {
      id: this.seq.pago++,
      id_pedido: ped.id,
      metodo: datos.metodo,
      moneda,
      monto: datos.monto,
      monto_usd: montoUsd,
      tasa_cambio: tasa,
      referencia: datos.referencia,
      fecha_pago: fecha,
      comprobante: null,
      estado: autoVerificar ? 'verificado' : 'por_verificar',
      motivo_rechazo: null,
      id_usuario_registro: usuario.id,
      id_usuario_verifico: autoVerificar ? usuario.id : null,
      verificado_en: autoVerificar ? fecha : null,
    };
    this.pagos.push(pago);
    if (!ped.metodo_pago && !ped.a_credito) {
      ped.metodo_pago = datos.metodo;
    }
    this.recalcularEstadoPago(ped);
    if (autoVerificar && ped.estado === 'pendiente' && (ped.estado_pago === 'pagado' || ped.a_credito)) {
      this.confirmarVenta(ped, usuario, fecha);
    }
    if (this.hidratado) programarGuardado();
    return pago;
  }

  private recalcularEstadoPago(ped: Pedido): void {
    if (ped.estado === 'anulado' && ped.estado_pago === 'reembolsado') return;
    const saldo = this.saldoUsd(ped);
    if (saldo <= 0.01) {
      ped.estado_pago = 'pagado';
    } else if (this.pagos.some((p) => p.id_pedido === ped.id && p.estado === 'por_verificar')) {
      ped.estado_pago = 'por_verificar';
    } else if (this.abonadoUsd(ped) > 0) {
      ped.estado_pago = 'parcial';
    } else {
      ped.estado_pago = 'sin_pago';
    }
  }

  registrarReporte(
    usuario: Usuario,
    tipo: 'ventas' | 'compras' | 'inventario',
    formato: 'pantalla' | 'pdf' | 'excel',
    filtros: Record<string, unknown>,
    registros: number
  ): void {
    this.reportes.unshift({
      id: this.seq.rep++,
      id_usuario: usuario.id,
      tipo,
      formato,
      filtros,
      registros,
      fecha: new Date(),
    });
    if (this.hidratado) programarGuardado();
  }

  // ---- Initial Seed (Mirrors DatabaseSeeder.php + real productos.xlsx) ----
  private seed(): void {
    const ahora = new Date();
    const hace31Dias = new Date(ahora.getTime() - 31 * 86400000);
    hace31Dias.setHours(8, 0, 0, 0);

    // 1. Configuraciones
    this.setConfig('tasa_cambio', '36.50', 'Tasa oficial USD → Bs. (BCV)', ahora);
    this.setConfig('tasa_fuente', 'BCV', 'Origen de la tasa', ahora);
    this.setConfig('tasa_fecha_valor', ahora.toISOString(), 'Fecha valor BCV', ahora);
    this.setConfig('tasa_consultada_en', ahora.toISOString(), 'Última actualización', ahora);
    this.setConfig('porcentaje_iva', '16', 'IVA de los pagos en bolívares', ahora);
    this.setConfig('porcentaje_igtf', '3', 'IGTF de los pagos en dólares', ahora);
    this.setConfig('umbral_stock_bajo', '5', 'Unidades a partir de las cuales se alerta bajo stock', ahora);
    this.setConfig(
      'telefono_whatsapp',
      '04129477195',
      'WhatsApp de atención (0414-1234567); vacío oculta los botones de contacto',
      ahora
    );
    for (const [m, def] of Object.entries(METODOS_PAGO)) {
      this.setConfig(`${m}_activo`, '1', `Ofrecer ${def.nombre} al comprar`, ahora);
    }
    this.asegurarDatosPagoPorDefecto(ahora);

    // 2. Usuarios (contraseña Rialto7*2024)
    const hash = bcrypt.hashSync('Rialto7*2024', 8);
    const directivo: Usuario = {
      id: this.seq.usuario++,
      nombre: 'Daysi Carpio',
      correo: 'directivo@rialto7.test',
      contrasenaHash: hash,
      rol: 'directivo',
      estado: 'activo',
      cedula: 'V-11420315',
      telefono: '0414-5550101',
      cargo: 'Directora General',
      departamento: 'Dirección',
      direccion: 'Acarigua, Edo. Portuguesa',
      fecha_ingreso: new Date('2018-03-12T08:00:00Z'),
      notas: 'Responsable principal de autorización, auditoría y configuración del portal.',
      createdAt: hace31Dias,
    };
    const administrativo: Usuario = {
      id: this.seq.usuario++,
      nombre: 'Luis Alberto Campagna',
      correo: 'administrativo@rialto7.test',
      contrasenaHash: hash,
      rol: 'administrativo',
      estado: 'activo',
      cedula: 'V-14890210',
      telefono: '0414-5550102',
      cargo: 'Gerente Administrativo',
      departamento: 'Administración y Finanzas',
      direccion: 'Araure, Edo. Portuguesa',
      fecha_ingreso: new Date('2019-07-01T08:00:00Z'),
      notas: 'Encargado de verificación de pagos, créditos, inventario y reportes.',
      createdAt: hace31Dias,
    };
    const vendedor: Usuario = {
      id: this.seq.usuario++,
      nombre: 'Disdeira Ortega',
      correo: 'vendedor@rialto7.test',
      contrasenaHash: hash,
      rol: 'vendedor',
      estado: 'activo',
      cedula: 'V-26450118',
      telefono: '0412-5550103',
      cargo: 'Asesora de Ventas',
      departamento: 'Ventas y Mostrador',
      direccion: 'Acarigua, Edo. Portuguesa',
      fecha_ingreso: new Date('2022-02-15T08:00:00Z'),
      notas: 'Atención de cotizaciones del portal, mostrador y despacho a clientes.',
      createdAt: hace31Dias,
    };
    const usuarioCliente: Usuario = {
      id: this.seq.usuario++,
      nombre: 'Agropecuaria El Samán',
      correo: 'cliente@rialto7.test',
      contrasenaHash: hash,
      rol: 'cliente',
      estado: 'activo',
      createdAt: hace31Dias,
    };
    this.usuarios.push(directivo, administrativo, vendedor, usuarioCliente);
    this.asegurarUsuarioAdmin(hace31Dias);

    // 3. Categorías y los 17 productos reales de database/seeders/catalogo/productos.xlsx
    const catNames = [
      'Implementos',
      'Cuchillas y discos',
      'Transmisión y cardanes',
      'Repuestos de abonadoras',
      'Lubricación',
    ];
    const catMap = new Map<string, Categoria>();
    for (const nombre of catNames) {
      const cat: Categoria = { id: this.seq.categoria++, nombre, deletedAt: null };
      this.categorias.push(cat);
      catMap.set(nombre, cat);
    }

    const rawProductos = [
      {
        codigo: '0104090017C',
        nombre: 'Rotativa 3400',
        cat: 'Implementos',
        marca: 'Marchesan Tatu',
        precio: 14000,
        stock: 5,
        comp: '',
        desc: 'Implemento que se acopla al tractor para cortar pasto, maleza y rastrojo en potreros y cultivos. Modelo 3400, color azul, original Tatu.',
        foto: 'img/productos/0104090017C.jpeg',
      },
      {
        codigo: '0501052742R',
        nombre: 'Par de cuchillas para rotativa',
        cat: 'Cuchillas y discos',
        marca: 'Marchesan Tatu',
        precio: 320,
        stock: 100,
        comp: 'Rotativas Tatu',
        desc: 'Cuchillas que hacen el corte en la rotativa. Se cambian en par para mantener el rotor equilibrado y un corte parejo. Originales Tatu.',
        foto: 'img/productos/0501052742R.jpeg',
      },
      {
        codigo: '0503060210R',
        nombre: 'Conjunto piñón y corona',
        cat: 'Transmisión y cardanes',
        marca: 'Marchesan Tatu',
        precio: 1200,
        stock: 10,
        comp: '',
        desc: 'Engranajes de la caja de transmisión que llevan la fuerza del cardán al eje de corte. Se reemplazan juntos para que engranen bien. Original Tatu.',
        foto: 'img/productos/0503060210R.jpeg',
      },
      {
        codigo: '0602030250R',
        nombre: 'Disco dentado de rastra 24" x 6 5/16"',
        cat: 'Cuchillas y discos',
        marca: 'Marchesan Tatu',
        precio: 220,
        stock: 100,
        comp: 'Rastras Tatu',
        desc: 'Disco dentado que corta y voltea la tierra y los rastrojos al preparar el suelo para la siembra. Medida 24" x 6 5/16", original Tatu.',
        foto: 'img/productos/0602030250R.jpeg',
      },
      {
        codigo: '0501047573R',
        nombre: 'Tornillo para cuchilla',
        cat: 'Cuchillas y discos',
        marca: 'Marchesan Tatu',
        precio: 50,
        stock: 50,
        comp: 'Rotativas Tatu',
        desc: 'Fija la cuchilla al plato de la rotativa. Conviene cambiarlo junto con las cuchillas. Original Tatu.',
        foto: 'img/productos/0501047573R.jpeg',
      },
      {
        codigo: 'CC5002/3',
        nombre: 'Cardán completo 330 x 60',
        cat: 'Transmisión y cardanes',
        marca: 'Colombo Aemco',
        precio: 680,
        stock: 50,
        comp: '',
        desc: 'Eje que transmite la potencia de la toma de fuerza del tractor al implemento (rotativa, rastra, bomba). Serie 330, original Aemco.',
        foto: 'img/productos/CC5002-3.jpeg',
      },
      {
        codigo: 'CC2051/11',
        nombre: 'Cardán completo cruceta 27 x 80',
        cat: 'Transmisión y cardanes',
        marca: 'Colombo Aemco',
        precio: 580,
        stock: 40,
        comp: '',
        desc: 'Eje de transmisión completo que lleva la potencia de la toma de fuerza del tractor al implemento. Con cruceta 27 x 80, original Aemco.',
        foto: 'img/productos/CC2051-11.jpeg',
      },
      {
        codigo: 'CC565556',
        nombre: 'Junta completa e/e 330',
        cat: 'Transmisión y cardanes',
        marca: 'Colombo Aemco',
        precio: 180,
        stock: 10,
        comp: '',
        desc: 'Junta de cardán con los dos extremos estriados: une el cardán con la toma de fuerza y con el eje del implemento. Serie 330.',
        foto: 'img/productos/CC565556.jpeg',
      },
      {
        codigo: 'CC56',
        nombre: 'Yugo estriado 330',
        cat: 'Transmisión y cardanes',
        marca: 'Colombo Aemco',
        precio: 80,
        stock: 50,
        comp: '',
        desc: 'Horquilla del extremo del cardán que encaja en el eje estriado de la toma de fuerza o del implemento. Serie 330.',
        foto: 'img/productos/CC56.jpeg',
      },
      {
        codigo: 'CC55',
        nombre: 'Cruceta 30 x 106',
        cat: 'Transmisión y cardanes',
        marca: 'Colombo Aemco',
        precio: 30,
        stock: 20,
        comp: '',
        desc: 'Pieza en cruz que articula las horquillas del cardán y le permite girar en ángulo sin perder fuerza. Medida 30 x 106, original Aemco.',
        foto: 'img/productos/CC55.jpeg',
      },
      {
        codigo: 'CC28J/1200',
        nombre: 'Tubo cuadrado para cardán, cruceta 27 x 1,20 m',
        cat: 'Transmisión y cardanes',
        marca: 'Colombo Aemco',
        precio: 120,
        stock: 10,
        comp: '',
        desc: 'Tubo exterior del cardán: junto con la barra cuadrada deja que el cardán se alargue o se acorte al subir y bajar el implemento. 1,20 m, para cruceta 27.',
        foto: 'img/productos/CC28J-1200.jpeg',
      },
      {
        codigo: 'CC29A/1200',
        nombre: 'Barra cuadrada para cardán, cruceta 27 x 1,20 m',
        cat: 'Transmisión y cardanes',
        marca: 'Colombo Aemco',
        precio: 160,
        stock: 10,
        comp: '',
        desc: 'Barra interior que se desliza dentro del tubo cuadrado del cardán y transmite el giro. 1,20 m, para cruceta 27.',
        foto: 'img/productos/CC29A-1200.jpeg',
      },
      {
        codigo: '22300',
        nombre: 'Trompo',
        cat: 'Repuestos de abonadoras',
        marca: 'Vicon',
        precio: 1200,
        stock: 5,
        comp: 'Abonadoras Vicon',
        desc: 'Repuesto del mecanismo de distribución de la abonadora, que esparce el fertilizante sobre el terreno. Original Vicon.',
        foto: 'img/productos/22300.jpeg',
      },
      {
        codigo: '07665',
        nombre: 'Péndulo',
        cat: 'Repuestos de abonadoras',
        marca: 'Vicon',
        precio: 200,
        stock: 20,
        comp: 'Abonadoras Vicon',
        desc: 'Tubo que oscila de lado a lado en la abonadora y lanza el fertilizante o la semilla para repartirlo de forma pareja. Original Vicon.',
        foto: 'img/productos/07665.png',
      },
      {
        codigo: '52429',
        nombre: 'Escala',
        cat: 'Repuestos de abonadoras',
        marca: 'Vicon',
        precio: 180,
        stock: 10,
        comp: 'Abonadoras Vicon',
        desc: 'Regula la abertura de salida de la abonadora para fijar cuánto fertilizante se reparte. Original Vicon.',
        foto: 'img/productos/52429.jpeg',
      },
      {
        codigo: '70632',
        nombre: 'Campana',
        cat: 'Repuestos de abonadoras',
        marca: 'Vicon',
        precio: 180,
        stock: 20,
        comp: 'Abonadoras Vicon',
        desc: 'Pieza de la abonadora por donde el fertilizante baja de la tolva hacia el mecanismo de distribución. Original Vicon.',
        foto: 'img/productos/70632.jpeg',
      },
      {
        codigo: 'LUB600',
        nombre: 'Engrasadora 12 kg con bajante',
        cat: 'Lubricación',
        marca: 'Lumagi',
        precio: 180,
        stock: 20,
        comp: '',
        desc: 'Engrasadora de 12 kg con manguera bajante para engrasar crucetas, rodamientos y puntos de lubricación de tractores e implementos. Original Lumagi.',
        foto: 'img/productos/LUB600.jpeg',
      },
    ];

    const prodByCode = new Map<string, Producto>();
    for (const r of rawProductos) {
      const cat = catMap.get(r.cat)!;
      const prod: Producto = {
        id: this.seq.producto++,
        codigo_fabrica: r.codigo,
        nombre: r.nombre,
        descripcion: r.desc,
        compatibilidad: r.comp || null,
        marca: r.marca,
        precio: r.precio,
        costo: null,
        stock: 0,
        id_categoria: cat.id,
        imagen: r.foto,
        activo: true,
        exento_iva: r.marca.toLowerCase().includes('tatu'),
        deletedAt: null,
      };
      this.productos.push(prod);
      this.registrarMovimiento(prod, 'entrada', r.stock, 'Inventario inicial (carga del catálogo)', administrativo, hace31Dias);
      prodByCode.set(r.codigo, prod);
    }

    // 4. Clientes
    const cliente1: Cliente = {
      id: this.seq.cliente++,
      id_usuario: usuarioCliente.id,
      id_usuario_solicitante: null,
      solicitud_vinculacion_en: null,
      identificacion: 'J-40123456-7',
      nombre: 'Agropecuaria El Samán C.A.',
      telefono: '0414-4561230',
      correo: 'cliente@rialto7.test',
      direccion: 'Finca El Samán, vía Tucupido, Valle de la Pascua',
      credito_habilitado: true,
      limite_credito: 3000,
      plazo_credito_dias: 30,
      notas: [],
      createdAt: hace31Dias,
      updatedAt: ahora,
    };
    const cliente2: Cliente = {
      id: this.seq.cliente++,
      id_usuario: null,
      id_usuario_solicitante: null,
      solicitud_vinculacion_en: null,
      identificacion: 'V-14820391',
      nombre: 'José Gregorio Morales',
      telefono: '0424-3118890',
      correo: null,
      direccion: 'Sector Los Llanos, El Socorro, Guárico',
      credito_habilitado: false,
      limite_credito: null,
      plazo_credito_dias: 30,
      notas: [],
      createdAt: hace31Dias,
      updatedAt: ahora,
    };
    this.clientes.push(cliente1, cliente2);

    // 5. Historial de ventas (30 días para el gráfico del tablero)
    const metodosHist = ['efectivo', 'pago_movil', 'punto_venta', 'transferencia', 'zelle'];
    const rotacion = ['0501052742R', 'CC55', '0602030250R', '0501047573R', 'CC56', 'LUB600'];
    const vendedoresHist = [vendedor, administrativo];
    const diasAtras = [29, 27, 26, 24, 21, 20, 18, 15, 13, 12, 10, 8, 6, 5, 3, 1];

    diasAtras.forEach((dias, i) => {
      const f = new Date(ahora.getTime() - dias * 86400000);
      f.setHours(9 + (i % 8), 15, 0, 0);
      const p1 = prodByCode.get(rotacion[i % 6])!;
      const items = [{ id_producto: p1.id, cantidad: 1 + (i % 3) }];
      if (i % 2 === 0) {
        const p2 = prodByCode.get(rotacion[(i + 3) % 6])!;
        items.push({ id_producto: p2.id, cantidad: 1 });
      }
      const vend = vendedoresHist[i % 2];
      const metodo = metodosHist[i % 5];
      const moneda = METODOS_PAGO[metodo].moneda;
      const ped = this.crearPedidoDirecto(cliente1, items, vend, moneda, false, f);
      const monto = moneda === 'USD' ? ped.total : ped.total_bs;
      this.registrarPagoEnTienda(ped, { metodo, monto, referencia: null }, vend, f);
    });

    // 6. Cotizaciones y pedidos recientes
    const linea = (codigo: string, cantidad: number): LineaEntrada => {
      const prod = prodByCode.get(codigo)!;
      return { producto: prod, precio: prod.precio, cantidad };
    };

    // Cotización pendiente (bandeja del vendedor)
    this.crearCotizacion(cliente1, [linea('0501052742R', 4), linea('0501047573R', 8)], 'Necesito retirar el sábado.');

    // Cotización convertida y pagada en bolívares
    const c2 = this.crearCotizacion(cliente1, [linea('0602030250R', 6), linea('70632', 1), linea('CC55', 4)], null, 'VES');
    const pedC2 = this.crearPedidoDesdeCotizacion(c2, vendedor, ahora);
    this.registrarPagoEnTienda(pedC2, { metodo: 'transferencia', monto: pedC2.total_bs, referencia: '992014' }, vendedor, ahora);

    // Cotización convertida pendiente de confirmar
    const c3 = this.crearCotizacion(cliente2, [linea('07665', 1), linea('52429', 1)]);
    this.crearPedidoDesdeCotizacion(c3, vendedor, ahora);

    // Compra en el portal con Pago Móvil reportado y esperando verificación
    const pedPortal1 = this.crearPedidoEnLinea(
      cliente1,
      [linea('0501052742R', 2), linea('LUB600', 1)],
      'pago_movil',
      'retiro',
      'Retiro el viernes.',
      ahora
    );
    this.reportarPago(
      pedPortal1,
      { referencia: '00128734', fecha_pago: ahora, monto: pedPortal1.total_bs },
      ahora
    );

    // Compra en el portal para pagar en efectivo al retirar
    this.crearPedidoEnLinea(cliente1, [linea('CC55', 2)], 'efectivo', 'retiro', null, ahora);

    // 7. Reportes del mes
    const inicioMes = formatDateInput(new Date(ahora.getFullYear(), ahora.getMonth(), 1));
    const hoyStr = formatDateInput(ahora);
    for (const tipo of ['ventas', 'inventario'] as const) {
      for (const formato of ['pdf', 'excel'] as const) {
        this.registrarReporte(directivo, tipo, formato, { desde: inicioMes, hasta: hoyStr }, 0);
      }
    }

    this.registrarCambio(directivo, 'Inicialización', 'Sistema', 'Catálogo inicial de 17 productos cargado', hace31Dias);
  }
}

export const db = new Store();
