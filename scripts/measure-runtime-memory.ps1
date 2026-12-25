param(
  [Parameter(Mandatory)][int]$ServerId,
  [Parameter(Mandatory)][int]$VerifierId,
  [string]$OutputPath = "./build/android/runtime-memory.csv",
  [int]$IntervalSeconds = 3
)

# Sum resident working sets conservatively. Shared pages may be counted in
# several processes. The verifier is reported separately from the game.
$peak = 0L
$first = $true
while ((Get-Process -Id $VerifierId -ErrorAction SilentlyContinue)) {
  $children = Get-CimInstance Win32_Process -Filter "Name='chrome-headless-shell.exe' OR Name='chrome.exe'"
  $ids = @($VerifierId)
  do {
    $next = @($children | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids })
    $ids += @($next | ForEach-Object { $_.ProcessId })
  } while ($next.Count)
  $browser = Get-Process -Id $ids -ErrorAction SilentlyContinue | Where-Object Id -ne $VerifierId
  $server = Get-Process -Id $ServerId -ErrorAction Stop
  $verifier = Get-Process -Id $VerifierId -ErrorAction SilentlyContinue
  if (!$verifier) { break }
  $browserBytes = [long](($browser | Measure-Object WorkingSet64 -Sum).Sum)
  $total = $server.WorkingSet64 + $browserBytes
  $peak = [Math]::Max([long]$peak, [long]$total)
  $row = [pscustomobject]@{
    Timestamp = (Get-Date).ToString("o")
    ServerBytes = $server.WorkingSet64
    BrowserBytes = $browserBytes
    TotalBytes = $total
    PeakSampleBytes = $peak
    VerifierBytes = $verifier.WorkingSet64
    Under2GB = $total -lt 2000000000
  }
  $row | Export-Csv -LiteralPath $OutputPath -Append:(!$first)
  $first = $false
  Start-Sleep -Seconds $IntervalSeconds
}
