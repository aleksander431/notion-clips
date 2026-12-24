param(
  [Parameter(Mandatory)][ValidatePattern('^[a-p]{32}$')][string]$ExtensionId,
  [ValidateSet('Edge','Chrome')][string]$Browser = 'Edge',
  [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
$name = 'com.notionclips.snip'
$vendor = if ($Browser -eq 'Chrome') { 'Google\Chrome' } else { 'Microsoft\Edge' }
$key = "HKCU:\Software\$vendor\NativeMessagingHosts\$name"
$folder = Join-Path $env:LOCALAPPDATA "NotionClips\$Browser"
$exe = Join-Path $folder 'Snip.exe'
$file = Join-Path $folder "$name.json"
if ($Uninstall) {
  if ((Get-Item -LiteralPath $key).GetValue('') -ne $file) { throw 'Unexpected host path' }
  Remove-Item -LiteralPath $key
  Remove-Item -LiteralPath $exe,$file
  return
}
New-Item -ItemType Directory -Force -Path $folder | Out-Null
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:exe "/out:$exe" /r:System.Windows.Forms.dll /r:System.Drawing.dll "$PSScriptRoot\Snip.cs"
if ($LASTEXITCODE) { throw 'Compilation failed' }
$json = @{name=$name; description='Notion Clips screen capture'; path=$exe; type='stdio'; allowed_origins=@("chrome-extension://$ExtensionId/")} | ConvertTo-Json
[IO.File]::WriteAllText($file, $json, [Text.UTF8Encoding]::new($false))
New-Item -Path $key -Force | Out-Null
Set-Item -LiteralPath $key -Value $file
