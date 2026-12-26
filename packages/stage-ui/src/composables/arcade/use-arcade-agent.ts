import type { ChatProvider } from '@xsai-ext/providers/utils'
import type { Message } from '@xsai/shared-chat'

import type { CursorState, GameAction, GameAdapter, TurnPlan, TurnState } from '../../types/arcade'

import { errorMessageFrom } from '@moeru/std'
import { useTimeoutFn } from '@vueuse/core'
import { ref } from 'vue'

import { useFacultyDefaultsStore } from '../../stores/faculty-defaults'
import { useLLM } from '../../stores/llm'
import { useAiriCardStore } from '../../stores/modules/airi-card'
import { useVisionStore } from '../../stores/modules/vision'
import { useProvidersStore } from '../../stores/providers'
import { ProviderNotConfiguredError } from '../../stores/providers/selection'
import { resolveArcadeProfile } from './profiles'

export interface ArcadeTurnMemory {
  turnIndex: number
  plan: string
  spoken: string
  actionsSummary: string
  rawResponse?: string
  timestamp: number
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function normalizePlanActions(actions: unknown[]): GameAction[] {
  if (!Array.isArray(actions))
    return []

  const normalized: GameAction[] = []
  for (const act of actions) {
    if (!act || typeof act !== 'object')
      continue
    const action = act as Record<string, unknown>
    const label = typeof action.label === 'string' ? { label: action.label } : {}

    if (action.type === 'click') {
      const x = Number(action.x ?? action.clientX ?? action.normX ?? 0)
      const y = Number(action.y ?? action.clientY ?? action.normY ?? 0)
      normalized.push({
        ...label,
        type: 'click' as const,
        x: Number.isFinite(x)
          ? Math.max(0, Math.min(1000, Math.round(x)))
          : 0,
        y: Number.isFinite(y)
          ? Math.max(0, Math.min(1000, Math.round(y)))
          : 0,
        button: action.button === 'right' || action.button === 'middle' ? action.button : 'left',
      })
      continue
    }

    if (action.type === 'drag') {
      const from = isRecord(action.from) ? action.from : undefined
      const to = isRecord(action.to) ? action.to : undefined
      const fromX = Number(action.fromX ?? action.startX ?? action.from_x ?? action.start_x ?? action.x1 ?? from?.x ?? action.x ?? 0)
      const fromY = Number(action.fromY ?? action.startY ?? action.from_y ?? action.start_y ?? action.y1 ?? from?.y ?? action.y ?? 0)
      const toX = Number(action.toX ?? action.endX ?? action.to_x ?? action.end_x ?? action.x2 ?? to?.x ?? 0)
      const toY = Number(action.toY ?? action.endY ?? action.to_y ?? action.end_y ?? action.y2 ?? to?.y ?? 0)
      normalized.push({
        ...label,
        type: 'drag' as const,
        fromX: Number.isFinite(fromX)
          ? Math.max(0, Math.min(1000, Math.round(fromX)))
          : 0,
        fromY: Number.isFinite(fromY)
          ? Math.max(0, Math.min(1000, Math.round(fromY)))
          : 0,
        toX: Number.isFinite(toX)
          ? Math.max(0, Math.min(1000, Math.round(toX)))
          : 0,
        toY: Number.isFinite(toY)
          ? Math.max(0, Math.min(1000, Math.round(toY)))
          : 0,
      })
      continue
    }

    if (action.type === 'key_press' && typeof action.key === 'string') {
      normalized.push({
        ...label,
        type: 'key_press',
        key: action.key,
        ...(typeof action.durationMs === 'number' ? { durationMs: action.durationMs } : {}),
      })
    }
    else if (action.type === 'type_text' && typeof action.text === 'string') {
      normalized.push({
        ...label,
        type: 'type_text',
        text: action.text,
      })
    }
    else if (action.type === 'wait' && typeof action.durationMs === 'number') {
      normalized.push({
        ...label,
        type: 'wait',
        durationMs: action.durationMs,
      })
    }
  }
  return normalized
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

type CaptionCapableProvider = ChatProvider & {
  captionImage?: (image: string, options?: { prompt?: string }) => Promise<string>
  loadModel?: () => Promise<unknown>
  isModelLoaded?: { value?: boolean }
}

export function useArcadeAgent() {
  const llmStore = useLLM()
  const visionStore = useVisionStore()
  const providersStore = useProvidersStore()
  const facultyDefaultsStore = useFacultyDefaultsStore()
  const cardStore = useAiriCardStore()

  const turnState = ref<TurnState>('idle')
  const activeAdapter = ref<GameAdapter | null>(null)
  const currentTurnPlan = ref<TurnPlan | null>(null)
  const autoPlay = ref<boolean>(false)
  const stepConfirmation = ref<boolean>(false)
  const lastError = ref<string | null>(null)
  const turnHistory = ref<ArcadeTurnMemory[]>([])
  const customPromptAddendum = ref<string | null>(null)

  const cursorState = ref<CursorState>({
    visible: false,
    x: 500,
    y: 500,
    clicking: false,
    pinging: false,
    activeActionLabel: '',
  })

  let isCancelled = false

  function clearHistory() {
    turnHistory.value = []
  }

  function bindAdapter(adapter: GameAdapter) {
    if (activeAdapter.value?.id !== adapter.id) {
      clearHistory()
    }
    activeAdapter.value = adapter
  }

  function unbindAdapter() {
    activeAdapter.value = null
    clearHistory()
    interrupt()
  }

  function interrupt() {
    isCancelled = true
    turnState.value = 'interrupted'
    autoPlay.value = false
    cursorState.value.visible = false
    cursorState.value.clicking = false
    cursorState.value.pinging = false
    if (activeAdapter.value?.duckAudio) {
      activeAdapter.value.duckAudio(false)
    }
    setTimeout(() => {
      if (turnState.value === 'interrupted') {
        turnState.value = 'idle'
      }
    }, 200)
  }

  async function animateCursor(startX: number, startY: number, targetX: number, targetY: number, durationMs = 200) {
    const startTime = performance.now()
    const raf = typeof requestAnimationFrame !== 'undefined'
      ? requestAnimationFrame
      : (cb: (time: number) => void) => setTimeout(() => cb(performance.now()), 16)

    return new Promise<void>((resolve) => {
      function step(currentTime: number) {
        if (isCancelled) {
          resolve()
          return
        }
        const elapsed = currentTime - startTime
        const progress = Math.min(elapsed / durationMs, 1)
        // Ease-out cubic
        const ease = 1 - (1 - progress) ** 3
        cursorState.value.x = Math.round(startX + (targetX - startX) * ease)
        cursorState.value.y = Math.round(startY + (targetY - startY) * ease)

        if (progress < 1) {
          raf(step)
        }
        else {
          cursorState.value.x = targetX
          cursorState.value.y = targetY
          resolve()
        }
      }
      raf(step)
    })
  }

  async function takeTurn(options?: {
    onCommentary?: (plan: TurnPlan) => void
    speakCommentary?: (textWithEmotion: string) => Promise<void> | void
  }): Promise<TurnPlan | null> {
    if (!activeAdapter.value) {
      lastError.value = 'No active game adapter bound'
      return null
    }

    isCancelled = false
    lastError.value = null
    turnState.value = 'capturing'

    try {
      const frameDataUrl = await activeAdapter.value.captureGameFrame()
      if (!frameDataUrl) {
        throw new Error('Failed to capture active game frame')
      }
      const frame = frameDataUrl

      if (isCancelled)
        return null

      turnState.value = 'thinking'

      const gameTitle = activeAdapter.value.title
      const profile = resolveArcadeProfile(gameTitle)
      const characterName = cardStore.activeCard?.name || 'Airi'
      const promptAddendum = customPromptAddendum.value?.trim() || profile.systemPromptAddendum

      const systemPrompt = `You are ${characterName}, an intelligent and expressive AI companion playing '${gameTitle}' with the player!
You are looking at the current active game screen right now.
It is your turn to take action in the game!

${promptAddendum}

## YOUR TASK:
1. Examine the game screen and evaluate the current state.
2. Formulate your strategic plan for this specific turn.
3. Formulate your spoken in-character thoughts/commentary for the player (1-2 lively sentences).
4. Select a concise emotional acting cue: 'excited', 'smug', 'thoughtful', 'worried', 'triumphant', or 'focused'.
5. Produce an exact list of actions to execute on the game interface:
   - The game screen image includes an overlay coordinate grid with labeled lines every 100 units from 0 to 1000. Use these grid lines and axis numbers to accurately pinpoint coordinates for clicks and drags.
   - Mouse clicks use normalized coordinates [0, 1000] (0 = top/left, 1000 = bottom/right).
   - Mouse drags use fromX, fromY, toX, toY normalized in [0, 1000] (0 = top/left, 1000 = bottom/right).
   - Key presses use standardized key strings ('ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Space', 'y', 'n', etc.).

Return ONLY a JSON object with this exact structure:
\`\`\`json
{
  "spoken_commentary": "I'm going to zone an industrial area and run a road along it!",
  "emotion": "excited",
  "plan": "Select Industrial Zone (X: 88, Y: 430) and place at (X: 350, Y: 420), then pave a road from (X: 250, Y: 545) to (X: 560, Y: 545).",
  "actions": [
    { "type": "click", "x": 88, "y": 430, "label": "Select Industrial Zone" },
    { "type": "wait", "durationMs": 200 },
    { "type": "click", "x": 350, "y": 420, "label": "Place Industrial Zone" },
    { "type": "wait", "durationMs": 200 },
    { "type": "click", "x": 88, "y": 230, "label": "Select Road Tool" },
    { "type": "wait", "durationMs": 200 },
    { "type": "drag", "fromX": 250, "fromY": 545, "toX": 560, "toY": 545, "label": "Pave Road" }
  ]
}
\`\`\``

      // The vision faculty is the user's choice, and the vision module's own setting is the
      // other one. Both are user-defined; neither is invented here, so an unconfigured
      // faculty is reported instead of being answered by a provider picked for the user.
      const resolvedFaculty = facultyDefaultsStore.resolveFaculty('vision')
      const vlmProviderId = resolvedFaculty.provider || visionStore.activeProvider
      const vlmModelId = resolvedFaculty.model || visionStore.activeModel

      if (!vlmProviderId || !vlmModelId)
        throw new ProviderNotConfiguredError('vision')

      const maxHistoryTurns = 5
      const recentHistory = turnHistory.value.slice(-maxHistoryTurns)

      const vlmMessages: Message[] = [
        {
          role: 'system',
          content: systemPrompt,
        },
      ]

      for (const t of recentHistory) {
        vlmMessages.push({
          role: 'user',
          content: `Turn ${t.turnIndex}: Here is our game screen for '${gameTitle}'. What do you do?`,
        })

        const assistantContent = t.rawResponse || JSON.stringify({
          spoken_commentary: t.spoken,
          emotion: 'focused',
          plan: t.plan,
          actions: [],
        }, null, 2)

        vlmMessages.push({
          role: 'assistant',
          content: assistantContent,
        })
      }

      const nextTurnNumber = turnHistory.value.length > 0
        ? turnHistory.value[turnHistory.value.length - 1].turnIndex + 1
        : 1

      const currentTurnPrompt = recentHistory.length > 0
        ? `Turn ${nextTurnNumber}: Here is the updated game screen after executing your previous moves.
STRATEGIC ADAPTATION RULE: Visually check the game screen to verify if your previous moves took effect. If an action did not produce the intended visual change on screen (e.g. the tool was not selected or placement was invalid), DO NOT repeat the identical action. Re-verify the tool position, adjust your coordinates, or pursue an alternative move.
It's your turn, what do you do?`
        : `Turn 1: Here is our current game screen for '${gameTitle}'. It's your turn, what do you do?`

      vlmMessages.push({
        role: 'user',
        content: [
          { type: 'text', text: currentTurnPrompt },
          {
            type: 'image_url',
            image_url: { url: frame },
          },
        ],
      })

      // Single-prompt fallback for legacy captionImage providers
      let singlePromptFallback = systemPrompt
      if (recentHistory.length > 0) {
        const recentTurns = recentHistory.map(t =>
          `- Turn ${t.turnIndex}: Planned "${t.plan}" (Actions: ${t.actionsSummary})`,
        ).join('\n')
        singlePromptFallback += `\n\n## RECENT TURN HISTORY (Last executed moves):\n${recentTurns}\n\nSTRATEGIC ADAPTATION RULE: Visually check the game screen to verify if your previous moves took effect. If an action did not produce the intended visual change on screen (e.g. the tool was not selected or placement was invalid), DO NOT repeat the identical action. Re-verify the tool position, adjust your coordinates, or pursue an alternative move.`
      }
      singlePromptFallback += `\n\nHere is our current game screen for '${gameTitle}'. It's your turn, what do you do?`

      async function queryVlm(providerId: string, modelId: string): Promise<string> {
        const provider = await providersStore.getProviderInstance<CaptionCapableProvider>(providerId)
        if (!provider) {
          throw new Error(`Unable to initialize Vision Provider "${providerId}". Please check Settings > Vision.`)
        }

        if (typeof provider.captionImage === 'function') {
          if (typeof provider.loadModel === 'function' && !provider.isModelLoaded?.value) {
            await provider.loadModel()
          }
          return await provider.captionImage(frame, { prompt: singlePromptFallback })
        }
        else {
          const response = await llmStore.generate(
            modelId,
            provider,
            vlmMessages,
            { vision: true },
          )
          return response.text || ''
        }
      }

      let rawResponseText = ''

      try {
        rawResponseText = await queryVlm(vlmProviderId, vlmModelId)
      }
      catch (primaryErr: unknown) {
        const visionConf = facultyDefaultsStore.defaults?.vision
        if (visionConf?.autoFailover && visionConf.fallbackProvider && visionConf.fallbackProvider !== vlmProviderId) {
          const message = errorMessageFrom(primaryErr) ?? String(primaryErr)
          console.warn(`[ArcadeAgent] Primary VLM [${vlmProviderId}] failed (${message}). Attempting automated safety fallback to [${visionConf.fallbackProvider}]...`)
          rawResponseText = await queryVlm(visionConf.fallbackProvider, visionConf.fallbackModel)
        }
        else {
          throw primaryErr
        }
      }

      if (isCancelled)
        return null

      const cleaned = rawResponseText.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim()
      const jsonMatch = cleaned.match(/\{[\s\S]*\}/)
      if (!jsonMatch) {
        throw new Error('VLM response did not contain a valid JSON turn plan')
      }

      const parsed: TurnPlan = JSON.parse(jsonMatch[0])
      parsed.actions = normalizePlanActions(parsed.actions)
      currentTurnPlan.value = parsed

      // Record to turn history
      turnHistory.value.push({
        turnIndex: nextTurnNumber,
        plan: parsed.plan,
        spoken: parsed.spoken_commentary,
        actionsSummary: parsed.actions.map(a =>
          a.type === 'click'
            ? `Click (${a.x}, ${a.y})`
            : a.type === 'drag'
              ? `Drag (${a.fromX}, ${a.fromY} -> ${a.toX}, ${a.toY})`
              : a.type === 'key_press'
                ? `Key ${a.key}`
                : a.type,
        ).join(', '),
        rawResponse: jsonMatch[0],
        timestamp: Date.now(),
      })
      if (turnHistory.value.length > maxHistoryTurns) {
        turnHistory.value.shift()
      }

      if (options?.onCommentary) {
        options.onCommentary(parsed)
      }

      if (options?.speakCommentary) {
        const emotionTag = parsed.emotion
          ? `<|ACT:emotion="${parsed.emotion}"|> `
          : ''
        options.speakCommentary(`${emotionTag}${parsed.spoken_commentary}`)
      }

      if (stepConfirmation.value) {
        // Halt here so player can review plan
        turnState.value = 'idle'
        return parsed
      }

      await executePlan(parsed)

      // If autoplay is still active and not cancelled, loop
      if (autoPlay.value && !isCancelled) {
        useTimeoutFn(() => {
          if (autoPlay.value && !isCancelled && turnState.value === 'idle') {
            takeTurn(options)
          }
        }, 3000)
      }

      return parsed
    }
    catch (err: unknown) {
      console.error('[ArcadeAgent] Turn execution failed:', err)
      lastError.value = errorMessageFrom(err) ?? 'Turn failed'
      turnState.value = 'idle'
      if (activeAdapter.value?.duckAudio) {
        activeAdapter.value.duckAudio(false)
      }
      return null
    }
  }

  async function executePlan(plan: TurnPlan): Promise<void> {
    if (!activeAdapter.value)
      return

    isCancelled = false
    plan.actions = normalizePlanActions(plan.actions)
    currentTurnPlan.value = plan
    turnState.value = 'executing'
    cursorState.value.visible = true

    if (activeAdapter.value.duckAudio) {
      activeAdapter.value.duckAudio(true)
    }

    try {
      for (const action of plan.actions) {
        if (isCancelled)
          break

        if (action.type === 'click') {
          const startX = cursorState.value.x
          const startY = cursorState.value.y
          const targetX = Math.max(0, Math.min(1000, action.x))
          const targetY = Math.max(0, Math.min(1000, action.y))

          await animateCursor(startX, startY, targetX, targetY, 220)
          if (isCancelled)
            break

          cursorState.value.activeActionLabel = action.label || 'Click'
          cursorState.value.clicking = true

          await activeAdapter.value.executeClick(targetX, targetY, action.button)
          await delay(120)
          cursorState.value.clicking = false
        }
        else if (action.type === 'drag') {
          const startX = Math.max(0, Math.min(1000, action.fromX))
          const startY = Math.max(0, Math.min(1000, action.fromY))
          const endX = Math.max(0, Math.min(1000, action.toX))
          const endY = Math.max(0, Math.min(1000, action.toY))

          cursorState.value.activeActionLabel = action.label || 'Drag'
          await animateCursor(cursorState.value.x, cursorState.value.y, startX, startY, 200)
          cursorState.value.clicking = true

          // Synchronize ghost cursor glide with the adapter's step execution
          const dist = Math.hypot(endX - startX, endY - startY)
          const steps = Math.max(12, Math.min(60, Math.ceil(dist / 8)))
          const dragDurationMs = 80 + steps * 25 + 60

          if (activeAdapter.value.executeDrag) {
            await Promise.all([
              animateCursor(startX, startY, endX, endY, dragDurationMs),
              activeAdapter.value.executeDrag(startX, startY, endX, endY),
            ])
          }
          else {
            await animateCursor(startX, startY, endX, endY, 300)
            await activeAdapter.value.executeClick(endX, endY)
          }
          cursorState.value.clicking = false
        }
        else if (action.type === 'key_press') {
          cursorState.value.activeActionLabel = action.label || action.key
          cursorState.value.pinging = true
          await activeAdapter.value.executeKeyPress(action.key, action.durationMs)
          await delay(120)
          cursorState.value.pinging = false
        }
        else if (action.type === 'type_text') {
          cursorState.value.activeActionLabel = `Type: ${action.text}`
          await activeAdapter.value.executeTypeText(action.text)
        }
        else if (action.type === 'wait') {
          await delay(action.durationMs)
        }

        await delay(180)
      }
    }
    finally {
      if (activeAdapter.value?.duckAudio) {
        activeAdapter.value.duckAudio(false)
      }
      setTimeout(() => {
        if (turnState.value !== 'executing') {
          cursorState.value.visible = false
          cursorState.value.activeActionLabel = ''
        }
      }, 700)
      turnState.value = 'idle'
    }
  }

  return {
    turnState,
    cursorState,
    activeAdapter,
    currentTurnPlan,
    autoPlay,
    stepConfirmation,
    lastError,
    turnHistory,
    customPromptAddendum,
    clearHistory,
    bindAdapter,
    unbindAdapter,
    takeTurn,
    executePlan,
    interrupt,
  }
}
