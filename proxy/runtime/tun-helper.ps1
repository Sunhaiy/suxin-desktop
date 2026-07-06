$ErrorActionPreference='SilentlyContinue'
$core='C:\Users\SUNHIY\Desktop\xplayer\proxy\core\sing-box.exe'
$config='C:\Users\SUNHIY\Desktop\xplayer\proxy\runtime\config.json'
$data='C:\Users\SUNHIY\Desktop\xplayer\proxy'
$pidFile='C:\Users\SUNHIY\Desktop\xplayer\proxy\runtime\tun-core.pid'
$stopFile='C:\Users\SUNHIY\Desktop\xplayer\proxy\runtime\tun-core.stop'
$heartbeat='C:\Users\SUNHIY\Desktop\xplayer\proxy\runtime\tun-core.heartbeat'
$stderr='C:\Users\SUNHIY\Desktop\xplayer\proxy\runtime\tun-core.stderr.log'
$stdout='C:\Users\SUNHIY\Desktop\xplayer\proxy\runtime\tun-core.stdout.log'
$stale=Get-CimInstance Win32_Process -Filter "Name='sing-box.exe'" | Where-Object { $_.CommandLine -like ('*'+$config+'*') }
foreach($process in $stale){Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue}
Remove-Item $stderr,$stdout -Force -ErrorAction SilentlyContinue
$argumentLine='run -c "'+$config+'" -D "'+$data+'"'
$child=Start-Process -FilePath $core -ArgumentList $argumentLine -RedirectStandardError $stderr -RedirectStandardOutput $stdout -PassThru
[IO.File]::WriteAllText($pidFile,[string]$child.Id)
while(-not $child.HasExited){
  if(Test-Path $stopFile){break}
  if(-not (Test-Path $heartbeat)){break}
  if(((Get-Date)-(Get-Item $heartbeat).LastWriteTime).TotalSeconds -gt 15){break}
  Start-Sleep -Milliseconds 500
  $child.Refresh()
}
if(-not $child.HasExited){Stop-Process -Id $child.Id -Force}
Remove-Item $pidFile,$stopFile,$heartbeat -Force -ErrorAction SilentlyContinue
