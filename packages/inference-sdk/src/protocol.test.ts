import { describe, expect, it } from 'vitest'

import { behaviorOf, classifyDeviceLossReason, classifyError, createRequestId, InferenceAbortError, isRetryable, serializeWorkerError, throwIfAborted } from './protocol'

describe('createRequestId', () => {
  it('should produce ids prefixed with "req_"', () => {
    expect(createRequestId().startsWith('req_')).toBe(true)
  })

  it('should produce unique ids across successive calls', () => {
    const ids = Array.from({ length: 100 }, () => createRequestId())
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('classifyError', () => {
  it('should classify OOM errors', () => {
    expect(classifyError(new Error('out of memory'))).toBe('OOM')
    expect(classifyError(new Error('GPU allocation failed'))).toBe('OOM')
    expect(classifyError(new Error('[object GPUOutOfMemoryError]'))).toBe('OOM')
    expect(classifyError('GPUOutOfMemoryError')).toBe('OOM')
  })

  it('should classify f16 WGSL errors as LOAD_FAILED', () => {
    expect(classifyError(new Error('GPUDevice: Error while parsing WGSL: extension \'f16\' is not allowed in the current environment'))).toBe('LOAD_FAILED')
  })

  it('should classify DEVICE_LOST errors', () => {
    expect(classifyError(new Error('device was lost'))).toBe('DEVICE_LOST')
    expect(classifyError(new Error('WebGPU device lost unexpectedly'))).toBe('DEVICE_LOST')
  })

  it('should classify extended DEVICE_LOST patterns', () => {
    expect(classifyError(new Error('GPU device lost'))).toBe('DEVICE_LOST')
    expect(classifyError(new Error('GPUDevice was invalidated'))).toBe('DEVICE_LOST')
    expect(classifyError(new Error('GPUDevice is invalid'))).toBe('DEVICE_LOST')
    expect(classifyError(new Error('Device destroyed by user agent'))).toBe('DEVICE_LOST')
    expect(classifyError(new Error('GPU process crashed'))).toBe('DEVICE_LOST')
    expect(classifyError(new Error('GPU process lost'))).toBe('DEVICE_LOST')
    expect(classifyError(new Error('WebGPU device is invalid'))).toBe('DEVICE_LOST')
  })

  it('should classify TIMEOUT errors', () => {
    expect(classifyError(new Error('operation timeout after 120s'))).toBe('TIMEOUT')
  })

  it('should classify LOAD_FAILED with load phase', () => {
    expect(classifyError(new Error('some unknown error'), 'load')).toBe('LOAD_FAILED')
  })

  it('should classify INFERENCE_FAILED with inference phase', () => {
    expect(classifyError(new Error('some unknown error'), 'inference')).toBe('INFERENCE_FAILED')
  })

  it('should prioritize specific error patterns over phase hint', () => {
    // OOM during load should still be OOM, not LOAD_FAILED
    expect(classifyError(new Error('out of memory'), 'load')).toBe('OOM')
    // DEVICE_LOST during inference should still be DEVICE_LOST
    expect(classifyError(new Error('device was lost'), 'inference')).toBe('DEVICE_LOST')
    // TIMEOUT during load should still be TIMEOUT
    expect(classifyError(new Error('timeout'), 'load')).toBe('TIMEOUT')
  })

  it('should return UNKNOWN without phase hint for unrecognized errors', () => {
    expect(classifyError(new Error('something went wrong'))).toBe('UNKNOWN')
  })

  it('should handle non-Error inputs', () => {
    expect(classifyError('out of memory')).toBe('OOM')
    expect(classifyError('random string'), 'load').toBe('UNKNOWN')
    expect(classifyError(42)).toBe('UNKNOWN')
  })
})

describe('behaviorOf', () => {
  it('sends a timeout back for another attempt', () => {
    expect(behaviorOf('TIMEOUT')).toBe('retry')
  })

  it('sends OOM and device loss to another place that can do the work', () => {
    expect(behaviorOf('OOM')).toBe('fallback')
    expect(behaviorOf('DEVICE_LOST')).toBe('fallback')
  })

  it('stops for a cause the caller has to fix', () => {
    expect(behaviorOf('LOAD_FAILED')).toBe('stop')
    expect(behaviorOf('INFERENCE_FAILED')).toBe('stop')
    expect(behaviorOf('UNKNOWN')).toBe('stop')
  })

  it('cancels when nobody is waiting', () => {
    expect(behaviorOf('CANCELLED')).toBe('cancel')
  })
})

describe('isRetryable', () => {
  it('answers true only for the retry behaviour', () => {
    expect(isRetryable({ behavior: 'retry', code: 'TIMEOUT', message: 'wedged' })).toBe(true)
    expect(isRetryable({ behavior: 'fallback', code: 'OOM', message: 'vram' })).toBe(false)
    expect(isRetryable({ behavior: 'stop', code: 'AUTH', message: 'bad key' })).toBe(false)
    expect(isRetryable({ behavior: 'cancel', code: 'CANCELLED', message: 'aborted' })).toBe(false)
  })
})

describe('inferenceAbortError', () => {
  it('should have name "AbortError" for DOM compatibility', () => {
    const err = new InferenceAbortError()
    expect(err.name).toBe('AbortError')
  })

  it('should carry code "CANCELLED"', () => {
    const err = new InferenceAbortError()
    expect(err.code).toBe('CANCELLED')
  })

  it('should accept a custom message', () => {
    const err = new InferenceAbortError('user cancelled')
    expect(err.message).toBe('user cancelled')
  })

  it('should use a default message when none provided', () => {
    const err = new InferenceAbortError()
    expect(err.message).toBe('The operation was aborted')
  })

  it('should be instanceof Error', () => {
    expect(new InferenceAbortError()).toBeInstanceOf(Error)
  })
})

describe('throwIfAborted', () => {
  it('should be a no-op when signal is undefined', () => {
    expect(() => throwIfAborted(undefined)).not.toThrow()
  })

  it('should be a no-op when signal is not aborted', () => {
    const controller = new AbortController()
    expect(() => throwIfAborted(controller.signal)).not.toThrow()
  })

  it('should throw when signal is already aborted', () => {
    const controller = new AbortController()
    controller.abort()
    expect(() => throwIfAborted(controller.signal)).toThrow()
  })

  it('should throw the signal\'s reason if it is an Error', () => {
    const controller = new AbortController()
    const reason = new Error('custom reason')
    controller.abort(reason)
    expect(() => throwIfAborted(controller.signal)).toThrow(reason)
  })

  it('should throw InferenceAbortError when reason is a string', () => {
    const controller = new AbortController()
    controller.abort('cancelled by string')
    try {
      throwIfAborted(controller.signal)
    }
    catch (err) {
      expect((err as Error).name).toBe('AbortError')
      expect((err as Error).message).toBe('cancelled by string')
      return
    }
    throw new Error('should have thrown')
  })
})

describe('classifyDeviceLossReason', () => {
  it('should return destroyed for GPUDeviceLostInfo-shaped object', () => {
    expect(classifyDeviceLossReason({ reason: 'destroyed', message: 'user requested' })).toBe('destroyed')
  })

  it('should return unknown for non-destroyed structured reason', () => {
    expect(classifyDeviceLossReason({ reason: 'unknown', message: 'driver reset' })).toBe('unknown')
  })

  it('should return destroyed when error message contains "destroyed"', () => {
    expect(classifyDeviceLossReason(new Error('Device destroyed by user agent'))).toBe('destroyed')
  })

  it('should return unknown for generic device-loss messages', () => {
    expect(classifyDeviceLossReason(new Error('GPU device lost'))).toBe('unknown')
    expect(classifyDeviceLossReason(new Error('WebGPU device lost unexpectedly'))).toBe('unknown')
  })

  it('should return unknown for non-device-loss inputs', () => {
    expect(classifyDeviceLossReason(new Error('out of memory'))).toBe('unknown')
    expect(classifyDeviceLossReason('random string')).toBe('unknown')
  })
})

describe('serializeWorkerError', () => {
  it('should preserve name, message, and stack from an Error instance', () => {
    const original = new TypeError('Test type error')
    const serialized = serializeWorkerError(original)
    expect(serialized).toBeInstanceOf(Error)
    expect(serialized.name).toBe('TypeError')
    expect(serialized.message).toBe('Test type error')
    expect(serialized.stack).toBe(original.stack)
  })

  it('should safely convert uncloneable objects or error-like structures', () => {
    // Simulates a GPUPipelineError or DOMException-like structure
    const gpuPipelineError = {
      name: 'GPUPipelineError',
      message: 'extension \'f16\' is not allowed',
      reason: 'validation',
      stack: 'Error at webgpu...',
    }
    const serialized = serializeWorkerError(gpuPipelineError)
    expect(serialized).toBeInstanceOf(Error)
    expect(serialized.message).toContain('f16')
  })

  it('should convert primitive values and strings to Error', () => {
    const fromStr = serializeWorkerError('raw error string')
    expect(fromStr).toBeInstanceOf(Error)
    expect(fromStr.message).toBe('raw error string')

    const fromNum = serializeWorkerError(500)
    expect(fromNum).toBeInstanceOf(Error)
    expect(fromNum.message).toBe('500')
  })
})
