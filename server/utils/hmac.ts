import { createHmac, timingSafeEqual } from 'node:crypto'

const HMAC_DOMAIN_PREFIX = 'CRUDBASE_HMAC_V1'

/**
 * Obtiene la llave secreta activa para sellos criptográficos HMAC-SHA256.
 * Nunca utiliza secretos literales hardcodeados: exige `HMAC_SECRET` o `JWT_SECRET`
 * (validados en el arranque por `01.env.ts`).
 */
function obtenerLlaveActiva(customSecret?: string): string {
  const secret = customSecret || process.env.HMAC_SECRET || process.env.JWT_SECRET
  if (!secret || secret.length < 32) {
    throw new Error('HMAC_SECRET o JWT_SECRET (>= 32 caracteres) es obligatorio para generar sellos de integridad')
  }
  return `${HMAC_DOMAIN_PREFIX}:${secret}`
}

/**
 * Normaliza un valor numérico o Decimal a representación determinística sin depender
 * del formato de punto flotante ni de la configuración regional.
 */
export function normalizarDecimalHmac(
  valor: number | string | { toString(): string } | null | undefined,
  decimales = 2
): string {
  if (valor === null || valor === undefined || valor === '') {
    return (0).toFixed(decimales)
  }
  const str = String(valor).trim()
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(str)
  if (match) {
    const sign = match[1] === '-' ? '-' : ''
    const intPart = match[2]!.replace(/^0+(?=\d)/, '') || '0'
    const fracRaw = match[3] || ''
    const fracPart = fracRaw.slice(0, decimales).padEnd(decimales, '0')
    const normalized = `${sign}${intPart}.${fracPart}`
    return normalized === `-${(0).toFixed(decimales)}` ? (0).toFixed(decimales) : normalized
  }
  const num = Number(str)
  return (Number.isFinite(num) ? num : 0).toFixed(decimales)
}

/**
 * Construye una cadena canónica determinística (claves ordenadas alfabéticamente)
 * a partir de un objeto de campos críticos a proteger.
 */
export function construirCadenaCanonica(
  campos: Record<string, string | number | boolean | { toString(): string } | null | undefined>,
  version = 'v1'
): string {
  const pares = Object.keys(campos)
    .sort()
    .map((clave) => {
      const val = campos[clave]
      const texto = val === null || val === undefined ? '' : String(val).trim()
      return `${clave}:${texto}`
    })
  return `${version}|${pares.join('|')}`
}

/**
 * Genera un sello criptográfico HMAC-SHA256 (64 caracteres hexadecimales)
 * para proteger registros financieros contra adulteración directa en PostgreSQL.
 */
export function generarSelloHmac(
  cadenaCanonica: string,
  options?: { secret?: string }
): string {
  return createHmac('sha256', obtenerLlaveActiva(options?.secret))
    .update(cadenaCanonica, 'utf8')
    .digest('hex')
}

/**
 * Verifica en tiempo constante (`timingSafeEqual`) si el sello almacenado en BD
 * coincide con los datos actuales. Soporta rotación de claves mediante `previousSecrets`.
 */
export function verificarSelloHmac(
  cadenaCanonica: string,
  firmaAlmacenada: string | null | undefined,
  options?: { secret?: string; previousSecrets?: string[] }
): boolean {
  if (!firmaAlmacenada) {
    return false
  }

  const bufAlmacenada = Buffer.from(String(firmaAlmacenada), 'utf8')
  const llaves = [
    obtenerLlaveActiva(options?.secret),
    ...(options?.previousSecrets || [])
      .filter((s) => s && s.length >= 32)
      .map((s) => `${HMAC_DOMAIN_PREFIX}:${s}`)
  ]

  for (const llave of llaves) {
    const calculada = createHmac('sha256', llave)
      .update(cadenaCanonica, 'utf8')
      .digest('hex')
    const bufCalculada = Buffer.from(calculada, 'utf8')

    if (bufAlmacenada.length === bufCalculada.length && timingSafeEqual(bufAlmacenada, bufCalculada)) {
      return true
    }
  }

  return false
}
