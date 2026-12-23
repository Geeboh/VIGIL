// Optional SDK integration test. Run with Bun --no-install --no-env-file.
// VIGIL_OMP_ROOT points at a separate directory containing node_modules.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readTrace, replay } from "../src/telemetry.js"

const root = process.env.VIGIL_OMP_ROOT
assert(root && isAbsolute(root), 'Set VIGIL_OMP_ROOT to the absolute SDK installation directory.')
const entry = fileURLToPath(new URL('../src/index.js', import.meta.url))
const sdk = import.meta.resolve('@oh-my-pi/pi-coding-agent', join(root, 'package.json'))
const here = process.cwd()
const home = mkdtempSync(join(tmpdir(), 'vigil-smoke-'))
const cwd = join(home, 'checkout')

try {
  // Isolate host discovery before the first SDK import. No prompt, model or provider is started.
  mkdirSync(cwd)
  process.chdir(cwd)
  for (const key of Object.keys(process.env)) if (key !== 'PATH') delete process.env[key]
  Object.assign(process.env, {
    HOME: home, PI_CONFIG_DIR: join(home, '.omp'), XDG_STATE_HOME: join(home, 'state'),
    GIT_CEILING_DIRECTORIES: home, GIT_CONFIG_NOSYSTEM: '1',
  })
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('-c', 'user.name=Smoke', '-c', 'user.email=test@example.invalid',
    'commit', '-q', '--allow-empty', '-m', 'Disposable local fixture')
  writeFileSync(join(home, 'plan.json'), JSON.stringify({
    name: 'Smoke', reserveSec: 60, reserveTokens: 1000, maxWorkers: 1,
    tasks: [{ id: 'smoke', role: 'reader', title: 'Inspect fixture', verify: 'Check result',
      seconds: 30, tokens: 500, priority: 1, dependsOn: [] }],
  }))
  let fetches = 0
  globalThis.fetch = async () => { fetches++; throw new Error('Unexpected network call during SDK smoke test') }

  const { loadExtensions, ExtensionRunner, SessionManager, emitSessionShutdownEvent, VERSION } = await import(sdk)
  const { extensions, errors, runtime } = await loadExtensions([entry], cwd)
  assert.deepEqual(errors, [])
  assert.equal(extensions.length, 1)
  const session = SessionManager.inMemory(cwd)
  // Feed deterministic telemetry into OMP's actual ExtensionRunner.
  const running = [], recent = []
  const jobs = { getSnapshot: () => ({ running, recent }), cancel: () => false }
  const runner = new ExtensionRunner(extensions, runtime, cwd, session, {}, undefined, undefined, undefined, jobs)
  const notes = []
  const failures = []
  runner.onError(error => failures.push(error))
  runner.initialize({
    appendEntry: (type, data) => session.appendCustomEntry(type, data),
    getThinkingLevel: () => undefined,
  }, {
    getModel: () => undefined,
    getSkills: () => [],
    getSystemPrompt: () => [],
    getContextUsage: () => undefined,
    getContextBreakdown: async () => ({ freeTokens: 10000 }),
    isIdle: () => true,
    hasPendingMessages: () => false,
  }, undefined, {
    notify: (text, level) => notes.push({ text, level }),
    setWidget() {},
    setStatus() {},
  }, 'tui')

  try {
    await runner.emit({ type: 'session_start' })
    const command = runner.getCommand('vigil')
    assert(command, 'OMP did not register /vigil')
    const ctx = runner.createCommandContext(command.extensionPath)
    assert.equal(ctx.agent.kind, 'main')
    assert.equal(ctx.sessionManager.getSessionId(), session.getSessionId())
    const run = async args => {
      notes.length = 0
      await command.handler(args, ctx)
      assert.equal(notes.length, 1)
      assert.equal(notes[0].level, 'info', notes[0].text)
      return notes[0].text
    }
    assert.match(await run('help'), /VIGIL/)
    for (const hook of ['before_agent_start', 'before_subagent_spawn']) {
      assert(runner.hasHandlers(hook), 'Missing OMP hook ' + hook)
    }
    // These dispatch only extension handlers. An unarmed session must stay passive.
    const advice = () => runner.emitBeforeAgentStart('smoke', undefined, ['base policy'])
    const spawn = () => runner.emitBeforeSubagentSpawn({
      type: 'before_subagent_spawn', agent: 'task', invocationKind: 'task', patterns: [], spawnKey: 'child-1',
    })
    assert.equal(await advice(), undefined)
    assert.equal(await spawn(), undefined)
    assert.match(await run('start 600 ../plan.json'), /smoke/)
    const tracePath = (await run('trace start')).replace('Trace active: ', '')
    const guidance = await advice()
    assert.equal(guidance.systemPrompt, undefined)
    assert.match(guidance.messages[0].content, /smoke/)
    running.push({ type: 'task', status: 'running', id: 'job-1' })
    assert.equal(ctx.getAsyncJobSnapshot().running.length, 1)
    assert.equal((await spawn()).block, true, 'Reject a full worker slot')
    running.push({ type: 'task', status: 'running', id: 'job-2', agentId: 'child-1' })
    assert.equal((await spawn()).block, true, 'Count the unrelated job')
    running.shift()
    assert.equal(await spawn(), undefined, 'Do not count the task being admitted twice')
    const completed = running.pop()
    recent.push({ ...completed, status: 'completed', startTime: Date.now() - 20, endTime: Date.now(),
      label: 'private prompt', output: 'private output' })
    assert.equal((await spawn()).block, true, 'Prevent reuse of a spent permit')
    await run('trace stop')
    const result = replay(readTrace(tracePath))
    assert.deepEqual(result.decisions.map(d => d.predicted), ['capacity', 'capacity', 'admit', 'permits'])
    assert(result.decisions.every(d => d.match))
    assert.equal(result.jobs.find(j => j.id === result.decisions[2].candidateJobs[0]).status, 'completed')
    assert.equal(result.drainAt !== null, true)
    await run('defer smoke incomplete')
    await run('pause')
    assert.equal(await spawn(), undefined, 'Release the guard when paused')
    assert.equal(git('status', '--porcelain'), '')
  } finally {
    await emitSessionShutdownEvent(runner)
  }
  assert.deepEqual(failures, [])
  assert.equal(fetches, 0)
  console.log(`PASS OMP ${VERSION} / Bun ${Bun.version} | /vigil | guidance | spawn gates | trace replay | pause | no provider`)
} finally {
  process.chdir(here)
  rmSync(home, { recursive: true, force: true })
}
