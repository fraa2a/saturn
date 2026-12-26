# The installer's own steps that NSIS cannot do well (hooks.nsh runs this).
# add: puts the `saturn` command on the user's PATH and downloads Claude's Agent SDK, which may not be redistributed.
# remove: takes the command off the PATH.
param([Parameter(Mandatory)][ValidateSet('add', 'remove')][string]$Step)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Set-Command([bool]$Listed) {
	$bin = Join-Path $PSScriptRoot 'bin'
	$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
	# Unexpanded and of the same kind: entries such as %USERPROFILE%\bin stay as they are written.
	$path = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
	$kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { 'ExpandString' }
	$others = @($path -split ';' | Where-Object { $_ -and $_.TrimEnd('\') -ne $bin })
	# First, so that it comes before a copy installed with npm.
	$entries = if ($Listed) { @($bin) + $others } else { $others }
	$key.SetValue('Path', ($entries -join ';'), $kind)
	$key.Close()
}

function Install-ClaudeSdk {
	$modules = Join-Path $PSScriptRoot 'saturn\node_modules'
	$name = '@anthropic-ai/claude-agent-sdk'
	$target = Join-Path $modules $name
	if (Test-Path (Join-Path $target 'package.json')) { return }
	# npm's record of the packages Saturn was built with: the address and the hash of this one.
	$lock = Get-Content (Join-Path $modules '.package-lock.json') -Raw | ConvertFrom-Json
	$package = $lock.packages."node_modules/$name"
	Write-Output "Downloading $($package.resolved)"
	$archive = Join-Path $PSScriptRoot 'claude-agent-sdk.tgz'
	[Net.ServicePointManager]::SecurityProtocol = 'Tls12'
	Invoke-WebRequest $package.resolved -OutFile $archive -UseBasicParsing
	$sha = [Security.Cryptography.SHA512]::Create()
	$hash = 'sha512-' + [Convert]::ToBase64String($sha.ComputeHash([IO.File]::ReadAllBytes($archive)))
	if ($hash -cne $package.integrity) { throw 'The downloaded package is not the expected one.' }
	New-Item -ItemType Directory -Force $target | Out-Null
	# The installer may be a 32-bit program, which sees the system's own folder under another name.
	$system = if (Test-Path "$env:windir\Sysnative") { 'Sysnative' } else { 'System32' }
	& "$env:windir\$system\tar.exe" -xzf $archive -C $target --strip-components=1
	if ($LASTEXITCODE -ne 0) { throw "The downloaded package could not be unpacked (tar: $LASTEXITCODE)." }
	Remove-Item $archive
}

if ($Step -eq 'add') {
	Set-Command $true
	Install-ClaudeSdk
} else {
	Set-Command $false
}
