import type { Hooks } from 'crossws'

import type { AppOptions } from '..'

import { isIP, Socket } from 'node:net'
import { platform as currentPlatform, networkInterfaces } from 'node:os'

import { useLogg } from '@guiiai/logg'
import { merge } from '@moeru/std'
import { plugin as ws } from 'crossws/server'
import { serve } from 'h3'

import { normalizeLoggerConfig, setupApp } from '..'

export interface ServerOptions extends AppOptions {
  port?: number
  hostname?: string
  tlsConfig?: {
    cert?: string
    key?: string
    passphrase?: string
  } | null
}

interface ServerInstance {
  close: (closeActiveConnections?: boolean) => Promise<void>
}

export interface Server {
  getConnectionHost: () => string[]
  start: () => Promise<void>
  stop: () => Promise<void>
  restart: () => Promise<void>
  updateConfig: (newOptions: ServerOptions) => void
  /**
   * The port actually bound — equal to the configured port normally, and the
   * OS-assigned port when started with `port: 0` (ephemeral). Undefined before
   * a successful start. Ephemeral binding is what lets conformance suites (and
   * port-conflict-free launches) run a real hub without squatting 6121.
   */
  getPort: () => number | undefined
}

export function getLocalIPs(): string[] {
  const interfaces = networkInterfaces()
  const addresses: string[] = []

  const VIRTUAL_INTERFACE_PREFIXES = [
    'vboxnet',
    'vmnet',
    'docker',
    'br-',
    'veth',
    'utun',
    'wg',
    'tap',
    'tun',
  ]
  const isVirtualInterface = (name: string) =>
    VIRTUAL_INTERFACE_PREFIXES.some(prefix => name.startsWith(prefix))

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries)
      continue
    if (isVirtualInterface(name))
      continue

    for (const entry of entries) {
      const rawAddress = entry.address
      if (!rawAddress)
        continue

      const address = rawAddress.includes('%')
        ? rawAddress.split('%')[0]
        : rawAddress
      if (isIP(address))
        addresses.push(address)
    }
  }

  return addresses
}

export function createServer(opts?: ServerOptions): Server {
  let options = merge<ServerOptions>({ port: 6121, hostname: '127.0.0.1' }, opts)

  const { appLogFormat, appLogLevel } = normalizeLoggerConfig(options)
  const log = useLogg('@proj-airi/server-runtime/server').withLogLevelString(appLogLevel).withFormat(appLogFormat)
  let serverInstance: ServerInstance | null = null
  let startTask: Promise<void> | null = null
  let activePort: number | undefined

  log.withFields({ hasTlsConfig: !!options?.tlsConfig }).log('creating server channel')

  async function closeServer(closeActiveConnections = false) {
    if (!serverInstance || typeof serverInstance.close !== 'function') {
      return
    }

    try {
      if (closeActiveConnections) {
        log.log('closing existing server instance')
      }
      await serverInstance.close(closeActiveConnections)
      if (closeActiveConnections) {
        log.log('existing server instance closed')
      }
    }
    catch (error) {
      const nodejsError = error as NodeJS.ErrnoException
      if ('code' in nodejsError && nodejsError.code === 'ERR_SERVER_NOT_RUNNING') {
        return
      }

      log.withError(error).error('Error closing WebSocket server')
    }
    finally {
      serverInstance = null
      activePort = undefined
    }
  }

  async function start() {
    if (serverInstance) {
      return
    }
    if (startTask) {
      return startTask
    }

    startTask = (async () => {
      const secureEnabled = options?.tlsConfig != null
      const h3App = setupApp(options)

      const port = options.port
      const hostname = options.hostname

      const instance = serve(h3App.app, {
        plugins: [
          ws({
            resolve: async req => ((await h3App.app.fetch(req)) as Response & { crossws?: Partial<Hooks> }).crossws ?? {},
          }),
        ],
        port,
        hostname,
        tls: options?.tlsConfig || undefined,
        // Windows rejects SO_REUSEPORT with ENOTSUP; enable port reuse only where the OS supports it.
        reusePort: currentPlatform() !== 'win32',
        silent: true,
        manual: true,
        gracefulShutdown: {
          forceTimeout: 0.5,
          gracefulTimeout: 0.5,
        },
      })

      serverInstance = {
        close: async (closeActiveConnections = false) => {
          log.log('closing all peers')
          h3App.closeAllPeers()
          log.log('closing server instance')
          await instance.close(closeActiveConnections)
          log.log('server instance closed')
        },
      }

      const servePromise = instance.serve()
      if (servePromise instanceof Promise) {
        try {
          await servePromise
        }
        catch (error) {
          serverInstance = null
          log.withError(error).error('Error serving WebSocket server')
          // Fall through: the probe below fails on a dead listener, which is how
          // start() has always surfaced bind errors.
        }
      }

      // Port 0 is an ephemeral bind: the OS picked the port, and `ready()`/`url`
      // is where srvx surfaces it. The TCP probe is skipped on this path —
      // `ready()` already proves the listener is up, and a loopback probe right
      // after an ephemeral bind hits a Windows quirk (EADDRNOTAVAIL on the
      // probe's own source-port selection).
      let boundPort = port
      if (port === 0) {
        await instance.ready()
        const raw = instance.url ?? ''
        const parsed = raw.startsWith('http')
          ? Number(new URL(raw).port)
          : (/^\d+$/.test(raw)
              ? Number(raw)
              : Number.NaN)
        if (!Number.isFinite(parsed) || parsed === 0) {
          throw new Error(`ephemeral bind did not surface a bound port (srvx url: "${raw}")`)
        }
        boundPort = parsed
      }
      else {
        await waitForPortReady(boundPort!, hostname)
      }
      activePort = boundPort

      const protocol = secureEnabled ? 'wss' : 'ws'
      if (hostname === '0.0.0.0') {
        const ips = getLocalIPs().filter(ip => ip !== '127.0.0.1' && ip !== '::1')
        const targets = ips.length > 0
          ? ips.join(', ')
          : 'localhost'
        log.log(`@proj-airi/server-runtime started on ${protocol}://0.0.0.0:${boundPort} (reachable via: ${targets})`)
      }
      else {
        log.log(`@proj-airi/server-runtime started on ${protocol}://${hostname}:${boundPort}`)
      }
    })().catch((error) => {
      serverInstance = null
      activePort = undefined
      log.withError(error).error('failed to start WebSocket server')
      throw error
    }).finally(() => {
      startTask = null
    })

    return startTask
  }

  function waitForPortReady(port: number, hostname?: string) {
    const targets = hostname && hostname !== '0.0.0.0'
      ? [hostname]
      : ['127.0.0.1', '::1']

    return new Promise<void>((resolve, reject) => {
      let settled = false
      let pending = targets.length

      const settle = (callback: () => void) => {
        if (settled)
          return
        settled = true
        callback()
      }

      for (const target of targets) {
        const socket = new Socket()
        socket.once('connect', () => {
          socket.destroy()
          settle(resolve)
        })
        socket.once('error', (error) => {
          socket.destroy()
          pending -= 1
          if (pending === 0)
            settle(() => reject(error))
        })
        socket.setTimeout(1500, () => {
          socket.destroy()
          pending -= 1
          if (pending === 0)
            settle(() => reject(new Error(`Timed out waiting for ${target}:${port}`)))
        })
        socket.connect(port, target)
      }
    })
  }

  async function stop() {
    await closeServer(true)
  }

  async function restart() {
    log.log('restarting server channel', { options })
    await closeServer(true)
    await start()
  }

  async function updateConfig(newOptions: ServerOptions) {
    options = {
      ...options,
      ...newOptions,
    }
  }

  return {
    getConnectionHost: () => {
      return getLocalIPs()
    },
    getPort: () => activePort,
    start,
    stop,
    restart,
    updateConfig,
  }
}
