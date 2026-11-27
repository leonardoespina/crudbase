import { type H3Event, getHeader, getResponseStatus, setResponseStatus } from 'h3'
import { prisma } from './prisma'
import { getUserContext } from './auth'
import { ConflictError, ForbiddenError } from '../domain/errors'

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000
const IN_PROGRESS_STATUS_CODE = 0
const IN_PROGRESS_SENTINEL = '__IN_PROGRESS__'

function esConflictoUnicidadPrisma(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as any).code === 'P2002')
}

/**
 * Envoltorio para operaciones transaccionales críticas que requieren idempotencia.
 * Si el cliente envía la cabecera `Idempotency-Key`, reserva atómicamente la clave en BD
 * antes de ejecutar `operation()` para eliminar condiciones de carrera ante doble clic o reintentos simultáneos.
 */
export async function withIdempotency<T>(
  event: H3Event,
  operation: () => Promise<T>
): Promise<T> {
  const idempotencyKey = getHeader(event, 'idempotency-key')?.trim()

  // Si no se envió clave de idempotencia, ejecutar normalmente
  if (!idempotencyKey) {
    return operation()
  }

  const user = await getUserContext(event)
  const path = event.node.req.url || 'unknown'
  const now = new Date()
  const expiresAt = new Date(now.getTime() + IDEMPOTENCY_TTL_MS)

  // 1. Intentar reservar atómicamente la clave antes de ejecutar la operación
  let reservada = false
  try {
    await prisma.idempotencyKey.create({
      data: {
        key: idempotencyKey,
        path,
        userId: user.id,
        statusCode: IN_PROGRESS_STATUS_CODE,
        response: IN_PROGRESS_SENTINEL,
        expiresAt
      }
    })
    reservada = true
  } catch (error) {
    if (!esConflictoUnicidadPrisma(error)) {
      throw error
    }
  }

  // 2. Si ya existía la clave, inspeccionar su estado actual
  if (!reservada) {
    const existing = await prisma.idempotencyKey.findUnique({
      where: { key: idempotencyKey }
    })

    if (existing) {
      if (existing.userId !== user.id) {
        throw new ForbiddenError('La clave de idempotencia pertenece a otro usuario')
      }

      if (now < existing.expiresAt) {
        if (existing.statusCode === IN_PROGRESS_STATUS_CODE || existing.response === IN_PROGRESS_SENTINEL) {
          throw new ConflictError('Esta operación ya se encuentra en proceso. Espere unos segundos.')
        }

        setResponseStatus(event, existing.statusCode)
        return JSON.parse(existing.response) as T
      }

      // Clave expirada: reclamar atómicamente actualizando su estado a IN_PROGRESS
      const reclamada = await prisma.idempotencyKey.updateMany({
        where: {
          key: idempotencyKey,
          expiresAt: { lte: now }
        },
        data: {
          path,
          userId: user.id,
          statusCode: IN_PROGRESS_STATUS_CODE,
          response: IN_PROGRESS_SENTINEL,
          expiresAt
        }
      })

      if (reclamada.count === 0) {
        throw new ConflictError('Esta operación ya se encuentra en proceso. Espere unos segundos.')
      }
    } else {
      // Caso extremo: fue eliminada entre el P2002 y el findUnique; reintentar reserva una vez
      await prisma.idempotencyKey.create({
        data: {
          key: idempotencyKey,
          path,
          userId: user.id,
          statusCode: IN_PROGRESS_STATUS_CODE,
          response: IN_PROGRESS_SENTINEL,
          expiresAt
        }
      })
    }
  }

  // 3. Ejecutar la operación real; si falla, liberar la clave para permitir un reintento limpio
  try {
    const result = await operation()
    const statusCode = getResponseStatus(event) || 200

    await prisma.idempotencyKey.update({
      where: { key: idempotencyKey },
      data: {
        statusCode,
        response: JSON.stringify(result),
        expiresAt
      }
    })

    return result
  } catch (error) {
    await prisma.idempotencyKey
      .deleteMany({
        where: {
          key: idempotencyKey,
          statusCode: IN_PROGRESS_STATUS_CODE
        }
      })
      .catch(() => {})
    throw error
  }
}
