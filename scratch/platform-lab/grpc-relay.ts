// PROTOTYPE — the platform's internal gRPC transport binding.
//
// This file knows a platform-issued communication grant and opaque message
// bytes. It has no inference, audio, text, model or transcription vocabulary.

import type * as grpc from '@grpc/grpc-js'

import { fileURLToPath } from 'node:url'

import * as grpcModule from '@grpc/grpc-js'
import * as protoLoader from '@grpc/proto-loader'

export interface RelayMessage {
  grant: string
  payload: Uint8Array
}

export interface RelayReply {
  payload: Uint8Array
  error: string
}

export type RelayHandler = (
  call: grpc.ServerUnaryCall<RelayMessage, RelayReply>,
  callback: grpc.sendUnaryData<RelayReply>,
) => void | Promise<void>

interface RelayGrpcObject extends grpc.GrpcObject {
  airi: {
    platform: {
      Relay: grpc.ServiceClientConstructor
    }
  }
}

const definition = protoLoader.loadSync(
  fileURLToPath(new URL('./relay.proto', import.meta.url)),
  {
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true,
  },
)

const loaded = grpcModule.loadPackageDefinition(definition) as RelayGrpcObject
const RelayService = loaded.airi.platform.Relay

export interface RelayServer {
  endpoint: string
  close: () => Promise<void>
}

export async function startRelayServer(handler: RelayHandler): Promise<RelayServer> {
  const server = new grpcModule.Server()
  server.addService(RelayService.service, { exchange: handler })

  const endpoint = await new Promise<string>((resolve, reject) => {
    server.bindAsync('127.0.0.1:0', grpcModule.ServerCredentials.createInsecure(), (error, port) => {
      if (error)
        reject(error)
      else
        resolve(`127.0.0.1:${port}`)
    })
  })

  return {
    endpoint,
    close: () => new Promise<void>((resolve) => {
      server.tryShutdown(() => resolve())
    }),
  }
}

export interface RelayGrpcClient {
  exchange: (message: RelayMessage) => Promise<RelayReply>
  close: () => void
}

export async function createRelayClient(endpoint: string): Promise<RelayGrpcClient> {
  const client = new RelayService(endpoint, grpcModule.credentials.createInsecure())

  await new Promise<void>((resolve, reject) => {
    client.waitForReady(Date.now() + 5000, (error?: Error) => {
      if (error)
        reject(error)
      else
        resolve()
    })
  })

  return {
    exchange(message) {
      return new Promise<RelayReply>((resolve, reject) => {
        client.exchange(message, (error: grpc.ServiceError | null, response?: RelayReply) => {
          if (error)
            reject(error)
          else if (!response)
            reject(new Error('gRPC returned no relay reply.'))
          else
            resolve(response)
        })
      })
    },
    close() {
      client.close()
    },
  }
}
