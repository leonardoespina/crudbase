import { PrismaClient } from '@prisma/client'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient
  prismaExtended: any
}

// Modelos con soft delete
export const SOFT_DELETE_MODELS = [
  'User',
  'Role',
  'Branch',
  'Empleado',
  'Gerencia',
  'Cargo',
  'NivelSalarial',
  'ConceptoBono',
  'SolicitudCompensacion'
]

/**
 * Convierte el nombre de un modelo Prisma en PascalCase al nombre de su delegado en camelCase.
 * Ej.: 'NivelSalarial' -> 'nivelSalarial', 'SolicitudCompensacion' -> 'solicitudCompensacion'.
 */
export function getPrismaDelegateName(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1)
}

/**
 * Aplica el filtro automático `deletedAt: null` a las consultas de modelos con soft delete,
 * permitiendo consultar registros eliminados explícitamente mediante `_includeDeleted: true`.
 */
export function applySoftDeleteFilter(model: string, where?: Record<string, any>): Record<string, any> | undefined {
  if (!SOFT_DELETE_MODELS.includes(model)) {
    return where
  }
  const { _includeDeleted, ...restWhere } = (where || {}) as Record<string, any>
  return _includeDeleted ? restWhere : { deletedAt: null, ...restWhere }
}

function createPrismaClient(databaseUrl?: string) {
  const url = databaseUrl || process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/placeholder_db'

  const basePrisma = new PrismaClient({
    datasourceUrl: url,
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error']
  })

  const extended = basePrisma.$extends({
    query: {
      $allModels: {
        async findMany({ model, args, query }) {
          if (SOFT_DELETE_MODELS.includes(model)) {
            args.where = applySoftDeleteFilter(model, args.where as any)
          }
          return query(args)
        },
        async findFirst({ model, args, query }) {
          if (SOFT_DELETE_MODELS.includes(model)) {
            args.where = applySoftDeleteFilter(model, args.where as any)
          }
          return query(args)
        },
        async count({ model, args, query }) {
          if (SOFT_DELETE_MODELS.includes(model)) {
            args.where = applySoftDeleteFilter(model, args.where as any)
          }
          return query(args)
        },
        async findUnique({ model, args, query }) {
          return query(args)
        },
        async delete({ model, args }) {
          const delegateName = getPrismaDelegateName(model)
          if (SOFT_DELETE_MODELS.includes(model)) {
            return (basePrisma as any)[delegateName].update({
              where: args.where,
              data: { deletedAt: new Date() }
            })
          }
          return (basePrisma as any)[delegateName].delete(args)
        },
        async deleteMany({ model, args }) {
          const delegateName = getPrismaDelegateName(model)
          if (SOFT_DELETE_MODELS.includes(model)) {
            return (basePrisma as any)[delegateName].updateMany({
              where: args.where,
              data: { deletedAt: new Date() }
            })
          }
          return (basePrisma as any)[delegateName].deleteMany(args)
        }
      }
    }
  })

  return { basePrisma, extended }
}

export function reloadPrismaClient(newDatabaseUrl: string) {
  const { basePrisma, extended } = createPrismaClient(newDatabaseUrl)
  globalForPrisma.prisma = basePrisma
  globalForPrisma.prismaExtended = extended
  return extended
}

// Inicialización
if (!globalForPrisma.prismaExtended) {
  const { basePrisma, extended } = createPrismaClient()
  globalForPrisma.prisma = basePrisma
  globalForPrisma.prismaExtended = extended
}

export const prisma = globalForPrisma.prismaExtended
