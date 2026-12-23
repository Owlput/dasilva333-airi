import { describe, expect, it } from 'vitest'

import {
  isAbortLike,
  isWorkerFault,
  toWorkerFault,
  toWorkerFaultError,
  WorkerFaultError,
} from './faults'

describe('worker faults', () => {
  describe('toWorkerFault', () => {
    it('keeps an error\'s own name, so classification downstream still works', () => {
      const error = new Error('device lost')
      error.name = 'GPUOutOfMemoryError'

      expect(toWorkerFault(error)).toEqual({ name: 'GPUOutOfMemoryError', message: 'device lost' })
    })

    it('treats a string as the message', () => {
      expect(toWorkerFault('model exploded')).toEqual({ name: 'Error', message: 'model exploded' })
    })

    it.each([
      undefined,
      null,
      0,
      Symbol('x'),
    ])('never throws on %p', (value) => {
      expect(() => toWorkerFault(value)).not.toThrow()
      expect(isWorkerFault(toWorkerFault(value))).toBe(true)
    })

    it('accepts an Error-like from another realm', () => {
      expect(toWorkerFault({ name: 'DOMException', message: 'The operation was aborted' }))
        .toEqual({ name: 'DOMException', message: 'The operation was aborted' })
    })

    it('is idempotent', () => {
      const once = toWorkerFault(new Error('once'))
      expect(toWorkerFault(once)).toBe(once)
    })

    it('survives an object whose message getter throws', () => {
      const hostile = {
        name: 'Hostile',
        get message(): string {
          throw new Error('reading me throws')
        },
      }

      expect(() => toWorkerFault(hostile)).not.toThrow()
      expect(isWorkerFault(toWorkerFault(hostile))).toBe(true)
    })

    it('survives an object whose toString throws', () => {
      const hostile = {
        toString(): string {
          throw new Error('nope')
        },
      }

      expect(toWorkerFault(hostile)).toEqual({ name: 'Error', message: 'unknown worker fault' })
    })

    it('only produces structured-cloneable values', () => {
      // The whole reason this normalizer exists: engine errors do not clone.
      const fault = toWorkerFault(new Error('clone me'))
      expect(structuredClone(fault)).toEqual(fault)
    })
  })

  describe('workerFaultError', () => {
    it('is an Error that keeps the fault', () => {
      const error = new WorkerFaultError({ name: 'GPUOutOfMemoryError', message: 'out of VRAM' })

      expect(error).toBeInstanceOf(Error)
      expect(error.name).toBe('GPUOutOfMemoryError')
      expect(error.message).toBe('out of VRAM')
      expect(error.fault).toEqual({ name: 'GPUOutOfMemoryError', message: 'out of VRAM' })
    })

    it('does not re-wrap itself', () => {
      const error = new WorkerFaultError({ name: 'Error', message: 'once' })
      expect(toWorkerFaultError(error)).toBe(error)
    })

    it('wraps anything else', () => {
      const wrapped = toWorkerFaultError('plain text')
      expect(wrapped).toBeInstanceOf(WorkerFaultError)
      expect(wrapped.message).toBe('plain text')
    })
  })

  describe('isAbortLike', () => {
    it('recognizes cancellation, which callers must not treat as failure', () => {
      expect(isAbortLike(new DOMException('gone', 'AbortError'))).toBe(true)
      expect(isAbortLike(new Error('gone'))).toBe(false)
      expect(isAbortLike('AbortError')).toBe(false)
    })
  })
})
