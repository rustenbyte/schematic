import { type ChildProcess, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { access, constants, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { join } from 'node:path'
import { UserError } from './chats.ts'
import type { Config } from './config.ts'

/** The longest recording the hub takes: about five minutes of 16 kHz, 16-bit mono. */
export const SPEECH_LIMIT = 10 * 1024 * 1024
/** How long whisper.cpp may take to load its model and answer on its socket. */
const START_MS = 60_000
/** How long one recording may take to transcribe. */
const TRANSCRIBE_MS = 120_000

/** What a WAV recording holds, once its header says it is what Whisper reads: 16 kHz, 16-bit, mono PCM. */
export type Wav = { seconds: number }

/**
 * Reads a WAV file's header: RIFF/WAVE with a `fmt ` chunk of PCM, 16-bit, mono, 16 kHz, and a `data` chunk. Chunks
 * between them (macOS's `say` writes one) are passed over. Anything else is refused.
 */
export function readWav(bytes: Buffer): Wav {
  if (bytes.length < 12 || bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WAVE') {
    throw new UserError('the recording must be a WAV file')
  }
  let format: { pcm: boolean; channels: number; rate: number; bits: number } | undefined
  let at = 12
  while (at + 8 <= bytes.length) {
    const id = bytes.toString('latin1', at, at + 4)
    const size = bytes.readUInt32LE(at + 4)
    const body = at + 8
    if (id === 'fmt ' && size >= 16 && body + 16 <= bytes.length) {
      format = {
        pcm: bytes.readUInt16LE(body) === 1,
        channels: bytes.readUInt16LE(body + 2),
        rate: bytes.readUInt32LE(body + 4),
        bits: bytes.readUInt16LE(body + 14),
      }
    }
    if (id === 'data') {
      if (format === undefined) break
      if (!format.pcm || format.channels !== 1 || format.rate !== 16_000 || format.bits !== 16) {
        throw new UserError('the recording must be 16 kHz, 16-bit, mono PCM')
      }
      return { seconds: Math.min(size, bytes.length - body) / (16_000 * 2) }
    }
    at = body + size + (size % 2)
  }
  throw new UserError('the recording has no sound in it')
}

/**
 * What Whisper is known to make up on silence or noise, in Dutch: subtitle credits from the films it learned from. A
 * sentence of these is dropped from what it heard.
 */
const MADE_UP = [/amara\.org/i, /ondertitel(d|ing|s)\b/i, /^bedankt voor het kijken[.!]?$/i, /^tv gelderland/i, /^subtitles by/i]

/** What Whisper heard, without the lines it makes up on silence, and without the spaces it starts and ends with. */
export function cleanTranscript(text: string): string {
  const sentences = text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+/)
  return sentences
    .filter((sentence) => !MADE_UP.some((pattern) => pattern.test(sentence.trim())))
    .join(' ')
    .trim()
}

/** A form for whisper.cpp's `/inference`: the recording as `file`, then its fields. */
function multipart(wav: Buffer, fields: Record<string, string>): { body: Buffer; type: string } {
  const boundary = `schematic-${randomBytes(12).toString('hex')}`
  const parts: Buffer[] = [
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="speech.wav"\r\nContent-Type: audio/wav\r\n\r\n`),
    wav,
    Buffer.from('\r\n'),
  ]
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`))
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`))
  return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${boundary}` }
}

/** whisper.cpp while it runs: started once `ready`, its process from when it is spawned. */
type Server = { ready: Promise<void>; child?: ChildProcess }

/**
 * Speech to text on this Mac: whisper.cpp's server, on a socket in the hub's private run folder. It starts on the
 * first recording (or when one begins, with `warm`), and stops when it has not been used for a while, to give its
 * memory back. The recordings pass through memory only: nothing is written to disk or kept.
 */
export class Speech {
  readonly socketPath: string
  private readonly config: Config
  private server: Server | undefined
  private idleTimer: NodeJS.Timeout | undefined

  constructor(config: Config) {
    this.config = config
    this.socketPath = join(config.dataDir, 'run', 'whisper.sock')
  }

  /** Why speech is off, or undefined when whisper.cpp and its models are there. */
  async unavailable(): Promise<string | undefined> {
    const { whisperServer, whisperModel, whisperVadModel } = this.config
    if (whisperServer === '') return 'speech is turned off in config.json (whisperServer is empty)'
    try {
      await access(whisperServer, constants.X_OK)
    } catch {
      return `whisper.cpp is not installed at ${whisperServer}: run \`brew install whisper.cpp\``
    }
    for (const model of [whisperModel, whisperVadModel].filter((path) => path !== '')) {
      try {
        await access(model, constants.R_OK)
      } catch {
        return `the speech model ${model} is missing: see Speech in docs/install.md`
      }
    }
    return undefined
  }

  /** Starts whisper.cpp ahead of a recording, so its model is loaded by the time the recording ends. */
  async warm(): Promise<void> {
    await this.start()
    this.touch()
  }

  /** What was said in a recording (a WAV as `readWav` takes it), in the configured language. */
  async transcribe(wav: Buffer, project?: string): Promise<string> {
    readWav(wav)
    await this.start()
    this.touch()
    const prompt = [project, this.config.speechPrompt].filter((part) => part !== undefined && part.trim() !== '').join(', ')
    const form = multipart(wav, {
      response_format: 'json',
      language: this.config.speechLanguage,
      temperature: '0',
      ...(prompt === '' ? {} : { prompt }),
    })
    const reply = await this.post('/inference', form.body, form.type)
    this.touch()
    if (reply.status !== 200) throw new Error(`whisper.cpp could not transcribe it (${reply.status}): ${reply.body.slice(0, 200)}`)
    const said = (JSON.parse(reply.body) as { text?: unknown }).text
    return cleanTranscript(typeof said === 'string' ? said : '')
  }

  close(): void {
    clearTimeout(this.idleTimer)
    this.idleTimer = undefined
    const server = this.server
    this.server = undefined
    server?.child?.kill('SIGTERM')
  }

  /** Puts off the idle stop: whisper.cpp stays while it is in use. */
  private touch(): void {
    clearTimeout(this.idleTimer)
    const minutes = this.config.speechIdleMinutes
    if (minutes <= 0) return
    this.idleTimer = setTimeout(() => this.close(), minutes * 60_000)
    this.idleTimer.unref()
  }

  /** Starts whisper.cpp once: callers meanwhile wait for the same start. */
  private start(): Promise<void> {
    if (this.server === undefined) {
      const server: Server = { ready: Promise.resolve() }
      server.ready = this.launch(server)
      this.server = server
      // A failed start is not kept: the next recording tries again.
      server.ready.catch(() => {
        if (this.server === server) this.server = undefined
        server.child?.kill('SIGTERM')
      })
    }
    return this.server.ready
  }

  private async launch(server: Server): Promise<void> {
    const reason = await this.unavailable()
    if (reason !== undefined) throw new UserError(reason)
    await rm(this.socketPath, { force: true })
    const { whisperServer, whisperModel, whisperVadModel, speechLanguage } = this.config
    const args = ['-m', whisperModel, '-l', speechLanguage, '--host', this.socketPath]
    if (whisperVadModel !== '') args.push('--vad', '--vad-model', whisperVadModel)
    const child = spawn(whisperServer, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    server.child = child
    child.once('exit', () => {
      if (this.server === server) this.server = undefined
    })
    // Closed while it was being looked for: it is not wanted any more.
    if (this.server !== server) {
      child.kill('SIGTERM')
      throw new Error('speech was stopped')
    }
    let said = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      said = (said + chunk.toString('utf8')).slice(-4000)
    })
    await new Promise<void>((resolve, reject) => {
      const began = Date.now()
      let settled = false
      const settle = (error?: Error) => {
        if (settled) return
        settled = true
        if (error === undefined) resolve()
        else reject(error)
      }
      child.once('error', (error) => settle(new Error(`whisper.cpp did not start: ${error.message}`)))
      child.once('exit', (code) => settle(new Error(`whisper.cpp stopped (${code ?? 'signal'}): ${said.trim().split('\n').at(-1) ?? ''}`)))
      // It answers on its socket once the model is loaded.
      const knock = () => {
        if (settled) return
        this.get('/')
          .then(() => settle())
          .catch(() => {
            if (Date.now() - began > START_MS) settle(new Error('whisper.cpp did not start in time'))
            else setTimeout(knock, 200)
          })
      }
      knock()
    })
  }

  private get(path: string): Promise<{ status: number; body: string }> {
    return this.send('GET', path)
  }

  private post(path: string, body: Buffer, type: string): Promise<{ status: number; body: string }> {
    return this.send('POST', path, body, type)
  }

  private send(method: string, path: string, body?: Buffer, type?: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const headers = body === undefined ? {} : { 'content-type': type as string, 'content-length': body.length }
      const sent = request({ socketPath: this.socketPath, path, method, headers, timeout: TRANSCRIBE_MS }, (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => resolve({ status: response.statusCode ?? 502, body: Buffer.concat(chunks).toString('utf8') }))
        response.on('error', reject)
      })
      sent.on('timeout', () => sent.destroy(new Error('whisper.cpp took too long')))
      sent.on('error', reject)
      sent.end(body)
    })
  }
}
