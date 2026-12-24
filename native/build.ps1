$ErrorActionPreference = 'Stop'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc)) {
  throw "找不到 .NET Framework 4.x C# 编译器：$csc"
}
& $csc /nologo /target:winexe /optimize+ /out:"$PSScriptRoot\dsh-taskbar-flash.exe" "$PSScriptRoot\TaskbarFlash.cs"
if ($LASTEXITCODE -ne 0) { throw "编译失败，退出码 $LASTEXITCODE" }
