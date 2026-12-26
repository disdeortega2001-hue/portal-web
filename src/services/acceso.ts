import bcrypt from 'bcryptjs';

type Fallos = Record<string, { n: number; vence: number }>;

const CLAVE_DEMO = 'Rialto7*2024';

/** Claves que aparecen en el repositorio público: cualquiera las conoce. */
export function esClavePublica(clave: string): boolean {
  if (clave === 'admin') return true;
  return clave === CLAVE_DEMO && process.env.CLAVES_DEMO !== '1';
}

export function tieneClavePorDefecto(hash: string): boolean {
  return !hash || bcrypt.compareSync('admin', hash);
}

const VENTANA_MS = 15 * 60 * 1000;
const LIMITE_CUENTA_IP = 5;
const LIMITE_CUENTA = 20;
const LIMITE_IP = 100;

/** Cuenta los fallos por cuenta y por conexión; se bloquea hasta que venza la ventana de 15 minutos. */
export class LimitadorIntentos {
  /** `fallos` devuelve el registro guardado con los demás datos, común a todas las copias del portal. */
  constructor(
    private prefijo: string,
    private fallos: () => Fallos
  ) {}

  private claves(cuenta: string, ip: string): Array<[string, number]> {
    return [
      [`${this.prefijo}:cuenta-ip:${cuenta}|${ip}`, LIMITE_CUENTA_IP],
      [`${this.prefijo}:cuenta:${cuenta}`, LIMITE_CUENTA],
      [`${this.prefijo}:ip:${ip}`, LIMITE_IP],
    ];
  }

  bloqueado(cuenta: string, ip: string): boolean {
    const ahora = Date.now();
    return this.claves(cuenta, ip).some(([k, limite]) => {
      const f = this.fallos()[k];
      return Boolean(f && f.vence > ahora && f.n >= limite);
    });
  }

  fallo(cuenta: string, ip: string): void {
    const ahora = Date.now();
    const fallos = this.fallos();
    for (const [k, f] of Object.entries(fallos)) if (f.vence <= ahora) delete fallos[k];
    for (const [k] of this.claves(cuenta, ip)) {
      const f = fallos[k];
      if (f && f.vence > ahora) f.n += 1;
      else fallos[k] = { n: 1, vence: ahora + VENTANA_MS };
    }
  }

  exito(cuenta: string, ip: string): void {
    delete this.fallos()[`${this.prefijo}:cuenta-ip:${cuenta}|${ip}`];
  }
}
