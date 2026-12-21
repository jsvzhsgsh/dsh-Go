// 电脑桥：把电脑通道的状态搬进 dsh-go 原生界面（输入框上方状态条 / 面板 / 胶囊）。
// 探测只发生在数据函数和点按时，结果缓存 45 秒；apply 阶段不执行任何命令。
// 所有 child_process 调用都带 timeout，任何失败都降级成「离线」，不向桥抛错。
import { spawn } from 'node:child_process'

export const name = 'local-pc-bridge'

const CACHE_TTL_MS = 180_000       // 快照缓存 180 秒（2026-12-19 perf2：原 45s，每 60s 强制探测太频繁）
const OFFLINE_TTL_MS = 300_000     // 离线时缓存 5 分钟，失败不频繁重试
const STRIP_REFRESH_MS = 200_000   // 状态条 200 秒刷新（比缓存略长，命中缓存，不强制探测）
const PANEL_REFRESH_MS = 120_000   // 面板打开期间 120 秒刷新
const PROBE_TIMEOUT_MS = 8_000     // 单条探测命令上限（局域网通常 0.1-1 秒）
const SHOT_TIMEOUT_MS = 45_000     // 截图包含 PowerShell + scp，给宽一点
const MAX_BUFFER = 1024 * 1024

// pcps 探测脚本：C 盘剩余百分比、内存剩余百分比、3200 端口是否监听、主机名兜底。
const PS_PROBE = [
  "$out=[pscustomobject]@{disk=$null;mem=$null;port=$false;host=$env:COMPUTERNAME}",
  "$d=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='C:'\" -ErrorAction SilentlyContinue",
  'if($d -and $d.Size -gt 0){$out.disk=[int][math]::Round(100*$d.FreeSpace/$d.Size)}',
  '$os=Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue',
  'if($os -and $os.TotalVisibleMemorySize -gt 0){$out.mem=[int][math]::Round(100*$os.FreePhysicalMemory/$os.TotalVisibleMemorySize)}',
  "$out.port=[bool](netstat -ano | Select-String ':3200\\s.*LISTENING')",
  '$out|ConvertTo-Json -Compress',
].join('; ')

const zhOf = (locale) => !String(locale ?? '').startsWith('en')

// 快照缓存。snap: null 表示还没探测过。
let cache = { snap: null, at: 0 }
let inflight = null

/**
 * 跑一条命令；永不 reject。{ ok, out, error }。
 * 超时/异常时杀掉整个进程组并主动返回（不等 stdout 关闭）：
 * 2026-12-21 修复：ssh 超时后留下孤儿进程占着管道，导致 Promise 永不 resolve、App 一直显示工具调用中。
 */
function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let done = false
    let timer = null
    let child = null
    const finish = (value) => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      resolve(value)
    }
    const killTree = () => {
      if (!child) return
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {}
      try {
        child.kill('SIGKILL')
      } catch {}
      try {
        child.stdout?.destroy()
        child.stderr?.destroy()
      } catch {}
    }
    try {
      child = spawn(cmd, args, {
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      let out = ''
      child.stdout?.on('data', (chunk) => {
        if (out.length < MAX_BUFFER) out += String(chunk)
      })
      child.stderr?.on('data', () => {})
      child.on('error', (error) => finish({ ok: false, out, error }))
      child.on('close', (code) => {
        if (code === 0) return finish({ ok: true, out })
        const error = new Error(`exit code ${code}`)
        error.code = 'EEXIT'
        finish({ ok: false, out, error })
      })
      timer = setTimeout(() => {
        const error = new Error(`timeout after ${timeoutMs}ms`)
        error.code = 'ETIMEDOUT'
        killTree()
        finish({ ok: false, out: '', error })
      }, Math.max(1, timeoutMs))
      timer.unref?.()
    } catch (error) {
      finish({ ok: false, out: '', error })
    }
  })
}

/** 引擎进程的 PATH 可能很干净：找不到命令时再按 /usr/local/bin 的绝对路径试一次。 */
async function runCmd(cmd, args, timeoutMs) {
  const first = await run(cmd, args, timeoutMs)
  if (first.ok || first.error?.code !== 'ENOENT') return first
  return run(`/usr/local/bin/${cmd}`, args, timeoutMs)
}

function parseJson(text) {
  const s = String(text ?? '')
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(s.slice(start, end + 1))
  } catch {
    return null
  }
}

function firstLine(text) {
  const line = String(text ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)[0]
  return line ?? ''
}

function pct(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.max(0, Math.min(100, Math.round(value)))
}

function offline() {
  return { online: false, host: '—', diskFree: null, memFree: null, portUp: null, checkedAt: 0 }
}

async function probeNow() {
  const [hostRes, psRes] = await Promise.all([
    runCmd('pccmd', ['hostname'], PROBE_TIMEOUT_MS),
    runCmd('pcps', [PS_PROBE], PROBE_TIMEOUT_MS),
  ])
  const metrics = psRes.ok ? parseJson(psRes.out) : null
  const online = hostRes.ok || psRes.ok
  const name =
    firstLine(hostRes.ok ? hostRes.out : '') ||
    (typeof metrics?.host === 'string' ? metrics.host.trim() : '')
  return {
    online,
    host: name || '—',
    diskFree: pct(metrics?.disk),
    memFree: pct(metrics?.mem),
    portUp: typeof metrics?.port === 'boolean' ? metrics.port : null,
    checkedAt: online ? Date.now() : 0,
  }
}

/** 取快照：命中缓存直接返回；force 时重新探测；并发探测复用同一个 Promise。 */
function getSnapshot(force = false) {
  const ttl = cache.snap && cache.snap.online === false ? OFFLINE_TTL_MS : CACHE_TTL_MS
  if (!force && cache.snap && Date.now() - cache.at < ttl) return Promise.resolve(cache.snap)
  if (inflight) return inflight
  inflight = probeNow()
    .catch(() => offline())
    .then((snap) => {
      cache = { snap, at: Date.now() }
      return snap
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

function timeText(ts) {
  if (!ts) return '—'
  try {
    return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  } catch {
    return '—'
  }
}

function stripText(snap, zh) {
  if (!snap) return zh ? '电脑 检查中' : 'PC checking'
  if (!snap.online) return zh ? '电脑 离线' : 'PC offline'
  if (snap.diskFree === null) return zh ? '电脑 在线' : 'PC online'
  return zh ? `电脑 在线 · C盘 ${snap.diskFree}%` : `PC online · C: ${snap.diskFree}%`
}

function stripValue(snap, zh) {
  if (!snap) return { text: stripText(null, zh), icon: 'computer', tone: 'info' }
  return {
    text: stripText(snap, zh),
    icon: 'computer',
    tone: snap.online ? 'good' : 'bad',
  }
}

/** 面板数据（绑定 data.*）。 */
function viewData(snap, zh) {
  if (!snap) {
    return {
      onlineText: zh ? '检查中' : 'checking',
      onlineTone: 'info',
      diskText: '—',
      diskTone: 'info',
      memText: '—',
      memTone: 'info',
      engineText: '—',
      engineTone: 'info',
      host: '—',
      checkedText: '—',
    }
  }
  const toneFor = (v) => (v === null ? 'warn' : v <= 10 ? 'bad' : v <= 25 ? 'warn' : 'good')
  return {
    onlineText: snap.online ? (zh ? '在线' : 'online') : (zh ? '离线' : 'offline'),
    onlineTone: snap.online ? 'good' : 'bad',
    diskText: snap.diskFree === null ? '—' : `${snap.diskFree}%`,
    diskTone: toneFor(snap.diskFree),
    memText: snap.memFree === null ? '—' : `${snap.memFree}%`,
    memTone: toneFor(snap.memFree),
    engineText: snap.portUp === null ? '—' : snap.portUp ? (zh ? '监听' : 'up') : (zh ? '未监听' : 'down'),
    engineTone: snap.portUp === null ? 'warn' : snap.portUp ? 'good' : 'bad',
    host: snap.host,
    checkedText: snap.checkedAt ? timeText(snap.checkedAt) : '—',
  }
}

function toastText(snap, zh) {
  if (!snap || !snap.online) return zh ? '电脑离线，检查失败' : 'PC is offline'
  const parts = [zh ? '电脑在线' : 'PC online']
  if (snap.diskFree !== null) parts.push(zh ? `C盘 ${snap.diskFree}%` : `C: ${snap.diskFree}%`)
  if (snap.memFree !== null) parts.push(zh ? `内存 ${snap.memFree}%` : `RAM ${snap.memFree}%`)
  if (snap.portUp !== null) {
    parts.push(snap.portUp ? (zh ? '3200 监听' : '3200 up') : (zh ? '3200 未监听' : '3200 down'))
  }
  return parts.join(' · ')
}

/** 面板视图（v1 组件）。 */
function buildView(zh) {
  return {
    type: 'stack',
    title: zh ? '电脑' : 'PC',
    children: [
      {
        type: 'row',
        children: [
          { type: 'metric', label: zh ? '在线' : 'Online', value: { $: 'data.onlineText' }, tone: { $: 'data.onlineTone' } },
          { type: 'metric', label: zh ? 'C盘剩余' : 'C: free', value: { $: 'data.diskText' }, tone: { $: 'data.diskTone' } },
          { type: 'metric', label: zh ? '内存剩余' : 'RAM free', value: { $: 'data.memText' }, tone: { $: 'data.memTone' } },
          { type: 'metric', label: zh ? '引擎' : 'Engine', value: { $: 'data.engineText' }, tone: { $: 'data.engineTone' }, caption: '3200' },
        ],
      },
      {
        type: 'keyValue',
        items: [
          { label: zh ? '主机名' : 'Host', value: { $: 'data.host' } },
          { label: zh ? '上次检查' : 'Last check', value: { $: 'data.checkedText' } },
        ],
      },
      {
        type: 'actions',
        items: [{ label: zh ? '巡检' : 'Check', action: 'check', icon: 'refresh', style: 'primary' }],
      },
    ],
  }
}

/** 巡检的延后效果：先回 pending，探测完再 toast（面板里额外 patch 数据）。 */
function checkResult(zh, withPatch) {
  return {
    pending: { label: zh ? '正在巡检' : 'Checking', timeoutMs: 60_000 },
    result: async () => {
      const snap = await getSnapshot(true)
      const out = { toast: toastText(snap, zh) }
      if (withPatch) out.patch = viewData(snap, zh)
      return out
    },
  }
}

export function apply(ctx) {
  ctx.inject(['dshGo'], (ctx) => {
    // 状态条：先推缓存（没有就「检查中」），60 秒刷新；点按由清单打开面板 pc。
    ctx.dshGo.strip('pc-status', (scope, emit, caps) => {
      const zh = zhOf(caps?.locale)
      let closed = false
      const push = (force) => {
        getSnapshot(force)
          .then((snap) => {
            if (!closed) emit(stripValue(snap, zh))
          })
          .catch(() => {})
      }
      emit(stripValue(cache.snap, zh))
      push(false)
      const timer = setInterval(() => push(false), STRIP_REFRESH_MS)
      timer.unref?.()
      return () => {
        closed = true
        clearInterval(timer)
      }
    })

    // 面板：实时探测数据，action check 重新探测并 patch。
    ctx.dshGo.panel('pc', {
      view: (scope, caps) => buildView(zhOf(caps?.locale)),
      data: (scope, emit, caps) => {
        const zh = zhOf(caps?.locale)
        let closed = false
        const push = (force) => {
          getSnapshot(force)
            .then((snap) => {
              if (!closed) emit(viewData(snap, zh))
            })
            .catch(() => {})
        }
        emit(viewData(cache.snap, zh))
        push(false)
        const timer = setInterval(() => push(false), PANEL_REFRESH_MS)
        timer.unref?.()
        return () => {
          closed = true
          clearInterval(timer)
        }
      },
      actions: {
        check: (scope, event) => checkResult(zhOf(event?.locale), true),
      },
    })

    // 胶囊「巡检」：重新探测，回一行 toast。
    ctx.dshGo.on('pc-check', (scope, event) => checkResult(zhOf(event?.locale), false))

    // 胶囊「截图」：pcscreen 把电脑截图拉到 /tmp/pc-screen.png，同时在电脑 pc-work 留一份。
    ctx.dshGo.on('pc-shot', (scope, event) => {
      const zh = zhOf(event?.locale)
      return {
        pending: { label: zh ? '正在截图' : 'Taking shot', timeoutMs: 60_000 },
        result: async () => {
          const res = await runCmd('pcscreen', [], SHOT_TIMEOUT_MS)
          if (!res.ok) return { toast: zh ? '截图失败：电脑可能不在线' : 'Screenshot failed: PC offline?' }
          return {
            toast: zh ? '已存 /tmp/pc-screen.png（电脑 pc-work）' : 'Saved /tmp/pc-screen.png + pc-work',
          }
        },
      }
    })
  })
}
