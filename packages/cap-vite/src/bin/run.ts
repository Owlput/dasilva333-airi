#!/usr/bin/env node

import process from 'node:process'

import { errorMessageFrom } from '@moeru/std'

import { runCapVite } from '..'
import { getCapViteCliHelpText, parseCapViteCliArgs } from '../cli'

async function main() {
  const parsed = parseCapViteCliArgs(process.argv.slice(2))
  if (!parsed) {
    process.stdout.write(`${getCapViteCliHelpText()}\n`)
    return
  }

  const result = await runCapVite(parsed.viteArgs, parsed.capArgs)
  if (typeof result.exitCode === 'number') {
    process.exitCode = result.exitCode
  }
}

void main().catch((error) => {
  process.stderr.write(`${errorMessageFrom(error) ?? (String(error))}\n`)
  process.exit(1)
})
