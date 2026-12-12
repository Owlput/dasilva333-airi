// Throws while its bytes load: the guarded loader turns this into a
// faulted (runtime) record; persisted enablement stays untouched (§7.5).
throw new Error('boomer exploded at import')
