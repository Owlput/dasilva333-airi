/** A `HostLogger` a renderer can use without owning a logging library. */
import type { HostLogger } from '../contract/host-services'

function format(scope: string, args: unknown[]): unknown[] {
  return args.length === 0
    ? [`[${scope}]`]
    : [`[${scope}]`, ...args]
}

/** A logger that says nothing. */
export function createSilentLogger(): HostLogger {
  return {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  }
}

/** A `console` logger with a `[scope]` prefix. */
export function createConsoleLogger(): HostLogger {
  return {
    // eslint-disable-next-line no-console -- `debug` must be `console.debug`; the repo rule allows only info/warn/error
    debug: (scope, ...args) => console.debug(...format(scope, args)),
    info: (scope, ...args) => console.info(...format(scope, args)),
    warn: (scope, ...args) => console.warn(...format(scope, args)),
    error: (scope, ...args) => console.error(...format(scope, args)),
  }
}
