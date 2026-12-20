<script setup lang="ts">
import { useAudioRecorder } from '@proj-airi/inference-sdk/audio'
import { useAudioDevice } from '@proj-airi/stage-ui/stores/audio'
import { until, useObjectUrl } from '@vueuse/core'
import { computed, ref } from 'vue'

const { audioInputs, selectedAudioInput, startStream, stopStream, stream } = useAudioDevice()
const { startRecord, stopRecord } = useAudioRecorder(stream)

const recorded = ref<Blob[]>([])
const recordedUrls = computed(() => recorded.value.map(rec => useObjectUrl(rec).value))

async function handleStart() {
  await startStream()
  await until(stream).toBeTruthy()
  await startRecord()
}

async function handleStop() {
  const blob = await stopRecord()
  if (blob)
    recorded.value.push(blob)

  stopStream()
}

function handleCancel() {
  void stopRecord()
  stopStream()
}
</script>

<template>
  <div>
    <div>
      <select v-model="selectedAudioInput">
        <option value="">
          Select
        </option>
        <option v-for="(item, index) of audioInputs" :key="index" :value="item.deviceId">
          {{ item.label }}
        </option>
      </select>
    </div>
    <div space-x-2>
      <button @click="handleStart">
        Start
      </button>
      <button @click="handleCancel">
        Cancel
      </button>
      <button @click="handleStop">
        Stop
      </button>
    </div>
    <div>
      <audio v-for="(url, index) in recordedUrls" :key="index" controls>
        <source :src="url" type="audio/wav">
      </audio>
    </div>
  </div>
</template>
