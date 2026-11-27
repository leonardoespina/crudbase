import { prisma as defaultPrisma } from './prisma'

export interface LogAuditOptions {
  userId?: number | null
  action: string
  entity: string
  entityId?: number | null
  oldValues?: any
  newValues?: any
  details?: any
  ipAddress?: string
}

/**
 * Registra una acción inalterable en la bitácora de auditoría (AuditLog).
 * Soporta de forma polimórfica:
 * - logAudit(tx, options)
 * - logAudit(options)
 * - logAudit(userId, action, entity, entityId, details, ip)
 */
export async function logAudit(
  first: any,
  second?: any,
  third?: any,
  fourth?: any,
  fifth?: any,
  sixth?: any
) {
  // Modalidad 1: logAudit(tx, options)
  if (first && typeof first === 'object' && 'auditLog' in first && typeof second === 'object') {
    const tx = first
    const options: LogAuditOptions = second
    const details = options.details
      ? (typeof options.details === 'string' ? options.details : JSON.stringify(options.details))
      : JSON.stringify({ before: options.oldValues, after: options.newValues })

    return tx.auditLog.create({
      data: {
        userId: options.userId || null,
        action: options.action,
        entity: options.entity,
        entityId: options.entityId || null,
        details,
        ip: options.ipAddress || null
      }
    })
  }

  // Modalidad 2: logAudit(options)
  if (first && typeof first === 'object' && 'action' in first && 'entity' in first) {
    const options: LogAuditOptions = first
    const details = options.details
      ? (typeof options.details === 'string' ? options.details : JSON.stringify(options.details))
      : JSON.stringify({ before: options.oldValues, after: options.newValues })

    return defaultPrisma.auditLog.create({
      data: {
        userId: options.userId || null,
        action: options.action,
        entity: options.entity,
        entityId: options.entityId || null,
        details,
        ip: options.ipAddress || null
      }
    })
  }

  // Modalidad 3: logAudit(userId, action, entity, entityId, details, ip)
  const userId = typeof first === 'number' ? first : null
  const action = typeof second === 'string' ? second : 'ACCION'
  const entity = typeof third === 'string' ? third : 'SISTEMA'
  const entityId = typeof fourth === 'number' ? fourth : null
  const details = fifth ? (typeof fifth === 'string' ? fifth : JSON.stringify(fifth)) : null
  const ip = typeof sixth === 'string' ? sixth : null

  return defaultPrisma.auditLog.create({
    data: {
      userId,
      action,
      entity,
      entityId,
      details,
      ip
    }
  })
}
