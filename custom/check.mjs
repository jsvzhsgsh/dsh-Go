#!/usr/bin/env node
// Verify our custom patches are present on this branch and still parse.
import { readFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const base = 'runtime/bridge/dsh-go-bridge/lib'
const checks = [
  [`${base}/agents/dsh-peer.js`, [
    "case 'agent/inbox/spliced':",
    'async function promptPeer(',
    "steer: (key, requestId, text, pictures = []) => promptPeer(controller, key, requestId, text, pictures, 'steer')",
  ]],
  [`${base}/agents/peers.js`, [
    '#steer(party, driver) {',
    'driver.steer(party.key, delivery.id',
  ]],
  [`${base}/agents/rooms.js`, [
    'seat.key === undefined && seat.handle === key',
    'steer = false, retriedAfresh = false',
    'steer: wake.steer === true',
    '...(steer ? { steer: true } : {})',
  ]],
  [`${base}/agents/remote.js`, [
    'wanted: () => true,',
  ]],
  [`${base}/native/hooks-runtime.js`, [
    'message?.toolCallId',
    'message?.source?.callId',
    'reason?.kind',
  ]],
]
let bad = 0
for (const [rel, marks] of checks) {
  const file = path.join(root, rel)
  if (!existsSync(file)) {
    console.log('MISSING', rel)
    bad++
    continue
  }
  const text = readFileSync(file, 'utf8')
  const missing = marks.filter(m => !text.includes(m))
  if (missing.length) {
    console.log('FAIL', rel, 'missing', missing.length)
    bad++
  } else {
    console.log('OK', rel)
  }
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' })
  } catch {
    console.log('SYNTAX FAIL', rel)
    bad++
  }
}
for (const rel of [
  'custom/plugins/local-pc-bridge/lib/index.js',
  'custom/plugins/local-sync-channels/lib/index.js',
]) {
  const file = path.join(root, rel)
  if (!existsSync(file)) {
    console.log('MISSING', rel)
    bad++
    continue
  }
  const text = readFileSync(file, 'utf8')
  if (!text.includes('killTree') || !text.includes('detached: true')) {
    console.log('FAIL', rel, 'timeout hardening')
    bad++
  } else {
    console.log('OK', rel)
  }
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' })
  } catch {
    console.log('SYNTAX FAIL', rel)
    bad++
  }
}
// Non-JS files: only check the patches' markers are present (no syntax checker here).
const textChecks = [
  ['app/lib/state/agent_backend_state.dart', [
    'static const _resyncAfter = Duration(seconds: 15);',
    'Future<void> _resync() async {',
    'if (_hostTracksTurn && turn == null && _transcript.running) {',
  ]],
  ['packages/dsh_client/lib/src/agent_transcript.dart', [
    "void settleRunning({String endKind = 'completed'}) {",
  ]],
  ['custom/patches/pc-model-group.ps1', [
    'dsh-go-patch:model-group-v1',
  ]],
]
for (const [rel, marks] of textChecks) {
  const file = path.join(root, rel)
  if (!existsSync(file)) {
    console.log('MISSING', rel)
    bad++
    continue
  }
  const text = readFileSync(file, 'utf8')
  const missing = marks.filter(m => !text.includes(m))
  if (missing.length) {
    console.log('FAIL', rel, 'missing', missing.length)
    bad++
  } else {
    console.log('OK', rel)
  }
}
console.log(bad ? `CUSTOM CHECK: FAIL (${bad})` : 'CUSTOM CHECK: PASS')
process.exit(bad ? 1 : 0)
