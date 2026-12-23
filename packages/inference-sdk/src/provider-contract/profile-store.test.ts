import type { ProviderProfileValues, ProviderSettingsDeclaration, ProviderStorage } from './index'

import { describe, expect, it } from 'vitest'

import { createProfileStore } from './profile-store'

/** One provider's namespace, in memory: the host's half of `ProviderStorage`. */
function memoryStorage(seed: Record<string, unknown> = {}): ProviderStorage & { written: Map<string, unknown> } {
  const written = new Map<string, unknown>(Object.entries(seed))
  return {
    written,
    async get<T>(key: string) { return written.get(key) as T | undefined },
    async keys() {
      return [
        ...written.keys(),
      ]
    },
    async remove(key: string) { written.delete(key) },
    async set<T>(key: string, value: T) { written.set(key, value) },
  }
}

const declaration: ProviderSettingsDeclaration = {
  fields: [
    {
      id: 'baseUrl',
      label: 'Base URL',
      kind: 'string',
      required: true,
      pattern: '^https://',
    },
    {
      id: 'apiKey',
      label: 'API key',
      kind: 'string',
      required: true,
      secret: true,
    },
    {
      id: 'temperature',
      label: 'Temperature',
      kind: 'number',
      min: 0,
      max: 2,
      default: 1,
    },
  ],
  validate: values => values.apiKey === 'expired'
    ? [
        { code: 'AUTH', field: 'apiKey', message: 'the key is no longer accepted' },
      ]
    : [],
}

describe('provider profile store', () => {
  it('stores what the declaration accepted, coerced and defaulted', async () => {
    const storage = memoryStorage()
    const store = createProfileStore(storage, declaration)

    const saved = await store.saveProfile('profile_one', {
      baseUrl: 'https://api.example',
      apiKey: 'sk-live',
      temperature: '0.4',
    }, { displayName: 'Personal' })

    expect(saved).toEqual({
      ok: true,
      value: { id: 'profile_one', displayName: 'Personal' },
    })
    // The record keeps the display name beside the values; the values are the schema's.
    expect(storage.written.get('profile.profile_one')).toEqual({
      displayName: 'Personal',
      values: { baseUrl: 'https://api.example', apiKey: 'sk-live', temperature: 0.4 },
    })
  })

  it('refuses a profile the declaration rejects, and writes nothing', async () => {
    const storage = memoryStorage()
    const store = createProfileStore(storage, declaration)

    const saved = await store.saveProfile('profile_bad', { baseUrl: 'http://insecure' })

    expect(saved.ok).toBe(false)
    const issues = saved.ok === false
      ? saved.error.details?.issues
      : undefined
    expect(issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'baseUrl', code: 'INVALID_PATTERN' }),
      expect.objectContaining({ field: 'apiKey', code: 'REQUIRED' }),
    ]))
    expect(storage.written.size).toBe(0)
  })

  it('runs the provider\'s own rule after the declarative ones', async () => {
    const store = createProfileStore(memoryStorage(), declaration)

    const saved = await store.saveProfile('profile_expired', { baseUrl: 'https://api.example', apiKey: 'expired' })

    expect(saved.ok).toBe(false)
    expect(saved.ok === false && saved.error.code).toBe('PROFILE_INVALID')
    expect(saved.ok === false && saved.error.details?.issues).toEqual([
      { code: 'AUTH', field: 'apiKey', message: 'the key is no longer accepted' },
    ])
  })

  it('never hands a secret back, and keeps the stored one when the form leaves it empty', async () => {
    const storage = memoryStorage()
    const store = createProfileStore(storage, declaration)
    await store.saveProfile('profile_one', { baseUrl: 'https://a.example', apiKey: 'sk-live' })

    const read = await store.readProfile('profile_one')
    expect(read).toEqual({
      ok: true,
      value: { baseUrl: 'https://a.example', temperature: 1 },
    })

    // A form cannot echo a value it was never given, so an empty secret means unchanged.
    await store.saveProfile('profile_one', { baseUrl: 'https://a.example', apiKey: '', temperature: 0.2 })
    expect(storage.written.get('profile.profile_one')).toEqual({
      values: { baseUrl: 'https://a.example', apiKey: 'sk-live', temperature: 0.2 },
    })
  })

  it('lists what it wrote, naming the provider\'s own keys only', async () => {
    const storage = memoryStorage({
      unrelated: { values: {} },
    })
    const store = createProfileStore(storage, declaration)
    await store.saveProfile('profile_one', { baseUrl: 'https://a.example', apiKey: 'k' })
    await store.saveProfile('profile_two', { baseUrl: 'https://b.example', apiKey: 'k' }, { displayName: 'Work' })

    expect(await store.listProfiles()).toEqual({
      ok: true,
      value: [
        { id: 'profile_one' },
        { id: 'profile_two', displayName: 'Work' },
      ],
    })
  })

  it('answers a missing profile as a failure, not an empty one', async () => {
    const store = createProfileStore(memoryStorage(), declaration)

    const read = await store.readProfile('profile_missing')

    expect(read.ok).toBe(false)
    expect(read.ok === false && read.error.code).toBe('PROFILE_UNKNOWN')
  })

  it('drops one profile without touching the others', async () => {
    const storage = memoryStorage()
    const store = createProfileStore(storage, declaration)
    await store.saveProfile('profile_one', { baseUrl: 'https://a.example', apiKey: 'k' })
    await store.saveProfile('profile_two', { baseUrl: 'https://b.example', apiKey: 'k' })

    expect(await store.removeProfile('profile_one')).toEqual({ ok: true, value: undefined })
    expect(await store.listProfiles()).toEqual({
      ok: true,
      value: [
        { id: 'profile_two', displayName: undefined },
      ],
    })
  })

  it('keeps two providers apart when each gets its own storage', async () => {
    // The isolation is the host's (two scoped namespaces); this asserts the store does
    // not reach outside the storage it was handed.
    const one = memoryStorage()
    const two = memoryStorage()
    await createProfileStore(one, declaration).saveProfile('profile_one', { baseUrl: 'https://a.example', apiKey: 'k' })

    expect(await createProfileStore(two, declaration).listProfiles()).toEqual({ ok: true, value: [] })
  })

  it('reports a storage failure as a contract failure rather than throwing', async () => {
    const store = createProfileStore({
      async get<T>() { return undefined as T | undefined },
      async keys() { throw new Error('storage unavailable') },
      async remove() {},
      async set<T>(_key: string, _value: T) {},
    }, declaration)

    const listed = await store.listProfiles()

    expect(listed.ok).toBe(false)
    expect(listed.ok === false && listed.error.code).toBe('INFERENCE_FAILED')
  })

  it('answers the values it stored as the schema read them', async () => {
    const store = createProfileStore(memoryStorage(), declaration)
    await store.saveProfile('profile_one', { baseUrl: 'https://a.example', apiKey: 'k', temperature: '1.5' })

    const read = await store.readProfile('profile_one') as { ok: true, value: ProviderProfileValues }
    expect(read.value.temperature).toBe(1.5)
  })
})
