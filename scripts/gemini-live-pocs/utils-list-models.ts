import https from 'node:https'
import process from 'node:process'

const API_KEY = process.env.GEMINI_API_KEY || ''

const options = {
  hostname: 'generativelanguage.googleapis.com',
  path: `/v1beta/models?key=${API_KEY}`,
  method: 'GET',
  headers: {
    'Content-Type': 'application/json',
  },
}

const req = https.request(options, (res) => {
  let data = ''
  res.on('data', (chunk) => {
    data += chunk
  })
  res.on('end', () => {
    console.info('Response status:', res.statusCode)
    try {
      const parsed = JSON.parse(data)
      if (parsed.models) {
        console.info('Available models:')
        parsed.models.forEach((m: unknown) => console.info(`- ${m.name}`))
      }
      else {
        console.info('No models found or error:', data)
      }
    }
    catch {
      console.info('Raw response:', data)
    }
  })
})

req.on('error', (e) => {
  console.error('Request error:', e)
})

req.end()
