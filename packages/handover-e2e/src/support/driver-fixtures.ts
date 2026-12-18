/**
 * Synthetic model bytes for the drivers lane.
 *
 * Each builder is a port of the fixture the driver's own import suite builds byte by byte
 * (`model-driver-vrm/src/import.test.ts`, `model-driver-spine/src/import.test.ts`,
 * `model-driver-mmd/src/import.test.ts`) — the same shapes those suites prove, assembled
 * here in the page. Browser-safe by construction: `TextEncoder` plus the real `JSZip`
 * (already in the optimizer include list), no Node APIs, no network.
 *
 * They exist so the OTHER three drivers get real functionality in the browser — probe,
 * commit, row sync — without the apps' fixture models and without mounting a renderer.
 * The synthetic shapes cover the import contract cheaply for all three. Pixel rendering
 * is proved separately: live2d with its own golden, and VRM by mounting the REAL app
 * preset (AvatarSample_B) through the shipped MountHost — while `buildRenderableVrmGlb`
 * here still earns its place proving `VRMView.load` accepts a byte-built VRM with no
 * texture assets at all. Spine and MMD mounts stay unrendered: their fixtures would need
 * genuine atlas textures / PMX geometry to paint anything honest.
 */

import JSZip from 'jszip'

// ---------------------------------------------------------------- VRM

const GLB_MAGIC = 0x46546C67
const CHUNK_JSON = 0x4E4F534A

/** Assemble a GLB from glTF JSON: a magic, a length, one padded JSON chunk. */
export function buildGlb(gltf: Record<string, unknown>): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(JSON.stringify(gltf))
  const json = new Uint8Array(encoded.byteLength + ((4 - encoded.byteLength % 4) % 4)).fill(0x20)
  json.set(encoded)
  const byteLength = 12 + 8 + json.byteLength
  const buffer = new ArrayBuffer(byteLength)
  const view = new DataView(buffer)
  view.setUint32(0, GLB_MAGIC, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, byteLength, true)
  view.setUint32(12, json.byteLength, true)
  view.setUint32(16, CHUNK_JSON, true)
  // 12-byte GLB header + 8-byte chunk header (length, type) — the data starts at 20.
  new Uint8Array(buffer, 20).set(json)
  return new Uint8Array(buffer)
}

/** A VRM 1.0 document with expressions, named meshes and clips — what the probe reads. */
export function buildVrmGlb(): Uint8Array<ArrayBuffer> {
  return buildGlb({
    asset: { version: '2.0' },
    extensionsUsed: ['VRMC_vrm'],
    extensions: {
      VRMC_vrm: {
        specVersion: '1.0',
        expressions: {
          preset: {
            happy: { isBinary: false },
            angry: null,
          },
          custom: { smirk: {} },
        },
      },
    },
    nodes: [
      { name: 'Head', mesh: 0 },
      { name: 'Dress', mesh: 1 },
    ],
    meshes: [
      {
        name: 'face',
        primitives: [
          {
            extras: {
              targetNames: ['eyes_closed'],
            },
          },
        ],
      },
      {
        name: 'clothes',
        primitives: [{}],
      },
    ],
    animations: [
      { name: 'Idle' },
      {},
    ],
  })
}

/**
 * A VRM built to be RENDERED, not just probed: a real BIN chunk with a quad mesh
 * (POSITION with min/max, NORMAL, indices), a lit pbr material, and the sections
 * `@pixiv/three-vrm` instantiates from — meta plus a humanoid bone chain. The camera
 * framing and lighting come from the driver's own view module; this file only has to
 * be a glTF the production loader says yes to.
 */
export function buildRenderableVrmGlb(): Uint8Array<ArrayBuffer> {
  const positions = new Float32Array([
    -0.5,
    -0.5,
    0,
    0.5,
    -0.5,
    0,
    0.5,
    0.5,
    0,
    -0.5,
    0.5,
    0,
  ])
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1])
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3])

  const pad = (bytes: number) => Math.ceil(bytes / 4) * 4
  const posLen = positions.byteLength
  const nrmLen = normals.byteLength
  const idxLen = indices.byteLength
  const binLength = pad(posLen) + pad(nrmLen) + pad(idxLen)
  const bin = new Uint8Array(binLength)
  bin.set(new Uint8Array(positions.buffer), 0)
  bin.set(new Uint8Array(normals.buffer), posLen)
  bin.set(new Uint8Array(indices.buffer), pad(posLen) + pad(nrmLen))

  const gltf: Record<string, unknown> = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [
      {
        nodes: [0, 1],
      },
    ],
    extensionsUsed: ['VRMC_vrm'],
    extensions: {
      VRMC_vrm: {
        specVersion: '1.0',
        // The canonical VRM 1.0 license URL is what three-vrm's meta plugin accepts by default;
        // real exports from VRoid Studio carry it (`licenseVersion` alone is not the check).
        meta: {
          name: 'e2e renderable',
          author: 'handover-e2e',
          licenseVersion: 'Redistribution',
          licenseUrl: 'https://vrm.dev/licenses/1.0/',
        },
        humanoid: {
          humanBones: {
            hips: { node: 1 },
            spine: { node: 2 },
            head: { node: 3 },
            leftUpperLeg: { node: 4 },
            leftLowerLeg: { node: 5 },
            leftFoot: { node: 6 },
            rightUpperLeg: { node: 7 },
            rightLowerLeg: { node: 8 },
            rightFoot: { node: 9 },
            leftUpperArm: { node: 10 },
            leftLowerArm: { node: 11 },
            leftHand: { node: 12 },
            rightUpperArm: { node: 13 },
            rightLowerArm: { node: 14 },
            rightHand: { node: 15 },
          },
        },
      },
    },
    buffers: [
      { byteLength: binLength },
    ],
    bufferViews: [
      {
        buffer: 0,
        byteOffset: 0,
        byteLength: posLen,
        target: 34962,
      },
      {
        buffer: 0,
        byteOffset: pad(posLen),
        byteLength: nrmLen,
        target: 34962,
      },
      {
        buffer: 0,
        byteOffset: pad(posLen) + pad(nrmLen),
        byteLength: idxLen,
        target: 34963,
      },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 4,
        type: 'VEC3',
        min: [-0.5, -0.5, 0],
        max: [0.5, 0.5, 0],
      },
      {
        bufferView: 1,
        componentType: 5126,
        count: 4,
        type: 'VEC3',
      },
      {
        bufferView: 2,
        componentType: 5123,
        count: 6,
        type: 'SCALAR',
      },
    ],
    materials: [
      {
        pbrMetallicRoughness: {
          baseColorFactor: [0.9, 0.35, 0.35, 1],
          metallicFactor: 0,
          roughnessFactor: 0.9,
        },
      },
    ],
    meshes: [
      {
        name: 'body',
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1 },
            indices: 2,
            material: 0,
          },
        ],
      },
    ],
    nodes: [
      { name: 'Body', mesh: 0 },
      {
        name: 'hips',
        translation: [0, 0, 0],
        children: [2, 4, 7, 10],
      },
      {
        name: 'spine',
        translation: [0, 0.2, 0],
        children: [3],
      },
      {
        name: 'head',
        translation: [0, 0.25, 0],
      },
      {
        name: 'leftUpperLeg',
        translation: [-0.08, 0, 0],
        children: [5],
      },
      {
        name: 'leftLowerLeg',
        translation: [0, -0.3, 0],
        children: [6],
      },
      {
        name: 'leftFoot',
        translation: [0, -0.3, 0],
      },
      {
        name: 'rightUpperLeg',
        translation: [0.08, 0, 0],
        children: [8],
      },
      {
        name: 'rightLowerLeg',
        translation: [0, -0.3, 0],
        children: [9],
      },
      {
        name: 'rightFoot',
        translation: [0, -0.3, 0],
      },
      {
        name: 'leftUpperArm',
        translation: [-0.18, 0.35, 0],
        children: [11],
      },
      {
        name: 'leftLowerArm',
        translation: [-0.25, 0, 0],
        children: [12],
      },
      {
        name: 'leftHand',
        translation: [-0.25, 0, 0],
      },
      {
        name: 'rightUpperArm',
        translation: [0.18, 0.35, 0],
        children: [14],
      },
      {
        name: 'rightLowerArm',
        translation: [0.25, 0, 0],
        children: [15],
      },
      {
        name: 'rightHand',
        translation: [0.25, 0, 0],
      },
    ],
  }

  const encoded = new TextEncoder().encode(JSON.stringify(gltf))
  const jsonLength = pad(encoded.byteLength)
  const byteLength = 12 + 8 + jsonLength + 8 + binLength
  const buffer = new ArrayBuffer(byteLength)
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  view.setUint32(0, GLB_MAGIC, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, byteLength, true)
  view.setUint32(12, jsonLength, true)
  view.setUint32(16, CHUNK_JSON, true)
  bytes.set(encoded, 20)
  bytes.fill(0x20, 20 + encoded.byteLength, 20 + jsonLength)
  view.setUint32(20 + jsonLength, binLength, true)
  view.setUint32(24 + jsonLength, 0x004E4942, true)
  bytes.set(bin, 28 + jsonLength)
  return bytes
}

// ---------------------------------------------------------------- Spine

const SPINE_ATLAS = 'Body.png\nsize: 512,512\nformat: RGBA8888\nfilter: Linear,Linear\nrepeat: none\nhead\n  rotate: false\n  bounds: 0,0,64,64\n'
const SPINE_SKELETON = JSON.stringify({
  skeleton: { spine: '4.1' },
  bones: [
    { name: 'root' },
  ],
  animations: {
    idle: { bones: [] },
  },
})

/** A Spine 4.1 archive: the JSON skeleton and its atlas page, zipped like the picker packs. */
export async function buildSpineArchive(): Promise<Uint8Array<ArrayBuffer>> {
  const zip = new JSZip()
  zip.file('character.json', SPINE_SKELETON)
  zip.file('character.atlas', SPINE_ATLAS)
  zip.file('Body.png', new Uint8Array([0x89, 0x50, 0x4E, 0x47]))
  return new Uint8Array(await zip.generateAsync({ type: 'arraybuffer' }))
}

// ---------------------------------------------------------------- MMD

/** The PMX text magic — enough for the listing rules; no geometry is parsed at import. */
export function buildPmxBytes(text = 'PMX 2.1'): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(text)
}

/** An MMD archive: a `.pmx` plus its toon sibling, zipped. */
export async function buildMmdArchive(): Promise<Uint8Array<ArrayBuffer>> {
  const zip = new JSZip()
  zip.file('model.pmx', buildPmxBytes())
  zip.file('toon.bmp', new Uint8Array([0x42, 0x4D]))
  return new Uint8Array(await zip.generateAsync({ type: 'arraybuffer' }))
}

// ---------------------------------------------------------------- shared

export function fileFrom(name: string, bytes: Uint8Array<ArrayBuffer>, mime: string): File {
  return new File([bytes], name, { type: mime })
}
