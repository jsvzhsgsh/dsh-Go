# patch-model-group.ps1 - DSH Go 桌面版「选模型弹层按渠道分组 + 显示名前缀」本地补丁（幂等）
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File patch-model-group.ps1 [-Verify] [-Force]
param([switch]$Verify, [switch]$Force)

$ErrorActionPreference = 'Stop'
$Marker = 'dsh-go-patch:model-group-v1'

$Patched = @'
function readSelect(value) {
  if (!record4(value) || value.type !== "select" || typeof value.id !== "string" || typeof value.currentValue !== "string" || !Array.isArray(value.options)) return void 0;
  if (value.category !== "mode" && value.category !== "model" && value.category !== "thought_level") return void 0;
  // dsh-go-patch:model-group-v1 - keep ACP provider groups; add group/groupName + channel label prefix
  const options = [];
  const push = (option, group, groupName) => {
    if (!record4(option) || typeof option.value !== "string" || typeof option.name !== "string") return;
    let label = option.name;
    const prefix = groupName ?? group;
    if (typeof prefix === "string" && prefix !== "" && !label.includes(prefix)) label = `${prefix} · ${label}`;
    options.push({ id: option.value, label, ...typeof option.description === "string" ? { description: option.description } : {}, ...group === void 0 ? {} : { group }, ...groupName === void 0 ? {} : { groupName } });
  };
  for (const entry of value.options) {
    if (!record4(entry)) continue;
    if (Array.isArray(entry.options)) {
      const group = typeof entry.group === "string" ? entry.group : void 0;
      const groupName = typeof entry.name === "string" ? entry.name : group;
      for (const option of entry.options) push(option, group, groupName);
    } else {
      push(entry, void 0, void 0);
    }
  }
  return { id: value.id, category: value.category, current: value.currentValue, options };
}
'@
$Patched = ($Patched -replace "`r`n", "`n").TrimEnd("`r","`n") + "`n"
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\Users\user\Apps\DSH-Go\data\node\node.exe' }

$Targets = @()
$bundled = Join-Path $env:LOCALAPPDATA 'Programs\DSH Go\data\flutter_assets\packages\dsh_agent_host\lib\vendor\agent-backends\agent-backends.mjs'
if (Test-Path -LiteralPath $bundled) { $Targets += $bundled }
$versions = Join-Path $env:USERPROFILE '.dsh-go\host\versions'
if (Test-Path -LiteralPath $versions) {
  Get-ChildItem -LiteralPath $versions -Directory | ForEach-Object {
    $f = Join-Path $_.FullName 'lib\vendor\agent-backends\agent-backends.mjs'
    if (Test-Path -LiteralPath $f) { $Targets += $f }
  }
}
if ($Targets.Count -eq 0) { Write-Host 'no agent-backends.mjs found, nothing changed'; exit 2 }

$BackupDir = Join-Path $PSScriptRoot 'backup'
if (-not (Test-Path -LiteralPath $BackupDir)) { New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null }

function Test-ReadSelect([string]$file) {
  $t = [IO.File]::ReadAllText($file)
  $mm = [regex]::Match($t, 'function readSelect\(value\) \{[\s\S]*?\n\}\n')
  if (-not $mm.Success) { return 'no readSelect' }
  $js = @'
var record4 = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
__FN__
var sample = { type: "select", id: "model", category: "model", currentValue: "x", options: [
  { group: "custom-ahyunchen", name: "啊啊", options: [ { value: "a1", name: "啊啊 · deepseek-v4.1-flash:1214" }, { value: "a2", name: "deepseek-v4.1-flash" } ] },
  { group: "custom-woai", name: "体验的", options: [ { value: "w1", name: "体验的 · cn:deepseek-v4.1-flash" } ] }
] };
var out = readSelect(sample);
var o = out.options;
if (o.length !== 3) throw new Error("len " + o.length);
if (o[0].group !== "custom-ahyunchen" || o[0].groupName !== "啊啊") throw new Error("group fields missing");
if (o[1].label !== "啊啊 · deepseek-v4.1-flash") throw new Error("prefix not added: " + o[1].label);
if (o[2].label !== "体验的 · cn:deepseek-v4.1-flash") throw new Error("label doubled: " + o[2].label);
console.log("SELFTEST OK");
'@
  $js = $js.Replace('__FN__', $mm.Value)
  $tmp = Join-Path $env:TEMP ("dshgo-readselect-" + [guid]::NewGuid().ToString('N') + ".js")
  [IO.File]::WriteAllText($tmp, $js, (New-Object System.Text.UTF8Encoding($false)))
  try { $r = & $node $tmp 2>&1; $code = $LASTEXITCODE } finally { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
  if ($code -ne 0) { return ("FAIL: " + ($r -join ' ')) }
  return 'OK'
}

$failed = 0
foreach ($file in $Targets) {
  $text = [IO.File]::ReadAllText($file)
  if ($text.Contains($Marker) -and -not $Force) { Write-Host ("[already patched] " + $file); continue }
  $m = [regex]::Match($text, 'function readSelect\(value\) \{[\s\S]*?\n\}\n')
  if (-not $m.Success) { Write-Warning ("[skip: readSelect not found] " + $file); $failed++; continue }
  if ($Verify) { Write-Host ("[pending] " + $file); continue }

  $id = if ($file -match '\\versions\\([0-9a-f]{8,})\\') { $Matches[1] } else { 'bundle' }
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $backup = Join-Path $BackupDir ("agent-backends.mjs." + $id + ".bak-" + $stamp)
  Copy-Item -LiteralPath $file -Destination $backup -Force

  $new = $text.Substring(0, $m.Index) + $Patched + $text.Substring($m.Index + $m.Length)
  [IO.File]::WriteAllText($file, $new, (New-Object System.Text.UTF8Encoding($false)))
  Write-Host ("[patched] " + $file)
  Write-Host ("          backup=" + $backup)

  $chk = & $node --check $file 2>&1
  if ($LASTEXITCODE -ne 0) { Write-Warning ("  node --check FAILED: " + ($chk -join ' ')); $failed++; continue }
  Write-Host "  node --check OK"
  $st = Test-ReadSelect $file
  if ($st -ne 'OK') { Write-Warning ("  selftest FAILED: " + $st); $failed++; continue }
  Write-Host "  selftest OK"
}
if ($failed -gt 0) { Write-Host ("done with " + $failed + " failures"); exit 1 }
Write-Host 'done'
exit 0
