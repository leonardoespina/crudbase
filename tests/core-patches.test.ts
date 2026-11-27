import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../server/utils/auth', () => ({
  getUserContext: vi.fn()
}))

import {
  getPrismaDelegateName,
  applySoftDeleteFilter,
  SOFT_DELETE_MODELS
} from '../server/utils/prisma'
import {
  normalizarDecimalHmac,
  construirCadenaCanonica,
  generarSelloHmac,
  verificarSelloHmac
} from '../server/utils/hmac'
import { logAudit } from '../server/utils/audit'
import { withIdempotency } from '../server/utils/idempotency'
import { ConflictError, ForbiddenError } from '../server/domain/errors'
import { prisma } from '../server/utils/prisma'
import { getUserContext } from '../server/utils/auth'

describe('Parches Core (Prisma Soft Delete, HMAC, Audit y Idempotencia)', () => {
  describe('Prisma Soft Delete (prisma.ts)', () => {
    it('convierte modelos PascalCase compuestos al delegado camelCase correcto', () => {
      expect(getPrismaDelegateName('User')).toBe('user')
      expect(getPrismaDelegateName('NivelSalarial')).toBe('nivelSalarial')
      expect(getPrismaDelegateName('ConceptoBono')).toBe('conceptoBono')
      expect(getPrismaDelegateName('SolicitudCompensacion')).toBe('solicitudCompensacion')
    })

    it('inyecta deletedAt: null por defecto y respeta _includeDeleted: true', () => {
      expect(SOFT_DELETE_MODELS).toContain('NivelSalarial')

      expect(applySoftDeleteFilter('NivelSalarial', { activo: true })).toEqual({
        deletedAt: null,
        activo: true
      })

      expect(applySoftDeleteFilter('NivelSalarial', { activo: true, _includeDeleted: true })).toEqual({
        activo: true
      })

      // Modelos sin soft delete no deben alterarse
      expect(applySoftDeleteFilter('AuditLog', { entity: 'User' })).toEqual({ entity: 'User' })
    })
  })

  describe('Sellos de integridad HMAC-SHA256 (hmac.ts)', () => {
    const secretA = 'clave_secreta_de_prueba_hmac_numero_uno_2026_segura'
    const secretB = 'clave_secreta_de_prueba_hmac_numero_dos_2026_segura'
    const originalHmac = process.env.HMAC_SECRET
    const originalJwt = process.env.JWT_SECRET

    beforeEach(() => {
      process.env.HMAC_SECRET = secretA
      delete process.env.JWT_SECRET
    })

    afterEach(() => {
      if (originalHmac !== undefined) process.env.HMAC_SECRET = originalHmac
      else delete process.env.HMAC_SECRET
      if (originalJwt !== undefined) process.env.JWT_SECRET = originalJwt
      else delete process.env.JWT_SECRET
    })

    it('normaliza decimales sin errores de punto flotante y ordena claves canónicas', () => {
      expect(normalizarDecimalHmac('1250.5')).toBe('1250.50')
      expect(normalizarDecimalHmac('-0.00')).toBe('0.00')
      expect(normalizarDecimalHmac('99.1234', 4)).toBe('99.1234')

      const c1 = construirCadenaCanonica({ monto: '100.00', cedula: 'V123', id: 5 })
      const c2 = construirCadenaCanonica({ id: 5, cedula: 'V123', monto: '100.00' })
      expect(c1).toBe(c2)
      expect(c1).toBe('v1|cedula:V123|id:5|monto:100.00')
    })

    it('detecta adulteración mínima y soporta rotación de claves', () => {
      const cadena = construirCadenaCanonica({ id: 10, total: normalizarDecimalHmac('500.00') })
      const firma = generarSelloHmac(cadena)

      expect(firma).toHaveLength(64)
      expect(verificarSelloHmac(cadena, firma)).toBe(true)

      const cadenaAdulterada = construirCadenaCanonica({ id: 10, total: normalizarDecimalHmac('500.01') })
      expect(verificarSelloHmac(cadenaAdulterada, firma)).toBe(false)

      // Rotación: activo pasa a secretB, secretA queda en previousSecrets
      process.env.HMAC_SECRET = secretB
      expect(verificarSelloHmac(cadena, firma)).toBe(false)
      expect(verificarSelloHmac(cadena, firma, { previousSecrets: [secretA] })).toBe(true)
    })

    it('exige secreto >= 32 caracteres sin fallback hardcodeado', () => {
      delete process.env.HMAC_SECRET
      delete process.env.JWT_SECRET
      expect(() => generarSelloHmac('v1|a:1')).toThrow()
    })
  })

  describe('Auditoría polimórfica (audit.ts)', () => {
    it('soporta las 3 modalidades de invocación', async () => {
      const txMock = { auditLog: { create: vi.fn().mockResolvedValue({ id: 1 }) } }
      const defaultCreateSpy = vi.spyOn(prisma.auditLog, 'create').mockResolvedValue({ id: 2 } as any)

      // Modalidad 1: logAudit(tx, options)
      await logAudit(txMock, {
        userId: 7,
        action: 'UPDATE',
        entity: 'User',
        entityId: 9,
        oldValues: { active: true },
        newValues: { active: false }
      })
      expect(txMock.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 7,
          action: 'UPDATE',
          entity: 'User',
          entityId: 9,
          details: JSON.stringify({ before: { active: true }, after: { active: false } })
        })
      })

      // Modalidad 2: logAudit(options)
      await logAudit({ userId: 3, action: 'CREATE', entity: 'Branch', entityId: 1, details: 'Nueva sede' })
      expect(defaultCreateSpy).toHaveBeenCalledWith({
        data: expect.objectContaining({ userId: 3, action: 'CREATE', entity: 'Branch', details: 'Nueva sede' })
      })

      // Modalidad 3: logAudit(userId, action, entity, entityId, details, ip)
      await logAudit(4, 'DELETE', 'Role', 2, 'Rol eliminado', '10.0.0.5')
      expect(defaultCreateSpy).toHaveBeenCalledWith({
        data: expect.objectContaining({ userId: 4, action: 'DELETE', entity: 'Role', entityId: 2, ip: '10.0.0.5' })
      })

      defaultCreateSpy.mockRestore()
    })
  })

  describe('Idempotencia atómica sin condición de carrera (idempotency.ts)', () => {
    const crearEventoMock = (key?: string) =>
      ({
        node: {
          req: {
            url: '/api/pagos',
            headers: key ? { 'idempotency-key': key } : {}
          },
          res: { statusCode: 200 }
        }
      }) as any

    beforeEach(() => {
      vi.mocked(getUserContext).mockResolvedValue({
        id: 10,
        username: 'admin',
        name: 'Admin',
        roleId: 1,
        roleName: 'ADMIN',
        isAdmin: true
      })
    })

    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('reserva antes de ejecutar y guarda respuesta al completar', async () => {
      const createSpy = vi.spyOn(prisma.idempotencyKey, 'create').mockResolvedValue({} as any)
      const updateSpy = vi.spyOn(prisma.idempotencyKey, 'update').mockResolvedValue({} as any)

      const res = await withIdempotency(crearEventoMock('key-1'), async () => ({ ok: true }))
      expect(res).toEqual({ ok: true })
      expect(createSpy).toHaveBeenCalledWith({
        data: expect.objectContaining({ key: 'key-1', statusCode: 0, userId: 10 })
      })
      expect(updateSpy).toHaveBeenCalledWith({
        where: { key: 'key-1' },
        data: expect.objectContaining({ statusCode: 200, response: JSON.stringify({ ok: true }) })
      })
    })

    it('lanza ConflictError (409) si otra petición concurrente ya reservó la clave (IN_PROGRESS)', async () => {
      vi.spyOn(prisma.idempotencyKey, 'create').mockRejectedValue({ code: 'P2002' })
      vi.spyOn(prisma.idempotencyKey, 'findUnique').mockResolvedValue({
        key: 'key-dup',
        userId: 10,
        statusCode: 0,
        response: '__IN_PROGRESS__',
        expiresAt: new Date(Date.now() + 60_000)
      } as any)

      const op = vi.fn()
      await expect(withIdempotency(crearEventoMock('key-dup'), op)).rejects.toThrow(ConflictError)
      expect(op).not.toHaveBeenCalled()
    })

    it('devuelve respuesta cacheada si ya se completó para el mismo usuario', async () => {
      vi.spyOn(prisma.idempotencyKey, 'create').mockRejectedValue({ code: 'P2002' })
      vi.spyOn(prisma.idempotencyKey, 'findUnique').mockResolvedValue({
        key: 'key-done',
        userId: 10,
        statusCode: 201,
        response: JSON.stringify({ id: 99 }),
        expiresAt: new Date(Date.now() + 60_000)
      } as any)

      const op = vi.fn()
      const event = crearEventoMock('key-done')
      const res = await withIdempotency(event, op)
      expect(res).toEqual({ id: 99 })
      expect(event.node.res.statusCode).toBe(201)
      expect(op).not.toHaveBeenCalled()
    })

    it('rechaza con ForbiddenError si otro usuario reutiliza la clave', async () => {
      vi.spyOn(prisma.idempotencyKey, 'create').mockRejectedValue({ code: 'P2002' })
      vi.spyOn(prisma.idempotencyKey, 'findUnique').mockResolvedValue({
        key: 'key-other',
        userId: 999,
        statusCode: 200,
        response: '{}',
        expiresAt: new Date(Date.now() + 60_000)
      } as any)

      await expect(withIdempotency(crearEventoMock('key-other'), async () => ({}))).rejects.toThrow(ForbiddenError)
    })

    it('libera la clave IN_PROGRESS si la operación falla para permitir reintento', async () => {
      vi.spyOn(prisma.idempotencyKey, 'create').mockResolvedValue({} as any)
      const deleteManySpy = vi.spyOn(prisma.idempotencyKey, 'deleteMany').mockResolvedValue({ count: 1 } as any)

      await expect(
        withIdempotency(crearEventoMock('key-fail'), async () => {
          throw new Error('fallo transaccional')
        })
      ).rejects.toThrow('fallo transaccional')

      expect(deleteManySpy).toHaveBeenCalledWith({
        where: { key: 'key-fail', statusCode: 0 }
      })
    })
  })
})
