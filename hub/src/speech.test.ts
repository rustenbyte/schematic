import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { UserError } from './chats.ts'
import { cleanTranscript, readWav, Speech } from './speech.ts'
import { fakeWhisper, type Rig, rig, wav } from './testing.ts'

/** The hub reaches whisper.cpp on a Unix socket, which Windows has none of: speech is not on Windows yet. */
const NOT_ON_WINDOWS = 'speech is not on Windows yet'

let r: Rig | undefined
let speech: Speech | undefined
afterEach(async () => {
  speech?.close()
  speech = undefined
  await r?.done()
  r = undefined
})

/** A hub's speech with the stand-in whisper.cpp and a model file in place. */
async function withWhisper(overrides: { speechIdleMinutes?: number; whisperVadModel?: string } = {}): Promise<{ speech: Speech; dir: string }> {
  r = await rig()
  const server = await fakeWhisper(r.dir)
  await writeFile(join(r.dir, 'model.bin'), 'weights')
  speech = new Speech({ ...r.config, whisperServer: server, ...overrides })
  return { speech, dir: r.dir }
}

async function starts(dir: string): Promise<string[][]> {
  const log = await readFile(join(dir, 'whisper.log'), 'utf8').catch(() => '')
  return log
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as string[])
}

test('a WAV is taken only as Whisper reads it: 16 kHz, 16-bit, mono PCM, past chunks it does not know', () => {
  assert.equal(readWav(wav(2)).seconds, 2)
  assert.throws(() => readWav(Buffer.from('not a recording at all')), UserError)
  assert.throws(() => readWav(wav(1, { rate: 44_100 })), /16 kHz, 16-bit, mono/)
  assert.throws(() => readWav(wav(1, { channels: 2 })), /16 kHz, 16-bit, mono/)
  assert.throws(() => readWav(wav(1, { bits: 8 })), /16 kHz, 16-bit, mono/)
  assert.throws(() => readWav(wav(1).subarray(0, 36)), /no sound/)
})

test('what Whisper makes up on silence is dropped, and what was said is kept', () => {
  assert.equal(cleanTranscript(' Ondertiteld door de Amara.org gemeenschap'), '')
  assert.equal(cleanTranscript(' Open de composer. Ondertiteling door de Amara.org gemeenschap'), 'Open de composer.')
  assert.equal(cleanTranscript('Bedankt voor het kijken!'), '')
  assert.equal(cleanTranscript(' Bedankt voor het kijken naar de diff, nu de tests.\n'), 'Bedankt voor het kijken naar de diff, nu de tests.')
})

test('speech is off without whisper.cpp or its models, and says why', async () => {
  r = await rig()
  assert.match((await new Speech(r.config).unavailable()) ?? '', /turned off/)
  assert.match((await new Speech({ ...r.config, whisperServer: join(r.dir, 'nothing') }).unavailable()) ?? '', /brew install whisper\.cpp/)
  const server = await fakeWhisper(r.dir)
  assert.match((await new Speech({ ...r.config, whisperServer: server }).unavailable()) ?? '', /model .*model\.bin is missing/)
  await writeFile(join(r.dir, 'model.bin'), 'weights')
  assert.equal(await new Speech({ ...r.config, whisperServer: server }).unavailable(), undefined)
  assert.match((await new Speech({ ...r.config, whisperServer: server, whisperVadModel: join(r.dir, 'vad.bin') }).unavailable()) ?? '', /vad\.bin is missing/)
})

test('a recording is transcribed in the language set, told the project and the words to expect', { skip: process.platform === 'win32' && NOT_ON_WINDOWS }, async () => {
  const { speech, dir } = await withWhisper()
  assert.equal(await speech.transcribe(wav(1), 'shop'), 'Hallo nl [shop, Claude, tmux.] json')
  const [args] = await starts(dir)
  assert.deepEqual(args?.slice(0, 4), ['-m', join(dir, 'model.bin'), '-l', 'nl'])
  assert.equal(args?.[args.indexOf('--host') + 1], speech.socketPath)
  assert.ok(!args?.includes('--vad'))
})

test('whisper.cpp starts once, however many ask at a time, and skips silence with a voice model', { skip: process.platform === 'win32' && NOT_ON_WINDOWS }, async () => {
  const { dir } = await withWhisper()
  await writeFile(join(dir, 'vad.bin'), 'silero')
  speech?.close()
  speech = new Speech({ ...r!.config, whisperServer: join(dir, 'whisper-server'), whisperVadModel: join(dir, 'vad.bin') })
  const [, said] = await Promise.all([speech.warm(), speech.transcribe(wav(1)), speech.transcribe(wav(1))])
  assert.match(said, /^Hallo nl/)
  const all = await starts(dir)
  assert.equal(all.length, 1)
  assert.deepEqual(all[0]?.slice(-3), ['--vad', '--vad-model', join(dir, 'vad.bin')])
})

test('what Whisper makes up on a silent recording comes back as nothing', { skip: process.platform === 'win32' && NOT_ON_WINDOWS }, async () => {
  const { speech } = await withWhisper()
  assert.equal(await speech.transcribe(wav(4)), '')
})

test('a recording that is not a WAV is refused before whisper.cpp starts', async () => {
  const { speech, dir } = await withWhisper()
  await assert.rejects(speech.transcribe(Buffer.from('noise')), UserError)
  assert.equal((await starts(dir)).length, 0)
})

test('whisper.cpp unused for a while is stopped, and the next recording starts it again', { skip: process.platform === 'win32' && NOT_ON_WINDOWS }, async () => {
  const { speech, dir } = await withWhisper({ speechIdleMinutes: 0.002 })
  await speech.transcribe(wav(1))
  await new Promise((resolve) => setTimeout(resolve, 400))
  await speech.transcribe(wav(1))
  assert.equal((await starts(dir)).length, 2)
})
