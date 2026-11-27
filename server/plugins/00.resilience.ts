import { logger } from '../utils/logger'

export default defineNitroPlugin(() => {
  // Prevenir que desconexiones abruptas de clientes o proxies tiren el proceso Node
  process.on('unhandledRejection', (reason: any) => {
    const code = reason?.code || reason?.cause?.code
    const message = reason?.message || String(reason)

    if (code === 'ECONNRESET' || code === 'EPIPE' || message.includes('ECONNRESET') || message.includes('EPIPE')) {
      logger.warn(`⚠️ [Resilience] Conexión cerrada abruptamente por el cliente/proxy (${code || 'ECONNRESET'}). Proceso blindado.`)
      return
    }

    logger.error('❌ [UnhandledRejection]:', reason)
  })

  process.on('uncaughtException', (err: any) => {
    const code = err?.code || err?.cause?.code
    const message = err?.message || String(err)

    if (code === 'ECONNRESET' || code === 'EPIPE' || message.includes('ECONNRESET') || message.includes('EPIPE')) {
      logger.warn(`⚠️ [Resilience] Excepción de socket TCP reseteado (${code || 'ECONNRESET'}). Proceso blindado.`)
      return
    }

    logger.error('💥 [UncaughtException]:', err)
  })
})
