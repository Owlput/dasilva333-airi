// Side-effect imports: each engine registers itself with `defineProvider`, so the
// catalogue is complete once this module has been evaluated.
import './whisper-local'
import './browser-web-speech-api'
import './speech-noop'
import './virtual-audio-studio'
import './kokoro-local'
import './laya-local'
import './moss-nano-local'
import './pocket-tts-local'
import './web-rwkv'
import './web-llm'
import './moondream-local'
import './blip-local'
import './apple-core-ai'

export {
  defineProvider,
  getDefinedProvider,
  listProviders,
} from './registry'
