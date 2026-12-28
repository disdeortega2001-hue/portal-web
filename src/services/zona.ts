import { completarMotor } from './motor.ts';

// Se importa antes que todo lo demás: fija la hora de Venezuela sin depender de la del servidor.
process.env.TZ = process.env.ZONA_HORARIA || 'America/Caracas';
completarMotor(process.env.TZ);
