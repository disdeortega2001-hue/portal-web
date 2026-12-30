import Alpine from 'alpinejs';

/*
 * Comportamiento común del portal. Todo funciona igual sin JavaScript (formularios clásicos);
 * esto solo evita recargas, dobles envíos y confirma lo irreversible.
 */
const TOKEN = document.querySelector('meta[name="csrf-token"]')?.content;
const URL_COTIZACION = document.body.dataset.urlCotizacion;
let temporizador;

function escapar(texto) {
    const d = document.createElement('div');
    d.textContent = texto ?? '';
    return d.innerHTML;
}

function mostrarAviso(html, esError) {
    const aviso = document.getElementById('aviso');
    if (!aviso) return;
    aviso.querySelector('[data-texto]').innerHTML = html;
    aviso.dataset.tipo = esError ? 'error' : 'exito';
    aviso.setAttribute('data-visible', '');
    aviso.dataset.espera = esError ? 6000 : 4000;
    programarCierre(aviso);
}

// El aviso se cierra solo, pero no mientras el dedo, el cursor o el foco están sobre él
function programarCierre(aviso) {
    clearTimeout(temporizador);
    temporizador = setTimeout(() => aviso.removeAttribute('data-visible'), Number(aviso.dataset.espera || 4000));
}
const avisoFlotante = document.getElementById('aviso');
if (avisoFlotante) {
    ['pointerenter', 'pointerdown', 'focusin'].forEach((ev) => avisoFlotante.addEventListener(ev, () => clearTimeout(temporizador)));
    ['pointerleave', 'focusout'].forEach((ev) => avisoFlotante.addEventListener(ev, () => {
        if (avisoFlotante.hasAttribute('data-visible') && !avisoFlotante.contains(document.activeElement)) programarCierre(avisoFlotante);
    }));
}

// Bloquea un botón mientras espera al servidor: evita el doble envío con señal lenta
function bloquear(boton) {
    if (boton.dataset.textoOriginal === undefined) boton.dataset.textoOriginal = boton.innerHTML;
    const compacto = boton.offsetWidth > 0 && boton.offsetWidth < 68;
    boton.disabled = true;
    boton.setAttribute('aria-busy', 'true');
    boton.innerHTML = compacto
        ? '<span class="girando" aria-hidden="true"></span>'
        : '<span class="girando" aria-hidden="true"></span> ' + escapar(boton.dataset.cargando || 'Enviando…');
}
function desbloquear(boton) {
    if (boton.dataset.textoOriginal !== undefined) {
        boton.innerHTML = boton.dataset.textoOriginal;
        delete boton.dataset.textoOriginal;
    }
    boton.disabled = false;
    boton.removeAttribute('aria-busy');
}

function actualizarContador(items) {
    document.querySelectorAll('[data-carrito-contador]').forEach((b) => { b.textContent = items; b.hidden = items === 0; });
    document.querySelectorAll('[data-carrito-enlace]').forEach((a) => {
        a.setAttribute('aria-label', 'Mi cotización, ' + items + (items === 1 ? ' producto' : ' productos'));
    });
}

// Tablas en el teléfono: cada celda lleva el nombre de su columna para mostrarse como ficha (ver .tabla en app.css)
document.querySelectorAll('table.tabla').forEach((tabla) => {
    const titulos = [...tabla.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    tabla.querySelectorAll('tbody tr').forEach((fila) => {
        [...fila.children].forEach((celda, i) => {
            if (!celda.hasAttribute('colspan') && titulos[i]) celda.dataset.etiqueta = titulos[i];
        });
    });
});

// Confirmación en pantalla (funciona en navegadores normales, PWAs e iframes donde window.confirm está bloqueado)
let modalConfirmacion = null;
function abrirConfirmacion(mensaje, alConfirmar, origen) {
    if (!modalConfirmacion) {
        const cont = document.createElement('div');
        cont.id = 'modal-confirmar';
        cont.className = 'fixed inset-0 z-[80] hidden items-center justify-center bg-tinta/60 p-4 backdrop-blur-[2px]';
        cont.setAttribute('role', 'alertdialog');
        cont.setAttribute('aria-modal', 'true');
        cont.setAttribute('aria-labelledby', 'modal-confirmar-titulo');
        cont.setAttribute('aria-describedby', 'modal-confirmar-texto');
        cont.innerHTML = `
            <div class="lobulo relative w-full max-w-md overflow-hidden bg-white shadow-2xl">
                <div class="franja" aria-hidden="true"></div>
                <div class="p-6">
                    <h2 id="modal-confirmar-titulo" class="seccion-titulo text-rialto">Confirmar acción</h2>
                    <p id="modal-confirmar-texto" class="mt-2 text-tinta-suave"></p>
                    <div class="mt-6 flex flex-wrap justify-end gap-2">
                        <button type="button" data-modal-cancelar class="btn btn-linea btn-mini">Cancelar</button>
                        <button type="button" data-modal-aceptar class="btn btn-sol btn-mini">Sí, continuar</button>
                    </div>
                </div>
            </div>`;
        document.body.appendChild(cont);
        modalConfirmacion = cont;
    }

    const textoEl = modalConfirmacion.querySelector('#modal-confirmar-texto');
    const btnCancelar = modalConfirmacion.querySelector('[data-modal-cancelar]');
    const btnAceptar = modalConfirmacion.querySelector('[data-modal-aceptar]');
    textoEl.textContent = mensaje;

    modalConfirmacion.classList.remove('hidden');
    modalConfirmacion.classList.add('flex');

    const cerrar = (aceptado) => {
        modalConfirmacion.classList.add('hidden');
        modalConfirmacion.classList.remove('flex');
        modalConfirmacion.removeEventListener('click', onFondo);
        document.removeEventListener('keydown', onTecla);
        btnCancelar.removeEventListener('click', onCancelar);
        btnAceptar.removeEventListener('click', onAceptar);
        if (aceptado) {
            alConfirmar();
        } else if (origen && typeof origen.focus === 'function') {
            origen.focus();
        }
    };
    const onCancelar = () => cerrar(false);
    const onAceptar = () => cerrar(true);
    const onFondo = (ev) => { if (ev.target === modalConfirmacion) cerrar(false); };
    const onTecla = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); cerrar(false); } };

    btnCancelar.addEventListener('click', onCancelar);
    btnAceptar.addEventListener('click', onAceptar);
    modalConfirmacion.addEventListener('click', onFondo);
    document.addEventListener('keydown', onTecla);
    btnAceptar.focus();
}

document.addEventListener('submit', (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement) || e.defaultPrevented) return;
    const mensaje = form.dataset?.confirmar;
    if (!mensaje) return;
    if (form.dataset.confirmado === '1') {
        delete form.dataset.confirmado;
        return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    const submitter = e.submitter || null;
    abrirConfirmacion(mensaje, () => {
        form.dataset.confirmado = '1';
        if (typeof form.requestSubmit === 'function') {
            if (submitter && !submitter.disabled && document.contains(submitter)) {
                form.requestSubmit(submitter);
            } else {
                form.requestSubmit();
            }
        } else {
            form.submit();
        }
    }, submitter || document.activeElement);
});

window.copiarTexto = async function copiarTexto(texto) {
    const valor = String(texto ?? '');
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
            await navigator.clipboard.writeText(valor);
            return true;
        } catch {
            // Permiso denegado en iframe o contexto no seguro: usar respaldo
        }
    }
    try {
        const area = document.createElement('textarea');
        area.value = valor;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.top = '-9999px';
        area.style.left = '-9999px';
        document.body.appendChild(area);
        area.select();
        area.setSelectionRange(0, valor.length);
        const ok = document.execCommand('copy');
        area.remove();
        if (ok) return true;
    } catch {
        // Ignorado; se muestra aviso abajo
    }
    mostrarAviso('No se pudo copiar automáticamente. Selecciona el código manualmente.', true);
    return false;
};

window.imprimirDocumento = function imprimirDocumento() {
    let dialogoAbierto = false;
    const onBeforePrint = () => { dialogoAbierto = true; };
    window.addEventListener('beforeprint', onBeforePrint, { once: true });
    try {
        window.print();
    } catch {
        // Ignorado
    }
    setTimeout(() => {
        window.removeEventListener('beforeprint', onBeforePrint);
        if (!dialogoAbierto && window.self !== window.top) {
            mostrarAviso(
                '<span>La vista previa bloqueó la impresión.</span> <a class="font-bold underline" href="' +
                escapar(window.location.href) +
                '" target="_blank" rel="noopener">Abrir en pestaña nueva</a>',
                true
            );
        }
    }, 150);
};

// Enlaces para copiar (<input data-seleccionar>): al tocarlos queda todo seleccionado
document.addEventListener('focusin', (e) => { if (e.target.matches?.('[data-seleccionar]')) e.target.select(); });

// Bloqueo estricto de letras y límites de longitud en campos numéricos, cédula/RIF y teléfonos
const TECLAS_CONTROL = new Set(['Backspace', 'Delete', 'Tab', 'Escape', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']);
function esTeclaControl(e) {
    return e.ctrlKey || e.metaKey || e.altKey || TECLAS_CONTROL.has(e.key);
}
function esSoloEntero(el) {
    return el.matches?.('[data-solo-numeros]') || (el.matches?.('input[type="number"]') && !el.matches('[data-solo-decimal]') && !String(el.getAttribute('step') || '').includes('.'));
}
function esSoloDecimal(el) {
    return el.matches?.('[data-solo-decimal]') || (el.matches?.('input[type="number"]') && String(el.getAttribute('step') || '').includes('.'));
}

document.addEventListener('keydown', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement)) return;
    if (esTeclaControl(e)) return;

    if (el.matches('[data-telefono]') || esSoloEntero(el)) {
        if (!/^\d$/.test(e.key)) {
            e.preventDefault();
            return;
        }
        const maxLen = Number(el.getAttribute('maxlength') || 0);
        const sel = (el.selectionEnd ?? 0) - (el.selectionStart ?? 0);
        if (maxLen > 0 && el.value.length >= maxLen && sel === 0) {
            e.preventDefault();
        }
    } else if (esSoloDecimal(el)) {
        if (e.key === ',') return;
        if (!/^\d$/.test(e.key) && e.key !== '.') {
            e.preventDefault();
            return;
        }
        if (e.key === '.' && el.value.includes('.')) {
            e.preventDefault();
        }
    }
});

function aplicarFormatoTelefono(el) {
    let digitos = el.value.replace(/\D/g, '');
    if (digitos.startsWith('58') && digitos.length >= 12) {
        digitos = '0' + digitos.slice(2);
    }
    digitos = digitos.slice(0, 11);
    const formateado = digitos.length > 4 ? `${digitos.slice(0, 4)}-${digitos.slice(4)}` : digitos;
    if (el.value !== formateado) el.value = formateado;
    if (digitos.length === 0 && !el.required) {
        el.setCustomValidity('');
    } else if (!/^0\d{10}$/.test(digitos)) {
        el.setCustomValidity('Ingresa exactamente 11 dígitos iniciando en 0 (ej. 0414-1234567).');
    } else {
        el.setCustomValidity('');
    }
}

function aplicarValidacionCorreo(el) {
    const val = el.value.trim();
    if (!val && !el.required) {
        el.setCustomValidity('');
        return;
    }
    // Igual que esCorreoValido en el servidor; el correo que ya tenía la cuenta se puede conservar
    const valido = /^[^\s@]+@(gmail|hotmail)\.com$/i.test(val) || (val !== '' && val === el.defaultValue);
    el.setCustomValidity(valido ? '' : 'Usa un correo de Gmail o Hotmail.');
}

document.addEventListener('input', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement)) return;

    if (el.matches('[data-telefono]')) {
        aplicarFormatoTelefono(el);
    } else if (el.matches('[data-correo]')) {
        aplicarValidacionCorreo(el);
    } else if (esSoloEntero(el)) {
        let limpio = el.value.replace(/\D/g, '');
        const maxLen = Number(el.getAttribute('maxlength') || 0);
        if (maxLen > 0) limpio = limpio.slice(0, maxLen);
        if (el.value !== limpio) el.value = limpio;
    } else if (esSoloDecimal(el)) {
        let val = el.value.replace(/,/g, '.').replace(/[^0-9.]/g, '');
        const partes = val.split('.');
        if (partes.length > 2) val = `${partes[0]}.${partes.slice(1).join('')}`;
        if (partes[1]?.length > 2) val = `${partes[0]}.${partes[1].slice(0, 2)}`;
        if (el.value !== val && !(el.type === 'number' && val.endsWith('.'))) el.value = val;
    }
});

document.addEventListener('change', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement)) return;
    if (el.matches('[data-telefono]')) {
        aplicarFormatoTelefono(el);
    } else if (el.matches('[data-correo]')) {
        aplicarValidacionCorreo(el);
    }
});

// Ajuste dinámico del límite de dígitos de cédula/RIF según el tipo (V/E: 6-9, J/G/P: 8-10 o 6-10)
function sincronizarTipoDocumento(sel) {
    const targetSel = sel.getAttribute('data-tipo-documento');
    const campo = targetSel ? document.querySelector(targetSel) : null;
    if (!(campo instanceof HTMLInputElement)) return;
    const tipo = sel.value.toUpperCase();
    const maxDoc = (tipo === 'V' || tipo === 'E') ? 9 : 10;
    const minDoc = (tipo === 'J' || tipo === 'G') ? 8 : 6;
    campo.maxLength = maxDoc;
    campo.minLength = minDoc;
    campo.setAttribute('pattern', `[0-9]{${minDoc},${maxDoc}}`);
    const limpio = campo.value.replace(/\D/g, '').slice(0, maxDoc);
    if (campo.value !== limpio) campo.value = limpio;
}
document.querySelectorAll('[data-tipo-documento]').forEach((sel) => {
    if (sel instanceof HTMLSelectElement) {
        sincronizarTipoDocumento(sel);
        sel.addEventListener('change', () => sincronizarTipoDocumento(sel));
    }
});
document.querySelectorAll('input[data-telefono]').forEach((el) => {
    if (el instanceof HTMLInputElement && el.value) aplicarFormatoTelefono(el);
});
document.querySelectorAll('input[data-correo]').forEach((el) => {
    if (el instanceof HTMLInputElement && (el.value || el.required)) aplicarValidacionCorreo(el);
});

// Validación en vivo (HTML5). El servidor vuelve a validar todo.
// Escucha en el documento, después del formato de teléfonos y correos: antes de él, un número correcto salía en rojo.
document.addEventListener('input', (e) => {
    const campo = e.target;
    if (!campo.matches?.('input, select, textarea') || !campo.closest('form.needs-validation')) return;
    campo.classList.toggle('is-invalid', !campo.checkValidity());
    campo.classList.toggle('is-valid', campo.checkValidity() && campo.value !== '');
});
document.querySelectorAll('form.needs-validation').forEach((form) => {
    form.addEventListener('submit', (e) => {
        if (!form.checkValidity()) {
            e.preventDefault();
            e.stopPropagation();
            form.querySelectorAll('input, select, textarea').forEach((campo) => {
                campo.classList.toggle('is-invalid', !campo.checkValidity());
            });
            form.querySelector(':invalid')?.focus();
            mostrarAviso('Revisa los campos marcados en rojo antes de guardar.', true);
        }
        form.classList.add('was-validated');
    });
});

// Agregar a la cotización sin recargar. Sin JavaScript, el formulario vuelve a la misma tarjeta (#producto-ID).
document.addEventListener('submit', async (e) => {
    const form = e.target;
    if (e.defaultPrevented || !form.matches('[data-agregar]')) return;
    e.preventDefault();
    const boton = e.submitter || form.querySelector('button[type="submit"], button:not([type])');
    if (boton) bloquear(boton);
    try {
        const r = await fetch(form.action, {
            method: 'POST',
            headers: { Accept: 'application/json', 'X-CSRF-TOKEN': TOKEN, 'X-Requested-With': 'XMLHttpRequest' },
            body: new URLSearchParams(new FormData(form)),
        });
        if (r.status === 419) { location.reload(); return; }   // La sesión venció: se recarga con un token nuevo
        const datos = await r.json().catch(() => ({}));
        if (r.ok) {
            actualizarContador(datos.items);
            const texto = datos.codigo
                ? 'Agregado: <span class="whitespace-nowrap font-bold">' + escapar(datos.codigo) + '</span>. Llevas ' + datos.llevas + '.'
                : escapar(datos.mensaje);
            mostrarAviso('<span>' + texto + '</span> <a class="font-bold underline" href="' + escapar(datos.enlace || URL_COTIZACION) + '">Cambiar cantidad</a>');
        } else {
            const error = datos.errors ? Object.values(datos.errors)[0][0] : datos.message;
            mostrarAviso(escapar(error || 'No se pudo agregar. Intenta de nuevo.'), true);
        }
    } catch {
        mostrarAviso('Sin conexión. Revisa la señal e intenta de nuevo.', true);
    } finally {
        if (boton) desbloquear(boton);
    }
});

// Cualquier otro formulario: bloquea el botón que lo envió (un instante después, cuando el navegador ya tomó su valor)
document.addEventListener('submit', (e) => {
    const form = e.target;
    if (e.defaultPrevented || form.hasAttribute('data-sin-bloqueo')) return;
    const boton = e.submitter || form.querySelector('button[type="submit"], button:not([type])');
    if (!boton) return;
    setTimeout(() => bloquear(boton), 0);
    setTimeout(() => desbloquear(boton), 8000);   // Las descargas (PDF, Excel) no cambian de página
});

// Al volver con "Atrás", ningún botón queda bloqueado y las vistas de gestión recargan datos frescos
window.addEventListener('pageshow', (e) => {
    if (e.persisted) {
        document.querySelectorAll('[aria-busy="true"]').forEach(desbloquear);
        if (location.pathname.startsWith('/gestion') || location.pathname.startsWith('/admin') || location.pathname.startsWith('/mi-cuenta')) {
            location.reload();
        }
    }
});

/*
 * Movimiento al desplazarse: lo marcado con data-revelar entra subiendo la primera vez que aparece,
 * y los números con data-contar cuentan desde cero. Sin IntersectionObserver o con «reducir movimiento»
 * todo se muestra de una vez (la clase .js del <html> es la que oculta al inicio).
 */
const sinMovimiento = matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window);

function contar(el) {
    const final = parseFloat(el.dataset.contar);
    if (Number.isNaN(final) || sinMovimiento) return;
    const inicio = performance.now(), duracion = 1400;
    const paso = (t) => {
        const avance = Math.min(1, (t - inicio) / duracion);
        el.textContent = Math.round(final * (1 - Math.pow(1 - avance, 3))).toLocaleString('es-VE');
        if (avance < 1) requestAnimationFrame(paso);
    };
    requestAnimationFrame(paso);
}

if (sinMovimiento) {
    document.querySelectorAll('[data-revelar]').forEach((el) => el.classList.add('visible'));
} else {
    const observador = new IntersectionObserver((entradas) => {
        entradas.forEach((entrada) => {
            if (!entrada.isIntersecting) return;
            entrada.target.classList.add('visible');
            entrada.target.querySelectorAll('[data-contar]').forEach(contar);
            if (entrada.target.matches('[data-contar]')) contar(entrada.target);
            observador.unobserve(entrada.target);
        });
    }, { threshold: 0.15, rootMargin: '0px 0px -40px 0px' });
    document.querySelectorAll('[data-revelar], [data-contar]').forEach((el) => observador.observe(el));
}

/*
 * Hoja inferior que se arrastra (panel de filtros en el celular). Sigue al dedo 1:1 desde donde se agarró,
 * se resiste al subir más allá de su lugar y, al soltar, proyecta el impulso: si el gesto la lleva más allá
 * de la mitad, se cierra continuando a la velocidad del dedo; si no, vuelve a su sitio.
 */
const proyectar = (v, d = 0.998) => (v / 1000) * d / (1 - d);
const elastico = (x, alto, c = 0.55) => (x * alto * c) / (alto + c * Math.abs(x));

document.querySelectorAll('[data-hoja]').forEach((hoja) => {
    let inicioY = null, desde = 0, historial = [];

    // La clase abre/cierra con la propiedad translate de Tailwind 4; el dedo mueve con transform encima.
    // La posición en pantalla es la suma de las dos.
    const posicionActual = () => {
        const estilo = getComputedStyle(hoja);
        const y = (estilo.translate.split(' ')[1] || '0').trim();
        const desdeClase = y.endsWith('%') ? (parseFloat(y) / 100) * hoja.offsetHeight : parseFloat(y) || 0;
        return new DOMMatrixReadOnly(estilo.transform).m42 + desdeClase;
    };

    hoja.addEventListener('pointerdown', (e) => {
        if (!hoja.hasAttribute('data-abierto') || !e.target.closest('[data-arrastre]') || e.target.closest('button, a, input, select') || matchMedia('(min-width: 64rem)').matches) return;
        hoja.setPointerCapture(e.pointerId);
        desde = posicionActual();               // si estaba en movimiento, se agarra donde está
        inicioY = e.clientY;
        historial = [{ y: e.clientY, t: e.timeStamp }];
        hoja.style.transition = 'none';
        hoja.style.transform = `translateY(${desde}px)`;
    });

    hoja.addEventListener('pointermove', (e) => {
        if (inicioY === null) return;
        const dy = desde + e.clientY - inicioY;
        hoja.style.transform = `translateY(${dy < 0 ? elastico(dy, hoja.offsetHeight) : dy}px)`;
        historial.push({ y: e.clientY, t: e.timeStamp });
        if (historial.length > 5) historial.shift();
    });

    const soltar = (e) => {
        if (inicioY === null) return;
        const dy = Math.max(0, desde + e.clientY - inicioY);
        const [a, b] = [historial[0], historial[historial.length - 1]];
        const velocidad = b.t > a.t ? ((b.y - a.y) / (b.t - a.t)) * 1000 : 0;   // px/s, positiva hacia abajo
        const alto = hoja.offsetHeight;
        const cerrar = dy + proyectar(velocidad) > alto / 2;
        inicioY = null;

        // Continúa a la velocidad del dedo: la duración sale de la distancia que falta y la velocidad al soltar
        const falta = cerrar ? alto - dy : dy;
        const duracion = Math.min(0.35, Math.max(0.16, Math.abs(velocidad) > 50 ? (falta / Math.abs(velocidad)) * 1.6 : 0.3));
        // transform vuelve a 0 y, si se cierra, translate va a 100 % con la misma curva: juntas trazan un solo recorrido
        const curva = `${duracion}s cubic-bezier(0.2, 0.8, 0.3, 1)`;
        hoja.style.transition = `transform ${curva}, translate ${curva}`;
        hoja.style.transform = '';
        if (cerrar) window.dispatchEvent(new CustomEvent('cerrar-hoja'));
        setTimeout(() => { hoja.style.transition = ''; }, duracion * 1000 + 50);
    };
    hoja.addEventListener('pointerup', soltar);
    hoja.addEventListener('pointercancel', soltar);
});

// Portada: las fotos se relevan solas cada 6 s con zoom lento; los puntos llevan la barra de avance
Alpine.data('portada', (total, duracion = 6000) => ({
    actual: 0, total, duracion, temporizador: null,
    init() {
        if (sinMovimiento || total < 2) return;
        this.programar();
        document.addEventListener('visibilitychange', () => (document.hidden ? clearTimeout(this.temporizador) : this.programar()));
    },
    programar() { clearTimeout(this.temporizador); this.temporizador = setTimeout(() => this.ir(this.actual + 1), this.duracion); },
    ir(i) { this.actual = (i + this.total) % this.total; if (!sinMovimiento) this.programar(); },
}));

window.Alpine = Alpine;
Alpine.start();

// Fotos: la de un teléfono pesa más de lo que acepta el servidor (4 MB). Se achica aquí, antes de enviarla.
const MAX_BYTES = 4 * 1024 * 1024;
const FOTOS_DIRECTAS = ['image/jpeg', 'image/png', 'image/webp'];
const procesando = new WeakMap();

async function achicarFoto(archivo) {
    const imagen = await createImageBitmap(archivo, { imageOrientation: 'from-image' });
    const escala = Math.min(1, 1800 / Math.max(imagen.width, imagen.height));
    const lienzo = document.createElement('canvas');
    lienzo.width = Math.round(imagen.width * escala);
    lienzo.height = Math.round(imagen.height * escala);
    const ctx = lienzo.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, lienzo.width, lienzo.height);
    ctx.drawImage(imagen, 0, 0, lienzo.width, lienzo.height);
    const blob = await new Promise((ok) => lienzo.toBlob(ok, 'image/jpeg', 0.85));
    if (!blob) throw new Error('sin imagen');
    return new File([blob], archivo.name.replace(/\.[^.]*$/, '') + '.jpg', { type: 'image/jpeg' });
}

async function prepararArchivo(campo) {
    const archivo = campo.files[0];
    if (!archivo) return;
    const esFoto = archivo.type.startsWith('image/') || /\.(heic|heif)$/i.test(archivo.name);
    let listo = archivo;
    if (esFoto && (archivo.size > 1024 * 1024 || !FOTOS_DIRECTAS.includes(archivo.type))) {
        try {
            listo = await achicarFoto(archivo);
        } catch {
            if (!FOTOS_DIRECTAS.includes(archivo.type)) {
                campo.value = '';
                mostrarAviso('Ese formato de foto no se puede abrir aquí. Usa una captura de pantalla.', true);
                return;
            }
        }
    }
    if (listo.size > MAX_BYTES) {
        campo.value = '';
        mostrarAviso('El archivo pesa más de 4 MB. Elige uno más liviano.', true);
        return;
    }
    if (listo !== archivo && campo.files[0] === archivo) {
        const caja = new DataTransfer();
        caja.items.add(listo);
        campo.files = caja.files;
    }
}

document.addEventListener('change', (e) => {
    const campo = e.target;
    if (!(campo instanceof HTMLInputElement) || !campo.matches('input[type="file"][data-foto]')) return;
    const tarea = prepararArchivo(campo).finally(() => {
        if (procesando.get(campo) === tarea) procesando.delete(campo);
    });
    procesando.set(campo, tarea);
});
// Si envían mientras la foto se está ajustando, se espera a que termine
document.addEventListener('submit', (e) => {
    const campo = e.target.querySelector?.('input[type="file"][data-foto]');
    const tarea = campo && procesando.get(campo);
    if (!tarea) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    tarea.then(() => e.target.requestSubmit(e.submitter));
}, true);
