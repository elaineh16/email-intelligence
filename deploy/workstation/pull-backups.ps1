# Copies the encrypted database backups from staging to this PC, verifies their checksums, then marks the pull on
# the server so the watchdog knows the off-server copy is current. Registered as a daily Windows scheduled task.
# Files stay GPG-encrypted; the private key lives only in this user's GnuPG keyring.
$ErrorActionPreference = 'Stop'
$dest = 'C:\Backups\email-intelligence'
$key  = "$env:USERPROFILE\.ssh\id_claudeops"
$srv  = 'claudeops@163.245.222.59'
$dir  = '/var/backups/email-intelligence'
New-Item -ItemType Directory -Force $dest | Out-Null
$log = Join-Path $dest 'pull.log'
function Log($m) { "$((Get-Date).ToString('s')) $m" | Add-Content $log }
try {
  & scp -i $key -o BatchMode=yes -o ConnectTimeout=30 "${srv}:${dir}/email_intelligence-*" $dest
  if ($LASTEXITCODE -ne 0) { throw "scp failed ($LASTEXITCODE)" }
  $bad = 0; $n = 0
  Get-ChildItem $dest -Filter '*.sql.gz.gpg' | ForEach-Object {
    $n++
    $want = ((Get-Content "$($_.FullName).sha256" -First 1) -split '\s+')[0]
    if ((Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower() -ne $want) { $bad++; Log "CHECKSUM MISMATCH $($_.Name)" }
  }
  if ($n -eq 0 -or $bad -gt 0) { throw "verification failed (files=$n, bad=$bad)" }
  & ssh -n -i $key -o BatchMode=yes -o ConnectTimeout=30 $srv "touch $dir/.last_pull"
  if ($LASTEXITCODE -ne 0) { throw "marker update failed" }
  Get-ChildItem $dest -Filter 'email_intelligence-*' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-60) } | Remove-Item -Force
  Log "ok files=$n"
} catch { Log "FAILED $_"; exit 1 }
