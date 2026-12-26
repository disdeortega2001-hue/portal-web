export type RolUsuario = 'admin' | 'directivo' | 'administrativo' | 'vendedor' | 'cliente';

export interface Usuario {
  id: number;
  nombre: string;
  correo: string;
  contrasenaHash: string;
  rol: RolUsuario;
  estado: 'activo' | 'inactivo';
  cedula?: string | null;
  telefono?: string | null;
  cargo?: string | null;
  departamento?: string | null;
  direccion?: string | null;
  fecha_ingreso?: Date | null;
  notas?: string | null;
  codigosRespaldoHashes?: string[];
  createdAt: Date;
}

export interface Categoria {
  id: number;
  nombre: string;
  deletedAt: Date | null;
}

export interface Producto {
  id: number;
  codigo_fabrica: string;
  nombre: string;
  descripcion: string | null;
  compatibilidad: string | null;
  marca: string;
  precio: number;
  costo: number | null;
  stock: number;
  id_categoria: number;
  imagen: string | null;
  activo: boolean;
  exento_iva: boolean;
  deletedAt: Date | null;
}

export type CategoriaNotaCliente = 'general' | 'impago' | 'comportamiento' | 'devoluciones';

export interface NotaCliente {
  id: number;
  fecha: Date;
  categoria: CategoriaNotaCliente;
  texto: string;
  id_usuario: number;
  autor_nombre: string;
}

export interface Cliente {
  id: number;
  id_usuario: number | null;
  id_usuario_solicitante: number | null;
  solicitud_vinculacion_en: Date | null;
  identificacion: string;
  nombre: string;
  telefono: string;
  correo: string | null;
  direccion: string;
  credito_habilitado: boolean;
  limite_credito: number | null;
  plazo_credito_dias: number;
  notas?: NotaCliente[];
  createdAt?: Date;
  updatedAt?: Date;
}

/** Lo que escribió un comprador sin cuenta cuando su cédula o RIF ya estaba registrado. */
export interface ContactoDocumento {
  nombre: string;
  telefono: string;
  correo: string | null;
  direccion: string;
}

export interface DetalleCotizacion {
  id: number;
  id_cotizacion: number;
  id_producto: number;
  cantidad: number;
  precio_unitario: number;
  exento_iva: boolean;
  subtotal: number;
}

export interface Cotizacion {
  id: number;
  codigo: string;
  id_cliente: number;
  id_usuario: number | null;
  fecha: Date;
  subtotal: number;
  monto_exento: number;
  descuento: number;
  moneda_pago: 'USD' | 'VES';
  tipo_impuesto: 'IGTF' | 'IVA';
  porcentaje_impuesto: number;
  impuesto: number;
  total: number;
  tasa_cambio: number;
  total_bs: number;
  estado: 'pendiente' | 'convertida' | 'rechazada';
  observaciones: string | null;
  motivo_rechazo?: string | null;
  contacto?: ContactoDocumento | null;
}

export interface DetallePedido {
  id: number;
  id_pedido: number;
  id_producto: number;
  cantidad: number;
  precio_unitario: number;
  exento_iva: boolean;
  subtotal: number;
}

export interface Pedido {
  id: number;
  codigo: string;
  id_cliente: number;
  id_usuario: number | null;
  id_cotizacion: number | null;
  fecha: Date;
  fecha_confirmacion: Date | null;
  subtotal: number;
  monto_exento: number;
  descuento: number;
  moneda_pago: 'USD' | 'VES';
  tipo_impuesto: 'IGTF' | 'IVA';
  porcentaje_impuesto: number;
  impuesto: number;
  total: number;
  tasa_cambio: number;
  total_bs: number;
  estado: 'pendiente' | 'confirmado' | 'anulado';
  origen: 'mostrador' | 'cotizacion' | 'portal';
  metodo_pago: string | null;
  a_credito: boolean;
  credito_vence_en: Date | null;
  ultimo_recordatorio_en: Date | null;
  estado_pago: 'sin_pago' | 'por_verificar' | 'parcial' | 'pagado' | 'reembolsado';
  entrega: 'retiro' | 'envio';
  entregado_en: Date | null;
  entregado_por: number | null;
  recibido_por: string | null;
  recibido_por_identificacion: string | null;
  observaciones: string | null;
  motivo_anulacion: string | null;
  devolucion_motivo: string | null;
  devolucion_solicitada_en: Date | null;
  contacto?: ContactoDocumento | null;
  deletedAt: Date | null;
}

export interface Pago {
  id: number;
  id_pedido: number;
  metodo: string;
  moneda: 'USD' | 'VES';
  monto: number;
  monto_usd: number;
  tasa_cambio: number;
  referencia: string | null;
  fecha_pago: Date;
  comprobante: string | null;
  estado: 'por_verificar' | 'verificado' | 'rechazado';
  motivo_rechazo: string | null;
  id_usuario_registro: number | null;
  id_usuario_verifico: number | null;
  verificado_en: Date | null;
}

export interface MovimientoInventario {
  id: number;
  id_producto: number;
  tipo: 'entrada' | 'salida' | 'ajuste';
  cantidad: number;
  stock_anterior: number;
  stock_nuevo: number;
  motivo: string;
  id_pedido: number | null;
  fecha: Date;
  id_usuario: number | null;
}

export interface Reporte {
  id: number;
  id_usuario: number;
  tipo: 'ventas' | 'compras' | 'inventario';
  formato: 'pantalla' | 'pdf' | 'excel';
  filtros: Record<string, unknown>;
  registros: number;
  fecha: Date;
}

export interface RegistroCambio {
  id: number;
  fecha: Date;
  id_usuario: number | null;
  usuario_nombre: string;
  accion: string;
  entidad: string;
  detalle: string;
}

export interface ConfigEntry {
  clave: string;
  valor: string;
  descripcion: string;
  updatedAt: Date;
}
